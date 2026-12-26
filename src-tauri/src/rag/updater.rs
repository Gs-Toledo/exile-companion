use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, TryLockError};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{KnowledgeStore, PackStatus, RagError, REQUIRED_KNOWLEDGE_TABLES};

const PACK_HTTP_USER_AGENT: &str = "ExileCompanion/0.1.0";
const PACK_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const HASH_BUFFER_SIZE: usize = 8192;
pub const MAX_PACK_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;

pub fn validate_https_url(url: &str) -> Result<(), RagError> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(RagError::Network("URL is empty".to_string()));
    }
    if !trimmed
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"https://"))
    {
        return Err(RagError::Network(format!(
            "Refusing non-HTTPS URL: {trimmed}"
        )));
    }
    Ok(())
}

fn copy_with_size_limit<R: Read, W: Write>(
    reader: R,
    writer: &mut W,
    max_bytes: u64,
) -> Result<u64, RagError> {
    let mut limited = reader.take(max_bytes.saturating_add(1));
    let copied = std::io::copy(&mut limited, writer)
        .map_err(|err| RagError::Network(err.to_string()))?;
    if copied > max_bytes {
        return Err(RagError::Network(format!(
            "Knowledge pack download exceeded maximum allowed size of {max_bytes} bytes"
        )));
    }
    Ok(copied)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackManifest {
    pub pack_version: String,
    pub patch_version: String,
    pub download_url: String,
    pub sha256: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub embedding_model: Option<String>,
    #[serde(default)]
    pub embedding_dim: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackUpdateInfo {
    pub update_available: bool,
    pub current_version: Option<String>,
    pub latest: PackManifest,
}

pub trait PackHttpFetcher: Send + Sync {
    fn fetch_text(&self, url: &str) -> Result<String, RagError>;
    fn download_to_path(&self, url: &str, dest: &Path) -> Result<(), RagError>;
}

pub struct ReqwestPackFetcher {
    client: reqwest::blocking::Client,
}

impl ReqwestPackFetcher {
    pub fn new() -> Result<Self, RagError> {
        let client = reqwest::blocking::Client::builder()
            .timeout(PACK_HTTP_TIMEOUT)
            .user_agent(PACK_HTTP_USER_AGENT)
            .build()
            .map_err(|err| RagError::Network(err.to_string()))?;
        Ok(Self { client })
    }

    fn send_get(&self, url: &str) -> Result<reqwest::blocking::Response, RagError> {
        let trimmed = url.trim();
        validate_https_url(trimmed)?;
        let response = self
            .client
            .get(trimmed)
            .send()
            .map_err(|err| RagError::Network(err.to_string()))?;
        validate_https_url(response.url().as_str())?;
        let status = response.status();
        if !status.is_success() {
            return Err(RagError::Network(format!(
                "HTTP {} while fetching {trimmed}",
                status.as_u16()
            )));
        }
        Ok(response)
    }
}

impl PackHttpFetcher for ReqwestPackFetcher {
    fn fetch_text(&self, url: &str) -> Result<String, RagError> {
        self.send_get(url)?
            .text()
            .map_err(|err| RagError::Network(err.to_string()))
    }

    fn download_to_path(&self, url: &str, dest: &Path) -> Result<(), RagError> {
        let response = self.send_get(url)?;
        ensure_parent_dir(dest)?;
        let mut file = File::create(dest).map_err(|err| RagError::Io(err.to_string()))?;
        let mut dest_guard = RemoveOnDrop::new(dest.to_path_buf());
        let copy_result = copy_with_size_limit(response, &mut file, MAX_PACK_DOWNLOAD_BYTES);
        let flush_result = file.flush().map_err(|err| RagError::Io(err.to_string()));
        drop(file);
        copy_result.and(flush_result)?;
        dest_guard.disarm();
        Ok(())
    }
}

fn ensure_parent_dir(path: &Path) -> Result<(), RagError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| RagError::Io(err.to_string()))?;
        }
    }
    Ok(())
}

