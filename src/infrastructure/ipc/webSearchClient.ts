import { invoke } from '@tauri-apps/api/core';
import type { WebSearchPort } from '../../domain/ports';
import type { WebSearchResponse } from '../../domain/webSearch';

export class TauriWebSearchClient implements WebSearchPort {
  search(query: string, maxResults?: number): Promise<WebSearchResponse> {
    return invoke<WebSearchResponse>('web_search', { query, maxResults });
  }
}
