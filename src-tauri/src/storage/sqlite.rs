use std::path::Path;
use std::str::FromStr;
use std::sync::{Mutex, MutexGuard};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use super::migrations::run_migrations;
use super::{
    clamp_overlay_opacity, AppSettings, ChatRepository, ConversationSummary, MessageAttachment,
    MessageRole, NewMessage, SettingsRepository, StorageError, StoredMessage,
};
use crate::types::{
    ConversationLanguage, DockSide, MessageCitation, OrchestrationMode, ProviderId,
    WebSearchProviderId, WindowMode, WindowRect,
};

pub struct SqliteUserStorage {
    conn: Mutex<Connection>,
}

impl SqliteUserStorage {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|err| StorageError::Database(err.to_string()))?;
            }
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self, StorageError> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, StorageError> {
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        run_migrations(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>, StorageError> {
        self.conn.lock().map_err(|_| StorageError::LockPoisoned)
    }
}

fn parse_enum<T: FromStr<Err = String>>(value: String) -> Result<T, StorageError> {
    value.parse::<T>().map_err(StorageError::Serialization)
}

impl ChatRepository for SqliteUserStorage {
    fn list_conversations(&self) -> Result<Vec<ConversationSummary>, StorageError> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, title, created_at, updated_at
             FROM conversations
             ORDER BY updated_at DESC, rowid DESC",
        )?;

        let rows = stmt.query_map([], |row| {
            Ok(ConversationSummary {
                id: row.get(0)?,
                title: row.get(1)?,
                created_at: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })?;

        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    fn create_conversation(&self, title: &str) -> Result<ConversationSummary, StorageError> {
        let conn = self.lock_conn()?;
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO conversations (id, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![id, title, now, now],
        )?;

        Ok(ConversationSummary {
            id,
            title: title.to_string(),
            created_at: now.clone(),
            updated_at: now,
        })
    }

    fn get_messages(&self, conversation_id: &str) -> Result<Vec<StoredMessage>, StorageError> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, conversation_id, role, content, attachments_json, citations_json, created_at
             FROM messages
             WHERE conversation_id = ?1
             ORDER BY created_at ASC, rowid ASC",
        )?;

        let mut rows = stmt.query([conversation_id])?;
        let mut messages = Vec::new();
        while let Some(row) = rows.next()? {
            let role_raw: String = row.get(2)?;
            let attachments_raw: String = row.get(4)?;
            let citations_raw: String = row.get(5)?;
            let attachments: Vec<MessageAttachment> = serde_json::from_str(&attachments_raw)?;
            let citations: Vec<MessageCitation> = serde_json::from_str(&citations_raw)?;
            messages.push(StoredMessage {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                role: parse_enum::<MessageRole>(role_raw)?,
                content: row.get(3)?,
                attachments,
                citations,
                created_at: row.get(6)?,
            });
        }

        Ok(messages)
    }

    fn save_message(&self, msg: NewMessage) -> Result<StoredMessage, StorageError> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM conversations WHERE id = ?1",
                [&msg.conversation_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(StorageError::NotFound(format!(
                "conversation {}",
                msg.conversation_id
            )));
        }

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let attachments_json = serde_json::to_string(&msg.attachments)?;
        let citations_json = serde_json::to_string(&msg.citations)?;

        tx.execute(
            "INSERT INTO messages (
                id, conversation_id, role, content, attachments_json, citations_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                msg.conversation_id,
                msg.role.as_str(),
                msg.content,
                attachments_json,
                citations_json,
                now
            ],
        )?;
        tx.execute(
            "UPDATE conversations SET updated_at = ?1 WHERE id = ?2",
            params![now, msg.conversation_id],
        )?;
        tx.commit()?;

        Ok(StoredMessage {
            id,
            conversation_id: msg.conversation_id,
            role: msg.role,
            content: msg.content,
            attachments: msg.attachments,
            citations: msg.citations,
            created_at: now,
        })
    }

    fn delete_conversation(&self, conversation_id: &str) -> Result<(), StorageError> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM conversations WHERE id = ?1", [conversation_id])?;
        Ok(())
    }
}

