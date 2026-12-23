use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::{params, params_from_iter, types::Value, Connection, OpenFlags};

use super::hybrid::{cosine_similarity, decode_f32_le_blob, fuse_rrf, DEFAULT_RRF_K};
use super::query_sanitizer::sanitize_fts5_query;
use super::{
    EntityLookupResult, ItemBaseRecord, KnowledgeChunk, KnowledgeSearchQuery,
    KnowledgeSearchResult, KnowledgeStore, ModPoolRecord, PackStatus, PassiveNodeRecord,
    QueryEmbedder, RagError, SearchMode, SkillGemRecord,
};

struct PackMetadata {
    pack_version: Option<String>,
    patch_version: Option<String>,
    embedding_model: Option<String>,
    embedding_dim: Option<usize>,
}

pub struct SqliteKnowledgeStore {
    db_path: PathBuf,
    embedder: Arc<dyn QueryEmbedder>,
    conn: Mutex<Option<Connection>>,
}

impl SqliteKnowledgeStore {
    pub fn new(db_path: PathBuf, embedder: Arc<dyn QueryEmbedder>) -> Result<Self, RagError> {
        let connection = open_read_only(&db_path)?;
        Ok(Self {
            db_path,
            embedder,
            conn: Mutex::new(connection),
        })
    }

    fn lock_conn(&self) -> Result<MutexGuard<'_, Option<Connection>>, RagError> {
        self.conn.lock().map_err(|_| RagError::LockPoisoned)
    }
}

fn validate_embedder_metadata(
    meta: &PackMetadata,
    expected_model: &str,
    expected_dim: usize,
) -> Result<(), String> {
    if meta.embedding_model.as_deref() != Some(expected_model) {
        return Err(format!(
            "Pack embedding model {:?} does not match active embedder {expected_model:?}",
            meta.embedding_model
        ));
    }
    if meta.embedding_dim != Some(expected_dim) {
        return Err(format!(
            "Pack embedding dimension {:?} does not match active embedder {expected_dim}",
            meta.embedding_dim
        ));
    }
    Ok(())
}

fn fts_fallback(
    mut fts_hits: Vec<KnowledgeChunk>,
    limit: usize,
    pack_patch: Option<String>,
    reason: String,
) -> KnowledgeSearchResult {
    fts_hits.truncate(limit);
    KnowledgeSearchResult {
        chunks: fts_hits,
        mode: SearchMode::FtsFallback,
        pack_patch,
        fallback_reason: Some(reason),
    }
}

fn fuse_and_hydrate(
    conn: &Connection,
    fts_hits: Vec<KnowledgeChunk>,
    vec_ids: &[String],
    limit: usize,
) -> Result<Vec<KnowledgeChunk>, RagError> {
    let fts_ids: Vec<String> = fts_hits.iter().map(|chunk| chunk.id.clone()).collect();
    let mut fused = fuse_rrf(&fts_ids, vec_ids, DEFAULT_RRF_K);
    fused.truncate(limit);

    let mut by_id: HashMap<String, KnowledgeChunk> = fts_hits
        .into_iter()
        .map(|chunk| (chunk.id.clone(), chunk))
        .collect();
    let missing_ids: Vec<String> = fused
        .iter()
        .map(|(id, _)| id)
        .filter(|id| !by_id.contains_key(*id))
        .cloned()
        .collect();
    if !missing_ids.is_empty() {
        for (id, chunk) in fetch_chunks_by_ids(conn, &missing_ids)? {
            by_id.insert(id, chunk);
        }
    }

    let mut chunks = Vec::with_capacity(fused.len());
    for (id, score) in fused {
        if let Some(mut chunk) = by_id.remove(&id) {
            chunk.score = score;
            chunks.push(chunk);
        }
    }
    Ok(chunks)
}

fn open_read_only(db_path: &Path) -> Result<Option<Connection>, RagError> {
    if !db_path.exists() {
        return Ok(None);
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    Connection::open_with_flags(db_path, flags)
        .map(Some)
        .map_err(RagError::from)
}

fn read_metadata(conn: &Connection) -> Result<PackMetadata, RagError> {
    let mut stmt = conn.prepare("SELECT key, value FROM pack_metadata")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut meta = PackMetadata {
        pack_version: None,
        patch_version: None,
        embedding_model: None,
        embedding_dim: None,
    };

    for row in rows {
        let (key, value) = row?;
        match key.as_str() {
            "pack_version" => meta.pack_version = Some(value),
            "patch_version" => meta.patch_version = Some(value),
            "embedding_model" => meta.embedding_model = Some(value),
            "embedding_dim" => meta.embedding_dim = value.parse::<usize>().ok(),
            _ => {}
        }
    }

    Ok(meta)
}

fn query_fts(
    conn: &Connection,
    match_expr: &str,
    category: Option<&str>,
    limit: usize,
) -> Result<Vec<KnowledgeChunk>, RagError> {
    let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
    let (sql, bound_params): (&str, Vec<Value>) = match category {
        Some(cat) => (
            "SELECT c.id, c.title, c.content, c.category, c.entity_name, c.patch, c.source_url,
                    -bm25(chunks_fts) AS score
             FROM chunks_fts
             JOIN chunks c ON c.id = chunks_fts.chunk_id
             WHERE chunks_fts MATCH ?1 AND c.category = ?2
             ORDER BY bm25(chunks_fts) ASC, c.id ASC
             LIMIT ?3",
            vec![
                Value::from(match_expr.to_string()),
                Value::from(cat.to_string()),
                Value::from(limit_i64),
            ],
        ),
        None => (
            "SELECT c.id, c.title, c.content, c.category, c.entity_name, c.patch, c.source_url,
                    -bm25(chunks_fts) AS score
             FROM chunks_fts
             JOIN chunks c ON c.id = chunks_fts.chunk_id
             WHERE chunks_fts MATCH ?1
             ORDER BY bm25(chunks_fts) ASC, c.id ASC
             LIMIT ?2",
            vec![Value::from(match_expr.to_string()), Value::from(limit_i64)],
        ),
    };

    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params_from_iter(bound_params), |row| {
        Ok(KnowledgeChunk {
            id: row.get(0)?,
            title: row.get(1)?,
            content: row.get(2)?,
            category: row.get(3)?,
            entity_name: row.get(4)?,
            patch: row.get(5)?,
            source_url: row.get(6)?,
            score: row.get(7)?,
        })
    })?;

    rows.collect::<Result<Vec<_>, _>>().map_err(RagError::from)
}

