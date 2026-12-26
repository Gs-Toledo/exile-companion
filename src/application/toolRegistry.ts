import type { MessageCitation } from '../domain/chat';
import type { ToolCall, ToolDefinition } from '../domain/llm';
import type { RagPort, WebSearchPort } from '../domain/ports';
import type { EntityLookupResult, KnowledgeSearchResult } from '../domain/rag';
import type { WebSearchResponse } from '../domain/webSearch';
import { deduplicateCitations } from './contextBudgetManager';

export interface AgentToolContext {
  ragEnabled: boolean;
  ragVectorEnabled: boolean;
  webSearchEnabled: boolean;
}

export interface ToolExecutionResult {
  output: string;
  citations: MessageCitation[];
}

export interface AgentTool {
  readonly definition: ToolDefinition;
  isEnabled(ctx: AgentToolContext): boolean;
  getStatusLabel(args: Record<string, unknown>): string;
  execute(args: Record<string, unknown>, ctx: AgentToolContext): Promise<ToolExecutionResult>;
}

function readString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const MAX_TOOL_RESULTS = 10;

function readPositiveInt(
  args: Record<string, unknown>,
  key: string,
  max: number = MAX_TOOL_RESULTS,
): number | undefined {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return undefined;
  }
  return Math.min(Math.floor(value), max);
}

function formatError(message: string): ToolExecutionResult {
  return {
    output: JSON.stringify({ error: message }),
    citations: [],
  };
}

function formatKnowledgeSearchResult(result: KnowledgeSearchResult): ToolExecutionResult {
  if (result.chunks.length === 0) {
    return {
      output: 'No matching Path of Exile 2 knowledge base entries were found.',
      citations: [],
    };
  }

  const lines: string[] = [];
  if (result.packPatch) {
    lines.push(`Pack patch: ${result.packPatch} (mode: ${result.mode})`);
  }
  if (result.fallbackReason) {
    lines.push(`Fallback note: ${result.fallbackReason}`);
  }

  const citations: MessageCitation[] = [];
  for (const chunk of result.chunks) {
    const header = [chunk.category, chunk.title, chunk.patch ? `patch ${chunk.patch}` : null]
      .filter(Boolean)
      .join(' | ');
    const urlLine = chunk.sourceUrl ? `\nSource: ${chunk.sourceUrl}` : '';
    lines.push(`[${header}]${urlLine}\n${chunk.content.trim()}`);
    citations.push({
      sourceType: 'rag',
      title: chunk.title,
      url: chunk.sourceUrl,
      category: chunk.category,
    });
  }

  return {
    output: lines.join('\n\n'),
    citations: deduplicateCitations(citations),
  };
}

function formatEntityLookupResult(name: string, result: EntityLookupResult): ToolExecutionResult {
  const sections: string[] = [];
  const citations: MessageCitation[] = [];

  for (const node of result.passiveNodes) {
    const stats = node.stats.length > 0 ? ` — ${node.stats.join('; ')}` : '';
    const desc = node.description ? ` (${node.description})` : '';
    sections.push(`[passive_node | ${node.nodeType}] ${node.name}${stats}${desc}`);
    citations.push({
      sourceType: 'rag',
      title: node.name,
      url: null,
      category: 'passive_node',
    });
  }

  for (const item of result.itemBases) {
    const implicits = item.implicitMods.length > 0 ? ` — ${item.implicitMods.join('; ')}` : '';
    sections.push(`[item_base | ${item.itemClass}] ${item.name}${implicits}`);
    citations.push({
      sourceType: 'rag',
      title: item.name,
      url: null,
      category: 'item_base',
    });
  }

  for (const mod of result.modPools) {
    sections.push(
      `[mod_pool | ${mod.affixType} | ${mod.itemClass} | T${mod.tier} ilvl ${mod.minIlvl}] ${mod.modGroup}: ${mod.text}`,
    );
    citations.push({
      sourceType: 'rag',
      title: mod.modGroup,
      url: null,
      category: 'mod_pool',
    });
  }

  for (const gem of result.skillGems) {
    const spirit = gem.spiritCost !== null ? ` (Spirit: ${gem.spiritCost})` : '';
    sections.push(`[skill_gem | ${gem.gemType}] ${gem.name}${spirit} — ${gem.description}`);
    citations.push({
      sourceType: 'rag',
      title: gem.name,
      url: null,
      category: 'skill_gem',
    });
  }

  if (sections.length === 0) {
    return {
      output: `No matching Path of Exile 2 entities found for "${name}".`,
      citations: [],
    };
  }

  return {
    output: sections.join('\n'),
    citations: deduplicateCitations(citations),
  };
}

function formatWebSearchResponse(response: WebSearchResponse): ToolExecutionResult {
  if (response.results.length === 0) {
    return {
      output: 'No relevant web search results were found.',
      citations: [],
    };
  }

  const lines = [`Web search provider: ${response.provider}`];
  const citations: MessageCitation[] = [];

  for (const item of response.results) {
    lines.push(`[${item.source}] ${item.title}\nSource: ${item.url}\n${item.snippet.trim()}`);
    citations.push({
      sourceType: 'web',
      title: item.title,
      url: item.url,
    });
  }

  return {
    output: lines.join('\n\n'),
    citations: deduplicateCitations(citations),
  };
}

