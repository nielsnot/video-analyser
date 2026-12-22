//! Built-in v210 test signals, so the app can be tried without a capture card.
//!
//! All patterns are 1920x1080 at 25 fps, Rec. 709, generated directly as
//! 10-bit YCbCr. Levels outside 0-100 % are real code values (down to code 4
//! = -6.8 %, up to code 1019 = 109 %), exactly as a camera could send them.

use crate::analysis::{pack_v210_group_yuv, rgb_to_ycbcr_codes, v210_row_bytes, Matrix};
use std::ops::Range;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const WIDTH: usize = 1920;
pub const HEIGHT: usize = 1080;
pub const FPS: f64 = 25.0;
/// Audio channels of the test signal (8, enough for 7.1).
pub const AUDIO_CHANNELS: usize = 8;
/// Audio samples per channel in one test frame (48 kHz / 25 fps).
pub const AUDIO_PER_FRAME: usize = 1920;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pattern {
    /// Full-range luma ramp plus bars at the limits and a moving super-white bar.
    RampLimits = 0,
    /// EBU 100/0/75/0 colour bars with a strip of limit levels underneath.
    Bars = 1,
    /// Luma steps from -7 % to 109 %.
    Steps = 2,
    /// PLUGE: -2 %, 0 %, +2 % and +4 % bars on black, plus white.
    Pluge = 3,
    /// Skin tone patches on mid grey.
    Skin = 4,
    /// White flash and a 1 kHz beep once per second, for A/V sync checks.
    AvSync = 5,
    /// ColorChecker Classic (24 patches, published sRGB values) on dark grey.
    Chart = 6,
    /// SMPTE RP 219 HD colour bars: 75 % bars, a ramp and a PLUGE row.
    SmpteBars = 7,
    /// HDR line-up for HLG (BT.2100, BT.2020 colours): 75 % bars, steps at
    /// the BT.2408 reference levels and a ramp.
    HlgBars = 8,
    /// The same for PQ: 58 % bars (HDR reference white) and steps in nits.
    PqBars = 9,
}

impl Pattern {
    pub const ALL: [Pattern; 10] = [
        Pattern::RampLimits,
        Pattern::Bars,
        Pattern::SmpteBars,
        Pattern::HlgBars,
        Pattern::PqBars,
        Pattern::Steps,
        Pattern::Pluge,
        Pattern::Skin,
        Pattern::AvSync,
        Pattern::Chart,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Pattern::RampLimits => "ramp",
            Pattern::Bars => "bars",
            Pattern::Steps => "steps",
            Pattern::Pluge => "pluge",
            Pattern::Skin => "skin",
            Pattern::AvSync => "avsync",
            Pattern::Chart => "chart",
            Pattern::SmpteBars => "smpte",
            Pattern::HlgBars => "hlg",
            Pattern::PqBars => "pq",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Pattern::RampLimits => "Ramp + limits",
            Pattern::Bars => "Colour bars (EBU 100/0/75/0)",
            Pattern::Steps => "Steps (-7 % to 109 %)",
            Pattern::Pluge => "PLUGE",
            Pattern::Skin => "Skin tones",
            Pattern::AvSync => "A/V sync flash",
            Pattern::Chart => "Colour chart (ColorChecker 24)",
            Pattern::SmpteBars => "SMPTE colour bars (RP 219)",
            Pattern::HlgBars => "HDR bars, HLG (BT.2020)",
            Pattern::PqBars => "HDR bars, PQ (BT.2020)",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.id() == id)
    }

    pub fn from_u8(v: u8) -> Self {
        Self::ALL.into_iter().find(|p| *p as u8 == v).unwrap_or(Pattern::RampLimits)
    }

    /// Rows that change over time and are re-rendered every frame.
    fn dynamic_rows(self) -> Range<usize> {
        match self {
            Pattern::RampLimits => HEIGHT * 7 / 8 + 1..HEIGHT,
            Pattern::AvSync => 0..HEIGHT,
            _ => 0..0,
        }
    }
}

type Ycc = (u16, u16, u16);

fn rgb(r: f64, g: f64, b: f64) -> Ycc {
    rgb_to_ycbcr_codes(r, g, b, Matrix::Rec709)
}

