//! Moves frames from a capture thread to an analysis thread.
//!
//! The capture side (DeckLink callback or test signal) must never block, so
//! frames are handed over through a single slot: if the analyser is still busy
//! with the previous frame, the new one is dropped. The scope then simply
//! updates at whatever rate the analyser can keep up with.

use crate::analysis::{code_to_percent, LumaStats, Waveform};
use std::sync::atomic::{AtomicBool, Ordering};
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
    pub no_signal: bool,
    pub frames_received: u64,
    pub frames_analyzed: u64,
    pub stats: Option<LumaStats>,
    pub error: Option<String>,
}

impl Status {
    pub fn min_pct(&self) -> Option<f32> {
        self.stats.map(|s| code_to_percent(s.min_code as f32))
    }
    pub fn max_pct(&self) -> Option<f32> {
        self.stats.map(|s| code_to_percent(s.max_code as f32))
    }
}

/// State shared with the UI commands.
#[derive(Default)]
pub struct Shared {
    pub status: Mutex<Status>,
    /// Latest rendered waveform (see `Waveform::render` for the format).
    pub waveform: Mutex<Vec<u8>>,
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
        }
        let needed = row_bytes * height;
        if data.len() < needed {
            return;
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
    let mut wf = Waveform::new();
    let mut seq: u32 = 0;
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
        let stats = wf.accumulate_v210(&frame.data, frame.width, frame.height, frame.row_bytes);
        seq = seq.wrapping_add(1);
        let img = wf.render(frame.height, seq);
        *shared.waveform.lock().unwrap() = img;
        let mut st = shared.status.lock().unwrap();
        st.frames_analyzed += 1;
        st.stats = Some(stats);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testsignal;

    #[test]
    fn end_to_end_with_test_signal() {
        let shared = Arc::new(Shared::default());
        let (analyzer, sink) = Analyzer::start(shared.clone());
        let mut buf = Vec::new();
        let rb = testsignal::render_frame(0.0, &mut buf);
        for _ in 0..50 {
            sink.push_v210(&buf, testsignal::WIDTH, testsignal::HEIGHT, rb);
            std::thread::sleep(std::time::Duration::from_millis(5));
            if shared.status.lock().unwrap().frames_analyzed > 0 {
                break;
            }
        }
        drop(analyzer);
        let st = shared.status.lock().unwrap().clone();
        assert!(st.frames_analyzed > 0);
        assert!(st.max_pct().unwrap() > 108.0);
        assert!(st.min_pct().unwrap() < -6.0);
        assert!(!shared.waveform.lock().unwrap().is_empty());
    }
}
