use crate::capture::MonitorInfo;
use crate::types::{DockSide, WindowRect};

pub const DEFAULT_OVERLAY_DRAWER_WIDTH: u32 = 440;
pub const DEFAULT_DETACHED_WIDTH: u32 = 520;
pub const DEFAULT_DETACHED_HEIGHT: u32 = 820;

const FALLBACK_MONITOR_WIDTH: u32 = 1920;
const FALLBACK_MONITOR_HEIGHT: u32 = 1080;
const MIN_VISIBLE_OVERLAP_PX: i64 = 100;

pub fn select_primary_monitor(monitors: &[MonitorInfo]) -> MonitorInfo {
    monitors
        .iter()
        .find(|m| m.is_primary)
        .or_else(|| monitors.first())
        .cloned()
        .unwrap_or_else(|| MonitorInfo {
            id: 0,
            name: "fallback".to_string(),
            x: 0,
            y: 0,
            width: FALLBACK_MONITOR_WIDTH,
            height: FALLBACK_MONITOR_HEIGHT,
            is_primary: true,
        })
}

pub fn compute_overlay_drawer_rect(
    monitor: &MonitorInfo,
    side: DockSide,
    drawer_width: u32,
) -> WindowRect {
    let clamped_w = drawer_width.min(monitor.width);
    let x = match side {
        DockSide::Right => monitor.x + (monitor.width - clamped_w) as i32,
        DockSide::Left => monitor.x,
    };

    WindowRect {
        x,
        y: monitor.y,
        width: clamped_w,
        height: monitor.height,
    }
}

fn find_intersecting_monitor<'a>(
    rect: &WindowRect,
    monitors: &'a [MonitorInfo],
) -> Option<&'a MonitorInfo> {
    let rect_left = i64::from(rect.x);
    let rect_top = i64::from(rect.y);
    let rect_right = rect_left + i64::from(rect.width);
    let rect_bottom = rect_top + i64::from(rect.height);

    monitors.iter().find(|monitor| {
        let mon_left = i64::from(monitor.x);
        let mon_top = i64::from(monitor.y);
        let mon_right = mon_left + i64::from(monitor.width);
        let mon_bottom = mon_top + i64::from(monitor.height);

        let overlap_w = rect_right.min(mon_right) - rect_left.max(mon_left);
        let overlap_h = rect_bottom.min(mon_bottom) - rect_top.max(mon_top);

        overlap_w >= MIN_VISIBLE_OVERLAP_PX && overlap_h >= MIN_VISIBLE_OVERLAP_PX
    })
}

