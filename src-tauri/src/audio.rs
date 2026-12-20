//! Audio measurements: sample and true peak, RMS, EBU R128 loudness
//! (momentary, short-term, integrated, loudness range), phase correlation,
//! goniometer samples, spectrum and A/V sync.
//!
//! Unlike the video analysis, audio is never skipped: every packet that
//! arrives is measured, because loudness needs every sample. The work per
//! packet is small (two biquads and a short interpolation filter per channel).
//!
//! Loudness follows ITU-R BS.1770-4 / EBU R128 at 48 kHz: K-weighting, 400 ms
//! blocks every 100 ms, absolute gate at -70 LUFS and relative gate at -10 LU
//! for the integrated value; short-term values (3 s) with a -20 LU relative
//! gate and the 10th..95th percentile for the loudness range.

use std::collections::VecDeque;
use std::f64::consts::PI;

pub const SAMPLE_RATE: u32 = 48_000;
/// 100 ms at 48 kHz: the step for all loudness values.
const BLOCK: usize = 4_800;
/// Raw samples kept for the goniometer and the spectrum.
const RING: usize = 8_192;
pub const FFT_SIZE: usize = 8_192;
/// Points of the log-frequency spectrum sent to the UI (20 Hz .. 20 kHz).
pub const SPECTRUM_POINTS: usize = 240;
/// Third-octave bands from 20 Hz to 20 kHz.
pub const BANDS: [f64; 31] = [
    20.0, 25.0, 31.5, 40.0, 50.0, 63.0, 80.0, 100.0, 125.0, 160.0, 200.0, 250.0, 315.0, 400.0, 500.0, 630.0, 800.0,
    1000.0, 1250.0, 1600.0, 2000.0, 2500.0, 3150.0, 4000.0, 5000.0, 6300.0, 8000.0, 10000.0, 12500.0, 16000.0, 20000.0,
];
/// Loudness blocks (M and S per 100 ms) kept for the timeline: 10 minutes.
const HISTORY: usize = 6_000;
/// Histogram resolution for the gated measurements (0.01 LU from -70 to +10 LUFS).
const HIST_MIN: f64 = -70.0;
const HIST_STEP: f64 = 0.01;
const HIST_BINS: usize = 8_000;
/// Peaks are kept per 10 ms, for the last second, so any reader can ask for
/// the peak of a recent window without resetting anything.
const CHUNK: usize = 480;
const PEAK_CHUNKS: usize = 100;
/// Value used for "silence" in dB outputs.
pub const FLOOR_DB: f32 = -200.0;

/// Which channels make up the programme for loudness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    /// One stereo pair (pair 0 = channels 1-2).
    Stereo(usize),
    /// 5.1 on channels 1-6: L R C LFE Ls Rs.
    Surround51,
    /// 7.1 on channels 1-8: L R C LFE Ls Rs Lrs Rrs.
    Surround71,
}

impl Layout {
    /// (channel, weight) pairs; LFE is not counted, surrounds weigh 1.41.
    pub fn weights(self, channels: usize) -> Vec<(usize, f64)> {
        let list: Vec<(usize, f64)> = match self {
            Layout::Stereo(p) => vec![(p * 2, 1.0), (p * 2 + 1, 1.0)],
            Layout::Surround51 => vec![(0, 1.0), (1, 1.0), (2, 1.0), (4, 1.41), (5, 1.41)],
            Layout::Surround71 => vec![(0, 1.0), (1, 1.0), (2, 1.0), (4, 1.41), (5, 1.41), (6, 1.41), (7, 1.41)],
        };
        list.into_iter().filter(|(c, _)| *c < channels).collect()
    }

