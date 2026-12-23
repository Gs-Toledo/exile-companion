pub mod keyring_store;

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderSecretId {
    #[serde(rename = "openai")]
    OpenAi,
    Gemini,
    Anthropic,
    #[serde(rename = "openrouter")]
    OpenRouter,
    #[serde(rename = "openai-compatible")]
    CustomLocal,
    Tavily,
    Brave,
}

impl ProviderSecretId {
    pub fn as_account_key(&self) -> &'static str {
        match self {
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
            Self::Anthropic => "anthropic",
            Self::OpenRouter => "openrouter",
            Self::CustomLocal => "openai-compatible",
            Self::Tavily => "tavily",
            Self::Brave => "brave",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum SecretError {
    #[error("API key value cannot be empty")]
    EmptyValue,
    #[error("secret store backend error: {0}")]
    Backend(String),
}

pub fn validate_secret_value(value: &str) -> Result<String, SecretError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(SecretError::EmptyValue);
    }
    Ok(trimmed.to_string())
}

pub trait SecretStore: Send + Sync {
    fn set_secret(&self, key: ProviderSecretId, value: &str) -> Result<(), SecretError>;
    fn get_secret(&self, key: ProviderSecretId) -> Result<Option<String>, SecretError>;
    fn delete_secret(&self, key: ProviderSecretId) -> Result<(), SecretError>;
    fn has_secret(&self, key: ProviderSecretId) -> Result<bool, SecretError>;
}

#[derive(Default)]
pub struct InMemorySecretStore {
    entries: Mutex<HashMap<ProviderSecretId, String>>,
}

impl InMemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_entries(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, HashMap<ProviderSecretId, String>>, SecretError> {
        self.entries
            .lock()
            .map_err(|_| SecretError::Backend("secret store lock poisoned".to_string()))
    }
}

impl SecretStore for InMemorySecretStore {
    fn set_secret(&self, key: ProviderSecretId, value: &str) -> Result<(), SecretError> {
        let cleaned = validate_secret_value(value)?;
        self.lock_entries()?.insert(key, cleaned);
        Ok(())
    }

    fn get_secret(&self, key: ProviderSecretId) -> Result<Option<String>, SecretError> {
        Ok(self.lock_entries()?.get(&key).cloned())
    }

    fn delete_secret(&self, key: ProviderSecretId) -> Result<(), SecretError> {
        self.lock_entries()?.remove(&key);
        Ok(())
    }

    fn has_secret(&self, key: ProviderSecretId) -> Result<bool, SecretError> {
        Ok(self.lock_entries()?.contains_key(&key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_in_memory_secret_store_roundtrip_and_rejects_empty_value() {
        let store = InMemorySecretStore::new();

        assert_eq!(
            store.set_secret(ProviderSecretId::Gemini, ""),
            Err(SecretError::EmptyValue)
        );
        assert_eq!(
            store.set_secret(ProviderSecretId::Gemini, "   \t\n "),
            Err(SecretError::EmptyValue)
        );
        assert_eq!(store.has_secret(ProviderSecretId::Gemini), Ok(false));
        assert_eq!(store.get_secret(ProviderSecretId::Gemini), Ok(None));

        store
            .set_secret(ProviderSecretId::Gemini, "  sk-test-123  ")
            .expect("valid key should be stored");
        assert_eq!(store.has_secret(ProviderSecretId::Gemini), Ok(true));
        assert_eq!(
            store.get_secret(ProviderSecretId::Gemini),
            Ok(Some("sk-test-123".to_string()))
        );

        store
            .delete_secret(ProviderSecretId::Gemini)
            .expect("delete should succeed");
        assert_eq!(store.has_secret(ProviderSecretId::Gemini), Ok(false));
        assert_eq!(store.get_secret(ProviderSecretId::Gemini), Ok(None));
        // Deleting a non-existent key is a safe no-op.
        assert_eq!(store.delete_secret(ProviderSecretId::Gemini), Ok(()));
    }

    #[test]
    fn test_provider_secret_id_serde_and_account_keys_align() {
        let cases = [
            (ProviderSecretId::OpenAi, "openai"),
            (ProviderSecretId::Gemini, "gemini"),
            (ProviderSecretId::Anthropic, "anthropic"),
            (ProviderSecretId::OpenRouter, "openrouter"),
            (ProviderSecretId::CustomLocal, "openai-compatible"),
            (ProviderSecretId::Tavily, "tavily"),
            (ProviderSecretId::Brave, "brave"),
        ];

        for (id, expected) in cases {
            assert_eq!(id.as_account_key(), expected);
            let serialized = serde_json::to_string(&id).expect("serialize should succeed");
            assert_eq!(serialized, format!("\"{expected}\""));
            let deserialized: ProviderSecretId =
                serde_json::from_str(&serialized).expect("deserialize should succeed");
            assert_eq!(deserialized, id);
        }
    }
}
