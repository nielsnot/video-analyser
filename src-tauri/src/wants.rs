//! What each window asks the analysis for.
//!
//! Every window (the main one and any separate scope windows) asks for the
//! products its own panels need. The analysis makes the union of what the
//! windows asked for recently, so one window never starves another. A window
//! that stops asking (closed, or paused) drops out after `STALE`.
//!
//! A window with a zoomed picture panel also says which part of the picture
//! it shows, so each window gets its own sharp cut-out.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long a window's request counts after it last asked.
pub const STALE: Duration = Duration::from_secs(2);

struct Entry {
    want: u32,
    at: Instant,
    /// The visible part of a zoomed picture: x0, y0, x1, y1 in fractions.
    zoom: Option<[f32; 4]>,
}

#[derive(Default)]
pub struct Wants {
    by_window: HashMap<String, Entry>,
}

impl Wants {
    /// Record what `window` asks for at `now` and return the union of all
    /// requests that are still fresh.
    pub fn update(&mut self, window: &str, want: u32, now: Instant) -> u32 {
        let e = self.entry(window, now);
        e.want = want;
        e.at = now;
        self.union(now)
    }

    /// The part of the picture `window`'s zoomed panel shows.
    pub fn set_zoom(&mut self, window: &str, rect: [f32; 4], now: Instant) {
        self.entry(window, now).zoom = Some(rect);
    }

    /// The union of the fresh requests (stale windows are forgotten).
    pub fn union(&mut self, now: Instant) -> u32 {
        self.by_window.retain(|_, e| now.saturating_duration_since(e.at) <= STALE);
        self.by_window.values().fold(0, |acc, e| acc | e.want)
    }

    /// The zoom cut-outs to make: windows that ask for `bit` and said where.
    pub fn zooms(&self, bit: u32, now: Instant) -> Vec<(String, [f32; 4])> {
        self.by_window
            .iter()
            .filter(|(_, e)| e.want & bit != 0 && now.saturating_duration_since(e.at) <= STALE)
            .filter_map(|(w, e)| e.zoom.map(|r| (w.clone(), r)))
            .collect()
    }

    fn entry(&mut self, window: &str, now: Instant) -> &mut Entry {
        if !self.by_window.contains_key(window) {
            self.by_window.insert(window.to_owned(), Entry { want: 0, at: now, zoom: None });
        }
        self.by_window.get_mut(window).expect("just inserted")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn union_of_windows() {
        let mut w = Wants::default();
        let t = Instant::now();
        assert_eq!(w.update("main", 0b0011, t), 0b0011);
        assert_eq!(w.update("scope-1", 0b0100, t), 0b0111);
        // The main window asks for less now: scope-1 still counts.
        assert_eq!(w.update("main", 0b0001, t), 0b0101);
    }

    #[test]
    fn stale_windows_drop_out() {
        let mut w = Wants::default();
        let t = Instant::now();
        w.update("scope-1", 0b1000, t);
        let later = t + STALE + Duration::from_millis(1);
        assert_eq!(w.update("main", 0b0001, later), 0b0001);
    }

    #[test]
    fn zoom_per_window() {
        const ZOOM: u32 = 0b1_0000;
        let mut w = Wants::default();
        let t = Instant::now();
        w.update("main", ZOOM, t);
        w.set_zoom("main", [0.0, 0.0, 0.5, 0.5], t);
        w.update("scope-1", ZOOM, t);
        w.set_zoom("scope-1", [0.5, 0.5, 1.0, 1.0], t);
        let mut z = w.zooms(ZOOM, t);
        z.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(z, vec![("main".to_owned(), [0.0, 0.0, 0.5, 0.5]), ("scope-1".to_owned(), [0.5, 0.5, 1.0, 1.0])]);
        // A window that no longer asks for the cut-out gets none.
        w.update("scope-1", 0, t);
        assert_eq!(w.zooms(ZOOM, t).len(), 1);
        // A zoom said before the window's first request doesn't make it count.
        w.set_zoom("scope-2", [0.0, 0.0, 1.0, 1.0], t);
        assert_eq!(w.zooms(ZOOM, t).len(), 1);
    }
}