fn grey(pct: f64) -> Ycc {
    let v = pct / 100.0;
    rgb(v, v, v)
}

/// Pick one of `n` equal-width vertical segments.
fn segment(x: usize, n: usize) -> usize {
    (x * n / WIDTH).min(n - 1)
}

/// SMPTE RP 219 HD colour bars (16:9), with the 75 % white option in row 2.
///
/// Side panels are 1/8 of the width (`d`); the seven bars share the rest
/// (`c` each). Rows: 7/12 bars on 40 % grey, 1/12 cyan / 75 % white / blue,
/// 1/12 yellow / luma ramp / red, 3/12 the PLUGE row: 15 % grey, black,
/// 100 % white, black, then -2 %, 0 %, +2 %, 0 % and +4 % in steps of c/3.
fn smpte_bars(x: usize, y: usize) -> Ycc {
    let d = WIDTH / 8;
    let c = (WIDTH - 2 * d) as f64 / 7.0;
    let side = if x < d { -1 } else if x >= WIDTH - d { 1 } else { 0 };
    // Position in bar widths across the middle part, 0..7.
    let u = (x as f64 - d as f64) / c;
    let l = 0.75;
    if y < HEIGHT * 7 / 12 {
        if side != 0 {
            return grey(40.0);
        }
        let bars = [(l, l, l), (l, l, 0.0), (0.0, l, l), (0.0, l, 0.0), (l, 0.0, l), (l, 0.0, 0.0), (0.0, 0.0, l)];
        let (r, g, b) = bars[(u as usize).min(6)];
        rgb(r, g, b)
    } else if y < HEIGHT * 8 / 12 {
        match side {
            -1 => rgb(0.0, 1.0, 1.0),
            1 => rgb(0.0, 0.0, 1.0),
            _ => grey(75.0),
        }
    } else if y < HEIGHT * 9 / 12 {
        match side {
            -1 => rgb(1.0, 1.0, 0.0),
            1 => rgb(1.0, 0.0, 0.0),
            _ => {
                // Luma ramp from 0 % to 100 % across the seven bars.
                let first = d as f64;
                let last = (WIDTH - d - 1) as f64;
                grey(100.0 * (x as f64 - first) / (last - first))
            }
        }
    } else {
        if side != 0 {
            return grey(15.0);
        }
        const STEPS: [(f64, f64); 9] = [
            (1.5, 0.0),
            (3.5, 100.0),
            (3.5 + 5.0 / 6.0, 0.0),
            (4.0 + 2.0 / 3.0, -2.0),
            (5.0, 0.0),
            (5.0 + 1.0 / 3.0, 2.0),
            (5.0 + 2.0 / 3.0, 0.0),
            (6.0, 4.0),
            (7.0, 0.0),
        ];
        let level = STEPS.iter().find(|(end, _)| u < *end).map(|s| s.1).unwrap_or(0.0);
        grey(level)
    }
}

/// PQ signal (0..1) for a display luminance in cd/m² (BT.2100 inverse EOTF).
pub fn pq_signal(nits: f64) -> f64 {
    let (m1, m2) = (0.1593017578125, 78.84375);
    let (c1, c2, c3) = (0.8359375, 18.8515625, 18.6875);
    let y = (nits / 10_000.0).clamp(0.0, 1.0).powf(m1);
    ((c1 + c2 * y) / (1.0 + c3 * y)).powf(m2)
}

/// HLG signal (0..1) for a display luminance in cd/m² on a 1000 cd/m² display
/// (BT.2100: system gamma 1.2, black at 0), for neutral greys.
pub fn hlg_signal(nits: f64) -> f64 {
    let (a, b, c) = (0.17883277, 0.28466892, 0.55991073);
    let e = (nits / 1000.0).clamp(0.0, 1.0).powf(1.0 / 1.2);
    if e <= 1.0 / 12.0 {
        (3.0 * e).sqrt()
    } else {
        a * (12.0 * e - b).ln() + c
    }
}

