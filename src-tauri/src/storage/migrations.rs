use chrono::Utc;
use rusqlite::{Connection, OptionalExtension};

use super::StorageError;

const MIGRATION_001_INITIAL_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
    ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS app_settings (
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
"#;

const MIGRATION_002_OPENAI_COMPATIBLE_BASE_URL: &str = r#"
ALTER TABLE app_settings
    ADD COLUMN openai_compatible_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:1234/v1';
"#;

const MIGRATION_003_PHASE2_RAG_WEB_CITATIONS: &str = r#"
ALTER TABLE app_settings ADD COLUMN rag_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE app_settings ADD COLUMN rag_vector_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE app_settings ADD COLUMN rag_manifest_url TEXT NOT NULL DEFAULT 'https://github.com/Gs-Toledo/exile-companion/releases/latest/download/manifest.json';
ALTER TABLE app_settings ADD COLUMN web_search_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE app_settings ADD COLUMN web_search_provider TEXT NOT NULL DEFAULT 'official-poe2';
ALTER TABLE app_settings ADD COLUMN orchestration_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE messages ADD COLUMN citations_json TEXT NOT NULL DEFAULT '[]';
"#;

const MIGRATION_004_ROLLING_KNOWLEDGE_PACK_URL: &str = r#"
UPDATE app_settings
SET rag_manifest_url = 'https://github.com/Gs-Toledo/exile-companion/releases/download/knowledge-pack-latest/manifest.json'
WHERE rag_manifest_url = 'https://github.com/Gs-Toledo/exile-companion/releases/latest/download/manifest.json';
"#;

const MIGRATIONS: &[(i64, &str)] = &[
    (1, MIGRATION_001_INITIAL_SCHEMA),
    (2, MIGRATION_002_OPENAI_COMPATIBLE_BASE_URL),
    (3, MIGRATION_003_PHASE2_RAG_WEB_CITATIONS),
    (4, MIGRATION_004_ROLLING_KNOWLEDGE_PACK_URL),
];

pub fn run_migrations(conn: &Connection) -> Result<(), StorageError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );",
    )?;

    for (version, sql) in MIGRATIONS {
        let already_applied: Option<i64> = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = ?1",
                [version],
                |row| row.get(0),
            )
            .optional()?;

        if already_applied.is_none() {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(sql)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                rusqlite::params![version, Utc::now().to_rfc3339()],
            )?;
            tx.commit()?;
        }
    }

    Ok(())
}
