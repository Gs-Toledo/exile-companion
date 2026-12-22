use std::sync::{Arc, Mutex};

use crate::capture::{ClipboardReader, ScreenCapturer};
use crate::secrets::SecretStore;
use crate::storage::{ChatRepository, SettingsRepository};
use crate::window_manager::hotkeys::HotkeyRegistrationReport;

pub struct AppState {
    pub secrets: Arc<dyn SecretStore>,
    pub chat_repo: Arc<dyn ChatRepository>,
    pub settings_repo: Arc<dyn SettingsRepository>,
    pub screen_capturer: Arc<dyn ScreenCapturer>,
    pub clipboard_reader: Arc<dyn ClipboardReader>,
    hotkey_report: Mutex<HotkeyRegistrationReport>,
}

impl AppState {
    pub fn new(
        secrets: Arc<dyn SecretStore>,
        chat_repo: Arc<dyn ChatRepository>,
        settings_repo: Arc<dyn SettingsRepository>,
        screen_capturer: Arc<dyn ScreenCapturer>,
        clipboard_reader: Arc<dyn ClipboardReader>,
    ) -> Self {
        Self {
            secrets,
            chat_repo,
            settings_repo,
            screen_capturer,
            clipboard_reader,
            hotkey_report: Mutex::new(HotkeyRegistrationReport::default()),
        }
    }

    pub fn set_hotkey_report(&self, report: HotkeyRegistrationReport) -> Result<(), String> {
        let mut guard = self
            .hotkey_report
            .lock()
            .map_err(|_| "hotkey report lock poisoned".to_string())?;
        *guard = report;
        Ok(())
    }

    pub fn get_hotkey_report(&self) -> Result<HotkeyRegistrationReport, String> {
        let guard = self
            .hotkey_report
            .lock()
            .map_err(|_| "hotkey report lock poisoned".to_string())?;
        Ok(guard.clone())
    }
}
