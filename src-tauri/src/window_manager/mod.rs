pub mod bounds_tracker;
pub mod hotkeys;
pub mod layout;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

use crate::capture::MonitorInfo;
use crate::state::AppState;
use crate::types::{DockSide, WindowMode, WindowRect};

use self::hotkeys::{register_configured_hotkeys, HotkeyRegistrationReport, TauriHotkeyBackend};
use self::layout::{
    compute_overlay_drawer_rect, resolve_detached_rect, select_primary_monitor,
    DEFAULT_OVERLAY_DRAWER_WIDTH,
};

pub const MAIN_WINDOW_LABEL: &str = "main";

pub const EVENT_WINDOW_MODE_CHANGED: &str = "exile-companion://window-mode-changed";
pub const EVENT_HOTKEY_SCREENSHOT_TRIGGERED: &str = "exile-companion://hotkey-screenshot-triggered";
pub const EVENT_HOTKEY_CONFLICT: &str = "exile-companion://hotkey-conflict";

const TRAY_ID: &str = "exile-companion-tray";
const MENU_TOGGLE_ID: &str = "tray-toggle";
const MENU_SWITCH_MODE_ID: &str = "tray-switch-mode";
const MENU_QUIT_ID: &str = "tray-quit";

const MENU_TOGGLE_LABEL: &str = "Abrir / Ocultar";
const MENU_SWITCH_MODE_LABEL: &str = "Alternar Modo Janela Solta";
const MENU_QUIT_LABEL: &str = "Sair";

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| format!("window '{MAIN_WINDOW_LABEL}' not found"))
}

fn list_monitors_best_effort(app: &AppHandle) -> Vec<MonitorInfo> {
    let state = app.state::<AppState>();
    state.screen_capturer.list_monitors().unwrap_or_default()
}

fn set_window_rect(window: &WebviewWindow, rect: WindowRect) -> Result<(), String> {
    // Move to the destination monitor before resizing so mixed-DPI WM_DPICHANGED fires first.
    window
        .set_position(PhysicalPosition::new(rect.x, rect.y))
        .map_err(|err| err.to_string())?;
    window
        .set_size(PhysicalSize::new(rect.width, rect.height))
        .map_err(|err| err.to_string())
}

fn configure_window_for_mode(
    window: &WebviewWindow,
    mode: WindowMode,
    dock_side: DockSide,
    saved_bounds: Option<&WindowRect>,
    monitors: &[MonitorInfo],
) -> Result<(), String> {
    match mode {
        WindowMode::OverlayDrawer => {
            let primary = select_primary_monitor(monitors);
            let rect = compute_overlay_drawer_rect(&primary, dock_side, DEFAULT_OVERLAY_DRAWER_WIDTH);
            window
                .set_decorations(false)
                .map_err(|err| err.to_string())?;
            window
                .set_always_on_top(true)
                .map_err(|err| err.to_string())?;
            window
                .set_skip_taskbar(true)
                .map_err(|err| err.to_string())?;
            set_window_rect(window, rect)
        }
        WindowMode::Detached => {
            let rect = resolve_detached_rect(saved_bounds, monitors);
            window
                .set_decorations(true)
                .map_err(|err| err.to_string())?;
            window
                .set_always_on_top(false)
                .map_err(|err| err.to_string())?;
            window
                .set_skip_taskbar(false)
                .map_err(|err| err.to_string())?;
            set_window_rect(window, rect)
        }
    }
}

fn persist_detached_bounds_rect(app: &AppHandle, rect: WindowRect) {
    let state = app.state::<AppState>();
    let Ok(mut settings) = state.settings_repo.get_settings() else {
        return;
    };

    if settings.detached_bounds == Some(rect) {
        return;
    }

    settings.detached_bounds = Some(rect);
    let _ = state.settings_repo.update_settings(&settings);
}

pub fn flush_detached_bounds(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(rect) = state.take_pending_detached_bounds() {
        persist_detached_bounds_rect(app, rect);
    }
}

fn persist_detached_bounds_if_detached(app: &AppHandle, window: &WebviewWindow) {
    let state = app.state::<AppState>();
    if !state.is_tracking_detached() {
        return;
    }

    if !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(false)
        || window.is_maximized().unwrap_or(false)
    {
        return;
    }

    // Read inner_size to match set_size (inner dimensions) while keeping outer_position.
    let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };

    if size.width == 0 || size.height == 0 {
        return;
    }

    let rect = WindowRect {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };

    if let Some(rect_to_persist) = state.record_detached_bounds(rect) {
        persist_detached_bounds_rect(app, rect_to_persist);
    }
}

pub fn show_and_focus_main_window(app: &AppHandle) -> Result<(), String> {
    let window = main_window(app)?;
    let _ = window.unminimize();
    window.show().map_err(|err| err.to_string())?;
    window.set_focus().map_err(|err| err.to_string())
}

pub fn hide_main_window(app: &AppHandle) -> Result<(), String> {
    flush_detached_bounds(app);
    let window = main_window(app)?;
    window.hide().map_err(|err| err.to_string())
}

pub fn toggle_main_window_visibility(app: &AppHandle) -> Result<bool, String> {
    let window = main_window(app)?;
    if window.is_visible().unwrap_or(false) {
        flush_detached_bounds(app);
        window.hide().map_err(|err| err.to_string())?;
        Ok(false)
    } else {
        let _ = window.unminimize();
        window.show().map_err(|err| err.to_string())?;
        window.set_focus().map_err(|err| err.to_string())?;
        Ok(true)
    }
}