fn search_vectors(
    conn: &Connection,
    query_vec: &[f32],
    expected_dim: usize,
    category: Option<&str>,
    limit: usize,
) -> Result<Result<Vec<String>, String>, RagError> {
    let (sql, bound_params): (&str, Vec<Value>) = match category {
        Some(cat) => (
            "SELECT ce.chunk_id, ce.vector
             FROM chunk_embeddings ce
             JOIN chunks c ON c.id = ce.chunk_id
             WHERE c.category = ?1",
            vec![Value::from(cat.to_string())],
        ),
        None => (
            "SELECT ce.chunk_id, ce.vector FROM chunk_embeddings ce",
            Vec::new(),
        ),
    };

    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query(params_from_iter(bound_params))?;
    let mut row_count = 0usize;
    let mut valid_count = 0usize;
    let mut scored: Vec<(String, f32)> = Vec::new();

    while let Some(row) = rows.next()? {
        row_count += 1;
        let chunk_id: String = row.get(0)?;
        let blob: Vec<u8> = row.get(1)?;
        let Some(vec) = decode_f32_le_blob(&blob, expected_dim) else {
            continue;
        };
        let Some(sim) = cosine_similarity(query_vec, &vec) else {
            continue;
        };
        valid_count += 1;
        if sim > 0.0 {
            scored.push((chunk_id, sim));
        }
    }

    if row_count == 0 {
        return Ok(Err("No chunk embeddings found in knowledge pack".to_string()));
    }
    if valid_count == 0 {
        return Ok(Err(
            "No valid chunk embeddings matched expected dimension".to_string(),
        ));
    }

    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    scored.truncate(limit);
    Ok(Ok(scored.into_iter().map(|(id, _)| id).collect()))
}

fn fetch_chunks_by_ids(
    conn: &Connection,
    ids: &[String],
) -> Result<HashMap<String, KnowledgeChunk>, RagError> {
    let placeholders = std::iter::repeat_n("?", ids.len())
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT id, title, content, category, entity_name, patch, source_url
         FROM chunks
         WHERE id IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(ids.iter().cloned()), |row| {
        Ok(KnowledgeChunk {
            id: row.get(0)?,
            title: row.get(1)?,
            content: row.get(2)?,
            category: row.get(3)?,
            entity_name: row.get(4)?,
            patch: row.get(5)?,
            source_url: row.get(6)?,
            score: 0.0,
        })
    })?;

    let mut map = HashMap::with_capacity(ids.len());
    for row in rows {
        let chunk = row?;
        map.insert(chunk.id.clone(), chunk);
    }
    Ok(map)
}

