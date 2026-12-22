//! What each window asks the analysis for.
//!
//! Every window (the main one and any separate scope windows) asks for the
//! products its own panels need. The analysis makes the union of what the
//! windows asked for recently, so one window never starves another. A window
//! that stops asking (closed, or paused) drops out after `STALE`.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long a window's request counts after it last asked.
pub const STALE: Duration = Duration::from_secs(2);

#[derive(Default)]
pub struct Wants {
    by_window: HashMap<String, (u32, Instant)>,
}

impl Wants {
    /// Record what `window` asks for at `now` and return the union of all
    /// requests that are still fresh.
    pub fn update(&mut self, window: &str, want: u32, now: Instant) -> u32 {
        match self.by_window.get_mut(window) {
            Some(entry) => *entry = (want, now),
            None => {
                self.by_window.insert(window.to_owned(), (want, now));
            }
        }
        self.by_window.retain(|_, (_, at)| now.saturating_duration_since(*at) <= STALE);
        self.by_window.values().fold(0, |acc, (w, _)| acc | w)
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
}