/// HDR line-up bars. Top: side panels at 18 % grey, seven bars at `bar`
/// (HLG 75 % / PQ 58 %, HDR reference white) in BT.2020. Middle: steps at
/// reference levels. Bottom: a ramp from 0 to 100 %.
fn hdr_bars(x: usize, y: usize, pq: bool) -> Ycc {
    let rgb2020 = |r: f64, g: f64, b: f64| rgb_to_ycbcr_codes(r, g, b, Matrix::Rec2020);
    let level = |v: f64| rgb2020(v, v, v);
    let d = WIDTH / 8;
    let side = x < d || x >= WIDTH - d;
    // 18 % grey: 38 % in both (BT.2408).
    let grey18 = if pq { pq_signal(26.0) } else { 0.38 };
    if y < HEIGHT * 7 / 12 {
        if side {
            return level(grey18);
        }
        let l = if pq { pq_signal(203.0) } else { 0.75 };
        let u = ((x - d) * 7 / (WIDTH - 2 * d)).min(6);
        let bars = [(l, l, l), (l, l, 0.0), (0.0, l, l), (0.0, l, 0.0), (l, 0.0, l), (l, 0.0, 0.0), (0.0, 0.0, l)];
        let (r, g, b) = bars[u];
        rgb2020(r, g, b)
    } else if y < HEIGHT * 9 / 12 {
        let steps: Vec<f64> = if pq {
            [0.0, 1.0, 26.0, 100.0, 203.0, 1000.0, 4000.0, 10_000.0].iter().map(|&n| pq_signal(n)).collect()
        } else {
            vec![0.0, 0.1, 0.38, 0.5, 0.75, 0.9, 1.0]
        };
        level(steps[segment(x, steps.len())])
    } else if side {
        level(0.0)
    } else {
        level((x - d) as f64 / (WIDTH - 2 * d - 1) as f64)
    }
}

fn pixel(p: Pattern, x: usize, y: usize, t: f64) -> Ycc {
    match p {
        Pattern::SmpteBars => smpte_bars(x, y),
        Pattern::HlgBars => hdr_bars(x, y, false),
        Pattern::PqBars => hdr_bars(x, y, true),
        Pattern::RampLimits => {
            if y < HEIGHT / 2 {
                ((4 + x * (1019 - 4) / (WIDTH - 1)) as u16, 512, 512)
            } else {
                let moving_x = ((t * 0.25).fract() * WIDTH as f64) as usize;
                if y > HEIGHT * 7 / 8 && x.abs_diff(moving_x) < 24 {
                    grey(104.0)
                } else {
                    grey([-4.0, 0.0, 50.0, 100.0, 105.0, 109.0][segment(x, 6)])
                }
            }
        }
        Pattern::Bars => {
            if y < HEIGHT * 2 / 3 {
                // EBU 100/0/75/0: white at 100 %, colours at 75 %.
                let l = 0.75;
                [
                    (1.0, 1.0, 1.0),
                    (l, l, 0.0),
                    (0.0, l, l),
                    (0.0, l, 0.0),
                    (l, 0.0, l),
                    (l, 0.0, 0.0),
                    (0.0, 0.0, l),
                    (0.0, 0.0, 0.0),
                ]
                .map(|(r, g, b)| rgb(r, g, b))[segment(x, 8)]
            } else if y < HEIGHT * 5 / 6 {
                // 100 % saturated primaries and secondaries.
                [(1.0, 1.0, 0.0), (0.0, 1.0, 1.0), (0.0, 1.0, 0.0), (1.0, 0.0, 1.0), (1.0, 0.0, 0.0), (0.0, 0.0, 1.0)]
                    .map(|(r, g, b)| rgb(r, g, b))[segment(x, 6)]
            } else {
                grey([-7.0, -2.0, 0.0, 50.0, 100.0, 103.0, 105.0, 109.0][segment(x, 8)])
            }
        }
        Pattern::Steps => {
            let levels = [-7.0, 0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0, 109.0];
            grey(levels[segment(x, levels.len())])
        }
        Pattern::Pluge => {
            let in_band = y > HEIGHT / 6 && y < HEIGHT * 5 / 6;
            if !in_band {
                return grey(0.0);
            }
            match segment(x, 12) {
                3 => grey(-2.0),
                5 => grey(2.0),
                7 => grey(4.0),
                10 => grey(100.0),
                _ => grey(0.0),
            }
        }
        Pattern::Skin => {
            const PATCHES: [(f64, f64, f64); 6] = [
                (0.87, 0.72, 0.63),
                (0.80, 0.60, 0.50),
                (0.70, 0.50, 0.38),
                (0.60, 0.42, 0.32),
                (0.45, 0.30, 0.22),
                (0.33, 0.22, 0.16),
            ];
            let (cw, ch) = (WIDTH / 5, HEIGHT / 4);
            let (col, row) = (x / cw, y / ch);
            // 3 x 2 grid of patches centred in a 5 x 4 layout, with a grey surround.
            let (lx, ly) = (x % cw, y % ch);
            let inside = (1..=3).contains(&col) && (1..=2).contains(&row) && lx > cw / 8 && ly > ch / 8;
            if inside {
                let i = (row - 1) * 3 + (col - 1);
                let (r, g, b) = PATCHES[i];
                rgb(r, g, b)
            } else {
                grey(40.0)
            }
        }
        Pattern::Chart => {
            // Patch area from 20 % to 80 % of the width and 25 % to 75 % of the height.
            let (x0, x1, y0, y1) = (WIDTH / 5, WIDTH * 4 / 5, HEIGHT / 4, HEIGHT * 3 / 4);
            if x < x0 || x >= x1 || y < y0 || y >= y1 {
                return grey(20.0);
            }
            let (cw, ch) = ((x1 - x0) as f64 / 6.0, (y1 - y0) as f64 / 4.0);
            let (fx, fy) = ((x - x0) as f64 / cw, (y - y0) as f64 / ch);
            let (col, row) = (fx as usize, fy as usize);
            // Dark gaps between the patches.
            if fx.fract() < 0.08 || fx.fract() > 0.92 || fy.fract() < 0.08 || fy.fract() > 0.92 {
                return grey(8.0);
            }
            let [r, g, b] = CHECKER[row.min(3) * 6 + col.min(5)];
            rgb(r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0)
        }
        Pattern::AvSync => {
            let frame = (t * FPS).round() as u64;
            let in_second = frame % FPS as u64;
            if in_second < 2 {
                grey(100.0)
            } else if y > HEIGHT * 9 / 10 && x < (in_second as usize * WIDTH) / FPS as usize {
                grey(50.0)
            } else {
                grey(0.0)
            }
        }
    }
}

