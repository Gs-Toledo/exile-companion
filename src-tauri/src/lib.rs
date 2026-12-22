pub mod capture;
pub mod commands;
pub mod secrets;
pub mod state;
pub mod storage;
pub mod types;

use std::sync::Arc;

use tauri::Manager;

use crate::capture::native::{TauriClipboardReader, XcapScreenCapturer};
use crate::secrets::keyring_store::KeyringSecretStore;
use crate::state::AppState;
use crate::storage::sqlite::SqliteUserStorage;

pub const APP_SERVICE_NAME: &str = "exile-companion";
pub const APP_DISPLAY_NAME: &str = "Exile Companion";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;

            let db_path = app_data_dir.join("user-data.sqlite");
            let storage = Arc::new(SqliteUserStorage::open(db_path)?);
            let secrets = Arc::new(KeyringSecretStore::new(APP_SERVICE_NAME));
            let screen_capturer = Arc::new(XcapScreenCapturer);
            let clipboard_reader = Arc::new(TauriClipboardReader::new(app.handle().clone()));
            let app_state = AppState::new(
                secrets,
                storage.clone(),
                storage,
                screen_capturer,
                clipboard_reader,
            );
            app.manage(app_state);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::secrets::save_api_key,
            commands::secrets::has_api_key,
            commands::secrets::delete_api_key,
            commands::secrets::get_api_key,
            commands::storage::get_settings,
            commands::storage::update_settings,
            commands::storage::list_conversations,
            commands::storage::create_conversation,
            commands::storage::get_messages,
            commands::storage::save_message,
            commands::storage::delete_conversation,
            commands::capture::capture_primary_screen,
            commands::capture::capture_region,
            commands::capture::list_monitors,
            commands::capture::read_clipboard_text,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{APP_DISPLAY_NAME, APP_SERVICE_NAME};

    #[test]
    fn app_identity_constants_match_spec() {
        assert_eq!(APP_SERVICE_NAME, "exile-companion");
        assert_eq!(APP_DISPLAY_NAME, "Exile Companion");
    }
}
