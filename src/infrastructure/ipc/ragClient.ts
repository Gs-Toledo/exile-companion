import { invoke } from '@tauri-apps/api/core';
import type { RagPort } from '../../domain/ports';
import type {
  EntityLookupResult,
  KnowledgeSearchQuery,
  KnowledgeSearchResult,
  PackStatus,
  PackUpdateInfo,
} from '../../domain/rag';

export class TauriRagClient implements RagPort {
  search(query: KnowledgeSearchQuery): Promise<KnowledgeSearchResult> {
    return invoke<KnowledgeSearchResult>('rag_search', { query });
  }

  lookupEntity(name: string, limit?: number): Promise<EntityLookupResult> {
    return invoke<EntityLookupResult>('rag_lookup_entity', { name, limit });
  }

  getPackStatus(): Promise<PackStatus> {
    return invoke<PackStatus>('rag_get_pack_status');
  }

  checkUpdate(): Promise<PackUpdateInfo> {
    return invoke<PackUpdateInfo>('rag_check_update');
  }

  installUpdate(): Promise<PackStatus> {
    return invoke<PackStatus>('rag_install_update');
  }
}
