import { describe, expect, it, vi } from 'vitest';
import type { RagPort, WebSearchPort } from '../domain/ports';
import { createDefaultToolRegistry, ToolRegistry, type AgentTool } from './toolRegistry';

function createFakeRagPort(overrides: Partial<RagPort> = {}): RagPort {
  return {
    search: vi.fn(async () => ({
      chunks: [
        {
          id: 'c1',
          title: 'Cast on Freeze',
          content: 'Meta skill gem that reserves 60 Spirit.',
          category: 'skill_gem',
          entityName: 'Cast on Freeze',
          patch: '0.2.0',
          sourceUrl: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
          score: 0.92,
        },
      ],
      mode: 'hybridRrf' as const,
      packPatch: '0.2.0',
      fallbackReason: null,
    })),
    lookupEntity: vi.fn(async () => ({
      passiveNodes: [
        {
          id: 42,
          name: 'Chaos Inoculation',
          nodeType: 'keystone',
          stats: ['Maximum Life becomes 1', 'Immune to Chaos Damage'],
          description: null,
        },
      ],
      itemBases: [],
      modPools: [],
      skillGems: [],
    })),
    getPackStatus: vi.fn(),
    checkUpdate: vi.fn(),
    installUpdate: vi.fn(),
    ...overrides,
  };
}

function createFakeWebSearchPort(overrides: Partial<WebSearchPort> = {}): WebSearchPort {
  return {
    search: vi.fn(async () => ({
      provider: 'official-poe2' as const,
      results: [
        {
          title: 'Dawn of the Hunt Patch Notes',
          url: 'https://www.pathofexile.com/forum/view-thread/1234',
          snippet: 'Balance adjustments for meta gems.',
          source: 'official-poe2',
        },
      ],
    })),
    ...overrides,
  };
}

