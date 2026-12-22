use std::time::Duration;

use tauri::{AppHandle, Manager, State};

use crate::capture::{CaptureRect, CapturedImage, MonitorInfo};
use crate::state::AppState;
use crate::window_manager::MAIN_WINDOW_LABEL;

const DWM_HIDE_SETTLE_DELAY: Duration = Duration::from_millis(50);

fn capture_with_overlay_hidden<T>(
    app: &AppHandle,
    capture_fn: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let window = app.get_webview_window(MAIN_WINDOW_LABEL);
    let was_visible = window
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    if was_visible {
        if let Some(ref w) = window {
            let _ = w.hide();
        }
    }
    // Give Windows DWM a brief frame window to finish removing the overlay before xcap reads pixels.
    std::thread::sleep(DWM_HIDE_SETTLE_DELAY);

    let result = capture_fn();

    if was_visible {
        if let Some(ref w) = window {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }

    result
}

#[tauri::command]
pub fn capture_primary_screen(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CapturedImage, String> {
    capture_with_overlay_hidden(&app, || {
        state
            .screen_capturer
            .capture_primary_screen()
            .map_err(|err| err.to_string())
    })
}

#[tauri::command]
pub fn capture_region(
    rect: CaptureRect,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CapturedImage, String> {
    capture_with_overlay_hidden(&app, || {
        state
            .screen_capturer
            .capture_region(rect)
            .map_err(|err| err.to_string())
    })
}

#[tauri::command]
pub fn list_monitors(state: State<'_, AppState>) -> Result<Vec<MonitorInfo>, String> {
    state
        .screen_capturer
        .list_monitors()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn read_clipboard_text(state: State<'_, AppState>) -> Result<Option<String>, String> {
    state
        .clipboard_reader
        .read_text()
        .map_err(|err| err.to_string())
}