/// ColorChecker Classic, published sRGB values (row by row).
const CHECKER: [[u8; 3]; 24] = [
    [115, 82, 68], [194, 150, 130], [98, 122, 157], [87, 108, 67], [133, 128, 177], [103, 189, 170],
    [214, 126, 44], [80, 91, 166], [193, 90, 99], [94, 60, 108], [157, 188, 64], [224, 163, 46],
    [56, 61, 150], [70, 148, 73], [175, 54, 60], [231, 199, 31], [187, 86, 149], [8, 133, 161],
    [243, 243, 242], [200, 200, 200], [160, 160, 160], [122, 122, 121], [85, 85, 85], [52, 52, 52],
];

fn render_rows(p: Pattern, t: f64, buf: &mut [u8], rows: Range<usize>) {
    let rb = v210_row_bytes(WIDTH);
    for line in rows {
        for g in 0..WIDTH.div_ceil(6) {
            let mut ys = [64u16; 6];
            let mut cbs = [512u16; 3];
            let mut crs = [512u16; 3];
            for pair in 0..3 {
                let x = g * 6 + pair * 2;
                if x >= WIDTH {
                    break;
                }
                let a = pixel(p, x, line, t);
                let b = if x + 1 < WIDTH { pixel(p, x + 1, line, t) } else { a };
                ys[pair * 2] = a.0;
                ys[pair * 2 + 1] = b.0;
                cbs[pair] = ((a.1 as u32 + b.1 as u32) / 2) as u16;
                crs[pair] = ((a.2 as u32 + b.2 as u32) / 2) as u16;
            }
            let off = line * rb + g * 16;
            buf[off..off + 16].copy_from_slice(&pack_v210_group_yuv(ys, cbs, crs));
        }
    }
}

