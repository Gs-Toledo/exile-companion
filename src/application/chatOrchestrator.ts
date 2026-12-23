import type { ImageAttachment, MessageCitation, StoredMessage } from '../domain/chat';
import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmResponse,
  type ProviderCapabilities,
  type ProviderLookup,
  type ProviderRuntimeConfig,
  type ToolDefinition,
} from '../domain/llm';
import type { RagPort, SecretsPort, StoragePort, WebSearchPort } from '../domain/ports';
import type { KnowledgeChunk } from '../domain/rag';
import type { AppSettings } from '../domain/settings';
import type { WebSearchResult } from '../domain/webSearch';
import {
  ContextBudgetManager,
  deduplicateCitations,
  getContextCharBudget,
} from './contextBudgetManager';
import type { SystemPromptComposer } from './systemPromptComposer';
import type { AgentToolContext, ToolRegistry } from './toolRegistry';

const DEFAULT_MAX_HISTORY_MESSAGES = 20;
const DEFAULT_PRE_RETRIEVAL_RAG_LIMIT = 6;
const DEFAULT_PRE_RETRIEVAL_WEB_LIMIT = 5;
const TRUNCATED_TOOL_SUFFIX = '...[truncated for context budget]';
export const MAX_TOOL_ROUNDS = 3;
export const OMITTED_IMAGE_NOTE = '[image omitted — active model does not support vision]';

export interface SendMessageParams {
  conversationId: string;
  text: string;
  attachments?: ImageAttachment[];
  onDelta: (accumulatedText: string) => void;
  onUserMessageSaved?: (userMessage: StoredMessage) => void;
  onToolStatus?: (status: string | null) => void;
  signal?: AbortSignal;
}

export interface SendMessageResult {
  userMessage: StoredMessage;
  assistantMessage: StoredMessage;
}

export interface ChatOrchestratorDeps {
  providers: ProviderLookup;
  storage: StoragePort;
  secrets: SecretsPort;
  promptComposer: SystemPromptComposer;
  maxHistoryMessages?: number;
  rag?: RagPort;
  webSearch?: WebSearchPort;
  toolRegistry?: ToolRegistry;
  contextBudget?: ContextBudgetManager;
}

function toLlmMessage(message: StoredMessage, supportsVision: boolean): LlmMessage {
  if (message.attachments.length === 0) {
    return {
      role: message.role,
      content: message.content,
    };
  }

  if (supportsVision) {
    return {
      role: message.role,
      content: message.content,
      attachments: message.attachments,
    };
  }

  return {
    role: message.role,
    content: `${message.content}\n${OMITTED_IMAGE_NOTE}`,
  };
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return (
    Boolean(signal?.aborted) ||
    (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError')
  );
}

function assertNotAborted(provider: LlmProvider, signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new LlmError('ABORTED', provider.id, `${provider.displayName} request was aborted.`);
  }
}

function capToolOutput(output: string, remaining: number): { content: string; used: number } {
  if (output.length <= remaining) {
    return { content: output, used: output.length };
  }
  if (remaining > TRUNCATED_TOOL_SUFFIX.length) {
    const content = `${output.slice(0, remaining - TRUNCATED_TOOL_SUFFIX.length)}${TRUNCATED_TOOL_SUFFIX}`;
    return { content, used: content.length };
  }
  return { content: TRUNCATED_TOOL_SUFFIX, used: Math.max(remaining, 0) };
}

/** Coordinates pre-flight guards, dual-mode RAG/Web orchestration, streaming LLM calls, and persistence. */
export class ChatOrchestrator {
  private readonly providers: ProviderLookup;
  private readonly storage: StoragePort;
  private readonly secrets: SecretsPort;
  private readonly promptComposer: SystemPromptComposer;
  private readonly maxHistoryMessages: number;
  private readonly rag?: RagPort;
  private readonly webSearch?: WebSearchPort;
  private readonly toolRegistry?: ToolRegistry;
  private readonly contextBudget: ContextBudgetManager;

  constructor(deps: ChatOrchestratorDeps) {
    this.providers = deps.providers;
    this.storage = deps.storage;
    this.secrets = deps.secrets;
    this.promptComposer = deps.promptComposer;
    this.maxHistoryMessages = deps.maxHistoryMessages ?? DEFAULT_MAX_HISTORY_MESSAGES;
    this.rag = deps.rag;
    this.webSearch = deps.webSearch;
    this.toolRegistry = deps.toolRegistry;
    this.contextBudget = deps.contextBudget ?? new ContextBudgetManager();
  }

