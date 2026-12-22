use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use super::{
    show_and_focus_main_window, toggle_main_window_visibility, EVENT_HOTKEY_SCREENSHOT_TRIGGERED,
};

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyRegistrationReport {
    pub toggle_registered: bool,
    pub screenshot_registered: bool,
    pub conflicts: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyAction {
    ToggleWindow,
    CaptureScreenshot,
}

pub trait HotkeyBackend: Send + Sync {
    fn unregister_all(&self) -> Result<(), String>;
    fn register(&self, shortcut: &str, action: HotkeyAction) -> Result<(), String>;
}

pub fn register_configured_hotkeys(
    backend: &dyn HotkeyBackend,
    toggle_hotkey: &str,
    screenshot_hotkey: &str,
) -> HotkeyRegistrationReport {
    let _ = backend.unregister_all();

    let mut report = HotkeyRegistrationReport::default();

    let toggle = toggle_hotkey.trim();
    if !toggle.is_empty() {
        match backend.register(toggle, HotkeyAction::ToggleWindow) {
            Ok(()) => report.toggle_registered = true,
            Err(_) => report.conflicts.push(toggle.to_string()),
        }
    }

    let screenshot = screenshot_hotkey.trim();
    if !screenshot.is_empty() {
        match backend.register(screenshot, HotkeyAction::CaptureScreenshot) {
            Ok(()) => report.screenshot_registered = true,
            Err(_) => report.conflicts.push(screenshot.to_string()),
        }
    }

    report
}

pub struct TauriHotkeyBackend {
    app: AppHandle,
}

impl TauriHotkeyBackend {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl HotkeyBackend for TauriHotkeyBackend {
    fn unregister_all(&self) -> Result<(), String> {
        self.app
            .global_shortcut()
            .unregister_all()
            .map_err(|err| err.to_string())
    }

    fn register(&self, shortcut: &str, action: HotkeyAction) -> Result<(), String> {
        self.app
            .global_shortcut()
            .on_shortcut(shortcut, move |app, _shortcut, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }

                match action {
                    HotkeyAction::ToggleWindow => {
                        let _ = toggle_main_window_visibility(app);
                    }
                    HotkeyAction::CaptureScreenshot => {
                        let _ = show_and_focus_main_window(app);
                        let _ = app.emit(EVENT_HOTKEY_SCREENSHOT_TRIGGERED, ());
                    }
                }
            })
            .map_err(|err| err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    struct MockHotkeyBackend {
        fail_shortcuts: Vec<String>,
        unregister_result: Result<(), String>,
        calls: Mutex<Vec<(String, HotkeyAction)>>,
        unregistered: Mutex<bool>,
    }

    impl MockHotkeyBackend {
        fn new(fail_shortcuts: Vec<&str>) -> Self {
            Self {
                fail_shortcuts: fail_shortcuts.into_iter().map(str::to_string).collect(),
                unregister_result: Ok(()),
                calls: Mutex::new(Vec::new()),
                unregistered: Mutex::new(false),
            }
        }
    }

    impl HotkeyBackend for MockHotkeyBackend {
        fn unregister_all(&self) -> Result<(), String> {
            *self.unregistered.lock().expect("lock") = true;
            self.unregister_result.clone()
        }

        fn register(&self, shortcut: &str, action: HotkeyAction) -> Result<(), String> {
            self.calls
                .lock()
                .expect("lock")
                .push((shortcut.to_string(), action));
            if self.fail_shortcuts.iter().any(|item| item == shortcut) {
                Err(format!("shortcut already registered: {shortcut}"))
            } else {
                Ok(())
            }
        }
    }

    #[test]
    fn test_hotkey_registrar_collects_conflicts_without_failing_startup() {
        let backend = MockHotkeyBackend::new(vec!["Alt+Space"]);

        let report = register_configured_hotkeys(&backend, "Alt+Space", "Alt+S");

        assert_eq!(
            report,
            HotkeyRegistrationReport {
                toggle_registered: false,
                screenshot_registered: true,
                conflicts: vec!["Alt+Space".to_string()],
            }
        );
        assert!(*backend.unregistered.lock().expect("lock"));
        assert_eq!(
            *backend.calls.lock().expect("lock"),
            vec![
                ("Alt+Space".to_string(), HotkeyAction::ToggleWindow),
                ("Alt+S".to_string(), HotkeyAction::CaptureScreenshot),
            ]
        );
    }

    #[test]
    fn test_hotkey_registrar_ignores_unregister_errors_and_reports_both_success() {
        let backend = MockHotkeyBackend {
            fail_shortcuts: Vec::new(),
            unregister_result: Err("nothing registered".to_string()),
            calls: Mutex::new(Vec::new()),
            unregistered: Mutex::new(false),
        };

        let report = register_configured_hotkeys(&backend, "Alt+Space", "Alt+S");

        assert_eq!(
            report,
            HotkeyRegistrationReport {
                toggle_registered: true,
                screenshot_registered: true,
                conflicts: Vec::new(),
            }
        );
    }

    #[test]
    fn test_hotkey_report_serializes_in_camel_case() {
        let report = HotkeyRegistrationReport {
            toggle_registered: false,
            screenshot_registered: true,
            conflicts: vec!["Alt+Space".to_string()],
        };

        let json = serde_json::to_value(&report).expect("serialize report");
        assert_eq!(
            json,
            serde_json::json!({
                "toggleRegistered": false,
                "screenshotRegistered": true,
                "conflicts": ["Alt+Space"],
            })
        );
    }
}
