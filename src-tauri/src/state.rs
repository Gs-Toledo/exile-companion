use std::sync::{Arc, Mutex};
use std::time::Instant;

use crate::capture::{ClipboardReader, ScreenCapturer};
use crate::rag::updater::KnowledgePackUpdater;
use crate::rag::KnowledgeStore;
use crate::secrets::SecretStore;
use crate::storage::{ChatRepository, SettingsRepository};
use crate::types::{WindowMode, WindowRect};
use crate::web_search::WebSearchRouter;
use crate::window_manager::bounds_tracker::{
    DetachedBoundsTracker, DETACHED_BOUNDS_PERSIST_INTERVAL,
};
use crate::window_manager::hotkeys::HotkeyRegistrationReport;

pub struct AppState {
    pub secrets: Arc<dyn SecretStore>,
    pub chat_repo: Arc<dyn ChatRepository>,
    pub settings_repo: Arc<dyn SettingsRepository>,
    pub screen_capturer: Arc<dyn ScreenCapturer>,
    pub clipboard_reader: Arc<dyn ClipboardReader>,
    pub knowledge_store: Arc<dyn KnowledgeStore>,
    pub knowledge_updater: Arc<KnowledgePackUpdater>,
    pub web_search_router: Arc<WebSearchRouter>,
    hotkey_report: Mutex<HotkeyRegistrationReport>,
    bounds_tracker: Mutex<DetachedBoundsTracker>,
}

impl AppState {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        secrets: Arc<dyn SecretStore>,
        chat_repo: Arc<dyn ChatRepository>,
        settings_repo: Arc<dyn SettingsRepository>,
        screen_capturer: Arc<dyn ScreenCapturer>,
        clipboard_reader: Arc<dyn ClipboardReader>,
        knowledge_store: Arc<dyn KnowledgeStore>,
        knowledge_updater: Arc<KnowledgePackUpdater>,
        web_search_router: Arc<WebSearchRouter>,
    ) -> Self {
        Self {
            secrets,
            chat_repo,
            settings_repo,
            screen_capturer,
            clipboard_reader,
            knowledge_store,
            knowledge_updater,
            web_search_router,
            hotkey_report: Mutex::new(HotkeyRegistrationReport::default()),
            bounds_tracker: Mutex::new(DetachedBoundsTracker::new(
                WindowMode::OverlayDrawer,
                None,
                DETACHED_BOUNDS_PERSIST_INTERVAL,
            )),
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

    pub fn sync_bounds_tracker(&self, mode: WindowMode, persisted_bounds: Option<WindowRect>) {
        if let Ok(mut guard) = self.bounds_tracker.lock() {
            guard.sync_state(mode, persisted_bounds);
        }
    }

    pub fn set_tracked_window_mode(&self, mode: WindowMode) {
        if let Ok(mut guard) = self.bounds_tracker.lock() {
            guard.set_mode(mode);
        }
    }

    pub fn is_tracking_detached(&self) -> bool {
        self.bounds_tracker
            .lock()
            .map(|guard| guard.is_detached())
            .unwrap_or(false)
    }

    pub fn record_detached_bounds(&self, rect: WindowRect) -> Option<WindowRect> {
        let mut guard = self.bounds_tracker.lock().ok()?;
        guard.record(rect, Instant::now())
    }

    pub fn take_pending_detached_bounds(&self) -> Option<WindowRect> {
        let mut guard = self.bounds_tracker.lock().ok()?;
        guard.flush(Instant::now())
    }
}
