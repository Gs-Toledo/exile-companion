import { describe, expect, it } from 'vitest';
import type { KnowledgeChunk } from '../domain/rag';
import type { WebSearchResult } from '../domain/webSearch';
import {
  COMPACT_CONTEXT_CHAR_BUDGET,
  ContextBudgetManager,
  STANDARD_CONTEXT_CHAR_BUDGET,
} from './contextBudgetManager';

function makeChunk(overrides: Partial<KnowledgeChunk> & { id: string }): KnowledgeChunk {
  return {
    title: `Chunk ${overrides.id}`,
    content: 'PoE 2 knowledge snippet.',
    category: 'mechanic',
    entityName: null,
    patch: '0.2.0',
    sourceUrl: `https://poe2wiki.net/wiki/${overrides.id}`,
    score: 0.5,
    ...overrides,
  };
}

function makeWebResult(overrides: Partial<WebSearchResult> & { title: string }): WebSearchResult {
  return {
    url: `https://www.pathofexile.com/forum/${encodeURIComponent(overrides.title)}`,
    snippet: 'Official PoE 2 news snippet.',
    source: 'official-poe2',
    ...overrides,
  };
}

describe('ContextBudgetManager', () => {
  const manager = new ContextBudgetManager();

  it('returns empty block and no citations when both RAG and web lists are empty', () => {
    const result = manager.allocateContext({
      contextWindow: 4096,
      ragChunks: [],
      webResults: [],
    });

    expect(result).toEqual({
      formattedBlock: '',
      citations: [],
      truncated: false,
    });
  });

  it('enforces COMPACT_CONTEXT_CHAR_BUDGET for small local contextWindow (4096) and omits citations for dropped chunks', () => {
    const ragChunks: KnowledgeChunk[] = [
      makeChunk({
        id: 'top',
        title: 'Spirit Reservation',
        score: 0.95,
        content: 'A'.repeat(2500),
      }),
      makeChunk({
        id: 'dropped-rag',
        title: 'Dropped Lower Score Chunk',
        score: 0.4,
        content: 'B'.repeat(2500),
      }),
    ];
    const webResults: WebSearchResult[] = [
      makeWebResult({
        title: 'Dropped Web Result',
        snippet: 'C'.repeat(500),
      }),
    ];

    const result = manager.allocateContext({
      contextWindow: 4096,
      ragChunks,
      webResults,
    });

    expect(result.truncated).toBe(true);
    expect(result.formattedBlock.length).toBeLessThanOrEqual(COMPACT_CONTEXT_CHAR_BUDGET);
    expect(result.formattedBlock).toContain('<retrieved_context>');
    expect(result.formattedBlock).toContain('</retrieved_context>');
    expect(result.formattedBlock).toContain('Spirit Reservation');
    expect(result.formattedBlock).not.toContain('Dropped Lower Score Chunk');
    expect(result.formattedBlock).not.toContain('Dropped Web Result');
    expect(result.citations).toEqual([
      {
        sourceType: 'rag',
        title: 'Spirit Reservation',
        url: 'https://poe2wiki.net/wiki/top',
        category: 'mechanic',
      },
    ]);
  });

  it('truncates a single oversized top chunk so it still fits within the compact budget', () => {
    const result = manager.allocateContext({
      contextWindow: 4096,
      ragChunks: [
        makeChunk({
          id: 'huge',
          title: 'Oversized Guide',
          score: 0.99,
          content: 'X'.repeat(10000),
        }),
      ],
      webResults: [],
    });

    expect(result.truncated).toBe(true);
    expect(result.formattedBlock.length).toBeLessThanOrEqual(COMPACT_CONTEXT_CHAR_BUDGET);
    expect(result.formattedBlock).toContain('<retrieved_context>');
    expect(result.formattedBlock).toContain('</retrieved_context>');
    expect(result.formattedBlock).toContain('Oversized Guide');
    expect(result.citations).toEqual([
      {
        sourceType: 'rag',
        title: 'Oversized Guide',
        url: 'https://poe2wiki.net/wiki/huge',
        category: 'mechanic',
      },
    ]);
  });

  it('orders RAG chunks by highest score first and applies STANDARD_CONTEXT_CHAR_BUDGET for wide context windows', () => {
    const result = manager.allocateContext({
      contextWindow: 128000,
      ragChunks: [
        makeChunk({
          id: 'low',
          title: 'Lower Score Chunk',
          score: 0.2,
          content: 'L'.repeat(5000),
        }),
        makeChunk({
          id: 'high',
          title: 'Higher Score Chunk',
          score: 0.9,
          content: 'H'.repeat(5000),
        }),
      ],
      webResults: [
        makeWebResult({
          title: 'Patch Notes 0.2.0',
          snippet: 'W'.repeat(2000),
        }),
      ],
    });

    expect(result.truncated).toBe(false);
    expect(result.formattedBlock.length).toBeGreaterThan(COMPACT_CONTEXT_CHAR_BUDGET);
    expect(result.formattedBlock.length).toBeLessThanOrEqual(STANDARD_CONTEXT_CHAR_BUDGET);
    expect(result.formattedBlock.indexOf('Higher Score Chunk')).toBeLessThan(
      result.formattedBlock.indexOf('Lower Score Chunk'),
    );
    expect(result.formattedBlock.indexOf('Lower Score Chunk')).toBeLessThan(
      result.formattedBlock.indexOf('Patch Notes 0.2.0'),
    );
  });

  it('includes both RAG and Web results with deduplicated citations when within budget', () => {
    const result = manager.allocateContext({
      ragChunks: [
        makeChunk({
          id: 'dup-1',
          title: 'Cast on Freeze',
          sourceUrl: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
          category: 'skill_gem',
          score: 0.9,
        }),
        makeChunk({
          id: 'dup-2',
          title: 'Cast on Freeze',
          sourceUrl: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
          category: 'skill_gem',
          score: 0.85,
        }),
      ],
      webResults: [
        makeWebResult({
          title: 'PoE 2 Patch 0.2.0',
          url: 'https://www.pathofexile.com/patch-0-2-0',
          snippet: 'Updated spirit reservation costs.',
        }),
        makeWebResult({
          title: 'PoE 2 Patch 0.2.0',
          url: 'https://www.pathofexile.com/patch-0-2-0',
          snippet: 'Duplicate search result entry.',
        }),
      ],
    });

    expect(result.truncated).toBe(false);
    expect(result.formattedBlock).toContain('Cast on Freeze');
    expect(result.formattedBlock).toContain('PoE 2 Patch 0.2.0');
    expect(result.citations).toEqual([
      {
        sourceType: 'rag',
        title: 'Cast on Freeze',
        url: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
        category: 'skill_gem',
      },
      {
        sourceType: 'web',
        title: 'PoE 2 Patch 0.2.0',
        url: 'https://www.pathofexile.com/patch-0-2-0',
      },
    ]);
  });
});