  async sendMessage(params: SendMessageParams): Promise<SendMessageResult> {
    const trimmedText = params.text.trim();
    const attachments = params.attachments ?? [];

    if (!trimmedText && attachments.length === 0) {
      throw new Error('Message must contain non-empty text or at least one image attachment.');
    }

    const settings = await this.storage.getSettings();
    const provider = this.providers.get(settings.activeProvider);
    const capabilities = provider.getCapabilities(settings.activeModel);
    const supportsVision = capabilities.supportsVision;

    if (attachments.length > 0 && !supportsVision) {
      throw new LlmError(
        'VISION_NOT_SUPPORTED',
        provider.id,
        `Active model "${settings.activeModel}" on ${provider.displayName} does not support image attachments.`,
      );
    }

    const runtimeConfig = await this.resolveRuntimeConfig(provider, settings);
    const history = await this.storage.getMessages(params.conversationId);
    const recentHistory =
      this.maxHistoryMessages > 0 ? history.slice(-this.maxHistoryMessages) : [];

    const hasAttachedImage =
      supportsVision &&
      (attachments.length > 0 || recentHistory.some((msg) => msg.attachments.length > 0));

    const toolCtx: AgentToolContext = {
      ragEnabled: settings.ragEnabled,
      ragVectorEnabled: settings.ragVectorEnabled,
      webSearchEnabled: settings.webSearchEnabled,
    };
    const activeTools = this.toolRegistry ? this.toolRegistry.getActiveDefinitions(toolCtx) : [];
    const useAgenticMode =
      settings.orchestrationMode === 'auto' &&
      capabilities.supportsTools &&
      Boolean(this.toolRegistry) &&
      activeTools.length > 0;

    const userMessage = await this.storage.saveMessage({
      conversationId: params.conversationId,
      role: 'user',
      content: trimmedText,
      attachments,
    });
    params.onUserMessageSaved?.(userMessage);

    const historyMessages = recentHistory.map((msg) => toLlmMessage(msg, supportsVision));
    const currentUserMessage: LlmMessage = {
      role: 'user',
      content: trimmedText,
      ...(attachments.length > 0 ? { attachments } : {}),
    };

    const collectedCitations: MessageCitation[] = [];
    let assistantContent: string;

    if (useAgenticMode && this.toolRegistry) {
      assistantContent = await this.runAgenticTurn({
        provider,
        model: settings.activeModel,
        language: settings.conversationLanguage,
        hasAttachedImage,
        contextWindow: capabilities.contextWindow,
        historyMessages,
        currentUserMessage,
        runtimeConfig,
        toolRegistry: this.toolRegistry,
        toolCtx,
        activeTools,
        collectedCitations,
        onDelta: params.onDelta,
        onToolStatus: params.onToolStatus,
        signal: params.signal,
      });
    } else {
      assistantContent = await this.runDeterministicTurn({
        provider,
        model: settings.activeModel,
        language: settings.conversationLanguage,
        hasAttachedImage,
        capabilities,
        trimmedText,
        historyMessages,
        currentUserMessage,
        runtimeConfig,
        toolCtx,
        collectedCitations,
        onDelta: params.onDelta,
        onToolStatus: params.onToolStatus,
        signal: params.signal,
      });
    }

    const assistantMessage = await this.storage.saveMessage({
      conversationId: params.conversationId,
      role: 'assistant',
      content: assistantContent,
      attachments: [],
      citations: deduplicateCitations(collectedCitations),
    });

    return { userMessage, assistantMessage };
  }

