pub mod embedder;
pub mod hybrid;
pub mod query_sanitizer;
pub mod sqlite_store;
pub mod updater;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const DEFAULT_EMBEDDING_MODEL_ID: &str = "intfloat/multilingual-e5-small";
pub const DEFAULT_EMBEDDING_DIM: usize = 384;
pub const REQUIRED_KNOWLEDGE_TABLES: &[&str] = &[
    "pack_metadata",
    "chunks",
    "chunks_fts",
    "chunk_embeddings",
    "passive_nodes",
    "item_bases",
    "mod_pools",
    "skill_gems",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchMode {
    HybridRrf,
    FtsOnly,
    FtsFallback,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeChunk {
    pub id: String,
    pub title: String,
    pub content: String,
    pub category: String,
    pub entity_name: Option<String>,
    pub patch: String,
    pub source_url: Option<String>,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchQuery {
    pub query: String,
    pub category: Option<String>,
    pub limit: usize,
    pub use_vectors: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchResult {
    pub chunks: Vec<KnowledgeChunk>,
    pub mode: SearchMode,
    pub pack_patch: Option<String>,
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackStatus {
    pub installed: bool,
    pub pack_version: Option<String>,
    pub patch_version: Option<String>,
    pub chunk_count: u64,
    pub embedding_model: Option<String>,
    pub embedding_dim: Option<usize>,
    pub db_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassiveNodeRecord {
    pub id: i64,
    pub name: String,
    pub node_type: String,
    pub stats: Vec<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemBaseRecord {
    pub id: String,
    pub name: String,
    pub item_class: String,
    pub implicit_mods: Vec<String>,
    pub requirements: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModPoolRecord {
    pub id: String,
    pub mod_group: String,
    pub affix_type: String,
    pub item_class: String,
    pub tier: i64,
    pub min_ilvl: i64,
    pub text: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillGemRecord {
    pub id: String,
    pub name: String,
    pub gem_type: String,
    pub tags: Vec<String>,
    pub spirit_cost: Option<i64>,
    pub description: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityLookupResult {
    pub passive_nodes: Vec<PassiveNodeRecord>,
    pub item_bases: Vec<ItemBaseRecord>,
    pub mod_pools: Vec<ModPoolRecord>,
    pub skill_gems: Vec<SkillGemRecord>,
}

#[derive(Debug, Error)]
pub enum RagError {
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("Embedder error: {0}")]
    Embedder(String),
    #[error("IO error: {0}")]
    Io(String),
    #[error("Network error: {0}")]
    Network(String),
    #[error("Checksum mismatch: expected {expected}, got {actual}")]
    ChecksumMismatch { expected: String, actual: String },
    #[error("Invalid knowledge pack schema: {0}")]
    InvalidPackSchema(String),
    #[error("Internal lock poisoned")]
    LockPoisoned,
}

pub trait QueryEmbedder: Send + Sync {
    fn model_id(&self) -> &str;
    fn dimensions(&self) -> usize;
    fn embed_query(&self, query: &str) -> Result<Vec<f32>, RagError>;
}

pub trait KnowledgeStore: Send + Sync {
    fn search(&self, req: &KnowledgeSearchQuery) -> Result<KnowledgeSearchResult, RagError>;
    fn lookup_entity(&self, name: &str, limit: usize) -> Result<EntityLookupResult, RagError>;
    fn status(&self) -> Result<PackStatus, RagError>;
    fn close_handle(&self) -> Result<(), RagError>;
    fn reload(&self) -> Result<(), RagError>;
}
