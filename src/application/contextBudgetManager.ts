import type { MessageCitation } from '../domain/chat';
import type { KnowledgeChunk } from '../domain/rag';
import type { WebSearchResult } from '../domain/webSearch';

export const COMPACT_CONTEXT_CHAR_BUDGET = 4000;
export const STANDARD_CONTEXT_CHAR_BUDGET = 14000;

const COMPACT_CONTEXT_WINDOW_THRESHOLD = 8192;
const OPEN_TAG = '<retrieved_context>\n';
const CLOSE_TAG = '\n</retrieved_context>';
const ENTRY_SEPARATOR = '\n\n';

export interface ContextBudgetInput {
  contextWindow?: number;
  ragChunks: KnowledgeChunk[];
  webResults: WebSearchResult[];
}

export interface ContextBudgetOutput {
  formattedBlock: string;
  citations: MessageCitation[];
  truncated: boolean;
}

interface BudgetCandidate {
  entry: string;
  citation: MessageCitation;
}

/** Returns the character budget corresponding to the active model's context window. */
export function getContextCharBudget(contextWindow?: number): number {
  return contextWindow !== undefined && contextWindow <= COMPACT_CONTEXT_WINDOW_THRESHOLD
    ? COMPACT_CONTEXT_CHAR_BUDGET
    : STANDARD_CONTEXT_CHAR_BUDGET;
}

/** Deduplicates citations by sourceType, url, and title while preserving first-seen order. */
export function deduplicateCitations(citations: MessageCitation[]): MessageCitation[] {
  const seen = new Set<string>();
  const unique: MessageCitation[] = [];

  for (const citation of citations) {
    const key = `${citation.sourceType}\0${citation.url ?? ''}\0${citation.title}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(citation);
  }

  return unique;
}

function formatRagCandidate(chunk: KnowledgeChunk): BudgetCandidate {
  const headerParts = ['RAG', chunk.category, chunk.title];
  if (chunk.patch) {
    headerParts.push(`patch ${chunk.patch}`);
  }
  if (chunk.sourceUrl) {
    headerParts.push(chunk.sourceUrl);
  }

  return {
    entry: `[${headerParts.join(' | ')}]\n${chunk.content.trim()}`,
    citation: {
      sourceType: 'rag',
      title: chunk.title,
      url: chunk.sourceUrl,
      category: chunk.category,
    },
  };
}

function formatWebCandidate(result: WebSearchResult): BudgetCandidate {
  return {
    entry: `[WEB | ${result.source} | ${result.title} | ${result.url}]\n${result.snippet.trim()}`,
    citation: {
      sourceType: 'web',
      title: result.title,
      url: result.url,
    },
  };
}

function trimToFit(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return '';
  }
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars === 1) {
    return text.slice(0, 1);
  }
  return `${text.slice(0, maxChars - 1)}…`;
}

/** Selects and formats retrieved RAG/Web snippets within the active model's character budget. */
export class ContextBudgetManager {
  allocateContext(input: ContextBudgetInput): ContextBudgetOutput {
    if (input.ragChunks.length === 0 && input.webResults.length === 0) {
      return {
        formattedBlock: '',
        citations: [],
        truncated: false,
      };
    }

    const budget = getContextCharBudget(input.contextWindow);

    const sortedChunks = [...input.ragChunks].sort((a, b) => b.score - a.score);
    const candidates: BudgetCandidate[] = [
      ...sortedChunks.map(formatRagCandidate),
      ...input.webResults.map(formatWebCandidate),
    ];

    const sections: string[] = [];
    const includedCitations: MessageCitation[] = [];
    let usedChars = OPEN_TAG.length + CLOSE_TAG.length;
    let truncated = false;

    for (const candidate of candidates) {
      const separatorLength = sections.length > 0 ? ENTRY_SEPARATOR.length : 0;
      const remaining = budget - usedChars - separatorLength;

      if (candidate.entry.length <= remaining) {
        sections.push(candidate.entry);
        includedCitations.push(candidate.citation);
        usedChars += separatorLength + candidate.entry.length;
        continue;
      }

      if (sections.length === 0 && remaining > 0) {
        const trimmedEntry = trimToFit(candidate.entry, remaining);
        sections.push(trimmedEntry);
        includedCitations.push(candidate.citation);
        truncated = true;
        break;
      }

      truncated = true;
      break;
    }

    if (sections.length === 0) {
      return {
        formattedBlock: '',
        citations: [],
        truncated,
      };
    }

    return {
      formattedBlock: `${OPEN_TAG}${sections.join(ENTRY_SEPARATOR)}${CLOSE_TAG}`,
      citations: deduplicateCitations(includedCitations),
      truncated,
    };
  }
}