fn tone(freq: f64, dbfs: f64, n: u64) -> f64 {
    10f64.powf(dbfs / 20.0) * (2.0 * std::f64::consts::PI * freq * n as f64 / 48_000.0).sin()
}

/// Deterministic white noise in -1..1 for sample `n` of stream `seed`.
fn noise(n: u64, seed: u64) -> f64 {
    let mut x = n.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ seed.wrapping_mul(0xD1B5_4A32_D192_ED03);
    x ^= x >> 31;
    x = x.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 29;
    (x >> 11) as f64 / (1u64 << 52) as f64 - 1.0
}

/// Audio for test frame `frame` (interleaved, `AUDIO_CHANNELS` channels, 32-bit).
///
/// A/V sync: a 1 kHz beep at -18 dBFS on all channels during the two flash frames.
/// Other patterns: EBU line-up on 1-2 (1 kHz at -18 dBFS, left interrupted for
/// 250 ms every 3 s), 500 Hz on 3, 60 Hz on 4 (LFE), uncorrelated noise on 5-6
/// and a 400 Hz tone with the polarity of 8 inverted, to show phase problems.
pub fn render_audio(pattern: Pattern, frame: u64, out: &mut Vec<i32>) {
    out.clear();
    out.reserve(AUDIO_PER_FRAME * AUDIO_CHANNELS);
    let in_second = frame % FPS as u64;
    for i in 0..AUDIO_PER_FRAME as u64 {
        let n = frame * AUDIO_PER_FRAME as u64 + i;
        let mut v = [0.0f64; AUDIO_CHANNELS];
        if pattern == Pattern::AvSync {
            if in_second < 2 {
                v = [tone(1000.0, -18.0, n); AUDIO_CHANNELS];
            }
        } else {
            // EBU line-up: -18 dBFS with the left channel interrupted every 3 s.
            // SMPTE (RP 155): -20 dBFS, continuous.
            let smpte = pattern == Pattern::SmpteBars;
            let ident = !smpte && n % (3 * 48_000) < 12_000;
            let lineup = tone(1000.0, if smpte { -20.0 } else { -18.0 }, n);
            v[0] = if ident { 0.0 } else { lineup };
            v[1] = lineup;
            v[2] = tone(500.0, -24.0, n);
            v[3] = tone(60.0, -24.0, n);
            // Uniform noise has an RMS of 1/sqrt(3); scale to about -30 dBFS RMS.
            v[4] = noise(n, 5) * 0.055;
            v[5] = noise(n, 6) * 0.055;
            v[6] = tone(400.0, -20.0, n);
            v[7] = -v[6];
        }
        out.extend(v.iter().map(|&x| crate::audio::to_i32_full_scale(x)));
    }
}

/// Renders frames, caching the static part of each pattern.
#[derive(Default)]
pub struct Generator {
    cached: Option<Pattern>,
    base: Vec<u8>,
}

impl Generator {
    /// Render `pattern` at time `t` (seconds) into `buf`. Returns row bytes.
    pub fn render(&mut self, pattern: Pattern, t: f64, buf: &mut Vec<u8>) -> usize {
        let rb = v210_row_bytes(WIDTH);
        if self.cached != Some(pattern) {
            self.base = vec![0u8; rb * HEIGHT];
            render_rows(pattern, 0.0, &mut self.base, 0..HEIGHT);
            self.cached = Some(pattern);
        }
        buf.clear();
        buf.extend_from_slice(&self.base);
        let dynamic = pattern.dynamic_rows();
        if !dynamic.is_empty() {
            render_rows(pattern, t, buf, dynamic);
        }
        rb
    }
}

