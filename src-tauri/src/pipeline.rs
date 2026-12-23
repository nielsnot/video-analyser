//! Moves frames from a capture thread to an analysis thread.
//!
//! The capture side (DeckLink callback or test signal) must never block, so
//! frames are handed over through a single slot: if the analyser is still busy
//! with the previous frame, the new one is dropped. The scopes then simply
//! update at whatever rate the analyser can keep up with.

use crate::audio::{AudioMeter, AudioOptions};
use crate::analysis::{
    code_to_percent, mask, zoom_crop, FrameAnalyzer, FrameStats, LutUse, Matrix, MatrixSetting, Products, Transfer,
    DEFAULT_QC_LIMITS,
};
use crate::lut::{Cube, YccLut};
use crate::recorder::Recorder;
use crate::faces::{Face, FaceDetector, ModelSize};
use crate::selection::{person_regions, Part, Selection, Shape};
use crate::wants::Wants;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

#[derive(Clone, Debug, Default)]
pub struct Status {
    pub running: bool,
    pub source: String,
    /// Detected video mode, e.g. "1080i50", when the device reports one.
    pub mode: Option<String>,
    pub fps: Option<f64>,
    pub source_bit_depth: Option<u32>,
    pub source_is_rgb: bool,
    pub width: usize,
    pub height: usize,
    /// Bytes per line of the incoming v210 frames.
    pub row_bytes: usize,
    pub no_signal: bool,
    pub frames_received: u64,
    pub frames_analyzed: u64,
    /// Time the analysis of a frame takes, in milliseconds (smoothed over about
    /// a second), and the longest in the last second or so.
    pub analysis_ms: f32,
    pub analysis_peak_ms: f32,
    /// Embedded audio channels, 0 when the source has no audio.
    pub audio_channels: usize,
    pub stats: Option<FrameStats>,
    pub error: Option<String>,
}

impl Status {
    pub fn min_pct(&self) -> Option<f32> {
        self.stats.map(|s| code_to_percent(s.luma.min_code as f32))
    }
    pub fn max_pct(&self) -> Option<f32> {
        self.stats.map(|s| code_to_percent(s.luma.max_code as f32))
    }
}

/// What the UI chose for the analysis. The commands in main.rs only set
/// fields; the analysis copies the whole set once per frame, so a frame
/// always sees one consistent set.
#[derive(Clone, Copy, Debug)]
pub struct AnalysisSettings {
    pub matrix: MatrixSetting,
    /// The source's transfer curve (Settings > HDR source).
    pub transfer: Transfer,
    /// Line plot position, 0 (top) .. 1 (bottom).
    pub probe: f32,
    /// Measure through the EBU R 103 low-pass filter.
    pub lowpass: bool,
    /// QC luma limits as 10-bit codes.
    pub qc_limits: (u16, u16),
    pub faces: FaceOptions,
}