describe('ToolRegistry', () => {
  it('enables tools based on ragEnabled and webSearchEnabled flags', () => {
    const registry = createDefaultToolRegistry({
      rag: createFakeRagPort(),
      webSearch: createFakeWebSearchPort(),
    });

    expect(
      registry
        .getActiveDefinitions({ ragEnabled: false, ragVectorEnabled: false, webSearchEnabled: false })
        .map((t) => t.name),
    ).toEqual([]);

    expect(
      registry
        .getActiveDefinitions({ ragEnabled: true, ragVectorEnabled: false, webSearchEnabled: false })
        .map((t) => t.name),
    ).toEqual(['search_poe2_knowledge', 'lookup_game_entity']);

    expect(
      registry
        .getActiveDefinitions({ ragEnabled: false, ragVectorEnabled: false, webSearchEnabled: true })
        .map((t) => t.name),
    ).toEqual(['search_web']);

    expect(
      registry
        .getActiveDefinitions({ ragEnabled: true, ragVectorEnabled: true, webSearchEnabled: true })
        .map((t) => t.name),
    ).toEqual(['search_poe2_knowledge', 'lookup_game_entity', 'search_web']);
  });

  it('executes search_poe2_knowledge and lookup_game_entity returning formatted output and citations', async () => {
    const rag = createFakeRagPort();
    const registry = createDefaultToolRegistry({ rag });
    const ctx = { ragEnabled: true, ragVectorEnabled: true, webSearchEnabled: false };

    const searchDef = registry
      .getActiveDefinitions(ctx)
      .find((t) => t.name === 'search_poe2_knowledge');
    const properties = searchDef?.parametersSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(properties.category).toMatchObject({
      type: 'string',
      enum: ['mechanic', 'skill', 'craft', 'route'],
    });

    const searchRes = await registry.execute(
      {
        id: 'tc-1',
        name: 'search_poe2_knowledge',
        arguments: { query: 'Cast on Freeze spirit', category: 'skill', limit: 3 },
      },
      ctx,
    );

    expect(rag.search).toHaveBeenCalledWith({
      query: 'Cast on Freeze spirit',
      category: 'skill',
      limit: 3,
      useVectors: true,
    });
    expect(searchRes.output).toContain('Cast on Freeze');
    expect(searchRes.output).toContain('reserves 60 Spirit');
    expect(searchRes.citations).toEqual([
      {
        sourceType: 'rag',
        title: 'Cast on Freeze',
        url: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
        category: 'skill_gem',
      },
    ]);

    const entityRes = await registry.execute(
      {
        id: 'tc-2',
        name: 'lookup_game_entity',
        arguments: { name: 'Chaos Inoculation', limit: 2 },
      },
      ctx,
    );

    expect(rag.lookupEntity).toHaveBeenCalledWith('Chaos Inoculation', 2);
    expect(entityRes.output).toContain('Chaos Inoculation');
    expect(entityRes.output).toContain('Immune to Chaos Damage');
    expect(entityRes.citations).toEqual([
      {
        sourceType: 'rag',
        title: 'Chaos Inoculation',
        url: null,
        category: 'passive_node',
      },
    ]);
  });

  it('catches search_web provider failures cleanly without throwing unhandled exceptions', async () => {
    const webSearch = createFakeWebSearchPort({
      search: vi.fn(async () => {
        throw new Error('Missing Tavily API key');
      }),
    });
    const registry = createDefaultToolRegistry({ webSearch });
    const ctx = { ragEnabled: false, ragVectorEnabled: false, webSearchEnabled: true };

    const result = await registry.execute(
      {
        id: 'tc-web',
        name: 'search_web',
        arguments: { query: 'PoE 2 patch 0.2.0 notes', maxResults: 3 },
      },
      ctx,
    );

    expect(result.output).toMatch(/Missing Tavily API key/i);
    expect(result.output).toMatch(/error|failed/i);
    expect(result.citations).toEqual([]);
  });

  it('returns structured error output for unknown or disabled tools without throwing', async () => {
    const registry = createDefaultToolRegistry({
      webSearch: createFakeWebSearchPort(),
    });
    const ctx = { ragEnabled: false, ragVectorEnabled: false, webSearchEnabled: false };

    const unknownRes = await registry.execute(
      { id: 'tc-u', name: 'non_existent_tool', arguments: {} },
      ctx,
    );
    expect(unknownRes.output).toMatch(/unknown tool/i);
    expect(unknownRes.citations).toEqual([]);

    const disabledRes = await registry.execute(
      { id: 'tc-d', name: 'search_web', arguments: { query: 'poe2' } },
      ctx,
    );
    expect(disabledRes.output).toMatch(/disabled/i);
    expect(disabledRes.citations).toEqual([]);
  });

  it('supports registering custom tools via OCP without altering existing tools', async () => {
    const registry = new ToolRegistry();
    const customTool: AgentTool = {
      definition: {
        name: 'price_check_item',
        description: 'Check item price',
        parametersSchema: { type: 'object', properties: {} },
      },
      isEnabled: () => true,
      getStatusLabel: () => 'Checando preço...',
      execute: async () => ({ output: '10 Exalted Orbs', citations: [] }),
    };

    registry.register(customTool);

    expect(
      registry.getActiveDefinitions({
        ragEnabled: false,
        ragVectorEnabled: false,
        webSearchEnabled: false,
      }),
    ).toEqual([customTool.definition]);
    expect(
      registry.getStatusLabel({ id: 'tc-p', name: 'price_check_item', arguments: {} }),
    ).toBe('Checando preço...');
    expect(
      await registry.execute(
        { id: 'tc-p', name: 'price_check_item', arguments: {} },
        { ragEnabled: false, ragVectorEnabled: false, webSearchEnabled: false },
      ),
    ).toEqual({ output: '10 Exalted Orbs', citations: [] });
  });

  it('clamps oversized limit and maxResults arguments to 10 across RAG and web tools', async () => {
    const rag = createFakeRagPort();
    const webSearch = createFakeWebSearchPort();
    const registry = createDefaultToolRegistry({ rag, webSearch });
    const ctx = { ragEnabled: true, ragVectorEnabled: false, webSearchEnabled: true };

    await registry.execute(
      { id: 'tc-l1', name: 'search_poe2_knowledge', arguments: { query: 'spirit', limit: 500 } },
      ctx,
    );
    expect(rag.search).toHaveBeenCalledWith({
      query: 'spirit',
      category: null,
      limit: 10,
      useVectors: false,
    });

    await registry.execute(
      { id: 'tc-l2', name: 'lookup_game_entity', arguments: { name: 'Spark', limit: 999 } },
      ctx,
    );
    expect(rag.lookupEntity).toHaveBeenCalledWith('Spark', 10);

    await registry.execute(
      { id: 'tc-l3', name: 'search_web', arguments: { query: 'poe2 patch', maxResults: 250 } },
      ctx,
    );
    expect(webSearch.search).toHaveBeenCalledWith('poe2 patch', 10);
  });
});