/// A running test-signal generator thread.
pub struct TestSignal {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl TestSignal {
    /// Start generating frames. `pattern` can be changed while running.
    /// `on_frame(data, width, height, row_bytes, audio)` is called per frame,
    /// with `AUDIO_CHANNELS` interleaved channels of audio.
    pub fn start(
        pattern: Arc<AtomicU8>,
        mut on_frame: impl FnMut(&[u8], usize, usize, usize, &[i32]) + Send + 'static,
    ) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let handle = std::thread::Builder::new()
            .name("test-signal".into())
            .spawn(move || {
                let period = Duration::from_secs_f64(1.0 / FPS);
                let mut next = Instant::now();
                let mut buf = Vec::new();
                let mut audio = Vec::new();
                let mut generator = Generator::default();
                // Time follows the frame count, so picture and sound always match.
                let mut frame: u64 = 0;
                while !stop2.load(Ordering::Relaxed) {
                    let p = Pattern::from_u8(pattern.load(Ordering::Relaxed));
                    let rb = generator.render(p, frame as f64 / FPS, &mut buf);
                    render_audio(p, frame, &mut audio);
                    on_frame(&buf, WIDTH, HEIGHT, rb, &audio);
                    frame += 1;
                    next += period;
                    let now = Instant::now();
                    if next > now {
                        std::thread::sleep(next - now);
                    } else {
                        next = now;
                    }
                }
            })
            .expect("failed to spawn test-signal thread");
        Self { stop, handle: Some(handle) }
    }
}

impl Drop for TestSignal {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::{mask, FrameAnalyzer, CH_R};

    fn analyse(p: Pattern, t: f64) -> crate::analysis::FrameStats {
        let mut g = Generator::default();
        let mut buf = Vec::new();
        let rb = g.render(p, t, &mut buf);
        let mut a = FrameAnalyzer::new();
        a.analyze(&buf, WIDTH, HEIGHT, rb, mask::STATS | mask::HISTOGRAM, Matrix::Rec709, &Default::default(), 0.5, None, 1).0
    }

    #[test]
    fn ids_round_trip() {
        for p in Pattern::ALL {
            assert_eq!(Pattern::from_id(p.id()), Some(p));
            assert_eq!(Pattern::from_u8(p as u8), p);
        }
    }

    #[test]
    fn ramp_and_bars_reach_the_limits() {
        for p in [Pattern::RampLimits, Pattern::Bars, Pattern::Steps] {
            let s = analyse(p, 0.0);
            assert_eq!(s.luma.min_code, 4, "{p:?}");
            assert_eq!(s.luma.max_code, 1019, "{p:?}");
            assert!(s.luma.below_black > 0 && s.luma.above_white > 0, "{p:?}");
        }
    }

    #[test]
    fn bars_contain_saturated_red() {
        let s = analyse(Pattern::Bars, 0.0);
        let r = s.ranges[CH_R].unwrap();
        assert!(r.max >= 935, "max R {}", r.max);
    }

    #[test]
    fn smpte_bars_follow_rp219() {
        use crate::analysis::percent_to_code;
        let d = WIDTH / 8;
        // Top row: 40 % grey sides, 75 % yellow as the second bar.
        assert_eq!(smpte_bars(10, 10), grey(40.0));
        assert_eq!(smpte_bars(d + 206 + 100, 10), rgb(0.75, 0.75, 0.0));
        // RP 219 lists 75 % yellow as Y 674, Cb 176, Cr 543 (10-bit).
        let (y, cb, cr) = rgb(0.75, 0.75, 0.0);
        assert!(y.abs_diff(674) <= 1 && cb.abs_diff(176) <= 1 && cr.abs_diff(543) <= 1, "{y} {cb} {cr}");
        // Row 2: 100 % cyan on the left, 75 % white in the middle, 100 % blue on the right.
        let r2 = HEIGHT * 7 / 12 + 5;
        assert_eq!(smpte_bars(10, r2), rgb(0.0, 1.0, 1.0));
        assert_eq!(smpte_bars(WIDTH / 2, r2), grey(75.0));
        assert_eq!(smpte_bars(WIDTH - 10, r2), rgb(0.0, 0.0, 1.0));
        // Row 3: the ramp runs from black to white.
        let r3 = HEIGHT * 8 / 12 + 5;
        assert_eq!(smpte_bars(d, r3).0 as usize, percent_to_code(0.0) as usize);
        assert_eq!(smpte_bars(WIDTH - d - 1, r3).0 as usize, percent_to_code(100.0) as usize);
        // Row 4: 15 % sides, white at 2.5 c, and the -2 / +2 / +4 % PLUGE bars.
        let r4 = HEIGHT - 10;
        let c = (WIDTH - 2 * d) as f64 / 7.0;
        let at = |u: f64| smpte_bars(d + (u * c) as usize, r4).0 as usize;
        assert_eq!(smpte_bars(10, r4), grey(15.0));
        assert_eq!(at(2.5), percent_to_code(100.0) as usize);
        assert_eq!(at(4.5), percent_to_code(-2.0) as usize);
        assert_eq!(at(5.17), percent_to_code(2.0) as usize);
        assert_eq!(at(5.5), percent_to_code(0.0) as usize);
        assert_eq!(at(5.8), percent_to_code(4.0) as usize);
        assert_eq!(at(6.5), percent_to_code(0.0) as usize);
        // SMPTE line-up tone at -20 dBFS.
        let mut a = Vec::new();
        render_audio(Pattern::SmpteBars, 3, &mut a);
        let peak = a.chunks_exact(AUDIO_CHANNELS).map(|f| f[0].unsigned_abs()).max().unwrap() as f64 / 2_147_483_648.0;
        assert!((20.0 * peak.log10() + 20.0).abs() < 0.05);
    }

