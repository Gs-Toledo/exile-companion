use tauri::State;

use crate::capture::{CaptureRect, CapturedImage, MonitorInfo};
use crate::state::AppState;

#[tauri::command]
pub fn capture_primary_screen(state: State<'_, AppState>) -> Result<CapturedImage, String> {
    state
        .screen_capturer
        .capture_primary_screen()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn capture_region(
    rect: CaptureRect,
    state: State<'_, AppState>,
) -> Result<CapturedImage, String> {
    state
        .screen_capturer
        .capture_region(rect)
        .map_err(|err| err.to_string())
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
