use tauri::State;

use crate::secrets::ProviderSecretId;
use crate::state::AppState;

#[tauri::command]
pub fn save_api_key(
    state: State<'_, AppState>,
    provider: ProviderSecretId,
    value: String,
) -> Result<(), String> {
    state
        .secrets
        .set_secret(provider, &value)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn has_api_key(state: State<'_, AppState>, provider: ProviderSecretId) -> Result<bool, String> {
    state
        .secrets
        .has_secret(provider)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn delete_api_key(state: State<'_, AppState>, provider: ProviderSecretId) -> Result<(), String> {
    state
        .secrets
        .delete_secret(provider)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn get_api_key(
    state: State<'_, AppState>,
    provider: ProviderSecretId,
) -> Result<Option<String>, String> {
    state
        .secrets
        .get_secret(provider)
        .map_err(|err| err.to_string())
}