    #[test]
    fn hdr_reference_levels() {
        // BT.2408: HDR reference white (203 cd/m²) is 75 % HLG and 58 % PQ;
        // the 18 % grey card (26 cd/m²) is 38 % in both.
        assert!((hlg_signal(203.0) - 0.75).abs() < 0.005, "{}", hlg_signal(203.0));
        assert!((pq_signal(203.0) - 0.58).abs() < 0.005, "{}", pq_signal(203.0));
        assert!((hlg_signal(26.0) - 0.38).abs() < 0.01, "{}", hlg_signal(26.0));
        assert!((pq_signal(26.0) - 0.38).abs() < 0.01, "{}", pq_signal(26.0));
        assert!((pq_signal(10_000.0) - 1.0).abs() < 1e-9 && pq_signal(0.0) < 1e-6);
        assert!((hlg_signal(1000.0) - 1.0).abs() < 1e-6);
        // The top bars sit at those levels: white bar of the HLG pattern at 75 %.
        let white = hdr_bars(WIDTH / 8 + 10, 10, false).0;
        assert!(white.abs_diff(64 + (876.0 * 0.75f64).round() as u16) <= 1, "{white}");
        let s = analyse(Pattern::PqBars, 0.0);
        assert_eq!(s.luma.max_code, 940);
        assert_eq!(s.luma.min_code, 64);
    }

    #[test]
    fn pluge_has_minus_two_percent() {
        let s = analyse(Pattern::Pluge, 0.0);
        assert_eq!(s.luma.min_code, crate::analysis::percent_to_code(-2.0));
        assert!(s.luma.below_black > 0);
    }

    #[test]
    fn avsync_flashes() {
        let flash = analyse(Pattern::AvSync, 0.0);
        let dark = analyse(Pattern::AvSync, 0.5);
        assert_eq!(flash.luma.min_code, 940);
        assert_eq!(dark.luma.min_code, 64);
    }

    #[test]
    fn avsync_beep_matches_flash() {
        let mut a = Vec::new();
        render_audio(Pattern::AvSync, 25, &mut a);
        assert_eq!(a.len(), AUDIO_PER_FRAME * AUDIO_CHANNELS);
        assert!(a.iter().any(|&s| s.unsigned_abs() > 200_000_000));
        render_audio(Pattern::AvSync, 30, &mut a);
        assert!(a.iter().all(|&s| s == 0));
        render_audio(Pattern::Bars, 30, &mut a);
        // Channel 8 is channel 7 inverted.
        assert!(a.chunks_exact(8).all(|f| f[7] == -f[6] || f[6] == i32::MIN));
    }

    #[test]
    fn dynamic_rows_update_from_cache() {
        let mut g = Generator::default();
        let (mut a, mut b) = (Vec::new(), Vec::new());
        g.render(Pattern::RampLimits, 0.0, &mut a);
        g.render(Pattern::RampLimits, 2.0, &mut b);
        assert_ne!(a, b);
        let rb = v210_row_bytes(WIDTH);
        assert_eq!(a[..rb * HEIGHT / 2], b[..rb * HEIGHT / 2]);
    }
}
