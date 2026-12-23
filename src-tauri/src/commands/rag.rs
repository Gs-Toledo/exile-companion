use std::sync::Arc;

use tauri::State;

use crate::rag::updater::PackUpdateInfo;
use crate::rag::{EntityLookupResult, KnowledgeSearchQuery, KnowledgeSearchResult, PackStatus};
use crate::state::AppState;

const DEFAULT_ENTITY_LOOKUP_LIMIT: usize = 10;

async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| format!("Background task failed: {err}"))?
}

#[tauri::command]
pub async fn rag_search(
    query: KnowledgeSearchQuery,
    state: State<'_, AppState>,
) -> Result<KnowledgeSearchResult, String> {
    let store = Arc::clone(&state.knowledge_store);
    run_blocking(move || store.search(&query).map_err(|err| err.to_string())).await
}

#[tauri::command]
pub async fn rag_lookup_entity(
    name: String,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<EntityLookupResult, String> {
    let store = Arc::clone(&state.knowledge_store);
    let resolved_limit = limit.unwrap_or(DEFAULT_ENTITY_LOOKUP_LIMIT);
    run_blocking(move || {
        store
            .lookup_entity(&name, resolved_limit)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
pub async fn rag_get_pack_status(state: State<'_, AppState>) -> Result<PackStatus, String> {
    let store = Arc::clone(&state.knowledge_store);
    run_blocking(move || store.status().map_err(|err| err.to_string())).await
}

#[tauri::command]
pub async fn rag_check_update(state: State<'_, AppState>) -> Result<PackUpdateInfo, String> {
    let settings_repo = Arc::clone(&state.settings_repo);
    let updater = Arc::clone(&state.knowledge_updater);
    run_blocking(move || {
        let manifest_url = settings_repo
            .get_settings()
            .map_err(|err| err.to_string())?
            .rag_manifest_url;
        updater
            .check_update(&manifest_url)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
pub async fn rag_install_update(state: State<'_, AppState>) -> Result<PackStatus, String> {
    let settings_repo = Arc::clone(&state.settings_repo);
    let updater = Arc::clone(&state.knowledge_updater);
    run_blocking(move || {
        let manifest_url = settings_repo
            .get_settings()
            .map_err(|err| err.to_string())?
            .rag_manifest_url;
        let info = updater
            .check_update(&manifest_url)
            .map_err(|err| err.to_string())?;
        updater
            .download_and_install(&info.latest)
            .map_err(|err| err.to_string())
    })
    .await
}