pub fn resolve_detached_rect(saved: Option<&WindowRect>, monitors: &[MonitorInfo]) -> WindowRect {
    if let Some(rect) = saved {
        if let Some(monitor) = find_intersecting_monitor(rect, monitors) {
            let width = rect.width.min(monitor.width);
            let height = rect.height.min(monitor.height);
            let max_x = monitor.x + (monitor.width - width) as i32;
            let max_y = monitor.y + (monitor.height - height) as i32;
            return WindowRect {
                x: rect.x.clamp(monitor.x, max_x),
                y: rect.y.clamp(monitor.y, max_y),
                width,
                height,
            };
        }
    }

    let primary = select_primary_monitor(monitors);
    let width = DEFAULT_DETACHED_WIDTH.min(primary.width);
    let height = DEFAULT_DETACHED_HEIGHT.min(primary.height);
    let x = primary.x + ((primary.width - width) / 2) as i32;
    let y = primary.y + ((primary.height - height) / 2) as i32;

    WindowRect {
        x,
        y,
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(id: u32, x: i32, y: i32, width: u32, height: u32, is_primary: bool) -> MonitorInfo {
        MonitorInfo {
            id,
            name: format!("Monitor {id}"),
            x,
            y,
            width,
            height,
            is_primary,
        }
    }

    #[test]
    fn test_overlay_drawer_docks_right_and_left_full_height() {
        let primary = monitor(1, 0, 0, 1920, 1080, true);

        let right = compute_overlay_drawer_rect(&primary, DockSide::Right, 440);
        assert_eq!(
            right,
            WindowRect {
                x: 1480,
                y: 0,
                width: 440,
                height: 1080,
            }
        );

        let left = compute_overlay_drawer_rect(&primary, DockSide::Left, 440);
        assert_eq!(
            left,
            WindowRect {
                x: 0,
                y: 0,
                width: 440,
                height: 1080,
            }
        );
    }

    #[test]
    fn test_overlay_drawer_clamps_width_to_narrow_monitor() {
        let narrow = monitor(1, -100, 50, 320, 720, true);

        let right = compute_overlay_drawer_rect(&narrow, DockSide::Right, 440);
        assert_eq!(
            right,
            WindowRect {
                x: -100,
                y: 50,
                width: 320,
                height: 720,
            }
        );
    }

    #[test]
    fn test_detached_rect_clamps_to_primary_when_second_monitor_disconnected() {
        let primary = monitor(1, 0, 0, 1920, 1080, true);
        let saved = WindowRect {
            x: 2200,
            y: 120,
            width: 520,
            height: 800,
        };

        let resolved = resolve_detached_rect(Some(&saved), &[primary]);

        assert!(resolved.x >= 0);
        assert!(resolved.y >= 0);
        assert!(resolved.x + resolved.width as i32 <= 1920);
        assert!(resolved.y + resolved.height as i32 <= 1080);
        assert_eq!(resolved.width, DEFAULT_DETACHED_WIDTH);
        assert_eq!(resolved.height, DEFAULT_DETACHED_HEIGHT);
    }

    #[test]
    fn test_detached_rect_preserves_position_when_second_monitor_present() {
        let primary = monitor(1, 0, 0, 1920, 1080, true);
        let secondary = monitor(2, 1920, 0, 1920, 1080, false);
        let saved = WindowRect {
            x: 2200,
            y: 120,
            width: 520,
            height: 800,
        };

        let resolved = resolve_detached_rect(Some(&saved), &[primary, secondary]);

        assert_eq!(resolved, saved);
    }

    #[test]
    fn test_detached_rect_requires_minimum_visible_overlap() {
        let primary = monitor(1, 0, 0, 1920, 1080, true);
        // Only 80px wide overlap with primary (< 100px threshold).
        let barely_visible = WindowRect {
            x: 1840,
            y: 120,
            width: 520,
            height: 800,
        };

        let resolved = resolve_detached_rect(Some(&barely_visible), &[primary]);

        assert_eq!(
            resolved,
            WindowRect {
                x: 700,
                y: 130,
                width: DEFAULT_DETACHED_WIDTH,
                height: DEFAULT_DETACHED_HEIGHT,
            }
        );
    }

    #[test]
    fn test_detached_rect_clamps_dimensions_when_larger_than_monitor() {
        let small = monitor(1, 0, 0, 400, 600, true);
        let oversized = WindowRect {
            x: 0,
            y: 0,
            width: 900,
            height: 1000,
        };

        let resolved = resolve_detached_rect(Some(&oversized), &[small]);

        assert_eq!(
            resolved,
            WindowRect {
                x: 0,
                y: 0,
                width: 400,
                height: 600,
            }
        );
    }

    #[test]
    fn test_detached_rect_clamps_negative_y_and_overhanging_saved_rect_into_monitor() {
        let primary = monitor(1, 0, 0, 1920, 1080, true);
        let top_offscreen = WindowRect {
            x: 1700,
            y: -150,
            width: 520,
            height: 800,
        };

        let resolved = resolve_detached_rect(Some(&top_offscreen), &[primary]);

        assert_eq!(
            resolved,
            WindowRect {
                x: 1400,
                y: 0,
                width: 520,
                height: 800,
            }
        );

        let bottom_overhang = WindowRect {
            x: -80,
            y: 600,
            width: 520,
            height: 800,
        };
        let primary = monitor(1, 0, 0, 1920, 1080, true);
        let resolved_bottom = resolve_detached_rect(Some(&bottom_overhang), &[primary]);
        assert_eq!(
            resolved_bottom,
            WindowRect {
                x: 0,
                y: 280,
                width: 520,
                height: 800,
            }
        );
    }

    #[test]
    fn test_detached_rect_uses_fallback_when_no_monitors() {
        let resolved = resolve_detached_rect(None, &[]);

        assert_eq!(
            resolved,
            WindowRect {
                x: 700,
                y: 130,
                width: DEFAULT_DETACHED_WIDTH,
                height: DEFAULT_DETACHED_HEIGHT,
            }
        );
    }
}
