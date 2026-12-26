pub mod migrations;
pub mod sqlite;

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::types::{
    ConversationLanguage, DockSide, MessageCitation, OrchestrationMode, ProviderId,
    WebSearchProviderId, WindowMode, WindowRect,
};

pub const MIN_OVERLAY_OPACITY: f64 = 0.4;
pub const MAX_OVERLAY_OPACITY: f64 = 1.0;
pub const DEFAULT_OVERLAY_OPACITY: f64 = 0.95;
pub const DEFAULT_RAG_MANIFEST_URL: &str =
    "https://github.com/Gs-Toledo/exile-companion/releases/download/knowledge-pack-latest/manifest.json";

pub fn clamp_overlay_opacity(opacity: f64) -> f64 {
    if opacity.is_finite() {
        opacity.clamp(MIN_OVERLAY_OPACITY, MAX_OVERLAY_OPACITY)
    } else {
        DEFAULT_OVERLAY_OPACITY
    }
}

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("database error: {0}")]
    Database(String),
    #[error("serialization error: {0}")]
    Serialization(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("storage lock poisoned")]
    LockPoisoned,
}

impl From<rusqlite::Error> for StorageError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Database(err.to_string())
    }
}

impl From<serde_json::Error> for StorageError {
    fn from(err: serde_json::Error) -> Self {
        Self::Serialization(err.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageAttachment {
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MessageRole {
    User,
    Assistant,
}

impl MessageRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }
}

impl fmt::Display for MessageRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for MessageRole {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "user" => Ok(Self::User),
            "assistant" => Ok(Self::Assistant),
            other => Err(format!("unknown message role: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    pub id: String,
    pub conversation_id: String,
    pub role: MessageRole,
    pub content: String,
    pub attachments: Vec<MessageAttachment>,
    pub citations: Vec<MessageCitation>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMessage {
    pub conversation_id: String,
    pub role: MessageRole,
    pub content: String,
    pub attachments: Vec<MessageAttachment>,
    #[serde(default)]
    pub citations: Vec<MessageCitation>,
}

/// Non-sensitive application settings persisted in `user-data.sqlite`.
/// API keys, tokens, and secrets must never be added to this struct.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub window_mode: WindowMode,
    pub dock_side: DockSide,
    pub overlay_opacity: f64,
    pub toggle_hotkey: String,
    pub screenshot_hotkey: String,
    pub conversation_language: ConversationLanguage,
    pub active_provider: ProviderId,
    pub active_model: String,
    pub ollama_base_url: String,
    pub openai_compatible_base_url: String,
    pub rag_enabled: bool,
    pub rag_vector_enabled: bool,
    pub rag_manifest_url: String,
    pub web_search_enabled: bool,
    pub web_search_provider: WebSearchProviderId,
    pub orchestration_mode: OrchestrationMode,
    pub detached_bounds: Option<WindowRect>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            window_mode: WindowMode::OverlayDrawer,
            dock_side: DockSide::Right,
            overlay_opacity: DEFAULT_OVERLAY_OPACITY,
            toggle_hotkey: "Alt+Space".to_string(),
            screenshot_hotkey: "Alt+S".to_string(),
            conversation_language: ConversationLanguage::PtBr,
            active_provider: ProviderId::Ollama,
            active_model: "qwen2.5vl:7b".to_string(),
            ollama_base_url: "http://127.0.0.1:11434".to_string(),
            openai_compatible_base_url: "http://127.0.0.1:1234/v1".to_string(),
            rag_enabled: true,
            rag_vector_enabled: false,
            rag_manifest_url: DEFAULT_RAG_MANIFEST_URL.to_string(),
            web_search_enabled: false,
            web_search_provider: WebSearchProviderId::OfficialPoe2,
            orchestration_mode: OrchestrationMode::Auto,
            detached_bounds: None,
        }
    }
}

pub trait ChatRepository: Send + Sync {
    fn list_conversations(&self) -> Result<Vec<ConversationSummary>, StorageError>;
    fn create_conversation(&self, title: &str) -> Result<ConversationSummary, StorageError>;
    fn get_messages(&self, conversation_id: &str) -> Result<Vec<StoredMessage>, StorageError>;
    fn save_message(&self, msg: NewMessage) -> Result<StoredMessage, StorageError>;
    fn delete_conversation(&self, conversation_id: &str) -> Result<(), StorageError>;
}

pub trait SettingsRepository: Send + Sync {
    fn get_settings(&self) -> Result<AppSettings, StorageError>;
    fn update_settings(&self, settings: &AppSettings) -> Result<(), StorageError>;
}
