pub mod capture;
pub mod commands;
pub mod rag;
pub mod secrets;
pub mod state;
pub mod storage;
pub mod types;
pub mod web_search;
pub mod window_manager;

use std::sync::Arc;

use tauri::Manager;

use crate::capture::native::{TauriClipboardReader, XcapScreenCapturer};
use crate::rag::embedder::LazyFastEmbedQueryEmbedder;
use crate::rag::sqlite_store::SqliteKnowledgeStore;
use crate::rag::updater::{
    bootstrap_seed_pack_if_missing, KnowledgePackUpdater, ReqwestPackFetcher,
};
use crate::secrets::keyring_store::KeyringSecretStore;
use crate::state::AppState;
use crate::storage::sqlite::SqliteUserStorage;
use crate::web_search::{ReqwestHttpClient, WebSearchRouter};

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

            let knowledge_db_path = app_data_dir.join("knowledge.sqlite");
            if let Ok(seed_path) = app.path().resolve(
                "resources/knowledge-seed.sqlite",
                tauri::path::BaseDirectory::Resource,
            ) {
                bootstrap_seed_pack_if_missing(&seed_path, &knowledge_db_path)?;
            }
            let embedder = Arc::new(LazyFastEmbedQueryEmbedder::new(app_data_dir.join("models")));
            let knowledge_store = Arc::new(SqliteKnowledgeStore::new(
                knowledge_db_path.clone(),
                embedder,
            )?);
            let pack_fetcher = Arc::new(ReqwestPackFetcher::new()?);
            let knowledge_updater = Arc::new(KnowledgePackUpdater::new(
                knowledge_db_path,
                pack_fetcher,
                knowledge_store.clone(),
            ));

            let web_search_http = Arc::new(ReqwestHttpClient::new()?);
            let web_search_router = Arc::new(WebSearchRouter::with_default_providers(
                web_search_http,
            ));

            let app_state = AppState::new(
                secrets,
                storage.clone(),
                storage,
                screen_capturer,
                clipboard_reader,
                knowledge_store,
                knowledge_updater,
                web_search_router,
            );
            app.manage(app_state);
            window_manager::init(app.handle())?;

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
            commands::window::set_window_mode,
            commands::window::get_window_mode,
            commands::window::show_main_window,
            commands::window::hide_to_tray,
            commands::window::toggle_main_window,
            commands::window::set_dock_side,
            commands::window::update_hotkeys,
            commands::window::get_hotkey_report,
            commands::rag::rag_search,
            commands::rag::rag_lookup_entity,
            commands::rag::rag_get_pack_status,
            commands::rag::rag_check_update,
            commands::rag::rag_install_update,
            commands::web_search::web_search,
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