/** Extensible registry of agentic tools exposed to tool-capable LLM providers. */
export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  register(tool: AgentTool): void {
    this.tools.set(tool.definition.name, tool);
  }

  getActiveDefinitions(ctx: AgentToolContext): ToolDefinition[] {
    const active: ToolDefinition[] = [];
    for (const tool of this.tools.values()) {
      if (tool.isEnabled(ctx)) {
        active.push(tool.definition);
      }
    }
    return active;
  }

  getStatusLabel(call: ToolCall): string {
    const tool = this.tools.get(call.name);
    if (!tool) {
      return `Executando ${call.name}...`;
    }
    return tool.getStatusLabel(call.arguments);
  }

  async execute(call: ToolCall, ctx: AgentToolContext): Promise<ToolExecutionResult> {
    const tool = this.tools.get(call.name);
    if (!tool) {
      return formatError(`Unknown tool: "${call.name}".`);
    }
    if (!tool.isEnabled(ctx)) {
      return formatError(`Tool "${call.name}" is currently disabled.`);
    }

    try {
      return await tool.execute(call.arguments, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return formatError(`Tool "${call.name}" failed: ${message}`);
    }
  }
}

function createSearchKnowledgeTool(rag: RagPort): AgentTool {
  return {
    definition: {
      name: 'search_poe2_knowledge',
      description:
        'Search the local Path of Exile 2 knowledge base for mechanics, gems, crafting rules, and patch notes.',
      parametersSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query about Path of Exile 2.' },
          category: {
            type: 'string',
            enum: ['mechanic', 'skill', 'craft', 'route'],
            description:
              'Optional category filter ("mechanic", "skill", "craft", or "route"). Use lookup_game_entity for passive nodes, item bases, mod pools, or skill gems.',
          },
          limit: { type: 'integer', description: 'Optional maximum number of chunks to return.' },
        },
        required: ['query'],
      },
    },
    isEnabled: (ctx) => ctx.ragEnabled,
    getStatusLabel: (args) => {
      const query = readString(args, 'query');
      return query ? `Consultando base PoE 2: "${query}"...` : 'Consultando base PoE 2...';
    },
    execute: async (args, ctx) => {
      const query = readString(args, 'query');
      if (!query) {
        return formatError('Argument "query" must be a non-empty string.');
      }
      const category = readString(args, 'category') ?? null;
      const limit = readPositiveInt(args, 'limit', MAX_TOOL_RESULTS) ?? 6;
      const result = await rag.search({
        query,
        category,
        limit,
        useVectors: ctx.ragVectorEnabled,
      });
      return formatKnowledgeSearchResult(result);
    },
  };
}

function createLookupEntityTool(rag: RagPort): AgentTool {
  return {
    definition: {
      name: 'lookup_game_entity',
      description:
        'Look up structured Path of Exile 2 entities such as passive nodes, keystones, item bases, mod pools, and skill gems.',
      parametersSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact or partial English entity name.' },
          limit: { type: 'integer', description: 'Optional maximum matches per entity table.' },
        },
        required: ['name'],
      },
    },
    isEnabled: (ctx) => ctx.ragEnabled,
    getStatusLabel: (args) => {
      const name = readString(args, 'name');
      return name ? `Buscando entidade PoE 2: "${name}"...` : 'Buscando entidade PoE 2...';
    },
    execute: async (args) => {
      const name = readString(args, 'name');
      if (!name) {
        return formatError('Argument "name" must be a non-empty string.');
      }
      const limit = readPositiveInt(args, 'limit', MAX_TOOL_RESULTS);
      const result = await rag.lookupEntity(name, limit);
      return formatEntityLookupResult(name, result);
    },
  };
}

function createSearchWebTool(webSearch: WebSearchPort): AgentTool {
  return {
    definition: {
      name: 'search_web',
      description:
        'Search the web for recent Path of Exile 2 news, patch notes, hotfixes, and community updates.',
      parametersSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Web search query about Path of Exile 2.' },
          maxResults: { type: 'integer', description: 'Optional maximum number of web results.' },
        },
        required: ['query'],
      },
    },
    isEnabled: (ctx) => ctx.webSearchEnabled,
    getStatusLabel: (args) => {
      const query = readString(args, 'query');
      return query ? `Pesquisando na web: "${query}"...` : 'Pesquisando na web...';
    },
    execute: async (args) => {
      const query = readString(args, 'query');
      if (!query) {
        return formatError('Argument "query" must be a non-empty string.');
      }
      const maxResults = readPositiveInt(args, 'maxResults', MAX_TOOL_RESULTS);
      const response = await webSearch.search(query, maxResults);
      return formatWebSearchResponse(response);
    },
  };
}

/** Creates the default Phase 2 tool registry containing RAG and web search tools for supplied ports. */
export function createDefaultToolRegistry(deps: {
  rag?: RagPort;
  webSearch?: WebSearchPort;
}): ToolRegistry {
  const registry = new ToolRegistry();

  if (deps.rag) {
    registry.register(createSearchKnowledgeTool(deps.rag));
    registry.register(createLookupEntityTool(deps.rag));
  }

  if (deps.webSearch) {
    registry.register(createSearchWebTool(deps.webSearch));
  }

  return registry;
}
