use std::sync::Arc;

use crate::secrets::SecretStore;
use crate::storage::{ChatRepository, SettingsRepository};

pub struct AppState {
    pub secrets: Arc<dyn SecretStore>,
    pub chat_repo: Arc<dyn ChatRepository>,
    pub settings_repo: Arc<dyn SettingsRepository>,
}

impl AppState {
    pub fn new(
        secrets: Arc<dyn SecretStore>,
        chat_repo: Arc<dyn ChatRepository>,
        settings_repo: Arc<dyn SettingsRepository>,
    ) -> Self {
        Self {
            secrets,
            chat_repo,
            settings_repo,
        }
    }
}
