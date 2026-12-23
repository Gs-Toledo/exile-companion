export const REQUIRED_TABLES = [
  'pack_metadata',
  'chunks',
  'chunks_fts',
  'chunk_embeddings',
  'passive_nodes',
  'item_bases',
  'mod_pools',
  'skill_gems',
] as const;

export const REQUIRED_METADATA_KEYS = [
  'pack_version',
  'patch_version',
  'embedding_model',
  'embedding_dim',
  'built_at',
] as const;

export const PACK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pack_metadata (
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
);
`;

export interface KnowledgeChunkInput {
  id: string;
  title: string;
  content: string;
  category: string;
  entityName: string | null;
  patch: string;
  sourceUrl: string | null;
}

export interface PassiveNodeInput {
  id: number;
  name: string;
  nodeType: string;
  stats: string[];
  description?: string | null;
}

export interface ItemBaseInput {
  id: string;
  name: string;
  itemClass: string;
  implicitMods: string[];
  requirements: Record<string, number>;
}

export interface ModPoolInput {
  id: string;
  modGroup: string;
  affixType: string;
  itemClass: string;
  tier: number;
  minIlvl: number;
  text: string;
  tags: string[];
}

export interface SkillGemInput {
  id: string;
  name: string;
  gemType: string;
  tags: string[];
  spiritCost: number | null;
  description: string;
}

export interface PackManifest {
  packVersion: string;
  patchVersion: string;
  downloadUrl: string;
  sha256: string;
  sizeBytes: number;
  embeddingModel: string | null;
  embeddingDim: number | null;
}

export interface BuildPackOptions {
  seedDir: string;
  outDbPath: string;
  manifestPath?: string;
  packVersion: string;
  patchVersion: string;
  downloadUrl?: string;
  embeddingModel?: string | null;
  embeddingDim?: number | null;
  builtAt?: string;
  fetchWiki?: boolean;
  wikiTitles?: string[];
  wikiFetchFn?: typeof fetch;
}

export interface BuildPackCounts {
  chunks: number;
  passiveNodes: number;
  itemBases: number;
  modPools: number;
  skillGems: number;
  wikiPages: number;
}

export interface BuildPackResult {
  manifest: PackManifest;
  counts: BuildPackCounts;
}
