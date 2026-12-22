use tauri::{AppHandle, Manager, State};

use crate::state::AppState;
use crate::types::{DockSide, WindowMode};
use crate::window_manager::hotkeys::HotkeyRegistrationReport;
use crate::window_manager::{
    apply_dock_side, apply_window_mode, hide_main_window, register_and_store_hotkeys,
    show_and_focus_main_window, toggle_main_window_visibility,
};

#[tauri::command]
pub fn set_window_mode(mode: WindowMode, app: AppHandle) -> Result<WindowMode, String> {
    apply_window_mode(&app, mode)
}

#[tauri::command]
pub fn get_window_mode(state: State<'_, AppState>) -> Result<WindowMode, String> {
    state
        .settings_repo
        .get_settings()
        .map(|settings| settings.window_mode)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<(), String> {
    show_and_focus_main_window(&app)
}

#[tauri::command]
pub fn hide_to_tray(app: AppHandle) -> Result<(), String> {
    hide_main_window(&app)
}

#[tauri::command]
pub fn toggle_main_window(app: AppHandle) -> Result<(), String> {
    toggle_main_window_visibility(&app).map(|_| ())
}

#[tauri::command]
pub fn set_dock_side(side: DockSide, app: AppHandle) -> Result<(), String> {
    apply_dock_side(&app, side)
}

#[tauri::command]
pub fn update_hotkeys(
    toggle_hotkey: String,
    screenshot_hotkey: String,
    app: AppHandle,
) -> Result<HotkeyRegistrationReport, String> {
    let state = app.state::<AppState>();
    let mut settings = state
        .settings_repo
        .get_settings()
        .map_err(|err| err.to_string())?;
    settings.toggle_hotkey = toggle_hotkey.clone();
    settings.screenshot_hotkey = screenshot_hotkey.clone();
    state
        .settings_repo
        .update_settings(&settings)
        .map_err(|err| err.to_string())?;

    Ok(register_and_store_hotkeys(
        &app,
        &toggle_hotkey,
        &screenshot_hotkey,
    ))
}

#[tauri::command]
pub fn get_hotkey_report(state: State<'_, AppState>) -> Result<HotkeyRegistrationReport, String> {
    state.get_hotkey_report()
}
