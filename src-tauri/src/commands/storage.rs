use tauri::State;

use crate::state::AppState;
use crate::storage::{AppSettings, ConversationSummary, NewMessage, StoredMessage};

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state
        .settings_repo
        .get_settings()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn update_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<(), String> {
    state
        .settings_repo
        .update_settings(&settings)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn list_conversations(state: State<'_, AppState>) -> Result<Vec<ConversationSummary>, String> {
    state
        .chat_repo
        .list_conversations()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn create_conversation(
    state: State<'_, AppState>,
    title: String,
) -> Result<ConversationSummary, String> {
    state
        .chat_repo
        .create_conversation(&title)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn get_messages(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Vec<StoredMessage>, String> {
    state
        .chat_repo
        .get_messages(&conversation_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn save_message(
    state: State<'_, AppState>,
    message: NewMessage,
) -> Result<StoredMessage, String> {
    state
        .chat_repo
        .save_message(message)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn delete_conversation(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<(), String> {
    state
        .chat_repo
        .delete_conversation(&conversation_id)
        .map_err(|err| err.to_string())
}
