//! Built-in v210 test signal, so the app can be tried without a capture card.
//!
//! Top half: a luma ramp from code 4 (-6.8 %) to code 1019 (109 %).
//! Bottom half: fixed bars at -4 %, 0 %, 50 %, 100 %, 105 % and 109 %,
//! plus a moving super-white bar so you can see the scope is live.

use crate::analysis::{pack_v210_group, percent_to_code, v210_row_bytes};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const WIDTH: usize = 1920;
pub const HEIGHT: usize = 1080;
pub const FPS: f64 = 25.0;

/// Render one test frame at time `t` (seconds) into `buf`. Returns row bytes.
pub fn render_frame(t: f64, buf: &mut Vec<u8>) -> usize {
    let rb = v210_row_bytes(WIDTH);
    buf.clear();
    buf.resize(rb * HEIGHT, 0);

    let bars = [-4.0f32, 0.0, 50.0, 100.0, 105.0, 109.0].map(percent_to_code);
    let moving_x = ((t * 0.25).fract() * WIDTH as f64) as usize;

    let luma = |x: usize, line: usize| -> u16 {
        if line < HEIGHT / 2 {
            (4 + x * (1019 - 4) / (WIDTH - 1)) as u16
        } else if line > HEIGHT * 7 / 8 && x.abs_diff(moving_x) < 24 {
            percent_to_code(104.0)
        } else {
            bars[(x * bars.len() / WIDTH).min(bars.len() - 1)]
        }
    };

    for line in 0..HEIGHT {
        for g in 0..WIDTH.div_ceil(6) {
            let mut ys = [64u16; 6];
            for (i, y) in ys.iter_mut().enumerate() {
                let x = g * 6 + i;
                if x < WIDTH {
                    *y = luma(x, line);
                }
            }
            let off = line * rb + g * 16;
            buf[off..off + 16].copy_from_slice(&pack_v210_group(ys));
        }
    }
    rb
}

/// A running test-signal generator thread.
pub struct TestSignal {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl TestSignal {
    /// Start generating frames; `on_frame(data, width, height, row_bytes)` is called per frame.
    pub fn start(mut on_frame: impl FnMut(&[u8], usize, usize, usize) + Send + 'static) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let handle = std::thread::Builder::new()
            .name("test-signal".into())
            .spawn(move || {
                let start = Instant::now();
                let period = Duration::from_secs_f64(1.0 / FPS);
                let mut next = Instant::now();
                let mut buf = Vec::new();
                while !stop2.load(Ordering::Relaxed) {
                    let rb = render_frame(start.elapsed().as_secs_f64(), &mut buf);
                    on_frame(&buf, WIDTH, HEIGHT, rb);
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
    use crate::analysis::Waveform;

    #[test]
    fn test_frame_contains_out_of_range_values() {
        let mut buf = Vec::new();
        let rb = render_frame(0.0, &mut buf);
        let mut wf = Waveform::new();
        let s = wf.accumulate_v210(&buf, WIDTH, HEIGHT, rb);
        assert_eq!(s.min_code, 4);
        assert_eq!(s.max_code, 1019);
        assert!(s.below_black > 0);
        assert!(s.above_white > 0);
    }
}