    pub fn code(self) -> u32 {
        match self {
            Layout::Stereo(_) => 0,
            Layout::Surround51 => 1,
            Layout::Surround71 => 2,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Biquad {
    fn new(b: [f64; 3], a1: f64, a2: f64) -> Self {
        Self { b, a: [a1, a2], z: [0.0; 2] }
    }
    #[inline]
    fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// K-weighting filter (BS.1770) for 48 kHz.
fn k_weighting() -> [Biquad; 2] {
    [
        Biquad::new([1.535_124_859_586_97, -2.691_696_189_406_38, 1.198_392_810_852_85], -1.690_659_293_182_41, 0.732_480_774_215_85),
        Biquad::new([1.0, -2.0, 1.0], -1.990_047_454_833_98, 0.990_072_250_366_21),
    ]
}

/// Polyphase 4x interpolation filter for true peak (windowed sinc, 12 taps per phase).
struct TruePeakFilter {
    phases: [[f64; 12]; 4],
}

impl TruePeakFilter {
    fn new() -> Self {
        const TAPS: usize = 48;
        let mut h = [0.0f64; TAPS];
        let centre = (TAPS as f64 - 1.0) / 2.0;
        let cutoff = 0.125 * 0.9; // just below the original Nyquist (0.125 of the 4x rate)
        let beta: f64 = 7.0;
        let i0 = |x: f64| {
            let (mut sum, mut term) = (1.0, 1.0);
            for k in 1..30 {
                term *= (x / 2.0) / k as f64;
                sum += term * term;
            }
            sum
        };
        for (n, v) in h.iter_mut().enumerate() {
            let t = n as f64 - centre;
            let sinc = if t == 0.0 { 2.0 * cutoff } else { (2.0 * PI * cutoff * t).sin() / (PI * t) };
            let r = t / centre;
            let w = i0(beta * (1.0 - r * r).max(0.0).sqrt()) / i0(beta);
            *v = sinc * w * 4.0; // gain 4 to make up for the inserted zeros
        }
        let mut phases = [[0.0; 12]; 4];
        for (n, v) in h.iter().enumerate() {
            phases[n % 4][n / 4] = *v;
        }
        Self { phases }
    }
}

struct Channel {
    k: [Biquad; 2],
    /// Sum of squares of the K-weighted signal in the current block.
    block_sq: f64,
    /// The last 30 blocks of K-weighted mean square (3 s).
    blocks: VecDeque<f64>,
    /// Plain (unweighted) sum of squares, for RMS, per block.
    raw_sq: f64,
    raw_blocks: VecDeque<f64>,
    /// Last samples for the true-peak filter.
    tp_hist: [f64; 12],
    tp_pos: usize,
    /// Peaks of the current 10 ms chunk.
    chunk_peak: f64,
    chunk_tp: f64,
    /// Peaks of the last second, per chunk (ring).
    peaks: [f32; PEAK_CHUNKS],
    tps: [f32; PEAK_CHUNKS],
    /// Highest true peak of the current 100 ms block, for the maximum true peak.
    block_tp: f64,
}

impl Channel {
    fn new() -> Self {
        Self {
            k: k_weighting(),
            block_sq: 0.0,
            blocks: VecDeque::with_capacity(31),
            raw_sq: 0.0,
            raw_blocks: VecDeque::with_capacity(4),
            tp_hist: [0.0; 12],
            tp_pos: 0,
            chunk_peak: 0.0,
            chunk_tp: 0.0,
            peaks: [0.0; PEAK_CHUNKS],
            tps: [0.0; PEAK_CHUNKS],
            block_tp: 0.0,
        }
    }
}

/// Histogram of loudness values for the gated measurements.
struct GateHistogram {
    count: Vec<u32>,
    power: Vec<f64>,
}

impl GateHistogram {
    fn new() -> Self {
        Self { count: vec![0; HIST_BINS], power: vec![0.0; HIST_BINS] }
    }
    fn clear(&mut self) {
        self.count.iter_mut().for_each(|c| *c = 0);
        self.power.iter_mut().for_each(|p| *p = 0.0);
    }
    fn add(&mut self, loudness: f64, power: f64) {
        if loudness < HIST_MIN {
            return;
        }
        let bin = (((loudness - HIST_MIN) / HIST_STEP) as usize).min(HIST_BINS - 1);
        self.count[bin] += 1;
        self.power[bin] += power;
    }
    fn bin_of(loudness: f64) -> usize {
        (((loudness - HIST_MIN) / HIST_STEP).ceil().max(0.0) as usize).min(HIST_BINS)
    }
    /// Integrated loudness: mean power above the absolute gate, then above the relative gate.
    fn integrated(&self) -> Option<f64> {
        let (n, p) = self.sum_from(0);
        if n == 0 {
            return None;
        }
        let gate = power_to_lufs(p / n as f64) - 10.0;
        let (n2, p2) = self.sum_from(Self::bin_of(gate));
        (n2 > 0).then(|| power_to_lufs(p2 / n2 as f64))
    }
    fn sum_from(&self, bin: usize) -> (u64, f64) {
        let mut n = 0u64;
        let mut p = 0.0;
        for i in bin..HIST_BINS {
            n += self.count[i] as u64;
            p += self.power[i];
        }
        (n, p)
    }
    /// Loudness range: 10th to 95th percentile of short-term values above a -20 LU relative gate.
    fn range(&self) -> Option<f64> {
        let (n, p) = self.sum_from(0);
        if n == 0 {
            return None;
        }
        let start = Self::bin_of(power_to_lufs(p / n as f64) - 20.0);
        let total: u64 = self.count[start..].iter().map(|&c| c as u64).sum();
        if total < 2 {
            return None;
        }
        let percentile = |q: f64| {
            let target = ((total - 1) as f64 * q).round() as u64;
            let mut seen = 0u64;
            for i in start..HIST_BINS {
                seen += self.count[i] as u64;
                if seen > target {
                    return HIST_MIN + (i as f64 + 0.5) * HIST_STEP;
                }
            }
            HIST_MIN + HIST_BINS as f64 * HIST_STEP
        };
        Some(percentile(0.95) - percentile(0.10))
    }
}

fn power_to_lufs(p: f64) -> f64 {
    if p <= 0.0 {
        f64::NEG_INFINITY
    } else {
        -0.691 + 10.0 * p.log10()
    }
}

fn db(v: f64) -> f32 {
    if v <= 1e-10 {
        FLOOR_DB
    } else {
        (20.0 * v.log10()) as f32
    }
}

fn lufs_out(v: Option<f64>) -> f32 {
    match v {
        Some(l) if l.is_finite() && l > -200.0 => l as f32,
        _ => FLOOR_DB,
    }
}

/// Finds a flash in the picture and a beep in the sound and reports the offset.
#[derive(Default)]
struct AvSync {
    /// Audio position (in samples) where the last flash started.
    flash_at: Option<u64>,
    beep_at: Option<u64>,
    video_dark: bool,
    /// Samples in a row below -40 dBFS on the sync channels.
    quiet_run: u64,
    envelope: f64,
    /// Set after 200 ms of silence; the next fast rise counts as a beep.
    armed: bool,
    rise_at: Option<u64>,
    offsets_ms: VecDeque<f64>,
    last_at: u64,
}

impl AvSync {
    fn video(&mut self, luma_pct: f32, pos: u64) {
        if luma_pct < 30.0 {
            self.video_dark = true;
        } else if luma_pct > 60.0 && self.video_dark {
            self.video_dark = false;
            self.flash_at = Some(pos);
            self.pair(pos);
        }
    }
    /// `level` is the largest absolute sample of the sync channels at `pos`.
    #[inline]
    fn audio(&mut self, level: f64, pos: u64) {
        // Envelope with a 5 ms release, so zero crossings don't count as silence.
        self.envelope = level.max(self.envelope * (1.0 - 1.0 / (0.005 * SAMPLE_RATE as f64)));
        if self.envelope < 0.01 {
            self.quiet_run += 1;
            self.rise_at = None;
            if self.quiet_run > (SAMPLE_RATE as u64) / 5 {
                self.armed = true;
            }
            return;
        }
        self.quiet_run = 0;
        if !self.armed {
            return;
        }
        let rise = *self.rise_at.get_or_insert(pos);
        if self.envelope > 0.1 {
            self.armed = false;
            self.beep_at = Some(rise);
            self.pair(pos);
        } else if pos - rise > (SAMPLE_RATE as u64) / 20 {
            // A slow rise is not a beep.
            self.armed = false;
        }
    }
    fn pair(&mut self, now: u64) {
        let (Some(f), Some(b)) = (self.flash_at, self.beep_at) else { return };
        let diff = b as f64 - f as f64;
        // Only pair events less than half a second apart.
        if diff.abs() <= SAMPLE_RATE as f64 / 2.0 {
            self.offsets_ms.push_back(diff * 1000.0 / SAMPLE_RATE as f64);
            if self.offsets_ms.len() > 10 {
                self.offsets_ms.pop_front();
            }
            self.last_at = now;
            self.flash_at = None;
            self.beep_at = None;
        }
    }
}

/// Settings chosen in the UI.
#[derive(Clone, Copy, Debug)]
pub struct AudioOptions {
    pub layout: Layout,
}

impl Default for AudioOptions {
    fn default() -> Self {
        Self { layout: Layout::Stereo(0) }
    }
}

pub struct AudioMeter {
    channels: usize,
    chans: Vec<Channel>,
    tp: TruePeakFilter,
    options: AudioOptions,
    weights: Vec<(usize, f64)>,
    in_block: usize,
    in_chunk: usize,
    chunk_pos: usize,
    /// Total number of 100 ms blocks since start.
    blocks_total: u64,
    /// Total samples (per channel) since start.
    position: u64,
    momentary: f64,
    short_term: f64,
    max_momentary: f64,
    max_true_peak: f64,
    integrated_hist: GateHistogram,
    range_hist: GateHistogram,
    history: VecDeque<(f32, f32)>,
    /// Interleaved raw samples, -1..1, newest last (RING frames).
    ring: Vec<f32>,
    ring_pos: usize,
    /// Smoothed correlation sums per stereo pair: (lr, ll, rr).
    corr: Vec<(f64, f64, f64)>,
    sync: AvSync,
}

impl AudioMeter {
    pub fn new(channels: usize) -> Self {
        let channels = channels.max(1);
        let options = AudioOptions::default();
        Self {
            channels,
            chans: (0..channels).map(|_| Channel::new()).collect(),
            tp: TruePeakFilter::new(),
            options,
            weights: options.layout.weights(channels),
            in_block: 0,
            in_chunk: 0,
            chunk_pos: 0,
            blocks_total: 0,
            position: 0,
            momentary: f64::NEG_INFINITY,
            short_term: f64::NEG_INFINITY,
            max_momentary: f64::NEG_INFINITY,
            max_true_peak: 0.0,
            integrated_hist: GateHistogram::new(),
            range_hist: GateHistogram::new(),
            history: VecDeque::with_capacity(HISTORY),
            ring: vec![0.0; RING * channels],
            ring_pos: 0,
            corr: vec![(0.0, 0.0, 0.0); channels.div_ceil(2)],
            sync: AvSync::default(),
        }
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    pub fn position(&self) -> u64 {
        self.position
    }

    pub fn set_options(&mut self, options: AudioOptions) {
        if options.layout != self.options.layout {
            self.options = options;
            self.weights = options.layout.weights(self.channels);
            self.reset_loudness();
        }
    }

    pub fn options(&self) -> AudioOptions {
        self.options
    }

    /// Start a new integrated / range / maximum measurement.
    pub fn reset_loudness(&mut self) {
        self.integrated_hist.clear();
        self.range_hist.clear();
        self.max_momentary = f64::NEG_INFINITY;
        self.max_true_peak = 0.0;
    }

    /// Mean luma of a frame, delivered just before that frame's audio.
    pub fn video_frame(&mut self, luma_pct: f32) {
        self.sync.video(luma_pct, self.position);
    }

    /// Process interleaved 32-bit samples (`frames * channels` values).
    pub fn process_i32(&mut self, samples: &[i32]) {
        const SCALE: f64 = 1.0 / 2_147_483_648.0;
        let ch = self.channels;
        let sync_chans: Vec<usize> = self.weights.iter().map(|w| w.0).collect();
        for frame in samples.chunks_exact(ch) {
            let mut sync_level = 0.0f64;
            for (c, &s) in frame.iter().enumerate() {
                let x = s as f64 * SCALE;
                self.ring[self.ring_pos * ch + c] = x as f32;
                let st = &mut self.chans[c];
                let y0 = st.k[0].run(x);
                let y = st.k[1].run(y0);
                st.block_sq += y * y;
                st.raw_sq += x * x;
                let ax = x.abs();
                if ax > st.chunk_peak {
                    st.chunk_peak = ax;
                }
                // True peak: three interpolated points between this sample and the previous ones.
                st.tp_hist[st.tp_pos] = x;
                st.tp_pos = (st.tp_pos + 1) % 12;
                for phase in &self.tp.phases[1..] {
                    let mut acc = 0.0;
                    for (k, coef) in phase.iter().enumerate() {
                        acc += coef * st.tp_hist[(st.tp_pos + 11 - k) % 12];
                    }
                    let a = acc.abs();
                    if a > st.chunk_tp {
                        st.chunk_tp = a;
                    }
                }
                if ax > st.chunk_tp {
                    st.chunk_tp = ax;
                }
                if sync_chans.contains(&c) && ax > sync_level {
                    sync_level = ax;
                }
            }
            self.sync.audio(sync_level, self.position);
            for (p, acc) in self.corr.iter_mut().enumerate() {
                let l = frame[p * 2] as f64 * SCALE;
                let r = if p * 2 + 1 < ch { frame[p * 2 + 1] as f64 * SCALE } else { l };
                // Exponential smoothing with a time constant of about 300 ms.
                const K: f64 = 1.0 / (0.3 * SAMPLE_RATE as f64);
                acc.0 += (l * r - acc.0) * K;
                acc.1 += (l * l - acc.1) * K;
                acc.2 += (r * r - acc.2) * K;
            }
            self.ring_pos = (self.ring_pos + 1) % RING;
            self.position += 1;
            self.in_chunk += 1;
            if self.in_chunk == CHUNK {
                self.end_chunk();
            }
            self.in_block += 1;
            if self.in_block == BLOCK {
                self.end_block();
            }
        }
    }

    fn end_chunk(&mut self) {
        self.in_chunk = 0;
        let k = self.chunk_pos;
        for st in &mut self.chans {
            st.peaks[k] = st.chunk_peak as f32;
            st.tps[k] = st.chunk_tp as f32;
            st.block_tp = st.block_tp.max(st.chunk_tp);
            st.chunk_peak = 0.0;
            st.chunk_tp = 0.0;
        }
        self.chunk_pos = (k + 1) % PEAK_CHUNKS;
    }

    /// Sample and true peak of a channel over the last `window_ms` (10 ms steps, up to 1 s).
    fn recent_peaks(&self, c: usize, window_ms: u32) -> (f64, f64) {
        let st = &self.chans[c];
        let n = (window_ms as usize).div_ceil(10).clamp(1, PEAK_CHUNKS);
        let (mut peak, mut tp) = (st.chunk_peak, st.chunk_tp);
        for i in 1..=n {
            let k = (self.chunk_pos + PEAK_CHUNKS - i) % PEAK_CHUNKS;
            peak = peak.max(st.peaks[k] as f64);
            tp = tp.max(st.tps[k] as f64);
        }
        (peak, tp)
    }

    fn end_block(&mut self) {
        self.in_block = 0;
        self.blocks_total += 1;
        for st in &mut self.chans {
            st.blocks.push_back(st.block_sq / BLOCK as f64);
            if st.blocks.len() > 30 {
                st.blocks.pop_front();
            }
            st.block_sq = 0.0;
            st.raw_blocks.push_back(st.raw_sq / BLOCK as f64);
            if st.raw_blocks.len() > 3 {
                st.raw_blocks.pop_front();
            }
            st.raw_sq = 0.0;
        }
        let power = |n: usize| -> Option<f64> {
            let mut sum = 0.0;
            for &(c, g) in &self.weights {
                let b = &self.chans[c].blocks;
                if b.len() < n {
                    return None;
                }
                sum += g * b.iter().rev().take(n).sum::<f64>() / n as f64;
            }
            Some(sum)
        };
        let m_power = power(4);
        let s_power = power(30);
        self.momentary = m_power.map(power_to_lufs).unwrap_or(f64::NEG_INFINITY);
        self.short_term = s_power.map(power_to_lufs).unwrap_or(f64::NEG_INFINITY);
        if let Some(p) = m_power {
            self.integrated_hist.add(self.momentary, p);
            self.max_momentary = self.max_momentary.max(self.momentary);
        }
        if let Some(p) = s_power {
            self.range_hist.add(self.short_term, p);
        }
        for &(c, _) in &self.weights {
            let st = &self.chans[c];
            self.max_true_peak = self.max_true_peak.max(st.block_tp).max(st.chunk_tp);
        }
        for st in &mut self.chans {
            st.block_tp = 0.0;
        }
        if self.history.len() == HISTORY {
            self.history.pop_front();
        }
        self.history.push_back((lufs_out(Some(self.momentary)), lufs_out(Some(self.short_term))));
    }

    /// Everything the UI needs, as f32 values (see the layout below). Reading
    /// changes nothing, so several readers can share the meter. The spectrum is
    /// computed by `Snapshot::finish`, after the caller has released the meter.
    /// Peaks are those of the last `window_ms`.
    ///
    /// Layout: 24 header values (the first is the format version, 1), then per
    /// channel [sample peak dBFS, true peak dBTP,
    /// RMS dBFS, reserved], then one correlation per stereo pair (NaN when silent),
    /// then the loudness history since `after_block` as (M, S) pairs, then the
    /// goniometer samples of `pair` as (L, R) pairs, then the log spectrum
    /// (`SPECTRUM_POINTS` values, dBFS) and the third-octave bands (31 values).
    pub fn snapshot(&self, after_block: u64, pair: usize, spectrum_source: SpectrumSource, gonio_samples: usize, window_ms: u32) -> Snapshot {
        let ch = self.channels;
        let pair = pair.min(ch.saturating_sub(1) / 2);
        let new_blocks = (self.blocks_total.saturating_sub(after_block) as usize).min(self.history.len()).min(HISTORY);
        let gonio = gonio_samples.min(RING);
        let integrated = self.integrated_hist.integrated();
        let range = self.range_hist.range();
        let (av_last, av_avg, av_n, av_age) = if self.sync.offsets_ms.is_empty() {
            (f32::NAN, f32::NAN, 0.0, f32::NAN)
        } else {
            let n = self.sync.offsets_ms.len();
            let avg = self.sync.offsets_ms.iter().sum::<f64>() / n as f64;
            let age = (self.position - self.sync.last_at) as f64 / SAMPLE_RATE as f64;
            (*self.sync.offsets_ms.back().unwrap() as f32, avg as f32, n as f32, age as f32)
        };
        let (layout_code, layout_pair) = match self.options.layout {
            Layout::Stereo(p) => (0.0, p as f32),
            l => (l.code() as f32, 0.0),
        };
        let mut out = Vec::with_capacity(24 + ch * 4 + ch / 2 + new_blocks * 2 + gonio * 2 + SPECTRUM_POINTS + BANDS.len());
        out.extend_from_slice(&[
            1.0,
            ch as f32,
            SAMPLE_RATE as f32,
            self.blocks_total as f32,
            lufs_out(Some(self.momentary)),
            lufs_out(Some(self.short_term)),
            lufs_out(integrated),
            range.map(|r| r as f32).unwrap_or(f32::NAN),
            db(self.max_true_peak),
            lufs_out(Some(self.max_momentary)),
            av_last,
            av_avg,
            av_n,
            av_age,
            layout_code,
            layout_pair,
            new_blocks as f32,
            gonio as f32,
            SPECTRUM_POINTS as f32,
            BANDS.len() as f32,
            pair as f32,
            (self.position as f64 / SAMPLE_RATE as f64) as f32,
            0.0,
            0.0,
        ]);
        for (c, st) in self.chans.iter().enumerate() {
            let rms = if st.raw_blocks.is_empty() { 0.0 } else { st.raw_blocks.iter().sum::<f64>() / st.raw_blocks.len() as f64 };
            let (peak, tp) = self.recent_peaks(c, window_ms);
            out.extend_from_slice(&[db(peak), db(tp), db(rms.sqrt() * std::f64::consts::SQRT_2), 0.0]);
        }
        for &(lr, ll, rr) in &self.corr {
            let e = (ll * rr).sqrt();
            out.push(if e < 1e-9 { f32::NAN } else { (lr / e).clamp(-1.0, 1.0) as f32 });
        }
        for &(m, s) in self.history.iter().skip(self.history.len() - new_blocks) {
            out.push(m);
            out.push(s);
        }
        let (l, r) = (pair * 2, (pair * 2 + 1).min(ch - 1));
        for i in 0..gonio {
            let idx = (self.ring_pos + RING - gonio + i) % RING;
            out.push(self.ring[idx * ch + l]);
            out.push(self.ring[idx * ch + r]);
        }
        let mono: Vec<f64> = (0..FFT_SIZE)
            .map(|i| {
                let idx = (self.ring_pos + RING - FFT_SIZE + i) % RING;
                let frame = &self.ring[idx * ch..idx * ch + ch];
                match spectrum_source {
                    SpectrumSource::Pair(p) => {
                        let a = (p * 2).min(ch - 1);
                        let b = (p * 2 + 1).min(ch - 1);
                        (frame[a] as f64 + frame[b] as f64) * 0.5
                    }
                    SpectrumSource::Channel(c) => frame[c.min(ch - 1)] as f64,
                }
            })
            .collect();
        Snapshot { values: out, mono }
    }
}

/// A meter reading without the spectrum yet: `finish` computes it, which can
/// happen after the lock on the meter is released.
pub struct Snapshot {
    values: Vec<f32>,
    mono: Vec<f64>,
}

impl Snapshot {
    pub fn finish(self) -> Vec<f32> {
        let mut out = self.values;
        let (spec, bands) = spectrum(&self.mono);
        out.extend(spec);
        out.extend(bands);
        out
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpectrumSource {
    /// Mono sum of a stereo pair.
    Pair(usize),
    Channel(usize),
}

/// In-place radix-2 FFT of `re`/`im` (length must be a power of two).
pub fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * PI / len as f64;
        let (wr, wi) = (ang.cos(), ang.sin());
        for start in (0..n).step_by(len) {
            let (mut cr, mut ci) = (1.0, 0.0);
            for k in 0..len / 2 {
                let (a, b) = (start + k, start + k + len / 2);
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
        }
        len <<= 1;
    }
}

/// Log-frequency spectrum (peak level per point, dBFS, a full-scale sine reads 0)
/// and third-octave band levels (power, dBFS, a full-scale sine reads 0).
pub fn spectrum(signal: &[f64]) -> (Vec<f32>, Vec<f32>) {
    let n = signal.len();
    let mut re: Vec<f64> = Vec::with_capacity(n);
    let mut wsum = 0.0;
    let mut wsq = 0.0;
    for (i, &x) in signal.iter().enumerate() {
        // 4-term Blackman-Harris: side lobes below -92 dB, so a tone doesn't smear across the spectrum.
        let a = 2.0 * PI * i as f64 / n as f64;
        let w = 0.358_75 - 0.488_29 * a.cos() + 0.141_28 * (2.0 * a).cos() - 0.011_68 * (3.0 * a).cos();
        wsum += w;
        wsq += w * w;
        re.push(x * w);
    }
    let mut im = vec![0.0; n];
    fft(&mut re, &mut im);
    let half = n / 2;
    let bin_hz = SAMPLE_RATE as f64 / n as f64;
    // Amplitude per bin, normalised so a full-scale sine peaks at 1.
    let amp: Vec<f64> = (0..=half).map(|k| 2.0 * (re[k] * re[k] + im[k] * im[k]).sqrt() / wsum).collect();
    // Mean-square per bin; a full-scale sine sums to 0.5 over its bins.
    let pow: Vec<f64> = (0..=half).map(|k| 2.0 * (re[k] * re[k] + im[k] * im[k]) / (n as f64 * wsq)).collect();

    let (f0, f1) = (20.0f64, 20_000.0f64);
    let mut spec = Vec::with_capacity(SPECTRUM_POINTS);
    for i in 0..SPECTRUM_POINTS {
        let lo = f0 * (f1 / f0).powf(i as f64 / SPECTRUM_POINTS as f64);
        let hi = f0 * (f1 / f0).powf((i + 1) as f64 / SPECTRUM_POINTS as f64);
        let (a, b) = ((lo / bin_hz).floor() as usize, ((hi / bin_hz).ceil() as usize).min(half));
        let peak = amp[a.min(half)..=b.max(a).min(half)].iter().cloned().fold(0.0, f64::max);
        spec.push(db(peak));
    }
    let bands = BANDS
        .iter()
        .map(|&fc| {
            let (lo, hi) = (fc / 2f64.powf(1.0 / 6.0), fc * 2f64.powf(1.0 / 6.0));
            let (a, b) = ((lo / bin_hz).round() as usize, ((hi / bin_hz).round() as usize).min(half));
            let p: f64 = pow[a..b.max(a + 1).min(half + 1)].iter().sum();
            if p <= 1e-20 {
                FLOOR_DB
            } else {
                (10.0 * (p / 0.5).log10()) as f32
            }
        })
        .collect();
    (spec, bands)
}

/// Converts interleaved i32 samples to f32 (-1..1) for other users.
pub fn to_i32_full_scale(x: f64) -> i32 {
    (x.clamp(-1.0, 1.0 - 1.0 / 2_147_483_648.0) * 2_147_483_648.0) as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f64, amp: f64, seconds: f64, channels: usize, phase: f64) -> Vec<i32> {
        let n = (seconds * SAMPLE_RATE as f64) as usize;
        let mut v = Vec::with_capacity(n * channels);
        for i in 0..n {
            let x = amp * (2.0 * PI * freq * i as f64 / SAMPLE_RATE as f64 + phase).sin();
            for _ in 0..channels {
                v.push(to_i32_full_scale(x));
            }
        }
        v
    }

    fn header(snap: &[f32]) -> (f32, f32, f32, f32) {
        (snap[4], snap[5], snap[6], snap[7])
    }

    /// EBU Tech 3341: a 1 kHz sine at -23 dBFS in both channels of a stereo pair reads -23 LUFS.
    #[test]
    fn stereo_sine_reads_minus_23() {
        let mut m = AudioMeter::new(2);
        let amp = 10f64.powf(-23.0 / 20.0);
        m.process_i32(&sine(1000.0, amp, 20.0, 2, 0.0));
        let s = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish();
        let (mo, st, i, lra) = header(&s);
        for (name, v) in [("M", mo), ("S", st), ("I", i)] {
            assert!((v + 23.0).abs() < 0.1, "{name} = {v}");
        }
        assert!(lra.abs() < 0.2, "LRA = {lra}");
    }

    /// Tech 3341 case 3 style: alternating levels; the gating ignores quiet parts.
    #[test]
    fn gating_ignores_silence() {
        let mut m = AudioMeter::new(2);
        let amp = 10f64.powf(-20.0 / 20.0);
        m.process_i32(&sine(1000.0, amp, 10.0, 2, 0.0));
        m.process_i32(&vec![0; SAMPLE_RATE as usize * 10 * 2]);
        let i = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish()[6];
        assert!((i + 20.0).abs() < 0.15, "I = {i}");
    }

    /// Loudness range of a signal stepping between -20 and -30 LUFS is close to 10 LU.
    #[test]
    fn loudness_range() {
        let mut m = AudioMeter::new(2);
        for _ in 0..3 {
            m.process_i32(&sine(1000.0, 10f64.powf(-20.0 / 20.0), 20.0, 2, 0.0));
            m.process_i32(&sine(1000.0, 10f64.powf(-30.0 / 20.0), 20.0, 2, 0.0));
        }
        let lra = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish()[7];
        assert!((lra - 10.0).abs() < 1.0, "LRA = {lra}");
    }

    /// A sine at fs/4 sampled 45 degrees off its peaks: sample peak -3 dB, true peak 0 dB.
    #[test]
    fn true_peak_finds_intersample_peak() {
        let mut m = AudioMeter::new(1);
        m.process_i32(&sine(12_000.0, 0.999, 0.5, 1, PI / 4.0));
        let s = m.snapshot(0, 0, SpectrumSource::Channel(0), 0, 1000).finish();
        let (sample, truep) = (s[24], s[25]);
        assert!((sample + 3.0).abs() < 0.1, "sample peak {sample}");
        assert!(truep > -0.6 && truep < 0.5, "true peak {truep}");
    }

    /// Peaks cover a time window and reading doesn't reset them, so two readers
    /// see the same values; the maximum true peak keeps a peak that no reader saw.
    #[test]
    fn peaks_cover_a_window_and_reading_changes_nothing() {
        let mut m = AudioMeter::new(2);
        m.process_i32(&sine(1000.0, 0.5, 0.2, 2, 0.0));
        m.process_i32(&vec![0; 48_000 / 2 * 2]);
        let short = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 100).finish();
        let long = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish();
        let again = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish();
        assert_eq!(short[24], FLOOR_DB, "the burst is older than 100 ms");
        assert!((long[24] + 6.02).abs() < 0.1, "the burst is within the last second: {}", long[24]);
        assert_eq!(long[24], again[24]);
        assert!((long[8] + 6.0).abs() < 0.3, "maximum true peak {}", long[8]);
    }

    #[test]
    fn correlation_in_phase_and_inverted() {
        let n = SAMPLE_RATE as usize;
        let mut v = Vec::new();
        for i in 0..n {
            let x = to_i32_full_scale(0.5 * (2.0 * PI * 440.0 * i as f64 / SAMPLE_RATE as f64).sin());
            v.extend_from_slice(&[x, x, x, -x]);
        }
        let mut m = AudioMeter::new(4);
        m.process_i32(&v);
        let s = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish();
        let base = 24 + 4 * 4;
        assert!(s[base] > 0.99, "{}", s[base]);
        assert!(s[base + 1] < -0.99, "{}", s[base + 1]);
    }

    #[test]
    fn spectrum_peak_at_the_right_frequency() {
        let sig: Vec<f64> = (0..FFT_SIZE).map(|i| (2.0 * PI * 1000.0 * i as f64 / SAMPLE_RATE as f64).sin()).collect();
        let (spec, bands) = spectrum(&sig);
        let (imax, vmax) = spec.iter().enumerate().fold((0, f32::MIN), |a, (i, &v)| if v > a.1 { (i, v) } else { a });
        let f = 20.0 * 1000f64.powf((imax as f64 + 0.5) / SPECTRUM_POINTS as f64);
        assert!((f - 1000.0).abs() < 40.0, "peak at {f} Hz");
        assert!(vmax > -1.6 && vmax < 0.2, "peak level {vmax}");
        let b1k = bands[17];
        assert!(b1k.abs() < 0.5, "1 kHz band {b1k}");
        assert!(bands[10] < -40.0, "200 Hz band {}", bands[10]);
    }

    #[test]
    fn history_and_layouts() {
        let mut m = AudioMeter::new(8);
        m.process_i32(&sine(1000.0, 0.1, 1.0, 8, 0.0));
        let s = m.snapshot(0, 0, SpectrumSource::Pair(0), 16, 1000).finish();
        assert_eq!(s[3], 10.0); // ten blocks of 100 ms
        assert_eq!(s[16], 10.0);
        assert_eq!(s[17], 16.0);
        let expected = 24 + 8 * 4 + 4 + 10 * 2 + 16 * 2 + SPECTRUM_POINTS + BANDS.len();
        assert_eq!(s.len(), expected);
        // Only blocks after the given one.
        let s2 = m.snapshot(8, 0, SpectrumSource::Pair(0), 0, 1000).finish();
        assert_eq!(s2[16], 2.0);
        // 5.1: L R C at -20 dBFS and surrounds weighted +1.5 dB.
        assert_eq!(Layout::Surround51.weights(8).len(), 5);
        assert_eq!(Layout::Surround71.weights(6).len(), 5);
        assert_eq!(Layout::Stereo(3).weights(8), vec![(6, 1.0), (7, 1.0)]);
    }

    #[test]
    fn av_sync_offset() {
        let mut m = AudioMeter::new(2);
        let per_frame = 1920;
        for frame in 0..100u64 {
            let flash = frame % 25 == 0;
            m.video_frame(if flash { 100.0 } else { 0.0 });
            // Beep starts 40 ms (one frame) after the flash.
            let beep = frame % 25 == 1;
            let samples: Vec<i32> = (0..per_frame)
                .flat_map(|i| {
                    let x = if beep { to_i32_full_scale(0.25 * (2.0 * PI * 1000.0 * i as f64 / 48_000.0 + 0.3).sin()) } else { 0 };
                    [x, x]
                })
                .collect();
            m.process_i32(&samples);
        }
        let s = m.snapshot(0, 0, SpectrumSource::Pair(0), 0, 1000).finish();
        assert!((s[10] - 40.0).abs() < 1.0, "offset {}", s[10]);
        assert!(s[12] >= 3.0);
    }
}
