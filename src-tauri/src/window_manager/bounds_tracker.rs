use std::time::{Duration, Instant};

use crate::types::{WindowMode, WindowRect};

pub const DETACHED_BOUNDS_PERSIST_INTERVAL: Duration = Duration::from_millis(300);

#[derive(Debug)]
pub struct DetachedBoundsTracker {
    mode: WindowMode,
    last_persisted: Option<WindowRect>,
    pending: Option<WindowRect>,
    last_write_at: Option<Instant>,
    min_interval: Duration,
}

impl DetachedBoundsTracker {
    pub fn new(
        mode: WindowMode,
        initial_bounds: Option<WindowRect>,
        min_interval: Duration,
    ) -> Self {
        Self {
            mode,
            last_persisted: initial_bounds,
            pending: None,
            last_write_at: None,
            min_interval,
        }
    }

    pub fn is_detached(&self) -> bool {
        self.mode == WindowMode::Detached
    }

    pub fn sync_state(&mut self, mode: WindowMode, persisted_bounds: Option<WindowRect>) {
        self.mode = mode;
        self.last_persisted = persisted_bounds;
        self.pending = None;
    }

    pub fn set_mode(&mut self, mode: WindowMode) {
        self.mode = mode;
        if mode != WindowMode::Detached {
            self.pending = None;
        }
    }

    pub fn record(&mut self, rect: WindowRect, now: Instant) -> Option<WindowRect> {
        if self.mode != WindowMode::Detached {
            return None;
        }

        if self.last_persisted == Some(rect) {
            self.pending = None;
            return None;
        }

        self.pending = Some(rect);

        let ready = match self.last_write_at {
            None => true,
            Some(last) => now.saturating_duration_since(last) >= self.min_interval,
        };

        if !ready {
            return None;
        }

        self.commit_pending(now)
    }

    pub fn flush(&mut self, now: Instant) -> Option<WindowRect> {
        self.commit_pending(now)
    }

    fn commit_pending(&mut self, now: Instant) -> Option<WindowRect> {
        let rect = self.pending.take()?;
        self.last_persisted = Some(rect);
        self.last_write_at = Some(now);
        Some(rect)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32) -> WindowRect {
        WindowRect {
            x,
            y,
            width: 520,
            height: 800,
        }
    }

    #[test]
    fn test_bounds_tracker_throttles_and_coalesces_rapid_updates() {
        let start = Instant::now();
        let mut tracker = DetachedBoundsTracker::new(
            WindowMode::Detached,
            None,
            DETACHED_BOUNDS_PERSIST_INTERVAL,
        );

        assert_eq!(tracker.record(rect(100, 100), start), Some(rect(100, 100)));
        assert_eq!(
            tracker.record(rect(120, 100), start + Duration::from_millis(50)),
            None
        );
        assert_eq!(
            tracker.record(rect(140, 100), start + Duration::from_millis(120)),
            None
        );
        assert_eq!(
            tracker.record(rect(160, 100), start + Duration::from_millis(299)),
            None
        );

        assert_eq!(
            tracker.record(rect(180, 100), start + Duration::from_millis(300)),
            Some(rect(180, 100))
        );
        assert_eq!(tracker.flush(start + Duration::from_millis(310)), None);
    }

    #[test]
    fn test_bounds_tracker_flush_writes_latest_coalesced_rect() {
        let start = Instant::now();
        let mut tracker = DetachedBoundsTracker::new(
            WindowMode::Detached,
            Some(rect(100, 100)),
            DETACHED_BOUNDS_PERSIST_INTERVAL,
        );

        assert_eq!(tracker.record(rect(110, 100), start), Some(rect(110, 100)));
        assert_eq!(
            tracker.record(rect(130, 120), start + Duration::from_millis(20)),
            None
        );
        assert_eq!(
            tracker.record(rect(150, 140), start + Duration::from_millis(40)),
            None
        );

        assert_eq!(
            tracker.flush(start + Duration::from_millis(50)),
            Some(rect(150, 140))
        );
        assert_eq!(tracker.flush(start + Duration::from_millis(60)), None);
    }

    #[test]
    fn test_bounds_tracker_ignores_overlay_drawer_and_unchanged_rects() {
        let start = Instant::now();
        let mut tracker = DetachedBoundsTracker::new(
            WindowMode::OverlayDrawer,
            Some(rect(100, 100)),
            DETACHED_BOUNDS_PERSIST_INTERVAL,
        );

        assert_eq!(tracker.record(rect(200, 200), start), None);

        tracker.set_mode(WindowMode::Detached);
        assert_eq!(tracker.record(rect(100, 100), start), None);

        assert_eq!(tracker.record(rect(120, 120), start), Some(rect(120, 120)));
        assert_eq!(
            tracker.record(rect(130, 120), start + Duration::from_millis(10)),
            None
        );
        // Dragging back to the last persisted rect clears pending without writing.
        assert_eq!(
            tracker.record(rect(120, 120), start + Duration::from_millis(20)),
            None
        );
        assert_eq!(tracker.flush(start + Duration::from_millis(30)), None);
    }

    #[test]
    fn test_bounds_tracker_clears_pending_when_leaving_detached_mode() {
        let start = Instant::now();
        let mut tracker = DetachedBoundsTracker::new(
            WindowMode::Detached,
            None,
            DETACHED_BOUNDS_PERSIST_INTERVAL,
        );

        assert_eq!(tracker.record(rect(100, 100), start), Some(rect(100, 100)));
        assert_eq!(
            tracker.record(rect(150, 150), start + Duration::from_millis(20)),
            None
        );

        tracker.set_mode(WindowMode::OverlayDrawer);
        assert_eq!(tracker.flush(start + Duration::from_millis(30)), None);
    }
}