impl Default for AnalysisSettings {
    fn default() -> Self {
        Self {
            matrix: MatrixSetting::Auto,
            transfer: Transfer::Sdr,
            probe: 0.5,
            lowpass: false,
            qc_limits: DEFAULT_QC_LIMITS,
            faces: FaceOptions::default(),
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct FaceOptions {
    /// Look for faces (a scope or the picture shows them).
    pub detect: bool,
    /// Measure only (a part of) the people: they replace the drawn regions.
    pub only: bool,
    /// Use the larger, slower model that also finds small faces.
    pub small: bool,
    /// What "only" measures: skin, hair, clothing or background.
    pub part: Part,
}

/// State shared between capture, analysis and the UI commands.
pub struct Shared {
    pub status: Mutex<Status>,
    /// Latest analysis products (see `Products::encode`).
    pub products: Mutex<Arc<Products>>,
    /// What each window asks for (products and zoom cut-outs).
    pub wants: Mutex<Wants>,
    pub settings: Mutex<AnalysisSettings>,
    /// Selected test pattern (`testsignal::Pattern as u8`), read by the generator thread.
    pub test_pattern: Arc<AtomicU8>,
    /// Regions and qualifier limiting the analysis.
    pub selection: Mutex<Selection>,
    /// Loaded 3D LUT, if any.
    pub lut: Mutex<Option<LutSetting>>,
    /// Running recording, if any. Receives every captured frame.
    pub recorder: Mutex<Option<Recorder>>,
    /// Audio measurements; every audio packet goes through here.
    pub audio: Mutex<Option<AudioMeter>>,
    /// Audio settings, kept when the meter is recreated.
    pub audio_options: Mutex<AudioOptions>,
    /// Faces found in the latest preview (see `start_face_detection`).
    pub faces: Mutex<FaceState>,
}

/// Widest zoom cut-out sent to the UI (pixels).
pub const ZOOM_MAX_W: usize = 1280;

#[derive(Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceState {
    pub faces: Vec<Face>,
    /// Analysis sequence number of the preview the faces were found in.
    pub seq: u32,
    /// Time one detection takes, in milliseconds (smoothed).
    pub ms: f32,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct LutSetting {
    pub name: String,
    pub cube: Arc<Cube>,
    pub view: bool,
    pub measure: bool,
    /// Changes whenever a new LUT is loaded, so the analyser rebuilds its table.
    pub generation: u64,
}

impl Shared {
    /// Forget everything about the previous source before a new one starts:
    /// status, analysis results and audio measurements. Settings chosen in
    /// the UI (matrix, regions, LUT, audio options) are kept.
    pub fn reset_for_new_source(&self) {
        *self.status.lock().unwrap() = Status::default();
        *self.products.lock().unwrap() = Default::default();
        *self.audio.lock().unwrap() = None;
        *self.faces.lock().unwrap() = FaceState::default();
    }

    /// A copy of the current settings.
    pub fn settings(&self) -> AnalysisSettings {
        *self.settings.lock().unwrap()
    }

    /// Change the settings (from a UI command).
    pub fn update_settings(&self, f: impl FnOnce(&mut AnalysisSettings)) {
        f(&mut self.settings.lock().unwrap());
    }

    /// Whether faces are being looked for at all.
    pub fn faces_wanted(&self) -> bool {
        let f = self.settings().faces;
        f.detect || f.only
    }
}

/// The faces as measuring regions (ellipses inside their boxes). With no
/// face in the picture nothing is measured: one region outside the picture.
pub fn face_regions(faces: &[Face]) -> Vec<Shape> {
    part_regions(faces, Part::Skin).0
}

/// Regions for a part of the people around the detected faces.
pub fn part_regions(faces: &[Face], part: Part) -> (Vec<Shape>, Vec<Vec<(f32, f32)>>) {
    let boxes: Vec<_> = faces.iter().map(|f| (f.x, f.y, f.w, f.h)).collect();
    person_regions(&boxes, part)
}

/// Looks for faces in the latest preview on its own thread, a few times a
/// second, while they are wanted. The detector (YuNet) is loaded the first
/// time it is needed. Detection never holds up the analysis: it works on the
/// preview of a frame that has already been analysed.
pub fn start_face_detection(shared: Arc<Shared>) {
    let spawned = std::thread::Builder::new().name("faces".into()).spawn(move || {
        let mut detector: Option<FaceDetector> = None;
        let mut last_seq = 0u32;
        loop {
            if !shared.faces_wanted() {
                std::thread::sleep(std::time::Duration::from_millis(100));
                continue;
            }
            let products = shared.products.lock().unwrap().clone();
            let picture = products.preview.as_ref().and_then(|p| p.rgb.as_ref().map(|rgb| (rgb, p.width, p.height)));
            let Some((rgb, w, h)) = picture.filter(|_| products.seq != last_seq) else {
                std::thread::sleep(std::time::Duration::from_millis(20));
                continue;
            };
            let model = if shared.settings().faces.small { ModelSize::SmallFaces } else { ModelSize::Fast };
            if detector.as_ref().is_some_and(|d| d.model != model) {
                detector = None;
            }
            if detector.is_none() {
                match FaceDetector::new(model) {
                    Ok(d) => detector = Some(d),
                    Err(e) => {
                        shared.faces.lock().unwrap().error = Some(e);
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        continue;
                    }
                }
            }
            let started = std::time::Instant::now();
            let result = detector.as_mut().map(|d| d.detect(rgb, w, h)).unwrap_or_else(|| Ok(Vec::new()));
            let took = started.elapsed();
            {
                let mut st = shared.faces.lock().unwrap();
                match result {
                    Ok(faces) => {
                        st.faces = faces;
                        st.error = None;
                    }
                    Err(e) => st.error = Some(e),
                }
                st.seq = products.seq;
                let ms = took.as_secs_f32() * 1000.0;
                st.ms = if st.ms == 0.0 { ms } else { st.ms * 0.8 + ms * 0.2 };
            }
            last_seq = products.seq;
            // At most about 8 times a second, and never more than half the
            // time of one core.
            let rest = std::time::Duration::from_millis(125).saturating_sub(took).max(took);
            std::thread::sleep(rest);
        }
    });
    if let Err(e) = spawned {
        eprintln!("Video Analyser: face detection could not start: {e}");
    }
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            status: Mutex::default(),
            products: Mutex::new(Arc::new(Products::default())),
            wants: Mutex::default(),
            settings: Mutex::default(),
            test_pattern: Arc::new(AtomicU8::new(0)),
            selection: Mutex::default(),
            lut: Mutex::new(None),
            recorder: Mutex::new(None),
            audio: Mutex::new(None),
            audio_options: Mutex::default(),
            faces: Mutex::default(),
        }
    }
}

struct Frame {
    data: Vec<u8>,
    width: usize,
    height: usize,
    row_bytes: usize,
}

struct Slot {
    frame: Mutex<Option<Frame>>,
    /// The buffer of the previous frame, handed back by the analyser so the
    /// next frame can reuse it instead of allocating several megabytes.
    spare: Mutex<Option<Vec<u8>>>,
    cv: Condvar,
    stop: AtomicBool,
}

/// Handle the capture side uses to deliver frames.
#[derive(Clone)]
pub struct FrameSink {
    slot: Arc<Slot>,
    shared: Arc<Shared>,
}

impl FrameSink {
    /// Offer a v210 frame. Copies it only if the analyser is ready for one.
    pub fn push_v210(&self, data: &[u8], width: usize, height: usize, row_bytes: usize) {
        {
            let mut st = self.shared.status.lock().unwrap();
            st.frames_received += 1;
            st.no_signal = false;
            st.width = width;
            st.height = height;
            st.row_bytes = row_bytes;
        }
        let needed = row_bytes * height;
        if data.len() < needed {
            return;
        }
        if let Some(rec) = self.shared.recorder.lock().unwrap().as_ref() {
            rec.push(data, width, height, row_bytes);
        }
        if let Some(meter) = self.shared.audio.lock().unwrap().as_mut() {
            meter.video_frame(mean_luma_pct(data, width, height, row_bytes));
        }
        let mut slot = self.slot.frame.lock().unwrap();
        if slot.is_none() {
            let mut buf = self.slot.spare.lock().unwrap().take().unwrap_or_default();
            buf.clear();
            buf.extend_from_slice(&data[..needed]);
            *slot = Some(Frame { data: buf, width, height, row_bytes });
            self.slot.cv.notify_one();
        }
    }