  private async runAgenticTurn(params: {
    provider: LlmProvider;
    model: string;
    language: AppSettings['conversationLanguage'];
    hasAttachedImage: boolean;
    contextWindow?: number;
    historyMessages: LlmMessage[];
    currentUserMessage: LlmMessage;
    runtimeConfig: ProviderRuntimeConfig;
    toolRegistry: ToolRegistry;
    toolCtx: AgentToolContext;
    activeTools: ToolDefinition[];
    collectedCitations: MessageCitation[];
    onDelta: (accumulatedText: string) => void;
    onToolStatus?: (status: string | null) => void;
    signal?: AbortSignal;
  }): Promise<string> {
    const systemPrompt = this.promptComposer.compose({
      language: params.language,
      hasAttachedImage: params.hasAttachedImage,
      toolsAvailable: true,
    });
    const llmMessages: LlmMessage[] = [
      { role: 'system', content: systemPrompt },
      ...params.historyMessages,
      params.currentUserMessage,
    ];
    let remainingToolBudget = getContextCharBudget(params.contextWindow);

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const turn = await this.streamTurn(
          params.provider,
          params.model,
          llmMessages,
          params.runtimeConfig,
          params.activeTools,
          params.onDelta,
          params.signal,
        );

        const toolCalls = turn.response.toolCalls;
        if (!toolCalls || toolCalls.length === 0) {
          return turn.text;
        }

        if (turn.emittedDelta) {
          params.onDelta('');
        }

        llmMessages.push({
          role: 'assistant',
          content: turn.response.content,
          toolCalls,
        });

        for (const call of toolCalls) {
          assertNotAborted(params.provider, params.signal);
          params.onToolStatus?.(params.toolRegistry.getStatusLabel(call));
          const result = await params.toolRegistry.execute(call, params.toolCtx);
          params.collectedCitations.push(...result.citations);
          const capped = capToolOutput(result.output, remainingToolBudget);
          remainingToolBudget = Math.max(0, remainingToolBudget - capped.used);
          llmMessages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: capped.content,
          });
        }
      }

      const finalTurn = await this.streamTurn(
        params.provider,
        params.model,
        llmMessages,
        params.runtimeConfig,
        undefined,
        params.onDelta,
        params.signal,
      );
      return finalTurn.text;
    } finally {
      params.onToolStatus?.(null);
    }
  }

  private async runDeterministicTurn(params: {
    provider: LlmProvider;
    model: string;
    language: AppSettings['conversationLanguage'];
    hasAttachedImage: boolean;
    capabilities: ProviderCapabilities;
    trimmedText: string;
    historyMessages: LlmMessage[];
    currentUserMessage: LlmMessage;
    runtimeConfig: ProviderRuntimeConfig;
    toolCtx: AgentToolContext;
    collectedCitations: MessageCitation[];
    onDelta: (accumulatedText: string) => void;
    onToolStatus?: (status: string | null) => void;
    signal?: AbortSignal;
  }): Promise<string> {
    try {
      let ragChunks: KnowledgeChunk[] = [];
      let webResults: WebSearchResult[] = [];
      const fallbackNotes: string[] = [];

      if (params.toolCtx.ragEnabled && this.rag && params.trimmedText) {
        assertNotAborted(params.provider, params.signal);
        params.onToolStatus?.('Consultando base PoE 2...');
        try {
          const ragResult = await this.rag.search({
            query: params.trimmedText,
            category: null,
            limit: DEFAULT_PRE_RETRIEVAL_RAG_LIMIT,
            useVectors: params.toolCtx.ragVectorEnabled,
          });
          ragChunks = ragResult.chunks;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          fallbackNotes.push(
            `Local PoE 2 knowledge base search was unavailable (${message}). Answer cautiously without fabricating unverified details.`,
          );
        }
      }

      if (params.toolCtx.webSearchEnabled && this.webSearch && params.trimmedText) {
        assertNotAborted(params.provider, params.signal);
        params.onToolStatus?.('Pesquisando na web...');
        try {
          const webResponse = await this.webSearch.search(
            params.trimmedText,
            DEFAULT_PRE_RETRIEVAL_WEB_LIMIT,
          );
          webResults = webResponse.results;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          fallbackNotes.push(
            `Web search fallback: live web search failed (${message}). Answer with available PoE 2 knowledge and explicitly inform the user that live web search was unavailable.`,
          );
        }
      }

      assertNotAborted(params.provider, params.signal);

      const budgeted = this.contextBudget.allocateContext({
        contextWindow: params.capabilities.contextWindow,
        ragChunks,
        webResults,
      });
      params.collectedCitations.push(...budgeted.citations);

      const systemPrompt = this.promptComposer.compose({
        language: params.language,
        hasAttachedImage: params.hasAttachedImage,
        hasRetrievedContext: budgeted.formattedBlock.length > 0,
      });

      const contextBlock = [budgeted.formattedBlock, ...fallbackNotes]
        .filter((part) => part.length > 0)
        .join('\n\n');

      const llmMessages: LlmMessage[] = [
        { role: 'system', content: systemPrompt },
        ...(contextBlock ? [{ role: 'system' as const, content: contextBlock }] : []),
        ...params.historyMessages,
        params.currentUserMessage,
      ];

      const turn = await this.streamTurn(
        params.provider,
        params.model,
        llmMessages,
        params.runtimeConfig,
        undefined,
        params.onDelta,
        params.signal,
      );
      return turn.text;
    } finally {
      params.onToolStatus?.(null);
    }
  }

  private async resolveRuntimeConfig(
    provider: LlmProvider,
    settings: AppSettings,
  ): Promise<ProviderRuntimeConfig> {
    const apiKey = provider.secretId ? await this.secrets.getApiKey(provider.secretId) : null;

    if (provider.requiresApiKey && !apiKey?.trim()) {
      throw new LlmError(
        'MISSING_API_KEY',
        provider.id,
        `API key is required for ${provider.displayName}.`,
      );
    }

    const baseUrl =
      provider.id === 'ollama'
        ? settings.ollamaBaseUrl
        : provider.id === 'openai-compatible'
          ? settings.openaiCompatibleBaseUrl
          : undefined;

    return {
      apiKey,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
    };
  }

  private async streamTurn(
    provider: LlmProvider,
    model: string,
    messages: LlmMessage[],
    config: ProviderRuntimeConfig,
    tools: ToolDefinition[] | undefined,
    onDelta: (accumulatedText: string) => void,
    signal?: AbortSignal,
  ): Promise<{ response: LlmResponse; text: string; emittedDelta: boolean }> {
    let accumulated = '';
    let emittedDelta = false;
    try {
      assertNotAborted(provider, signal);

      const response = await provider.streamChat(
        {
          model,
          messages,
          config,
          ...(tools && tools.length > 0 ? { tools } : {}),
        },
        (delta) => {
          emittedDelta = true;
          accumulated += delta;
          onDelta(accumulated);
        },
        signal,
      );

      assertNotAborted(provider, signal);

      return {
        response,
        text: response.content || accumulated,
        emittedDelta,
      };
    } catch (err) {
      if (err instanceof LlmError) {
        throw err;
      }
      if (isAbortError(err, signal)) {
        throw new LlmError('ABORTED', provider.id, `${provider.displayName} request was aborted.`);
      }
      throw err;
    }
  }
}