pub fn apply_window_mode(app: &AppHandle, mode: WindowMode) -> Result<WindowMode, String> {
    flush_detached_bounds(app);

    let state = app.state::<AppState>();
    let mut settings = state
        .settings_repo
        .get_settings()
        .map_err(|err| err.to_string())?;
    let monitors = list_monitors_best_effort(app);
    let window = main_window(app)?;

    match mode {
        WindowMode::OverlayDrawer => {
            let previous_mode = if state.is_tracking_detached() {
                WindowMode::Detached
            } else {
                WindowMode::OverlayDrawer
            };
            // Disable detached tracking during the transition so OS move/resize events do not
            // overwrite detached_bounds; roll back tracker mode and skip persisting on failure.
            state.set_tracked_window_mode(mode);
            if let Err(err) = configure_window_for_mode(
                &window,
                mode,
                settings.dock_side,
                settings.detached_bounds.as_ref(),
                &monitors,
            ) {
                state.set_tracked_window_mode(previous_mode);
                return Err(err);
            }
            settings.window_mode = mode;
            if let Err(err) = state.settings_repo.update_settings(&settings) {
                state.set_tracked_window_mode(previous_mode);
                return Err(err.to_string());
            }
        }
        WindowMode::Detached => {
            // Apply flags and rect before flipping mode so intermediate decoration events
            // do not overwrite the previously saved detached_bounds.
            configure_window_for_mode(
                &window,
                mode,
                settings.dock_side,
                settings.detached_bounds.as_ref(),
                &monitors,
            )?;
            settings.window_mode = mode;
            state
                .settings_repo
                .update_settings(&settings)
                .map_err(|err| err.to_string())?;
            state.sync_bounds_tracker(mode, settings.detached_bounds);
        }
    }

    let _ = app.emit(EVENT_WINDOW_MODE_CHANGED, mode);
    Ok(mode)
}

pub fn apply_dock_side(app: &AppHandle, side: DockSide) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut settings = state
        .settings_repo
        .get_settings()
        .map_err(|err| err.to_string())?;

    settings.dock_side = side;
    state
        .settings_repo
        .update_settings(&settings)
        .map_err(|err| err.to_string())?;

    if settings.window_mode == WindowMode::OverlayDrawer {
        let monitors = list_monitors_best_effort(app);
        let primary = select_primary_monitor(&monitors);
        let rect = compute_overlay_drawer_rect(&primary, side, DEFAULT_OVERLAY_DRAWER_WIDTH);
        let window = main_window(app)?;
        set_window_rect(&window, rect)?;
    }

    Ok(())
}

pub fn register_and_store_hotkeys(
    app: &AppHandle,
    toggle_hotkey: &str,
    screenshot_hotkey: &str,
) -> HotkeyRegistrationReport {
    let backend = TauriHotkeyBackend::new(app.clone());
    let report = register_configured_hotkeys(&backend, toggle_hotkey, screenshot_hotkey);

    let state = app.state::<AppState>();
    let _ = state.set_hotkey_report(report.clone());

    if !report.conflicts.is_empty() {
        let _ = app.emit(EVENT_HOTKEY_CONFLICT, &report);
    }

    report
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let toggle_item =
        MenuItem::with_id(app, MENU_TOGGLE_ID, MENU_TOGGLE_LABEL, true, None::<&str>)
            .map_err(|err| err.to_string())?;
    let switch_mode_item = MenuItem::with_id(
        app,
        MENU_SWITCH_MODE_ID,
        MENU_SWITCH_MODE_LABEL,
        true,
        None::<&str>,
    )
    .map_err(|err| err.to_string())?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, MENU_QUIT_LABEL, true, None::<&str>)
        .map_err(|err| err.to_string())?;

    let menu = Menu::with_items(app, &[&toggle_item, &switch_mode_item, &quit_item])
        .map_err(|err| err.to_string())?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(crate::APP_DISPLAY_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_TOGGLE_ID => {
                let _ = toggle_main_window_visibility(app);
            }
            MENU_SWITCH_MODE_ID => {
                let state = app.state::<AppState>();
                let current_mode = state
                    .settings_repo
                    .get_settings()
                    .map(|settings| settings.window_mode)
                    .unwrap_or_default();
                let next_mode = match current_mode {
                    WindowMode::OverlayDrawer => WindowMode::Detached,
                    WindowMode::Detached => WindowMode::OverlayDrawer,
                };
                let _ = apply_window_mode(app, next_mode);
            }
            MENU_QUIT_ID => {
                flush_detached_bounds(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = toggle_main_window_visibility(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app).map(|_| ()).map_err(|err| err.to_string())
}

pub fn setup_window_events(app: &AppHandle) -> Result<(), String> {
    let window = main_window(app)?;
    let app_handle = app.clone();
    let window_clone = window.clone();

    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            flush_detached_bounds(&app_handle);
            let _ = window_clone.hide();
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            persist_detached_bounds_if_detached(&app_handle, &window_clone);
        }
        _ => {}
    });

    Ok(())
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    setup_tray(app)?;
    setup_window_events(app)?;

    let state = app.state::<AppState>();
    let settings = state
        .settings_repo
        .get_settings()
        .map_err(|err| err.to_string())?;
    let monitors = list_monitors_best_effort(app);

    let window = main_window(app)?;
    let _ = window.hide();
    let _ = configure_window_for_mode(
        &window,
        settings.window_mode,
        settings.dock_side,
        settings.detached_bounds.as_ref(),
        &monitors,
    );
    state.sync_bounds_tracker(settings.window_mode, settings.detached_bounds);

    let _ = register_and_store_hotkeys(app, &settings.toggle_hotkey, &settings.screenshot_hotkey);
    Ok(())
}