fn escape_like(input: &str) -> String {
    let mut escaped = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn parse_string_vec(raw: &str, field: &str) -> Result<Vec<String>, RagError> {
    serde_json::from_str(raw)
        .map_err(|err| RagError::InvalidPackSchema(format!("Invalid JSON in {field}: {err}")))
}

fn parse_json_value(raw: &str, field: &str) -> Result<serde_json::Value, RagError> {
    serde_json::from_str(raw)
        .map_err(|err| RagError::InvalidPackSchema(format!("Invalid JSON in {field}: {err}")))
}

impl KnowledgeStore for SqliteKnowledgeStore {
    fn search(&self, req: &KnowledgeSearchQuery) -> Result<KnowledgeSearchResult, RagError> {
        let category = req
            .category
            .as_deref()
            .map(str::trim)
            .filter(|cat| !cat.is_empty());
        let candidate_limit = req.limit.saturating_mul(4).max(20);
        let expected_model = self.embedder.model_id();
        let expected_dim = self.embedder.dimensions();

        // Phase 1: read metadata and FTS candidates, then drop the SQLite lock before embedding.
        let (meta, mut fts_hits) = {
            let guard = self.lock_conn()?;
            let Some(conn) = guard.as_ref() else {
                return Ok(KnowledgeSearchResult {
                    chunks: Vec::new(),
                    mode: SearchMode::FtsOnly,
                    pack_patch: None,
                    fallback_reason: None,
                });
            };

            let meta = read_metadata(conn)?;
            if req.limit == 0 {
                return Ok(KnowledgeSearchResult {
                    chunks: Vec::new(),
                    mode: SearchMode::FtsOnly,
                    pack_patch: meta.patch_version,
                    fallback_reason: None,
                });
            }

            let Some(match_expr) = sanitize_fts5_query(&req.query) else {
                return Ok(KnowledgeSearchResult {
                    chunks: Vec::new(),
                    mode: SearchMode::FtsOnly,
                    pack_patch: meta.patch_version,
                    fallback_reason: None,
                });
            };

            let fts_hits = query_fts(conn, &match_expr, category, candidate_limit)?;
            (meta, fts_hits)
        };

        if !req.use_vectors {
            fts_hits.truncate(req.limit);
            return Ok(KnowledgeSearchResult {
                chunks: fts_hits,
                mode: SearchMode::FtsOnly,
                pack_patch: meta.patch_version,
                fallback_reason: None,
            });
        }

        if let Err(reason) = validate_embedder_metadata(&meta, expected_model, expected_dim) {
            return Ok(fts_fallback(fts_hits, req.limit, meta.patch_version, reason));
        }

        // Phase 2: run query embedding without holding self.conn so reads and reloads stay unblocked.
        let query_vec = match self.embedder.embed_query(&req.query) {
            Ok(vec) => vec,
            Err(err) => {
                return Ok(fts_fallback(
                    fts_hits,
                    req.limit,
                    meta.patch_version,
                    format!("Query embedding failed: {err}"),
                ));
            }
        };
        if query_vec.len() != expected_dim {
            return Ok(fts_fallback(
                fts_hits,
                req.limit,
                meta.patch_version,
                format!(
                    "Query embedder returned dimension {}, expected {expected_dim}",
                    query_vec.len()
                ),
            ));
        }

        // Phase 3: re-acquire self.conn and re-validate pack state before vector search and fusion.
        let guard = self.lock_conn()?;
        let Some(conn) = guard.as_ref() else {
            return Ok(fts_fallback(
                fts_hits,
                req.limit,
                meta.patch_version,
                "Knowledge pack was closed during query embedding".to_string(),
            ));
        };

        let current_meta = read_metadata(conn)?;
        if let Err(reason) = validate_embedder_metadata(&current_meta, expected_model, expected_dim)
        {
            return Ok(fts_fallback(
                fts_hits,
                req.limit,
                current_meta.patch_version,
                reason,
            ));
        }
        if current_meta.pack_version != meta.pack_version
            || current_meta.patch_version != meta.patch_version
        {
            return Ok(fts_fallback(
                fts_hits,
                req.limit,
                current_meta.patch_version,
                "Knowledge pack was reloaded during query embedding".to_string(),
            ));
        }

        let vec_ids =
            match search_vectors(conn, &query_vec, expected_dim, category, candidate_limit)? {
                Ok(ids) => ids,
                Err(reason) => {
                    return Ok(fts_fallback(
                        fts_hits,
                        req.limit,
                        current_meta.patch_version,
                        reason,
                    ));
                }
            };

        let chunks = fuse_and_hydrate(conn, fts_hits, &vec_ids, req.limit)?;
        Ok(KnowledgeSearchResult {
            chunks,
            mode: SearchMode::HybridRrf,
            pack_patch: current_meta.patch_version,
            fallback_reason: None,
        })
    }

    fn lookup_entity(&self, name: &str, limit: usize) -> Result<EntityLookupResult, RagError> {
        let trimmed = name.trim();
        if trimmed.is_empty() || limit == 0 {
            return Ok(EntityLookupResult::default());
        }

        let guard = self.lock_conn()?;
        let Some(conn) = guard.as_ref() else {
            return Ok(EntityLookupResult::default());
        };

        let pattern = format!("%{}%", escape_like(trimmed));
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);

        let mut passive_stmt = conn.prepare(
            "SELECT id, name, node_type, stats_json, description
             FROM passive_nodes
             WHERE name LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR COALESCE(description, '') LIKE ?1 ESCAPE '\\' COLLATE NOCASE
             ORDER BY name ASC
             LIMIT ?2",
        )?;
        let passive_nodes = passive_stmt
            .query_map(params![&pattern, limit_i64], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })?
            .map(|row| {
                let (id, name, node_type, stats_json, description) = row?;
                Ok(PassiveNodeRecord {
                    id,
                    name,
                    node_type,
                    stats: parse_string_vec(&stats_json, "passive_nodes.stats_json")?,
                    description,
                })
            })
            .collect::<Result<Vec<_>, RagError>>()?;

        let mut base_stmt = conn.prepare(
            "SELECT id, name, item_class, implicit_mods_json, requirements_json
             FROM item_bases
             WHERE name LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR item_class LIKE ?1 ESCAPE '\\' COLLATE NOCASE
             ORDER BY name ASC
             LIMIT ?2",
        )?;
        let item_bases = base_stmt
            .query_map(params![&pattern, limit_i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })?
            .map(|row| {
                let (id, name, item_class, implicit_mods_json, requirements_json) = row?;
                Ok(ItemBaseRecord {
                    id,
                    name,
                    item_class,
                    implicit_mods: parse_string_vec(
                        &implicit_mods_json,
                        "item_bases.implicit_mods_json",
                    )?,
                    requirements: parse_json_value(
                        &requirements_json,
                        "item_bases.requirements_json",
                    )?,
                })
            })
            .collect::<Result<Vec<_>, RagError>>()?;

        let mut mod_stmt = conn.prepare(
            "SELECT id, mod_group, affix_type, item_class, tier, min_ilvl, text, tags_json
             FROM mod_pools
             WHERE mod_group LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR text LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR item_class LIKE ?1 ESCAPE '\\' COLLATE NOCASE
             ORDER BY tier ASC, id ASC
             LIMIT ?2",
        )?;
        let mod_pools = mod_stmt
            .query_map(params![&pattern, limit_i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                ))
            })?
            .map(|row| {
                let (id, mod_group, affix_type, item_class, tier, min_ilvl, text, tags_json) = row?;
                Ok(ModPoolRecord {
                    id,
                    mod_group,
                    affix_type,
                    item_class,
                    tier,
                    min_ilvl,
                    text,
                    tags: parse_string_vec(&tags_json, "mod_pools.tags_json")?,
                })
            })
            .collect::<Result<Vec<_>, RagError>>()?;

        let mut gem_stmt = conn.prepare(
            "SELECT id, name, gem_type, tags_json, spirit_cost, description
             FROM skill_gems
             WHERE name LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR description LIKE ?1 ESCAPE '\\' COLLATE NOCASE
             ORDER BY name ASC
             LIMIT ?2",
        )?;
        let skill_gems = gem_stmt
            .query_map(params![&pattern, limit_i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })?
            .map(|row| {
                let (id, name, gem_type, tags_json, spirit_cost, description) = row?;
                Ok(SkillGemRecord {
                    id,
                    name,
                    gem_type,
                    tags: parse_string_vec(&tags_json, "skill_gems.tags_json")?,
                    spirit_cost,
                    description,
                })
            })
            .collect::<Result<Vec<_>, RagError>>()?;

        Ok(EntityLookupResult {
            passive_nodes,
            item_bases,
            mod_pools,
            skill_gems,
        })
    }

    fn status(&self) -> Result<PackStatus, RagError> {
        let guard = self.lock_conn()?;
        let db_path = self.db_path.to_string_lossy().into_owned();
        let Some(conn) = guard.as_ref() else {
            return Ok(PackStatus {
                installed: false,
                pack_version: None,
                patch_version: None,
                chunk_count: 0,
                embedding_model: None,
                embedding_dim: None,
                db_path,
            });
        };

        let meta = read_metadata(conn)?;
        let chunk_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM chunks", [], |row| row.get(0))?;

        Ok(PackStatus {
            installed: true,
            pack_version: meta.pack_version,
            patch_version: meta.patch_version,
            chunk_count: u64::try_from(chunk_count).unwrap_or(0),
            embedding_model: meta.embedding_model,
            embedding_dim: meta.embedding_dim,
            db_path,
        })
    }

    fn close_handle(&self) -> Result<(), RagError> {
        let mut guard = self.lock_conn()?;
        *guard = None;
        Ok(())
    }

    fn reload(&self) -> Result<(), RagError> {
        let mut guard = self.lock_conn()?;
        *guard = None;
        *guard = open_read_only(&self.db_path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use rusqlite::{params, Connection};
    use uuid::Uuid;

    use super::SqliteKnowledgeStore;
    use crate::rag::hybrid::encode_f32_le_blob;
    use crate::rag::{
        KnowledgeSearchQuery, KnowledgeStore, QueryEmbedder, RagError, SearchMode,
    };

    const FAKE_MODEL_ID: &str = "fake/test-embedder-3d";

    struct TempDb {
        dir: PathBuf,
        path: PathBuf,
    }

    impl TempDb {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("exile-companion-rag-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("temp dir should be created");
            let path = dir.join("knowledge.sqlite");
            Self { dir, path }
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    struct FakeQueryEmbedder {
        model_id: &'static str,
        vector: Vec<f32>,
    }

    impl QueryEmbedder for FakeQueryEmbedder {
        fn model_id(&self) -> &str {
            self.model_id
        }

        fn dimensions(&self) -> usize {
            self.vector.len()
        }

        fn embed_query(&self, _query: &str) -> Result<Vec<f32>, RagError> {
            Ok(self.vector.clone())
        }
    }

    struct FailingQueryEmbedder;

    impl QueryEmbedder for FailingQueryEmbedder {
        fn model_id(&self) -> &str {
            FAKE_MODEL_ID
        }

        fn dimensions(&self) -> usize {
            3
        }

        fn embed_query(&self, _query: &str) -> Result<Vec<f32>, RagError> {
            Err(RagError::Embedder("simulated offline failure".to_string()))
        }
    }

    fn seed_knowledge_db(path: &PathBuf, embedding_model: &str, embedding_dim: usize) {
        let conn = Connection::open(path).expect("seed sqlite should open");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS pack_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chunks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                category TEXT NOT NULL,
                entity_name TEXT,
                patch TEXT NOT NULL,
                source_url TEXT
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
                chunk_id UNINDEXED,
                title,
                entity_name,
                content,
                category,
                tokenize='unicode61'
            );
            CREATE TABLE IF NOT EXISTS chunk_embeddings (
                chunk_id TEXT PRIMARY KEY,
                vector BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS passive_nodes (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                node_type TEXT NOT NULL,
                stats_json TEXT NOT NULL,
                description TEXT
            );
            CREATE TABLE IF NOT EXISTS item_bases (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                item_class TEXT NOT NULL,
                implicit_mods_json TEXT NOT NULL,
                requirements_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mod_pools (
                id TEXT PRIMARY KEY,
                mod_group TEXT NOT NULL,
                affix_type TEXT NOT NULL,
                item_class TEXT NOT NULL,
                tier INTEGER NOT NULL,
                min_ilvl INTEGER NOT NULL,
                text TEXT NOT NULL,
                tags_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS skill_gems (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                gem_type TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                spirit_cost INTEGER,
                description TEXT NOT NULL
            );",
        )
        .expect("schema creation should succeed");

        let metadata = [
            ("pack_version", "2026.12.01"),
            ("patch_version", "0.2.0"),
            ("embedding_model", embedding_model),
            ("built_at", "2026-12-01T00:00:00Z"),
        ];
        for (k, v) in metadata {
            conn.execute(
                "INSERT INTO pack_metadata (key, value) VALUES (?1, ?2)",
                params![k, v],
            )
            .expect("metadata insert");
        }
        conn.execute(
            "INSERT INTO pack_metadata (key, value) VALUES ('embedding_dim', ?1)",
            params![embedding_dim.to_string()],
        )
        .expect("embedding_dim insert");

        let chunks = [
            (
                "c-spirit",
                "Spirit Reservation",
                "Spirit is reserved by persistent buffs and minion skills.",
                "mechanics",
                Some("Spirit"),
                "0.2.0",
                Some("https://www.poe2wiki.net/wiki/Spirit"),
                vec![0.9_f32, 0.1, 0.0],
            ),
            (
                "c-armour",
                "Armour Mitigation",
                "Armour reduces incoming physical hit damage. Spirit is unrelated.",
                "mechanics",
                Some("Armour"),
                "0.2.0",
                None,
                vec![0.0_f32, 1.0, 0.0],
            ),
            (
                "c-sceptre",
                "Rattling Sceptre",
                "Grants Skeletal Warriors and +2 to Level of all Minion Skills.",
                "item",
                Some("Rattling Sceptre"),
                "0.2.0",
                Some("https://www.poe2wiki.net/wiki/Rattling_Sceptre"),
                vec![1.0_f32, 0.0, 0.0],
            ),
        ];

        for (id, title, content, category, entity, patch, url, vec_vals) in chunks {
            conn.execute(
                "INSERT INTO chunks (id, title, content, category, entity_name, patch, source_url)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, title, content, category, entity, patch, url],
            )
            .expect("chunk insert");
            conn.execute(
                "INSERT INTO chunks_fts (chunk_id, title, entity_name, content, category)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, title, entity.unwrap_or(""), content, category],
            )
            .expect("fts insert");
            conn.execute(
                "INSERT INTO chunk_embeddings (chunk_id, vector) VALUES (?1, ?2)",
                params![id, encode_f32_le_blob(&vec_vals)],
            )
            .expect("embedding insert");
        }

        conn.execute(
            "INSERT INTO passive_nodes (id, name, node_type, stats_json, description)
             VALUES (101, 'Lord of Horrors', 'notable', '[\"12% reduced Reservation of Minion Skills\"]', 'Minion reservation notable')",
            [],
        )
        .expect("passive_nodes insert");
        conn.execute(
            "INSERT INTO item_bases (id, name, item_class, implicit_mods_json, requirements_json)
             VALUES ('sceptre_rattling', 'Rattling Sceptre', 'Sceptres', '[\"Grants Skill: Level 1 Skeletal Warrior\"]', '{\"int\":16,\"str\":10}')",
            [],
        )
        .expect("item_bases insert");
        conn.execute(
            "INSERT INTO mod_pools (id, mod_group, affix_type, item_class, tier, min_ilvl, text, tags_json)
             VALUES ('mod_minion_lvl_2', 'MinionSkillGemLevel', 'prefix', 'Sceptres', 1, 55, '+2 to Level of all Minion Skills', '[\"minion\",\"gem\"]')",
            [],
        )
        .expect("mod_pools insert");
        conn.execute(
            "INSERT INTO skill_gems (id, name, gem_type, tags_json, spirit_cost, description)
             VALUES ('gem_raging_spirits', 'Raging Spirits', 'spirit', '[\"Minion\",\"Fire\",\"Spell\"]', 30, 'Summons flaming skulls when casting fire spells.')",
            [],
        )
        .expect("skill_gems insert");
    }

    #[test]
    fn test_sqlite_knowledge_store_hybrid_search_and_structured_lookup() {
        let temp = TempDb::new();
        seed_knowledge_db(&temp.path, FAKE_MODEL_ID, 3);

        let embedder = Arc::new(FakeQueryEmbedder {
            model_id: FAKE_MODEL_ID,
            vector: vec![1.0, 0.0, 0.0],
        });
        let store = SqliteKnowledgeStore::new(temp.path.clone(), embedder)
            .expect("store should open seeded db");

        let status = store.status().expect("status should succeed");
        assert!(status.installed);
        assert_eq!(status.pack_version.as_deref(), Some("2026.12.01"));
        assert_eq!(status.patch_version.as_deref(), Some("0.2.0"));
        assert_eq!(status.chunk_count, 3);
        assert_eq!(status.embedding_model.as_deref(), Some(FAKE_MODEL_ID));
        assert_eq!(status.embedding_dim, Some(3));

        // Hybrid RRF search ranks c-spirit strongly and pulls c-sceptre via vector similarity.
        let hybrid = store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 3,
                use_vectors: true,
            })
            .expect("hybrid search should succeed");
        assert_eq!(hybrid.mode, SearchMode::HybridRrf);
        assert_eq!(hybrid.pack_patch.as_deref(), Some("0.2.0"));
        assert!(hybrid.fallback_reason.is_none());
        assert_eq!(hybrid.chunks.len(), 3);
        assert_eq!(hybrid.chunks[0].id, "c-spirit");
        assert_eq!(hybrid.chunks[1].id, "c-sceptre");

        // Category filter restricts both FTS and vector candidates.
        let filtered = store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: Some("item".to_string()),
                limit: 5,
                use_vectors: true,
            })
            .expect("filtered search should succeed");
        assert_eq!(filtered.mode, SearchMode::HybridRrf);
        assert_eq!(filtered.chunks.len(), 1);
        assert_eq!(filtered.chunks[0].id, "c-sceptre");

        // FTS-only mode skips vectors.
        let fts_only = store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 5,
                use_vectors: false,
            })
            .expect("fts search should succeed");
        assert_eq!(fts_only.mode, SearchMode::FtsOnly);
        assert!(fts_only.fallback_reason.is_none());
        assert_eq!(fts_only.chunks.len(), 2);
        assert_eq!(fts_only.chunks[0].id, "c-spirit");

        // Structured lookup across all 4 relational tables.
        let passives = store.lookup_entity("horrors", 5).expect("passive lookup");
        assert_eq!(passives.passive_nodes.len(), 1);
        assert_eq!(passives.passive_nodes[0].name, "Lord of Horrors");

        let bases = store.lookup_entity("sceptre", 5).expect("item base lookup");
        assert_eq!(bases.item_bases.len(), 1);
        assert_eq!(bases.item_bases[0].name, "Rattling Sceptre");

        let mods = store.lookup_entity("minion", 5).expect("mod pool lookup");
        assert_eq!(mods.mod_pools.len(), 1);
        assert_eq!(mods.mod_pools[0].tier, 1);

        let gems = store.lookup_entity("raging", 5).expect("skill gem lookup");
        assert_eq!(gems.skill_gems.len(), 1);
        assert_eq!(gems.skill_gems[0].spirit_cost, Some(30));

        // LIKE wildcards are escaped rather than matching everything.
        let wild = store.lookup_entity("%", 5).expect("wildcard lookup");
        assert!(wild.passive_nodes.is_empty());
        assert!(wild.item_bases.is_empty());
        assert!(wild.mod_pools.is_empty());
        assert!(wild.skill_gems.is_empty());

        // close_handle releases lock and reload re-opens cleanly.
        store.close_handle().expect("close_handle should succeed");
        assert!(!store.status().expect("status after close").installed);
        store.reload().expect("reload should succeed");
        assert!(store.status().expect("status after reload").installed);
    }

    #[test]
    fn test_sqlite_knowledge_store_degrades_to_fts_on_embedder_error_or_model_mismatch() {
        let temp = TempDb::new();
        seed_knowledge_db(&temp.path, FAKE_MODEL_ID, 3);

        // Case 1: embedder returns an error.
        let failing_store =
            SqliteKnowledgeStore::new(temp.path.clone(), Arc::new(FailingQueryEmbedder))
                .expect("store should open");
        let err_fallback = failing_store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 5,
                use_vectors: true,
            })
            .expect("embedder error must degrade instead of failing");
        assert_eq!(err_fallback.mode, SearchMode::FtsFallback);
        assert!(err_fallback.fallback_reason.is_some());
        assert_eq!(err_fallback.chunks[0].id, "c-spirit");

        // Case 2: pack metadata embedding_model mismatches active embedder.
        let mismatch_embedder = Arc::new(FakeQueryEmbedder {
            model_id: "different/model",
            vector: vec![1.0, 0.0, 0.0],
        });
        let mismatch_store = SqliteKnowledgeStore::new(temp.path.clone(), mismatch_embedder)
            .expect("store should open");
        let model_fallback = mismatch_store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 5,
                use_vectors: true,
            })
            .expect("model mismatch must degrade instead of failing");
        assert_eq!(model_fallback.mode, SearchMode::FtsFallback);
        assert!(model_fallback.fallback_reason.is_some());
        assert_eq!(model_fallback.chunks[0].id, "c-spirit");
    }

    #[test]
    fn test_sqlite_knowledge_store_handles_missing_db_gracefully() {
        let missing_path = std::env::temp_dir()
            .join(format!("exile-missing-rag-{}", Uuid::new_v4()))
            .join("knowledge.sqlite");
        let embedder = Arc::new(FakeQueryEmbedder {
            model_id: FAKE_MODEL_ID,
            vector: vec![1.0, 0.0, 0.0],
        });
        let store = SqliteKnowledgeStore::new(missing_path.clone(), embedder)
            .expect("missing db should not error at construction");

        let status = store.status().expect("status should succeed");
        assert!(!status.installed);
        assert_eq!(status.chunk_count, 0);
        assert_eq!(status.db_path, missing_path.to_string_lossy());

        let result = store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 5,
                use_vectors: true,
            })
            .expect("search on missing db should succeed");
        assert!(result.chunks.is_empty());
        assert_eq!(result.mode, SearchMode::FtsOnly);

        let lookup = store
            .lookup_entity("spirit", 5)
            .expect("lookup on missing db should succeed");
        assert!(lookup.passive_nodes.is_empty());
        assert!(lookup.item_bases.is_empty());
        assert!(lookup.mod_pools.is_empty());
        assert!(lookup.skill_gems.is_empty());
    }

    type EmbedCallback = Box<dyn FnOnce() + Send>;

    struct CallbackQueryEmbedder {
        callback: std::sync::Mutex<Option<EmbedCallback>>,
        vector: Vec<f32>,
    }

    impl QueryEmbedder for CallbackQueryEmbedder {
        fn model_id(&self) -> &str {
            FAKE_MODEL_ID
        }

        fn dimensions(&self) -> usize {
            self.vector.len()
        }

        fn embed_query(&self, _query: &str) -> Result<Vec<f32>, RagError> {
            if let Some(cb) = self.callback.lock().expect("callback lock").take() {
                cb();
            }
            Ok(self.vector.clone())
        }
    }

    #[test]
    fn test_search_releases_conn_mutex_during_embed_query() {
        let temp = TempDb::new();
        seed_knowledge_db(&temp.path, FAKE_MODEL_ID, 3);

        // Case 1: mutex is free during embed_query; status() succeeds and hybrid search completes.
        let status_slot: Arc<std::sync::OnceLock<std::sync::Weak<SqliteKnowledgeStore>>> =
            Arc::new(std::sync::OnceLock::new());
        let status_slot_cb = Arc::clone(&status_slot);
        let status_checked = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let status_checked_cb = Arc::clone(&status_checked);

        let status_embedder = Arc::new(CallbackQueryEmbedder {
            callback: std::sync::Mutex::new(Some(Box::new(move || {
                let store = status_slot_cb
                    .get()
                    .expect("weak store should be set")
                    .upgrade()
                    .expect("store should be alive");
                let guard = store
                    .conn
                    .try_lock()
                    .expect("conn mutex must NOT be held during embed_query");
                drop(guard);
                assert!(store.status().expect("status during embed_query").installed);
                status_checked_cb.store(true, std::sync::atomic::Ordering::SeqCst);
            }))),
            vector: vec![1.0, 0.0, 0.0],
        });
        let status_store = Arc::new(
            SqliteKnowledgeStore::new(temp.path.clone(), status_embedder)
                .expect("store should open"),
        );
        status_slot
            .set(Arc::downgrade(&status_store))
            .expect("set weak store");

        let hybrid = status_store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 3,
                use_vectors: true,
            })
            .expect("hybrid search should succeed");
        assert!(status_checked.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!(hybrid.mode, SearchMode::HybridRrf);
        assert_eq!(hybrid.chunks[0].id, "c-spirit");

        // Case 2: pack closed during embed_query degrades cleanly to FtsFallback.
        let close_slot: Arc<std::sync::OnceLock<std::sync::Weak<SqliteKnowledgeStore>>> =
            Arc::new(std::sync::OnceLock::new());
        let close_slot_cb = Arc::clone(&close_slot);
        let close_embedder = Arc::new(CallbackQueryEmbedder {
            callback: std::sync::Mutex::new(Some(Box::new(move || {
                let store = close_slot_cb
                    .get()
                    .expect("weak store should be set")
                    .upgrade()
                    .expect("store should be alive");
                let guard = store
                    .conn
                    .try_lock()
                    .expect("conn mutex must NOT be held during embed_query");
                drop(guard);
                store
                    .close_handle()
                    .expect("close_handle during embed_query should succeed");
            }))),
            vector: vec![1.0, 0.0, 0.0],
        });
        let close_store = Arc::new(
            SqliteKnowledgeStore::new(temp.path.clone(), close_embedder)
                .expect("store should open"),
        );
        close_slot
            .set(Arc::downgrade(&close_store))
            .expect("set weak store");

        let closed_fallback = close_store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 3,
                use_vectors: true,
            })
            .expect("closing handle mid-embed must degrade cleanly");
        assert_eq!(closed_fallback.mode, SearchMode::FtsFallback);
        assert!(closed_fallback.fallback_reason.is_some());
        assert_eq!(closed_fallback.chunks[0].id, "c-spirit");

        // Case 3: pack reloaded with different embedding model mid-embed degrades to FtsFallback.
        let reload_path = temp.dir.join("knowledge-reloaded.sqlite");
        seed_knowledge_db(&reload_path, FAKE_MODEL_ID, 3);
        let reload_path_cb = reload_path.clone();
        let reload_slot: Arc<std::sync::OnceLock<std::sync::Weak<SqliteKnowledgeStore>>> =
            Arc::new(std::sync::OnceLock::new());
        let reload_slot_cb = Arc::clone(&reload_slot);
        let reload_embedder = Arc::new(CallbackQueryEmbedder {
            callback: std::sync::Mutex::new(Some(Box::new(move || {
                let store = reload_slot_cb
                    .get()
                    .expect("weak store should be set")
                    .upgrade()
                    .expect("store should be alive");
                let guard = store
                    .conn
                    .try_lock()
                    .expect("conn mutex must NOT be held during embed_query");
                drop(guard);
                store
                    .close_handle()
                    .expect("close_handle during embed_query should succeed");
                let conn = Connection::open(&reload_path_cb).expect("open db to mutate metadata");
                conn.execute(
                    "UPDATE pack_metadata SET value = 'different/model' WHERE key = 'embedding_model'",
                    [],
                )
                .expect("update embedding_model");
                drop(conn);
                store.reload().expect("reload after metadata update");
            }))),
            vector: vec![1.0, 0.0, 0.0],
        });
        let reload_store = Arc::new(
            SqliteKnowledgeStore::new(reload_path, reload_embedder).expect("store should open"),
        );
        reload_slot
            .set(Arc::downgrade(&reload_store))
            .expect("set weak store");

        let reloaded_fallback = reload_store
            .search(&KnowledgeSearchQuery {
                query: "spirit".to_string(),
                category: None,
                limit: 3,
                use_vectors: true,
            })
            .expect("reloading with different model mid-embed must degrade cleanly");
        assert_eq!(reloaded_fallback.mode, SearchMode::FtsFallback);
        assert!(reloaded_fallback.fallback_reason.is_some());
        assert_eq!(reloaded_fallback.chunks[0].id, "c-spirit");
    }

    #[test]
    fn test_bundled_knowledge_seed_sqlite_opens_and_queries_cleanly() {
        let seed_path = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/resources/knowledge-seed.sqlite"
        ));
        assert!(
            seed_path.exists(),
            "bundled seed pack missing at {}",
            seed_path.display()
        );

        crate::rag::updater::validate_knowledge_pack_schema(&seed_path)
            .expect("bundled seed pack schema must match Rust validator");

        let store = SqliteKnowledgeStore::new(
            seed_path,
            Arc::new(FakeQueryEmbedder {
                model_id: FAKE_MODEL_ID,
                vector: vec![1.0, 0.0, 0.0],
            }),
        )
        .expect("SqliteKnowledgeStore should open bundled seed pack");

        let status = store.status().expect("status should succeed");
        assert!(status.installed);
        assert!(
            status.chunk_count >= 10,
            "expected >= 10 chunks, got {}",
            status.chunk_count
        );
        assert_eq!(status.pack_version.as_deref(), Some("0.1.0-seed"));
        assert_eq!(status.patch_version.as_deref(), Some("0.2.0"));

        let fts_hits = store
            .search(&KnowledgeSearchQuery {
                query: "Spirit Uncut Gems".to_string(),
                category: None,
                limit: 5,
                use_vectors: false,
            })
            .expect("FTS5 query on bundled seed should succeed");
        assert_eq!(fts_hits.mode, SearchMode::FtsOnly);
        assert!(
            !fts_hits.chunks.is_empty(),
            "expected FTS5 hits for 'Spirit Uncut Gems'"
        );

        // With vectors requested on a vectorless seed pack, search must degrade cleanly to FTS.
        let degraded = store
            .search(&KnowledgeSearchQuery {
                query: "Spirit Uncut Gems".to_string(),
                category: None,
                limit: 5,
                use_vectors: true,
            })
            .expect("vector toggle on vectorless seed must degrade cleanly");
        assert_eq!(degraded.mode, SearchMode::FtsFallback);
        assert!(degraded.fallback_reason.is_some());
        assert!(!degraded.chunks.is_empty());

        let ci = store
            .lookup_entity("Chaos Inoculation", 5)
            .expect("Chaos Inoculation lookup should succeed");
        assert!(
            ci.passive_nodes
                .iter()
                .any(|node| node.name == "Chaos Inoculation"),
            "expected Chaos Inoculation in passive_nodes"
        );

        let spark = store
            .lookup_entity("Spark", 5)
            .expect("Spark lookup should succeed");
        assert!(
            spark.skill_gems.iter().any(|gem| gem.name == "Spark"),
            "expected Spark in skill_gems"
        );
    }
}
