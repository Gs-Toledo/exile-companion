export type SearchMode = 'hybridRrf' | 'ftsOnly' | 'ftsFallback';

export interface KnowledgeChunk {
  id: string;
  title: string;
  content: string;
  category: string;
  entityName: string | null;
  patch: string;
  sourceUrl: string | null;
  score: number;
}

export interface KnowledgeSearchQuery {
  query: string;
  category: string | null;
  limit: number;
  useVectors: boolean;
}

export interface KnowledgeSearchResult {
  chunks: KnowledgeChunk[];
  mode: SearchMode;
  packPatch: string | null;
  fallbackReason: string | null;
}

export interface PackStatus {
  installed: boolean;
  packVersion: string | null;
  patchVersion: string | null;
  chunkCount: number;
  embeddingModel: string | null;
  embeddingDim: number | null;
  dbPath: string;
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

export interface PackUpdateInfo {
  updateAvailable: boolean;
  currentVersion: string | null;
  latest: PackManifest;
}

export interface PassiveNodeRecord {
  id: number;
  name: string;
  nodeType: string;
  stats: string[];
  description: string | null;
}

export interface ItemBaseRecord {
  id: string;
  name: string;
  itemClass: string;
  implicitMods: string[];
  requirements: Record<string, unknown>;
}

export interface ModPoolRecord {
  id: string;
  modGroup: string;
  affixType: string;
  itemClass: string;
  tier: number;
  minIlvl: number;
  text: string;
  tags: string[];
}

export interface SkillGemRecord {
  id: string;
  name: string;
  gemType: string;
  tags: string[];
  spiritCost: number | null;
  description: string;
}

export interface EntityLookupResult {
  passiveNodes: PassiveNodeRecord[];
  itemBases: ItemBaseRecord[];
  modPools: ModPoolRecord[];
  skillGems: SkillGemRecord[];
}
