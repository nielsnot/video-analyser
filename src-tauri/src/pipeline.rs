//! Moves frames from a capture thread to an analysis thread.
//!
//! The capture side (DeckLink callback or test signal) must never block, so
//! frames are handed over through a single slot: if the analyser is still busy
//! with the previous frame, the new one is dropped. The scopes then simply
//! update at whatever rate the analyser can keep up with.

use crate::analysis::{code_to_percent, mask, resolve_matrix, FrameAnalyzer, FrameStats, LutUse, Matrix, Products};
use crate::lut::{Cube, YccLut};
use crate::recorder::Recorder;
use crate::selection::Selection;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering};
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

/// State shared between capture, analysis and the UI commands.
pub struct Shared {
    pub status: Mutex<Status>,
    /// Latest analysis products (see `Products::encode`).
    pub products: Mutex<Arc<Products>>,
    /// Products the UI currently needs (`analysis::mask` bits).
    pub want: AtomicU32,
    /// Colour matrix setting: 0 = auto, 1 = 601, 2 = 709, 3 = 2020.
    pub matrix: AtomicU8,
    /// Selected test pattern (`testsignal::Pattern as u8`).
    pub test_pattern: Arc<AtomicU8>,
    /// Regions and qualifier limiting the analysis.
    pub selection: Mutex<Selection>,
    /// Line plot position, 0 (top) .. 1 (bottom), stored as f32 bits.
    pub probe_line: AtomicU32,
    /// Loaded 3D LUT, if any.
    pub lut: Mutex<Option<LutSetting>>,
    /// Running recording, if any. Receives every captured frame.
    pub recorder: Mutex<Option<Recorder>>,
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

impl Default for Shared {
    fn default() -> Self {
        Self {
            status: Mutex::default(),
            products: Mutex::new(Arc::new(Products::default())),
            want: AtomicU32::new(mask::DEFAULT),
            matrix: AtomicU8::new(0),
            test_pattern: Arc::new(AtomicU8::new(0)),
            selection: Mutex::default(),
            probe_line: AtomicU32::new(0.5f32.to_bits()),
            lut: Mutex::new(None),
            recorder: Mutex::new(None),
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
        let mut slot = self.slot.frame.lock().unwrap();
        if slot.is_none() {
            *slot = Some(Frame { data: data[..needed].to_vec(), width, height, row_bytes });
            self.slot.cv.notify_one();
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

/// The analysis worker thread. Stops when dropped.
pub struct Analyzer {
    slot: Arc<Slot>,
    handle: Option<JoinHandle<()>>,
}

impl Analyzer {
    pub fn start(shared: Arc<Shared>) -> (Self, FrameSink) {
        let slot = Arc::new(Slot { frame: Mutex::new(None), cv: Condvar::new(), stop: AtomicBool::new(false) });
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
        let want = shared.want.load(Ordering::Relaxed) | mask::STATS;
        let matrix = resolve_matrix(shared.matrix.load(Ordering::Relaxed), frame.height);
        let selection = shared.selection.lock().unwrap().clone();
        let probe = f32::from_bits(shared.probe_line.load(Ordering::Relaxed));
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
        let (stats, products) =
            analyzer.analyze(&frame.data, frame.width, frame.height, frame.row_bytes, want, matrix, &selection, probe, lut, seq);
        *shared.products.lock().unwrap() = Arc::new(products);
        let mut st = shared.status.lock().unwrap();
        st.frames_analyzed += 1;
        st.stats = Some(stats);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testsignal::{Generator, Pattern, HEIGHT, WIDTH};

    #[test]
    fn end_to_end_with_test_signal() {
        let shared = Arc::new(Shared::default());
        shared.want.store(u32::MAX, Ordering::Relaxed);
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