impl SettingsRepository for SqliteUserStorage {
    fn get_settings(&self) -> Result<AppSettings, StorageError> {
        let conn = self.lock_conn()?;
        let row = conn
            .query_row(
                "SELECT window_mode, dock_side, overlay_opacity, toggle_hotkey,
                        screenshot_hotkey, conversation_language, active_provider,
                        active_model, ollama_base_url, openai_compatible_base_url,
                        rag_enabled, rag_vector_enabled, rag_manifest_url,
                        web_search_enabled, web_search_provider, orchestration_mode,
                        detached_bounds_json
                 FROM app_settings
                 WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, f64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, String>(8)?,
                        row.get::<_, String>(9)?,
                        row.get::<_, i64>(10)?,
                        row.get::<_, i64>(11)?,
                        row.get::<_, String>(12)?,
                        row.get::<_, i64>(13)?,
                        row.get::<_, String>(14)?,
                        row.get::<_, String>(15)?,
                        row.get::<_, Option<String>>(16)?,
                    ))
                },
            )
            .optional()?;

        let Some((
            window_mode,
            dock_side,
            overlay_opacity,
            toggle_hotkey,
            screenshot_hotkey,
            conversation_language,
            active_provider,
            active_model,
            ollama_base_url,
            openai_compatible_base_url,
            rag_enabled,
            rag_vector_enabled,
            rag_manifest_url,
            web_search_enabled,
            web_search_provider,
            orchestration_mode,
            detached_bounds_json,
        )) = row
        else {
            return Ok(AppSettings::default());
        };

        let detached_bounds = match detached_bounds_json {
            Some(raw) => Some(serde_json::from_str::<WindowRect>(&raw)?),
            None => None,
        };

        Ok(AppSettings {
            window_mode: parse_enum::<WindowMode>(window_mode)?,
            dock_side: parse_enum::<DockSide>(dock_side)?,
            overlay_opacity: clamp_overlay_opacity(overlay_opacity),
            toggle_hotkey,
            screenshot_hotkey,
            conversation_language: parse_enum::<ConversationLanguage>(conversation_language)?,
            active_provider: parse_enum::<ProviderId>(active_provider)?,
            active_model,
            ollama_base_url,
            openai_compatible_base_url,
            rag_enabled: rag_enabled != 0,
            rag_vector_enabled: rag_vector_enabled != 0,
            rag_manifest_url,
            web_search_enabled: web_search_enabled != 0,
            web_search_provider: parse_enum::<WebSearchProviderId>(web_search_provider)?,
            orchestration_mode: parse_enum::<OrchestrationMode>(orchestration_mode)?,
            detached_bounds,
        })
    }

    fn update_settings(&self, settings: &AppSettings) -> Result<(), StorageError> {
        let conn = self.lock_conn()?;
        let detached_bounds_json = settings
            .detached_bounds
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;

        conn.execute(
            "INSERT INTO app_settings (
                id, window_mode, dock_side, overlay_opacity, toggle_hotkey,
                screenshot_hotkey, conversation_language, active_provider,
                active_model, ollama_base_url, openai_compatible_base_url,
                rag_enabled, rag_vector_enabled, rag_manifest_url,
                web_search_enabled, web_search_provider, orchestration_mode,
                detached_bounds_json
             ) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
             ON CONFLICT(id) DO UPDATE SET
                window_mode = excluded.window_mode,
                dock_side = excluded.dock_side,
                overlay_opacity = excluded.overlay_opacity,
                toggle_hotkey = excluded.toggle_hotkey,
                screenshot_hotkey = excluded.screenshot_hotkey,
                conversation_language = excluded.conversation_language,
                active_provider = excluded.active_provider,
                active_model = excluded.active_model,
                ollama_base_url = excluded.ollama_base_url,
                openai_compatible_base_url = excluded.openai_compatible_base_url,
                rag_enabled = excluded.rag_enabled,
                rag_vector_enabled = excluded.rag_vector_enabled,
                rag_manifest_url = excluded.rag_manifest_url,
                web_search_enabled = excluded.web_search_enabled,
                web_search_provider = excluded.web_search_provider,
                orchestration_mode = excluded.orchestration_mode,
                detached_bounds_json = excluded.detached_bounds_json",
            params![
                settings.window_mode.as_str(),
                settings.dock_side.as_str(),
                clamp_overlay_opacity(settings.overlay_opacity),
                settings.toggle_hotkey,
                settings.screenshot_hotkey,
                settings.conversation_language.as_str(),
                settings.active_provider.as_str(),
                settings.active_model,
                settings.ollama_base_url,
                settings.openai_compatible_base_url,
                i64::from(settings.rag_enabled),
                i64::from(settings.rag_vector_enabled),
                settings.rag_manifest_url,
                i64::from(settings.web_search_enabled),
                settings.web_search_provider.as_str(),
                settings.orchestration_mode.as_str(),
                detached_bounds_json
            ],
        )?;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::migrations::run_migrations;
    use crate::storage::{MessageAttachment, MessageRole, DEFAULT_RAG_MANIFEST_URL};
    use crate::types::{
        CitationSourceType, ConversationLanguage, DockSide, MessageCitation, OrchestrationMode,
        ProviderId, WebSearchProviderId, WindowMode, WindowRect,
    };

    #[test]
    fn test_sqlite_migrations_are_idempotent() {
        let conn = Connection::open_in_memory().expect("in-memory connection should open");
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .expect("enable foreign keys");

        run_migrations(&conn).expect("first migration run should succeed");
        run_migrations(&conn).expect("second migration run should be idempotent");
    }

    #[test]
    fn test_conversation_and_message_crud_with_image_attachments() {
        let storage = SqliteUserStorage::open_in_memory().expect("storage should open");

        assert!(storage
            .list_conversations()
            .expect("list should succeed")
            .is_empty());

        let conv = storage
            .create_conversation("Build Check")
            .expect("create conversation should succeed");
        assert_eq!(conv.title, "Build Check");

        let attachment = MessageAttachment {
            mime_type: "image/png".to_string(),
            data_base64: "iVBORw0KGgo=".to_string(),
        };

        let user_msg = storage
            .save_message(NewMessage {
                conversation_id: conv.id.clone(),
                role: MessageRole::User,
                content: "Check this item".to_string(),
                attachments: vec![attachment.clone()],
                citations: vec![],
            })
            .expect("user message save should succeed");

        let assistant_msg = storage
            .save_message(NewMessage {
                conversation_id: conv.id.clone(),
                role: MessageRole::Assistant,
                content: "Looks solid for maps.".to_string(),
                attachments: vec![],
                citations: vec![],
            })
            .expect("assistant message save should succeed");

        let messages = storage
            .get_messages(&conv.id)
            .expect("get_messages should succeed");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].id, user_msg.id);
        assert_eq!(messages[0].role, MessageRole::User);
        assert_eq!(messages[0].attachments, vec![attachment]);
        assert_eq!(messages[1].id, assistant_msg.id);
        assert_eq!(messages[1].role, MessageRole::Assistant);
        assert!(messages[1].attachments.is_empty());

        let list = storage
            .list_conversations()
            .expect("list_conversations should succeed");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, conv.id);

        storage
            .delete_conversation(&conv.id)
            .expect("delete conversation should succeed");
        assert!(storage
            .list_conversations()
            .expect("list after delete should succeed")
            .is_empty());

        // Verify ON DELETE CASCADE actually removed child rows in SQLite.
        let count: i64 = storage
            .conn
            .lock()
            .expect("conn lock")
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE conversation_id = ?1",
                [&conv.id],
                |row| row.get(0),
            )
            .expect("count messages");
        assert_eq!(count, 0);
    }

    #[test]
    fn test_app_settings_defaults_and_roundtrip_never_contains_secret_fields() {
        let storage = SqliteUserStorage::open_in_memory().expect("storage should open");

        let defaults = storage.get_settings().expect("defaults should load");
        assert_eq!(defaults.window_mode, WindowMode::OverlayDrawer);
        assert_eq!(defaults.dock_side, DockSide::Right);
        assert_eq!(defaults.overlay_opacity, 0.95);
        assert_eq!(defaults.toggle_hotkey, "Alt+Space");
        assert_eq!(defaults.screenshot_hotkey, "Alt+S");
        assert_eq!(defaults.conversation_language, ConversationLanguage::PtBr);
        assert_eq!(defaults.active_provider, ProviderId::Ollama);
        assert_eq!(defaults.active_model, "qwen2.5vl:7b");
        assert_eq!(defaults.ollama_base_url, "http://127.0.0.1:11434");
        assert_eq!(
            defaults.openai_compatible_base_url,
            "http://127.0.0.1:1234/v1"
        );
        assert!(defaults.rag_enabled);
        assert!(!defaults.rag_vector_enabled);
        assert_eq!(defaults.rag_manifest_url, DEFAULT_RAG_MANIFEST_URL);
        assert!(!defaults.web_search_enabled);
        assert_eq!(
            defaults.web_search_provider,
            WebSearchProviderId::OfficialPoe2
        );
        assert_eq!(defaults.orchestration_mode, OrchestrationMode::Auto);
        assert_eq!(defaults.detached_bounds, None);

        let json_value = serde_json::to_value(&defaults).expect("serialize settings");
        let obj = json_value.as_object().expect("settings JSON is an object");
        let forbidden = ["apiKey", "api_key", "token", "secret"];
        for key in obj.keys() {
            let lower = key.to_ascii_lowercase();
            for marker in forbidden {
                assert!(
                    !lower.contains(&marker.to_ascii_lowercase()),
                    "AppSettings must not contain secret-like field: {key}"
                );
            }
        }
        assert_eq!(obj["windowMode"], "overlayDrawer");
        assert_eq!(obj["dockSide"], "right");
        assert_eq!(obj["conversationLanguage"], "pt-BR");

        // Ensure the SQLite table itself contains no secret-like columns.
        {
            let conn = storage.lock_conn().expect("conn lock");
            let mut stmt = conn
                .prepare("PRAGMA table_info(app_settings)")
                .expect("prepare pragma");
            let columns: Vec<String> = stmt
                .query_map([], |row| row.get(1))
                .expect("query pragma")
                .collect::<Result<_, _>>()
                .expect("collect column names");
            for col in columns {
                let lower = col.to_ascii_lowercase();
                for marker in forbidden {
                    assert!(
                        !lower.contains(&marker.to_ascii_lowercase()),
                        "app_settings table must not contain secret-like column: {col}"
                    );
                }
            }
        }

        let bounds = WindowRect {
            x: 1920,
            y: 40,
            width: 520,
            height: 820,
        };
        let updated = AppSettings {
            window_mode: WindowMode::Detached,
            dock_side: DockSide::Left,
            overlay_opacity: 0.1,
            toggle_hotkey: "Ctrl+Shift+Space".to_string(),
            screenshot_hotkey: "Ctrl+Shift+S".to_string(),
            conversation_language: ConversationLanguage::En,
            active_provider: ProviderId::OpenAiCompatible,
            active_model: "local-vision".to_string(),
            ollama_base_url: "http://127.0.0.1:11434".to_string(),
            openai_compatible_base_url: "http://127.0.0.1:8080/v1".to_string(),
            rag_enabled: false,
            rag_vector_enabled: true,
            rag_manifest_url: "https://example.com/manifest.json".to_string(),
            web_search_enabled: true,
            web_search_provider: WebSearchProviderId::Tavily,
            orchestration_mode: OrchestrationMode::DeterministicLight,
            detached_bounds: Some(bounds),
        };
        storage
            .update_settings(&updated)
            .expect("update_settings should succeed");

        let loaded = storage.get_settings().expect("get_settings should succeed");
        assert_eq!(loaded.window_mode, WindowMode::Detached);
        assert_eq!(loaded.dock_side, DockSide::Left);
        assert_eq!(loaded.overlay_opacity, 0.4);
        assert_eq!(loaded.toggle_hotkey, "Ctrl+Shift+Space");
        assert_eq!(loaded.screenshot_hotkey, "Ctrl+Shift+S");
        assert_eq!(loaded.conversation_language, ConversationLanguage::En);
        assert_eq!(loaded.active_provider, ProviderId::OpenAiCompatible);
        assert_eq!(loaded.active_model, "local-vision");
        assert_eq!(loaded.ollama_base_url, "http://127.0.0.1:11434");
        assert_eq!(
            loaded.openai_compatible_base_url,
            "http://127.0.0.1:8080/v1"
        );
        assert!(!loaded.rag_enabled);
        assert!(loaded.rag_vector_enabled);
        assert_eq!(loaded.rag_manifest_url, "https://example.com/manifest.json");
        assert!(loaded.web_search_enabled);
        assert_eq!(loaded.web_search_provider, WebSearchProviderId::Tavily);
        assert_eq!(
            loaded.orchestration_mode,
            OrchestrationMode::DeterministicLight
        );
        assert_eq!(loaded.detached_bounds, Some(bounds));

        let too_high = AppSettings {
            overlay_opacity: 1.8,
            ..loaded
        };
        storage
            .update_settings(&too_high)
            .expect("update_settings with high opacity should succeed");
        assert_eq!(
            storage
                .get_settings()
                .expect("get_settings after high clamp")
                .overlay_opacity,
            1.0
        );
    }

    #[test]
    fn test_migration_v2_adds_openai_compatible_base_url_with_default() {
        let conn = Connection::open_in_memory().expect("in-memory connection should open");
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE schema_migrations (
                 version INTEGER PRIMARY KEY,
                 applied_at TEXT NOT NULL
             );
             CREATE TABLE conversations (
                 id TEXT PRIMARY KEY,
                 title TEXT NOT NULL,
                 created_at TEXT NOT NULL,
                 updated_at TEXT NOT NULL
             );
             CREATE TABLE messages (
                 id TEXT PRIMARY KEY,
                 conversation_id TEXT NOT NULL,
                 role TEXT NOT NULL,
                 content TEXT NOT NULL,
                 attachments_json TEXT NOT NULL DEFAULT '[]',
                 created_at TEXT NOT NULL,
                 FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
             );
             CREATE TABLE app_settings (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 window_mode TEXT NOT NULL,
                 dock_side TEXT NOT NULL,
                 overlay_opacity REAL NOT NULL,
                 toggle_hotkey TEXT NOT NULL,
                 screenshot_hotkey TEXT NOT NULL,
                 conversation_language TEXT NOT NULL,
                 active_provider TEXT NOT NULL,
                 active_model TEXT NOT NULL,
                 ollama_base_url TEXT NOT NULL,
                 detached_bounds_json TEXT
             );
             INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z');
             INSERT INTO app_settings (
                 id, window_mode, dock_side, overlay_opacity, toggle_hotkey,
                 screenshot_hotkey, conversation_language, active_provider,
                 active_model, ollama_base_url, detached_bounds_json
             ) VALUES (
                 1, 'overlayDrawer', 'right', 0.9, 'Alt+Space', 'Alt+S',
                 'pt-BR', 'ollama', 'qwen2.5vl:7b', 'http://127.0.0.1:11434', NULL
             );",
        )
        .expect("seed v1 schema");

        run_migrations(&conn).expect("migration v2 should succeed");

        let storage = SqliteUserStorage {
            conn: Mutex::new(conn),
        };
        let loaded = storage.get_settings().expect("load migrated settings");
        assert_eq!(loaded.ollama_base_url, "http://127.0.0.1:11434");
        assert_eq!(
            loaded.openai_compatible_base_url,
            "http://127.0.0.1:1234/v1"
        );
    }

    #[test]
    fn test_migration_v3_adds_rag_web_orchestration_and_citations() {
        let conn = Connection::open_in_memory().expect("in-memory connection should open");
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE schema_migrations (
                 version INTEGER PRIMARY KEY,
                 applied_at TEXT NOT NULL
             );
             CREATE TABLE conversations (
                 id TEXT PRIMARY KEY,
                 title TEXT NOT NULL,
                 created_at TEXT NOT NULL,
                 updated_at TEXT NOT NULL
             );
             CREATE TABLE messages (
                 id TEXT PRIMARY KEY,
                 conversation_id TEXT NOT NULL,
                 role TEXT NOT NULL,
                 content TEXT NOT NULL,
                 attachments_json TEXT NOT NULL DEFAULT '[]',
                 created_at TEXT NOT NULL,
                 FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
             );
             CREATE TABLE app_settings (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 window_mode TEXT NOT NULL,
                 dock_side TEXT NOT NULL,
                 overlay_opacity REAL NOT NULL,
                 toggle_hotkey TEXT NOT NULL,
                 screenshot_hotkey TEXT NOT NULL,
                 conversation_language TEXT NOT NULL,
                 active_provider TEXT NOT NULL,
                 active_model TEXT NOT NULL,
                 ollama_base_url TEXT NOT NULL,
                 detached_bounds_json TEXT,
                 openai_compatible_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:1234/v1'
             );
             INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z');
             INSERT INTO schema_migrations (version, applied_at) VALUES (2, '2026-01-01T00:00:00Z');
             INSERT INTO app_settings (
                 id, window_mode, dock_side, overlay_opacity, toggle_hotkey,
                 screenshot_hotkey, conversation_language, active_provider,
                 active_model, ollama_base_url, detached_bounds_json, openai_compatible_base_url
             ) VALUES (
                 1, 'overlayDrawer', 'right', 0.9, 'Alt+Space', 'Alt+S',
                 'pt-BR', 'ollama', 'qwen2.5vl:7b', 'http://127.0.0.1:11434', NULL,
                 'http://127.0.0.1:1234/v1'
             );
             INSERT INTO conversations (id, title, created_at, updated_at)
             VALUES ('conv-v2', 'Legacy v2 Chat', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
             INSERT INTO messages (id, conversation_id, role, content, attachments_json, created_at)
             VALUES ('msg-v2', 'conv-v2', 'assistant', 'Legacy answer', '[]', '2026-01-01T00:01:00Z');",
        )
        .expect("seed v2 schema");

        run_migrations(&conn).expect("migration v3 should succeed");

        let storage = SqliteUserStorage {
            conn: Mutex::new(conn),
        };
        let loaded = storage.get_settings().expect("load v3 migrated settings");
        assert!(loaded.rag_enabled);
        assert!(!loaded.rag_vector_enabled);
        assert_eq!(loaded.rag_manifest_url, DEFAULT_RAG_MANIFEST_URL);
        assert!(!loaded.web_search_enabled);
        assert_eq!(
            loaded.web_search_provider,
            WebSearchProviderId::OfficialPoe2
        );
        assert_eq!(loaded.orchestration_mode, OrchestrationMode::Auto);

        let updated = AppSettings {
            rag_enabled: false,
            rag_vector_enabled: true,
            rag_manifest_url: "https://example.com/custom-manifest.json".to_string(),
            web_search_enabled: true,
            web_search_provider: WebSearchProviderId::Brave,
            orchestration_mode: OrchestrationMode::DeterministicLight,
            ..loaded
        };
        storage
            .update_settings(&updated)
            .expect("update migrated settings should succeed");
        let persisted = storage
            .get_settings()
            .expect("re-read updated settings should succeed");
        assert!(!persisted.rag_enabled);
        assert!(persisted.rag_vector_enabled);
        assert_eq!(
            persisted.rag_manifest_url,
            "https://example.com/custom-manifest.json"
        );
        assert!(persisted.web_search_enabled);
        assert_eq!(persisted.web_search_provider, WebSearchProviderId::Brave);
        assert_eq!(
            persisted.orchestration_mode,
            OrchestrationMode::DeterministicLight
        );

        let citations = vec![
            MessageCitation {
                source_type: CitationSourceType::Rag,
                title: "Spirit Mechanics".to_string(),
                url: None,
                category: Some("mechanics".to_string()),
            },
            MessageCitation {
                source_type: CitationSourceType::Web,
                title: "PoE2 Wiki: Spirit".to_string(),
                url: Some("https://www.poe2wiki.net/wiki/Spirit".to_string()),
                category: None,
            },
        ];

        let saved = storage
            .save_message(NewMessage {
                conversation_id: "conv-v2".to_string(),
                role: MessageRole::Assistant,
                content: "Spirit is reserved by persistent buffs.".to_string(),
                attachments: vec![],
                citations: citations.clone(),
            })
            .expect("save message with citations should succeed");
        assert_eq!(saved.citations, citations);

        let messages = storage
            .get_messages("conv-v2")
            .expect("get_messages should succeed");
        assert_eq!(messages.len(), 2);
        assert!(messages[0].citations.is_empty());
        assert_eq!(messages[1].citations, citations);
    }

    #[test]
    fn test_migration_v4_updates_default_manifest_url_and_preserves_custom_url() {
        fn seed_v3_with_manifest_url(manifest_url: &str) -> Connection {
            let conn = Connection::open_in_memory().expect("in-memory connection should open");
            conn.execute_batch(
                "PRAGMA foreign_keys = ON;
                 CREATE TABLE schema_migrations (
                     version INTEGER PRIMARY KEY,
                     applied_at TEXT NOT NULL
                 );
                 CREATE TABLE conversations (
                     id TEXT PRIMARY KEY,
                     title TEXT NOT NULL,
                     created_at TEXT NOT NULL,
                     updated_at TEXT NOT NULL
                 );
                 CREATE TABLE messages (
                     id TEXT PRIMARY KEY,
                     conversation_id TEXT NOT NULL,
                     role TEXT NOT NULL,
                     content TEXT NOT NULL,
                     attachments_json TEXT NOT NULL DEFAULT '[]',
                     citations_json TEXT NOT NULL DEFAULT '[]',
                     created_at TEXT NOT NULL,
                     FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                 );
                 CREATE TABLE app_settings (
                     id INTEGER PRIMARY KEY CHECK (id = 1),
                     window_mode TEXT NOT NULL,
                     dock_side TEXT NOT NULL,
                     overlay_opacity REAL NOT NULL,
                     toggle_hotkey TEXT NOT NULL,
                     screenshot_hotkey TEXT NOT NULL,
                     conversation_language TEXT NOT NULL,
                     active_provider TEXT NOT NULL,
                     active_model TEXT NOT NULL,
                     ollama_base_url TEXT NOT NULL,
                     detached_bounds_json TEXT,
                     openai_compatible_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:1234/v1',
                     rag_enabled INTEGER NOT NULL DEFAULT 1,
                     rag_vector_enabled INTEGER NOT NULL DEFAULT 0,
                     rag_manifest_url TEXT NOT NULL,
                     web_search_enabled INTEGER NOT NULL DEFAULT 0,
                     web_search_provider TEXT NOT NULL DEFAULT 'official-poe2',
                     orchestration_mode TEXT NOT NULL DEFAULT 'auto'
                 );
                 INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z');
                 INSERT INTO schema_migrations (version, applied_at) VALUES (2, '2026-01-01T00:00:00Z');
                 INSERT INTO schema_migrations (version, applied_at) VALUES (3, '2026-01-01T00:00:00Z');",
            )
            .expect("seed v3 schema");
            conn.execute(
                "INSERT INTO app_settings (
                     id, window_mode, dock_side, overlay_opacity, toggle_hotkey,
                     screenshot_hotkey, conversation_language, active_provider,
                     active_model, ollama_base_url, detached_bounds_json,
                     openai_compatible_base_url, rag_enabled, rag_vector_enabled,
                     rag_manifest_url, web_search_enabled, web_search_provider, orchestration_mode
                 ) VALUES (
                     1, 'overlayDrawer', 'right', 0.9, 'Alt+Space', 'Alt+S',
                     'pt-BR', 'ollama', 'qwen2.5vl:7b', 'http://127.0.0.1:11434', NULL,
                     'http://127.0.0.1:1234/v1', 1, 0, ?1, 0, 'official-poe2', 'auto'
                 )",
                [manifest_url],
            )
            .expect("insert v3 app_settings");
            conn
        }

        let old_default =
            "https://github.com/Gs-Toledo/exile-companion/releases/latest/download/manifest.json";
        let conn_default = seed_v3_with_manifest_url(old_default);
        run_migrations(&conn_default).expect("migration v4 should update old default URL");
        let storage_default = SqliteUserStorage {
            conn: Mutex::new(conn_default),
        };
        assert_eq!(
            storage_default
                .get_settings()
                .expect("load migrated default settings")
                .rag_manifest_url,
            DEFAULT_RAG_MANIFEST_URL
        );

        let custom_url = "https://mirror.example.com/poe2/manifest.json";
        let conn_custom = seed_v3_with_manifest_url(custom_url);
        run_migrations(&conn_custom).expect("migration v4 should preserve custom URL");
        let storage_custom = SqliteUserStorage {
            conn: Mutex::new(conn_custom),
        };
        assert_eq!(
            storage_custom
                .get_settings()
                .expect("load migrated custom settings")
                .rag_manifest_url,
            custom_url
        );
    }
}