fn sidecar_path(base: &Path, suffix: &str) -> PathBuf {
    let mut name = base.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn bytes_to_hex_lower(bytes: &[u8]) -> String {
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

struct RemoveOnDrop {
    path: PathBuf,
    active: bool,
}

impl RemoveOnDrop {
    fn new(path: PathBuf) -> Self {
        Self { path, active: true }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        if self.active {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub fn compute_file_sha256_hex(path: &Path) -> Result<String, RagError> {
    let mut file = File::open(path).map_err(|err| RagError::Io(err.to_string()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; HASH_BUFFER_SIZE];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|err| RagError::Io(err.to_string()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(bytes_to_hex_lower(&hasher.finalize()))
}

pub fn validate_knowledge_pack_schema(path: &Path) -> Result<(), RagError> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)?;

    let mut table_stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let existing_tables: HashSet<String> = table_stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<_, _>>()?;

    let missing_tables: Vec<&str> = REQUIRED_KNOWLEDGE_TABLES
        .iter()
        .copied()
        .filter(|table| !existing_tables.contains(*table))
        .collect();
    if !missing_tables.is_empty() {
        return Err(RagError::InvalidPackSchema(format!(
            "Missing required table(s): {}",
            missing_tables.join(", ")
        )));
    }

    let mut meta_stmt = conn.prepare(
        "SELECT key, value FROM pack_metadata WHERE key IN ('pack_version', 'patch_version')",
    )?;
    let mut pack_version: Option<String> = None;
    let mut patch_version: Option<String> = None;
    let rows = meta_stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (key, value) = row?;
        match key.as_str() {
            "pack_version" => pack_version = Some(value),
            "patch_version" => patch_version = Some(value),
            _ => {}
        }
    }

    let has_non_empty = |val: Option<&str>| val.is_some_and(|s| !s.trim().is_empty());
    if !has_non_empty(pack_version.as_deref()) || !has_non_empty(patch_version.as_deref()) {
        return Err(RagError::InvalidPackSchema(
            "pack_metadata must contain non-empty pack_version and patch_version".to_string(),
        ));
    }

    Ok(())
}

pub fn bootstrap_seed_pack_if_missing(
    seed_path: &Path,
    target_path: &Path,
) -> Result<bool, RagError> {
    if target_path.exists() {
        return Ok(false);
    }
    if !seed_path.exists() {
        return Ok(false);
    }
    ensure_parent_dir(target_path)?;
    let tmp_path = sidecar_path(target_path, ".tmp");
    let _ = fs::remove_file(&tmp_path);
    let mut tmp_guard = RemoveOnDrop::new(tmp_path.clone());

    {
        let mut src = File::open(seed_path).map_err(|err| RagError::Io(err.to_string()))?;
        let mut dst = File::create(&tmp_path).map_err(|err| RagError::Io(err.to_string()))?;
        std::io::copy(&mut src, &mut dst).map_err(|err| RagError::Io(err.to_string()))?;
        dst.flush().map_err(|err| RagError::Io(err.to_string()))?;
        dst.sync_all().map_err(|err| RagError::Io(err.to_string()))?;
    }

    fs::rename(&tmp_path, target_path).map_err(|err| RagError::Io(err.to_string()))?;
    tmp_guard.disarm();
    Ok(true)
}

fn swap_pack_files(db_path: &Path, tmp_path: &Path, bak_path: &Path) -> Result<(), RagError> {
    let had_existing = db_path.exists();
    if had_existing {
        if bak_path.exists() {
            fs::remove_file(bak_path).map_err(|err| RagError::Io(err.to_string()))?;
        }
        fs::rename(db_path, bak_path).map_err(|err| RagError::Io(err.to_string()))?;
    }

    if let Err(err) = fs::rename(tmp_path, db_path) {
        if had_existing {
            let _ = fs::rename(bak_path, db_path);
        }
        return Err(RagError::Io(err.to_string()));
    }

    if had_existing {
        let _ = fs::remove_file(bak_path);
    }
    Ok(())
}

pub struct KnowledgePackUpdater {
    db_path: PathBuf,
    fetcher: Arc<dyn PackHttpFetcher>,
    store: Arc<dyn KnowledgeStore>,
    install_lock: Mutex<()>,
}

impl KnowledgePackUpdater {
    pub fn new(
        db_path: PathBuf,
        fetcher: Arc<dyn PackHttpFetcher>,
        store: Arc<dyn KnowledgeStore>,
    ) -> Self {
        Self {
            db_path,
            fetcher,
            store,
            install_lock: Mutex::new(()),
        }
    }

    pub fn check_update(&self, manifest_url: &str) -> Result<PackUpdateInfo, RagError> {
        let url = manifest_url.trim();
        if url.is_empty() {
            return Err(RagError::Network("Pack manifest URL is empty".to_string()));
        }
        validate_https_url(url)?;
        let raw = self.fetcher.fetch_text(url)?;
        let latest: PackManifest = serde_json::from_str(&raw)
            .map_err(|err| RagError::Network(format!("Invalid pack manifest JSON: {err}")))?;
        let current_version = self.store.status()?.pack_version;
        let update_available = current_version.as_deref() != Some(latest.pack_version.as_str());
        Ok(PackUpdateInfo {
            update_available,
            current_version,
            latest,
        })
    }

    pub fn download_and_install(&self, manifest: &PackManifest) -> Result<PackStatus, RagError> {
        let _install_guard = self.install_lock.try_lock().map_err(|err| match err {
            TryLockError::WouldBlock => {
                RagError::Io("Knowledge pack update already in progress".to_string())
            }
            TryLockError::Poisoned(_) => RagError::LockPoisoned,
        })?;

        validate_https_url(&manifest.download_url)?;
        if manifest.size_bytes > MAX_PACK_DOWNLOAD_BYTES {
            return Err(RagError::Network(format!(
                "Knowledge pack size ({} bytes) exceeds maximum allowed size of {MAX_PACK_DOWNLOAD_BYTES} bytes",
                manifest.size_bytes
            )));
        }

        ensure_parent_dir(&self.db_path)?;
        let tmp_path = sidecar_path(&self.db_path, ".tmp");
        let bak_path = sidecar_path(&self.db_path, ".bak");
        let _ = fs::remove_file(&tmp_path);
        let mut tmp_guard = RemoveOnDrop::new(tmp_path.clone());

        self.fetcher
            .download_to_path(manifest.download_url.trim(), &tmp_path)?;

        let actual_size = fs::metadata(&tmp_path)
            .map_err(|err| RagError::Io(err.to_string()))?
            .len();
        if actual_size > MAX_PACK_DOWNLOAD_BYTES {
            return Err(RagError::Network(format!(
                "Downloaded knowledge pack ({actual_size} bytes) exceeds maximum allowed size of {MAX_PACK_DOWNLOAD_BYTES} bytes"
            )));
        }
        if manifest.size_bytes > 0 && actual_size != manifest.size_bytes {
            return Err(RagError::Network(format!(
                "Knowledge pack size mismatch: expected {} bytes, got {actual_size} bytes",
                manifest.size_bytes
            )));
        }

        let actual = compute_file_sha256_hex(&tmp_path)?;
        let expected = manifest.sha256.trim().to_ascii_lowercase();
        if actual != expected {
            return Err(RagError::ChecksumMismatch { expected, actual });
        }

        validate_knowledge_pack_schema(&tmp_path)?;

        self.store.close_handle()?;
        let swap_result = swap_pack_files(&self.db_path, &tmp_path, &bak_path);
        if swap_result.is_ok() {
            tmp_guard.disarm();
        }
        let reload_result = self.store.reload();
        swap_result?;
        reload_result?;
        self.store.status()
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    use rusqlite::{params, Connection};
    use sha2::{Digest, Sha256};
    use uuid::Uuid;

    use super::{
        bootstrap_seed_pack_if_missing, copy_with_size_limit, sidecar_path, validate_https_url,
        KnowledgePackUpdater, PackHttpFetcher, PackManifest, ReqwestPackFetcher,
        MAX_PACK_DOWNLOAD_BYTES,
    };
    use crate::rag::sqlite_store::SqliteKnowledgeStore;
    use crate::rag::{KnowledgeSearchQuery, KnowledgeStore, QueryEmbedder, RagError};

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("exile-companion-updater-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).expect("temp dir should be created");
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    struct StubEmbedder;

    impl QueryEmbedder for StubEmbedder {
        fn model_id(&self) -> &str {
            "fake/stub-embedder"
        }

        fn dimensions(&self) -> usize {
            3
        }

        fn embed_query(&self, _query: &str) -> Result<Vec<f32>, RagError> {
            Err(RagError::Embedder("unused in updater tests".to_string()))
        }
    }

    struct MockPackFetcher {
        manifest_json: Mutex<String>,
        payload: Mutex<Vec<u8>>,
    }

    impl MockPackFetcher {
        fn new(manifest_json: String, payload: Vec<u8>) -> Self {
            Self {
                manifest_json: Mutex::new(manifest_json),
                payload: Mutex::new(payload),
            }
        }

        fn set_manifest_json(&self, json: String) {
            *self.manifest_json.lock().expect("manifest lock") = json;
        }
    }

    impl PackHttpFetcher for MockPackFetcher {
        fn fetch_text(&self, _url: &str) -> Result<String, RagError> {
            Ok(self.manifest_json.lock().expect("manifest lock").clone())
        }

        fn download_to_path(&self, _url: &str, dest: &Path) -> Result<(), RagError> {
            if let Some(parent) = dest.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent).map_err(|err| RagError::Io(err.to_string()))?;
                }
            }
            let bytes = self.payload.lock().expect("payload lock").clone();
            std::fs::write(dest, bytes).map_err(|err| RagError::Io(err.to_string()))
        }
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        let digest = Sha256::digest(bytes);
        super::bytes_to_hex_lower(&digest)
    }

    fn seed_valid_pack(path: &Path, pack_version: &str, patch_version: &str, chunk_text: &str) {
        let conn = Connection::open(path).expect("seed sqlite should open");
        conn.execute_batch(
            "CREATE TABLE pack_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE chunks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                category TEXT NOT NULL,
                entity_name TEXT,
                patch TEXT NOT NULL,
                source_url TEXT
            );
            CREATE VIRTUAL TABLE chunks_fts USING fts5(
                chunk_id UNINDEXED,
                title,
                entity_name,
                content,
                category,
                tokenize='unicode61'
            );
            CREATE TABLE chunk_embeddings (
                chunk_id TEXT PRIMARY KEY,
                vector BLOB NOT NULL
            );
            CREATE TABLE passive_nodes (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                node_type TEXT NOT NULL,
                stats_json TEXT NOT NULL,
                description TEXT
            );
            CREATE TABLE item_bases (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                item_class TEXT NOT NULL,
                implicit_mods_json TEXT NOT NULL,
                requirements_json TEXT NOT NULL
            );
            CREATE TABLE mod_pools (
                id TEXT PRIMARY KEY,
                mod_group TEXT NOT NULL,
                affix_type TEXT NOT NULL,
                item_class TEXT NOT NULL,
                tier INTEGER NOT NULL,
                min_ilvl INTEGER NOT NULL,
                text TEXT NOT NULL,
                tags_json TEXT NOT NULL
            );
            CREATE TABLE skill_gems (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                gem_type TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                spirit_cost INTEGER,
                description TEXT NOT NULL
            );",
        )
        .expect("schema creation should succeed");

        for (k, v) in [
            ("pack_version", pack_version),
            ("patch_version", patch_version),
            ("embedding_model", "fake/stub-embedder"),
            ("embedding_dim", "3"),
        ] {
            conn.execute(
                "INSERT INTO pack_metadata (key, value) VALUES (?1, ?2)",
                params![k, v],
            )
            .expect("metadata insert");
        }

        let chunk_id = format!("chunk-{pack_version}");
        conn.execute(
            "INSERT INTO chunks (id, title, content, category, entity_name, patch, source_url)
             VALUES (?1, ?2, ?3, 'mechanics', 'Spirit', ?4, NULL)",
            params![chunk_id, format!("Pack {pack_version}"), chunk_text, patch_version],
        )
        .expect("chunk insert");
        conn.execute(
            "INSERT INTO chunks_fts (chunk_id, title, entity_name, content, category)
             VALUES (?1, ?2, 'Spirit', ?3, 'mechanics')",
            params![chunk_id, format!("Pack {pack_version}"), chunk_text],
        )
        .expect("fts insert");
    }

    fn make_manifest(pack_version: &str, patch_version: &str, sha256: String, size: u64) -> PackManifest {
        PackManifest {
            pack_version: pack_version.to_string(),
            patch_version: patch_version.to_string(),
            download_url: "https://example.com/knowledge.sqlite".to_string(),
            sha256,
            size_bytes: size,
            embedding_model: Some("fake/stub-embedder".to_string()),
            embedding_dim: Some(3),
        }
    }

    fn assert_v1_intact(store: &SqliteKnowledgeStore, expected_token: &str) {
        let status = store.status().expect("status should succeed");
        assert!(status.installed);
        assert_eq!(status.pack_version.as_deref(), Some("1.0.0"));
        assert_eq!(status.patch_version.as_deref(), Some("0.2.0"));
        let result = store
            .search(&KnowledgeSearchQuery {
                query: expected_token.to_string(),
                category: None,
                limit: 5,
                use_vectors: false,
            })
            .expect("v1 pack should remain queryable");
        assert_eq!(result.chunks.len(), 1);
        assert_eq!(result.chunks[0].id, "chunk-1.0.0");
    }

    #[test]
    fn test_updater_rejects_sha256_mismatch_and_preserves_existing_pack() {
        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha spirit mechanics");

        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );
        let bad_bytes = b"corrupted pack bytes".to_vec();
        let expected_hex = sha256_hex(b"expected genuine pack bytes");
        let actual_hex = sha256_hex(&bad_bytes);
        let manifest = make_manifest("2.0.0", "0.3.0", expected_hex.clone(), bad_bytes.len() as u64);

        let fetcher = Arc::new(MockPackFetcher::new(String::new(), bad_bytes));
        let updater = KnowledgePackUpdater::new(db_path.clone(), fetcher, store.clone());

        let err = updater
            .download_and_install(&manifest)
            .expect_err("mismatched checksum must be rejected");
        match err {
            RagError::ChecksumMismatch { expected, actual } => {
                assert_eq!(expected, expected_hex);
                assert_eq!(actual, actual_hex);
            }
            other => panic!("expected ChecksumMismatch, got {other:?}"),
        }

        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");
    }

    #[test]
    fn test_updater_rejects_invalid_sqlite_schema_and_preserves_existing_pack() {
        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha spirit mechanics");

        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );

        // Case A: valid SQLite missing required tables.
        let incomplete_path = temp.path.join("incomplete.sqlite");
        {
            let conn = Connection::open(&incomplete_path).expect("create incomplete sqlite");
            conn.execute_batch(
                "CREATE TABLE pack_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO pack_metadata (key, value) VALUES ('pack_version', '2.0.0');
                 INSERT INTO pack_metadata (key, value) VALUES ('patch_version', '0.3.0');",
            )
            .expect("seed incomplete table");
        }
        let incomplete_bytes = std::fs::read(&incomplete_path).expect("read incomplete bytes");
        let incomplete_manifest = make_manifest(
            "2.0.0",
            "0.3.0",
            sha256_hex(&incomplete_bytes),
            incomplete_bytes.len() as u64,
        );
        let updater = KnowledgePackUpdater::new(
            db_path.clone(),
            Arc::new(MockPackFetcher::new(String::new(), incomplete_bytes)),
            store.clone(),
        );
        let err = updater
            .download_and_install(&incomplete_manifest)
            .expect_err("incomplete schema must be rejected");
        assert!(
            matches!(err, RagError::InvalidPackSchema(_)),
            "expected InvalidPackSchema, got {err:?}"
        );
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");

        // Case B: HTML error page with valid SHA-256.
        let html_bytes = b"<html><body>502 Bad Gateway</body></html>".to_vec();
        let html_manifest = make_manifest(
            "2.0.0",
            "0.3.0",
            sha256_hex(&html_bytes),
            html_bytes.len() as u64,
        );
        let html_updater = KnowledgePackUpdater::new(
            db_path.clone(),
            Arc::new(MockPackFetcher::new(String::new(), html_bytes)),
            store.clone(),
        );
        let html_err = html_updater
            .download_and_install(&html_manifest)
            .expect_err("HTML bytes must be rejected");
        assert!(
            matches!(html_err, RagError::InvalidPackSchema(_) | RagError::Sqlite(_)),
            "expected InvalidPackSchema or Sqlite, got {html_err:?}"
        );
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");

        // Case C: all required tables present, but pack_version is empty.
        let empty_meta_path = temp.path.join("empty-meta.sqlite");
        seed_valid_pack(&empty_meta_path, "   ", "0.3.0", "beta mechanics");
        let empty_meta_bytes = std::fs::read(&empty_meta_path).expect("read empty-meta bytes");
        let empty_meta_manifest = make_manifest(
            "2.0.0",
            "0.3.0",
            sha256_hex(&empty_meta_bytes),
            empty_meta_bytes.len() as u64,
        );
        let meta_updater = KnowledgePackUpdater::new(
            db_path.clone(),
            Arc::new(MockPackFetcher::new(String::new(), empty_meta_bytes)),
            store.clone(),
        );
        let meta_err = meta_updater
            .download_and_install(&empty_meta_manifest)
            .expect_err("empty pack_version must be rejected");
        assert!(
            matches!(meta_err, RagError::InvalidPackSchema(_)),
            "expected InvalidPackSchema, got {meta_err:?}"
        );
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");
    }

    #[test]
    fn test_updater_installs_valid_pack_atomically_and_reloads_store() {
        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha old mechanics");

        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );
        assert_v1_intact(&store, "alpha");

        let v2_stage = temp.path.join("v2-stage.sqlite");
        seed_valid_pack(&v2_stage, "2.0.0", "0.3.0", "omega updated mechanics");
        let v2_bytes = std::fs::read(&v2_stage).expect("read v2 pack bytes");
        let uppercase_sha = sha256_hex(&v2_bytes).to_ascii_uppercase();
        let manifest = make_manifest("2.0.0", "0.3.0", uppercase_sha, v2_bytes.len() as u64);

        let updater = KnowledgePackUpdater::new(
            db_path.clone(),
            Arc::new(MockPackFetcher::new(String::new(), v2_bytes)),
            store.clone(),
        );
        let status = updater
            .download_and_install(&manifest)
            .expect("valid v2 pack should swap cleanly on Windows");
        assert!(status.installed);
        assert_eq!(status.pack_version.as_deref(), Some("2.0.0"));
        assert_eq!(status.patch_version.as_deref(), Some("0.3.0"));
        assert_eq!(status.chunk_count, 1);

        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert!(!sidecar_path(&db_path, ".bak").exists());

        let v2_hits = store
            .search(&KnowledgeSearchQuery {
                query: "omega".to_string(),
                category: None,
                limit: 5,
                use_vectors: false,
            })
            .expect("reloaded v2 search should succeed");
        assert_eq!(v2_hits.chunks.len(), 1);
        assert_eq!(v2_hits.chunks[0].id, "chunk-2.0.0");

        let old_hits = store
            .search(&KnowledgeSearchQuery {
                query: "alpha".to_string(),
                category: None,
                limit: 5,
                use_vectors: false,
            })
            .expect("old term search should succeed");
        assert!(old_hits.chunks.is_empty());
    }

    #[test]
    fn test_check_update_reports_available_only_when_version_differs() {
        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha spirit mechanics");

        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );

        let same_manifest = serde_json::to_string(&make_manifest(
            "1.0.0",
            "0.2.0",
            "deadbeef".to_string(),
            123,
        ))
        .expect("serialize same manifest");
        let fetcher = Arc::new(MockPackFetcher::new(same_manifest, Vec::new()));
        let updater = KnowledgePackUpdater::new(db_path, fetcher.clone(), store);

        let same_info = updater
            .check_update("https://example.com/manifest.json")
            .expect("same-version check should succeed");
        assert!(!same_info.update_available);
        assert_eq!(same_info.current_version.as_deref(), Some("1.0.0"));
        assert_eq!(same_info.latest.pack_version, "1.0.0");

        let newer_manifest = serde_json::to_string(&make_manifest(
            "1.1.0",
            "0.2.1",
            "cafebabe".to_string(),
            456,
        ))
        .expect("serialize newer manifest");
        fetcher.set_manifest_json(newer_manifest);

        let newer_info = updater
            .check_update("https://example.com/manifest.json")
            .expect("newer-version check should succeed");
        assert!(newer_info.update_available);
        assert_eq!(newer_info.current_version.as_deref(), Some("1.0.0"));
        assert_eq!(newer_info.latest.pack_version, "1.1.0");
    }

    #[test]
    fn test_bootstrap_seed_pack_copies_only_when_target_missing() {
        let temp = TempDir::new();
        let seed_path = temp.path.join("seed.sqlite");
        let target_path = temp.path.join("nested").join("knowledge.sqlite");

        // Neither exists yet.
        assert!(
            !bootstrap_seed_pack_if_missing(&seed_path, &target_path)
                .expect("missing seed and target should return Ok(false)")
        );
        assert!(!target_path.exists());

        // Seed exists, target missing -> copies and creates parent directory.
        std::fs::write(&seed_path, b"seed-bytes-v1").expect("write seed");
        assert!(
            bootstrap_seed_pack_if_missing(&seed_path, &target_path)
                .expect("existing seed with missing target should return Ok(true)")
        );
        assert_eq!(
            std::fs::read(&target_path).expect("read copied target"),
            b"seed-bytes-v1"
        );
        assert!(!sidecar_path(&target_path, ".tmp").exists());

        // Target already exists -> never overwritten even if seed changes.
        std::fs::write(&target_path, b"user-updated-v2").expect("write updated target");
        std::fs::write(&seed_path, b"seed-bytes-v3").expect("update seed");
        assert!(
            !bootstrap_seed_pack_if_missing(&seed_path, &target_path)
                .expect("existing target should return Ok(false)")
        );
        assert_eq!(
            std::fs::read(&target_path).expect("read preserved target"),
            b"user-updated-v2"
        );
        assert!(!sidecar_path(&target_path, ".tmp").exists());
    }

    #[test]
    fn test_updater_rejects_non_https_manifest_and_download_urls() {
        assert!(validate_https_url("https://example.com/manifest.json").is_ok());
        assert!(validate_https_url("  HTTPS://example.com/manifest.json ").is_ok());
        for bad in [
            "",
            "   ",
            "http://example.com/manifest.json",
            "HTTP://example.com/manifest.json",
            "ftp://example.com/pack.sqlite",
            "file:///C:/pack.sqlite",
            "éééééééé",
        ] {
            assert!(
                matches!(validate_https_url(bad), Err(RagError::Network(_))),
                "expected non-HTTPS rejection for {bad:?}"
            );
        }

        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha spirit mechanics");
        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );

        struct PanicFetcher;
        impl PackHttpFetcher for PanicFetcher {
            fn fetch_text(&self, _url: &str) -> Result<String, RagError> {
                panic!("fetcher must not be called for non-HTTPS manifest URL");
            }
            fn download_to_path(&self, _url: &str, _dest: &Path) -> Result<(), RagError> {
                panic!("fetcher must not be called for non-HTTPS download URL");
            }
        }

        let updater = KnowledgePackUpdater::new(db_path.clone(), Arc::new(PanicFetcher), store.clone());

        let manifest_err = updater
            .check_update("http://example.com/manifest.json")
            .expect_err("http manifest URL must be rejected");
        assert!(matches!(manifest_err, RagError::Network(_)));

        let mut http_manifest = make_manifest("2.0.0", "0.3.0", "deadbeef".to_string(), 10);
        http_manifest.download_url = "http://example.com/knowledge.sqlite".to_string();
        let dl_err = updater
            .download_and_install(&http_manifest)
            .expect_err("http download URL must be rejected");
        assert!(matches!(dl_err, RagError::Network(_)));
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");

        let real_fetcher = ReqwestPackFetcher::new().expect("reqwest fetcher should build");
        assert!(matches!(
            real_fetcher.fetch_text("http://example.com/manifest.json"),
            Err(RagError::Network(_))
        ));
        let dest = temp.path.join("never-created.sqlite");
        assert!(matches!(
            real_fetcher.download_to_path("http://example.com/pack.sqlite", &dest),
            Err(RagError::Network(_))
        ));
        assert!(!dest.exists());
    }

    #[test]
    fn test_updater_rejects_size_mismatch_and_oversized_download_preserving_v1() {
        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha spirit mechanics");
        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );

        let v2_stage = temp.path.join("v2-stage.sqlite");
        seed_valid_pack(&v2_stage, "2.0.0", "0.3.0", "omega updated mechanics");
        let v2_bytes = std::fs::read(&v2_stage).expect("read v2 bytes");
        let wrong_size_manifest = make_manifest(
            "2.0.0",
            "0.3.0",
            sha256_hex(&v2_bytes),
            v2_bytes.len() as u64 + 1,
        );

        let updater = KnowledgePackUpdater::new(
            db_path.clone(),
            Arc::new(MockPackFetcher::new(String::new(), v2_bytes)),
            store.clone(),
        );
        let size_err = updater
            .download_and_install(&wrong_size_manifest)
            .expect_err("size mismatch must be rejected");
        assert!(
            matches!(size_err, RagError::Network(ref msg) if msg.contains("size mismatch")),
            "expected size mismatch Network error, got {size_err:?}"
        );
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");

        let oversized_manifest = make_manifest(
            "2.0.0",
            "0.3.0",
            "deadbeef".to_string(),
            MAX_PACK_DOWNLOAD_BYTES + 1,
        );
        let cap_err = updater
            .download_and_install(&oversized_manifest)
            .expect_err("oversized manifest must be rejected");
        assert!(
            matches!(cap_err, RagError::Network(ref msg) if msg.contains("maximum allowed size")),
            "expected max size Network error, got {cap_err:?}"
        );
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert_v1_intact(&store, "alpha");

        let mut ok_out = Vec::new();
        assert_eq!(copy_with_size_limit(&b"12345"[..], &mut ok_out, 5).unwrap(), 5);
        assert_eq!(ok_out, b"12345");

        let mut over_out = Vec::new();
        assert!(matches!(
            copy_with_size_limit(&b"123456"[..], &mut over_out, 5),
            Err(RagError::Network(ref msg)) if msg.contains("maximum allowed size")
        ));
    }

    #[test]
    fn test_updater_rejects_concurrent_install_without_touching_tmp() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;
        use std::time::Duration;

        struct GateFetcher {
            calls: AtomicUsize,
            v2_bytes: Vec<u8>,
            follow_up_bytes: Mutex<Option<Vec<u8>>>,
            entered_tx: Mutex<Option<mpsc::Sender<()>>>,
            release_rx: Mutex<mpsc::Receiver<()>>,
        }

        impl PackHttpFetcher for GateFetcher {
            fn fetch_text(&self, _url: &str) -> Result<String, RagError> {
                Err(RagError::Network("unused".to_string()))
            }

            fn download_to_path(&self, _url: &str, dest: &Path) -> Result<(), RagError> {
                let call_idx = self.calls.fetch_add(1, Ordering::SeqCst);
                if call_idx == 0 {
                    std::fs::write(dest, &self.v2_bytes)
                        .map_err(|err| RagError::Io(err.to_string()))?;
                    if let Some(tx) = self.entered_tx.lock().expect("tx lock").take() {
                        let _ = tx.send(());
                    }
                    let _ = self
                        .release_rx
                        .lock()
                        .expect("rx lock")
                        .recv_timeout(Duration::from_secs(5));
                    Ok(())
                } else if let Some(bytes) = self.follow_up_bytes.lock().expect("bytes lock").take()
                {
                    std::fs::write(dest, bytes).map_err(|err| RagError::Io(err.to_string()))
                } else {
                    std::fs::write(dest, b"overwritten-by-concurrent-install")
                        .map_err(|err| RagError::Io(err.to_string()))
                }
            }
        }

        let temp = TempDir::new();
        let db_path = temp.path.join("knowledge.sqlite");
        seed_valid_pack(&db_path, "1.0.0", "0.2.0", "alpha old mechanics");
        let store = Arc::new(
            SqliteKnowledgeStore::new(db_path.clone(), Arc::new(StubEmbedder))
                .expect("store should open v1"),
        );

        let v2_stage = temp.path.join("v2-stage.sqlite");
        seed_valid_pack(&v2_stage, "2.0.0", "0.3.0", "omega updated mechanics");
        let v2_bytes = std::fs::read(&v2_stage).expect("read v2 pack bytes");
        let v2_manifest = make_manifest("2.0.0", "0.3.0", sha256_hex(&v2_bytes), v2_bytes.len() as u64);

        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let fetcher = Arc::new(GateFetcher {
            calls: AtomicUsize::new(0),
            v2_bytes: v2_bytes.clone(),
            follow_up_bytes: Mutex::new(None),
            entered_tx: Mutex::new(Some(entered_tx)),
            release_rx: Mutex::new(release_rx),
        });
        let updater = Arc::new(KnowledgePackUpdater::new(
            db_path.clone(),
            fetcher.clone(),
            store.clone(),
        ));

        let updater_t1 = Arc::clone(&updater);
        let manifest_t1 = v2_manifest.clone();
        let handle = std::thread::spawn(move || updater_t1.download_and_install(&manifest_t1));

        entered_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("first install should enter download_to_path");

        let second_manifest = make_manifest(
            "3.0.0",
            "0.4.0",
            sha256_hex(b"other"),
            5,
        );
        let second_err = updater
            .download_and_install(&second_manifest)
            .expect_err("concurrent install must be rejected");
        match second_err {
            RagError::Io(msg) => assert!(
                msg.contains("already in progress"),
                "unexpected Io error message: {msg}"
            ),
            other => panic!("expected RagError::Io('...already in progress...'), got {other:?}"),
        }

        // Only the first install should have touched the fetcher or .tmp file.
        assert_eq!(fetcher.calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            std::fs::read(sidecar_path(&db_path, ".tmp")).expect(".tmp should remain intact"),
            v2_bytes
        );

        release_tx.send(()).expect("release first install");
        let status = handle
            .join()
            .expect("first install thread should not panic")
            .expect("first install should succeed cleanly");
        assert!(status.installed);
        assert_eq!(status.pack_version.as_deref(), Some("2.0.0"));
        assert!(!sidecar_path(&db_path, ".tmp").exists());
        assert!(!sidecar_path(&db_path, ".bak").exists());

        let v2_hits = store
            .search(&KnowledgeSearchQuery {
                query: "omega".to_string(),
                category: None,
                limit: 5,
                use_vectors: false,
            })
            .expect("reloaded v2 search should succeed");
        assert_eq!(v2_hits.chunks.len(), 1);
        assert_eq!(v2_hits.chunks[0].id, "chunk-2.0.0");

        // Lock must be released after completion so a later install on the same updater succeeds.
        let v3_stage = temp.path.join("v3-stage.sqlite");
        seed_valid_pack(&v3_stage, "3.0.0", "0.4.0", "sigma newest mechanics");
        let v3_bytes = std::fs::read(&v3_stage).expect("read v3 pack bytes");
        let v3_manifest =
            make_manifest("3.0.0", "0.4.0", sha256_hex(&v3_bytes), v3_bytes.len() as u64);
        *fetcher.follow_up_bytes.lock().expect("bytes lock") = Some(v3_bytes);
        let follow_up_status = updater
            .download_and_install(&v3_manifest)
            .expect("follow-up install on same updater should succeed");
        assert_eq!(follow_up_status.pack_version.as_deref(), Some("3.0.0"));
    }
}
