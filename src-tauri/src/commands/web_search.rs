use std::sync::Arc;

use tauri::State;

use crate::state::AppState;
use crate::web_search::{WebSearchResponse, DEFAULT_WEB_SEARCH_LIMIT};

#[tauri::command]
pub async fn web_search(
    query: String,
    max_results: Option<usize>,
    state: State<'_, AppState>,
) -> Result<WebSearchResponse, String> {
    let settings_repo = Arc::clone(&state.settings_repo);
    let secrets = Arc::clone(&state.secrets);
    let router = Arc::clone(&state.web_search_router);
    let resolved_limit = max_results.unwrap_or(DEFAULT_WEB_SEARCH_LIMIT);

    tauri::async_runtime::spawn_blocking(move || {
        let active_provider = settings_repo
            .get_settings()
            .map_err(|err| err.to_string())?
            .web_search_provider;
        router
            .search(active_provider, &query, resolved_limit, secrets.as_ref())
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("Background task failed: {err}"))?
}