    /// Offer the audio that came with a frame: interleaved 32-bit samples at
    /// 48 kHz. Call this after `push_v210` for the same frame.
    pub fn push_audio(&self, samples: &[i32], channels: usize) {
        if channels == 0 || samples.is_empty() {
            return;
        }
        {
            let mut guard = self.shared.audio.lock().unwrap();
            if guard.as_ref().map(|m| m.channels()) != Some(channels) {
                let mut meter = AudioMeter::new(channels);
                meter.set_options(*self.shared.audio_options.lock().unwrap());
                *guard = Some(meter);
                self.shared.status.lock().unwrap().audio_channels = channels;
            }
            guard.as_mut().unwrap().process_i32(samples);
        }
        if let Some(rec) = self.shared.recorder.lock().unwrap().as_ref() {
            rec.push_audio(samples, channels);
        }
    }

    pub fn no_signal(&self) {
        let mut st = self.shared.status.lock().unwrap();
        st.frames_received += 1;
        st.no_signal = true;
    }

    pub fn set_format(&self, mode: String, fps: f64, bit_depth: Option<u32>, is_rgb: bool) {
        let mut st = self.shared.status.lock().unwrap();
        st.mode = Some(mode);
        st.fps = Some(fps);
        st.source_bit_depth = bit_depth;
        st.source_is_rgb = is_rgb;
    }
}

/// Average luma (percent) of a sparse grid of pixels, for the A/V sync flash detector.
pub fn mean_luma_pct(data: &[u8], width: usize, height: usize, row_bytes: usize) -> f32 {
    let mut sum = 0u64;
    let mut n = 0u64;
    for line in (0..height).step_by(16) {
        let row = &data[line * row_bytes..];
        for g in (0..width / 6).step_by(8) {
            let o = g * 16;
            let w0 = u32::from_le_bytes([row[o], row[o + 1], row[o + 2], row[o + 3]]);
            sum += ((w0 >> 10) & 0x3ff) as u64;
            n += 1;
        }
    }
    if n == 0 {
        return 0.0;
    }
    code_to_percent(sum as f32 / n as f32)
}

/// The analysis worker thread. Stops when dropped.
pub struct Analyzer {
    slot: Arc<Slot>,
    handle: Option<JoinHandle<()>>,
}

impl Analyzer {
    pub fn start(shared: Arc<Shared>) -> (Self, FrameSink) {
        let slot = Arc::new(Slot { frame: Mutex::new(None), spare: Mutex::new(None), cv: Condvar::new(), stop: AtomicBool::new(false) });
        let sink = FrameSink { slot: slot.clone(), shared: shared.clone() };
        let worker_slot = slot.clone();
        let handle = std::thread::Builder::new()
            .name("analyzer".into())
            .spawn(move || run(worker_slot, shared))
            .expect("failed to spawn analyzer thread");
        (Self { slot, handle: Some(handle) }, sink)
    }
}

impl Drop for Analyzer {
    fn drop(&mut self) {
        self.slot.stop.store(true, Ordering::SeqCst);
        // Take the lock so the worker can't miss the wake-up.
        drop(self.slot.frame.lock().unwrap());
        self.slot.cv.notify_all();
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn run(slot: Arc<Slot>, shared: Arc<Shared>) {
    let mut analyzer = FrameAnalyzer::new();
    let mut seq: u32 = 0;
    // YCbCr table for the loaded LUT, rebuilt when the LUT or matrix changes.
    let mut lut_cache: Option<(u64, Matrix, YccLut)> = None;
    loop {
        let frame = {
            let mut guard = slot.frame.lock().unwrap();
            loop {
                if slot.stop.load(Ordering::SeqCst) {
                    return;
                }
                if let Some(f) = guard.take() {
                    break f;
                }
                guard = slot.cv.wait(guard).unwrap();
            }
        };
        seq = seq.wrapping_add(1).max(1);
        let settings = shared.settings();
        let now = std::time::Instant::now();
        let (asked, zooms) = {
            let mut w = shared.wants.lock().unwrap();
            (w.union(now), w.zooms(mask::ZOOM, now))
        };
        // Face detection works on the preview picture, so it is made then too.
        let faces_wanted = settings.faces.detect || settings.faces.only;
        let want = asked | mask::STATS | if faces_wanted { mask::PREVIEW } else { 0 };
        let matrix = settings.matrix.resolve(frame.height, settings.transfer);
        let mut selection = shared.selection.lock().unwrap().clone();
        if settings.faces.only {
            let (shapes, polygons) = part_regions(&shared.faces.lock().unwrap().faces, settings.faces.part);
            selection.shapes = shapes;
            selection.polygons = polygons;
        }
        let lut_setting = shared.lut.lock().unwrap().clone();
        let lut = match lut_setting {
            Some(ls) if ls.view || ls.measure => {
                let fresh = !matches!(&lut_cache, Some((g, m, _)) if *g == ls.generation && *m == matrix);
                if fresh {
                    lut_cache = Some((ls.generation, matrix, YccLut::new(&ls.cube, matrix)));
                }
                lut_cache.as_ref().map(|(_, _, l)| LutUse { lut: l, view: ls.view, measure: ls.measure })
            }
            _ => None,
        };
        let started = std::time::Instant::now();
        analyzer.lowpass = settings.lowpass;
        analyzer.qc_limits = settings.qc_limits;
        analyzer.transfer = settings.transfer;
        let (stats, mut products) =
            analyzer.analyze(&frame.data, frame.width, frame.height, frame.row_bytes, want, matrix, &selection, settings.probe, lut, seq);
        // A sharp cut-out for each window with a zoomed picture panel.
        let view_lut = lut.filter(|l| l.view).map(|l| l.lut);
        products.zooms = zooms
            .into_iter()
            .filter_map(|(window, rect)| {
                zoom_crop(&frame.data, frame.width, frame.height, frame.row_bytes, matrix, rect, ZOOM_MAX_W, view_lut).map(|z| (window, z))
            })
            .collect();
        let took = started.elapsed().as_secs_f32() * 1000.0;
        *shared.products.lock().unwrap() = Arc::new(products);
        *slot.spare.lock().unwrap() = Some(frame.data);
        let mut st = shared.status.lock().unwrap();
        st.frames_analyzed += 1;
        st.stats = Some(stats);
        // Smoothed over ~25 frames; the peak decays so one slow frame fades out.
        st.analysis_ms = if st.frames_analyzed == 1 { took } else { st.analysis_ms * 0.96 + took * 0.04 };
        st.analysis_peak_ms = took.max(st.analysis_peak_ms * 0.96);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testsignal::{Generator, Pattern, HEIGHT, WIDTH};

    #[test]
    fn faces_become_measuring_ellipses_and_no_face_measures_nothing() {
        let face = Face { x: 0.25, y: 0.1, w: 0.2, h: 0.3, landmarks: [[0.0; 2]; 5], score: 0.9 };
        let regions = face_regions(&[face]);
        assert_eq!(regions.len(), 1);
        let r = regions[0];
        assert!(r.ellipse);
        for (got, want) in [(r.x0, 0.25), (r.y0, 0.1), (r.x1, 0.45), (r.y1, 0.4)] {
            assert!((got - want).abs() < 1e-6, "{r:?}");
        }
        let none = face_regions(&[]);
        assert_eq!(none.len(), 1);
        assert!(none[0].x1 < 0.0 && none[0].y1 < 0.0, "outside the picture");
    }

    #[test]
    fn end_to_end_with_test_signal() {
        let shared = Arc::new(Shared::default());
        shared.wants.lock().unwrap().update("test", u32::MAX, std::time::Instant::now());
        let (analyzer, sink) = Analyzer::start(shared.clone());
        let mut buf = Vec::new();
        let rb = Generator::default().render(Pattern::Bars, 0.0, &mut buf);
        for _ in 0..100 {
            sink.push_v210(&buf, WIDTH, HEIGHT, rb);
            std::thread::sleep(std::time::Duration::from_millis(10));
            if shared.status.lock().unwrap().frames_analyzed > 0 {
                break;
            }
        }
        drop(analyzer);
        let st = shared.status.lock().unwrap().clone();
        assert!(st.frames_analyzed > 0);
        assert!(st.max_pct().unwrap() > 108.0);
        assert!(st.min_pct().unwrap() < -6.0);
        let p = shared.products.lock().unwrap().clone();
        assert!(p.seq > 0);
        assert!(p.preview.is_some() && p.vectorscope.is_some() && p.histogram.is_some());
        assert!(p.waveforms.iter().all(|w| w.is_some()));
    }
}
