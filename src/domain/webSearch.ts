import type { WebSearchProviderId } from './settings';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface WebSearchResponse {
  provider: WebSearchProviderId;
  results: WebSearchResult[];
}
