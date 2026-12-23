import { describe, expect, it, vi } from 'vitest';
import type {
  ConversationSummary,
  ImageAttachment,
  NewMessage,
  StoredMessage,
} from '../domain/chat';
import {
  LlmError,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
  type ProviderId,
  type ProviderLookup,
  type ProviderSecretId,
} from '../domain/llm';
import type { RagPort, SecretsPort, StoragePort, WebSearchPort } from '../domain/ports';
import { DEFAULT_RAG_MANIFEST_URL, type AppSettings } from '../domain/settings';
import { ChatOrchestrator, MAX_TOOL_ROUNDS, OMITTED_IMAGE_NOTE } from './chatOrchestrator';
import { COMPACT_CONTEXT_CHAR_BUDGET, ContextBudgetManager } from './contextBudgetManager';
import { SystemPromptComposer } from './systemPromptComposer';
import { createDefaultToolRegistry } from './toolRegistry';

function createDefaultSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    windowMode: 'overlayDrawer',
    dockSide: 'right',
    overlayOpacity: 0.92,
    toggleHotkey: 'Alt+Space',
    screenshotHotkey: 'Alt+S',
    conversationLanguage: 'en',
    activeProvider: 'ollama',
    activeModel: 'qwen2.5vl:7b',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    openaiCompatibleBaseUrl: 'http://127.0.0.1:1234/v1',
    ragEnabled: true,
    ragVectorEnabled: false,
    ragManifestUrl: DEFAULT_RAG_MANIFEST_URL,
    webSearchEnabled: false,
    webSearchProvider: 'official-poe2',
    orchestrationMode: 'auto',
    detachedBounds: null,
    ...overrides,
  };
}

class InMemoryStorage implements StoragePort {
  private settings: AppSettings;
  private messagesByConversation = new Map<string, StoredMessage[]>();
  private nextId = 1;

  constructor(initialSettings: AppSettings = createDefaultSettings()) {
    this.settings = initialSettings;
  }

  async getSettings(): Promise<AppSettings> {
    return { ...this.settings };
  }

  async updateSettings(settings: AppSettings): Promise<void> {
    this.settings = { ...settings };
  }

  async listConversations(): Promise<ConversationSummary[]> {
    return [];
  }

  async createConversation(title: string): Promise<ConversationSummary> {
    const now = new Date().toISOString();
    return { id: `conv-${this.nextId++}`, title, createdAt: now, updatedAt: now };
  }

  async getMessages(conversationId: string): Promise<StoredMessage[]> {
    return [...(this.messagesByConversation.get(conversationId) ?? [])];
  }

  async saveMessage(message: NewMessage): Promise<StoredMessage> {
    const stored: StoredMessage = {
      id: `msg-${this.nextId++}`,
      conversationId: message.conversationId,
      role: message.role,
      content: message.content,
      attachments: [...message.attachments],
      citations: [...(message.citations ?? [])],
      createdAt: new Date().toISOString(),
    };
    const existing = this.messagesByConversation.get(message.conversationId) ?? [];
    existing.push(stored);
    this.messagesByConversation.set(message.conversationId, existing);
    return stored;
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.messagesByConversation.delete(conversationId);
  }
}

class InMemorySecrets implements SecretsPort {
  private keys = new Map<ProviderSecretId, string>();

  async saveApiKey(provider: ProviderSecretId, value: string): Promise<void> {
    this.keys.set(provider, value);
  }

  async hasApiKey(provider: ProviderSecretId): Promise<boolean> {
    return this.keys.has(provider);
  }

  async deleteApiKey(provider: ProviderSecretId): Promise<void> {
    this.keys.delete(provider);
  }

  async getApiKey(provider: ProviderSecretId): Promise<string | null> {
    return this.keys.get(provider) ?? null;
  }
}

interface FakeProviderOptions {
  id: ProviderId;
  displayName?: string;
  requiresApiKey?: boolean;
  secretId?: ProviderSecretId;
  supportsVision?: boolean;
  supportsTools?: boolean;
  contextWindow?: number;
  streamImpl?: (
    request: LlmRequest,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ) => Promise<LlmResponse>;
}

function createFakeProvider(options: FakeProviderOptions): {
  provider: LlmProvider;
  streamSpy: ReturnType<typeof vi.fn<LlmProvider['streamChat']>>;
} {
  const capabilities: ProviderCapabilities = {
    supportsVision: options.supportsVision ?? true,
    supportsTools: options.supportsTools ?? false,
    supportsNativeWebSearch: false,
    ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
  };

  const streamSpy = vi.fn<LlmProvider['streamChat']>(
    options.streamImpl ??
      (async (request, onDelta) => {
        onDelta('Hello ');
        onDelta('Exile');
        return { content: 'Hello Exile', model: request.model };
      }),
  );

  const provider: LlmProvider = {
    id: options.id,
    displayName: options.displayName ?? options.id,
    requiresApiKey: options.requiresApiKey ?? false,
    secretId: options.secretId,
    getCapabilities: () => capabilities,
    streamChat: streamSpy,
  };

  return { provider, streamSpy };
}

class FakeProviderLookup implements ProviderLookup {
  private readonly map = new Map<ProviderId, LlmProvider>();

  constructor(providers: LlmProvider[]) {
    for (const provider of providers) {
      this.map.set(provider.id, provider);
    }
  }

  get(id: ProviderId): LlmProvider {
    const provider = this.map.get(id);
    if (!provider) {
      throw new Error(`Provider ${id} not registered`);
    }
    return provider;
  }
}

describe('ChatOrchestrator', () => {
  const sampleAttachment: ImageAttachment = {
    mimeType: 'image/png',
    dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
    width: 100,
    height: 100,
  };

  it('persists user message, streams assistant response, and persists final reply', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        conversationLanguage: 'pt-BR',
        activeProvider: 'ollama',
        activeModel: 'qwen2.5vl:7b',
      }),
    );
    const secrets = new InMemorySecrets();
    const promptComposer = new SystemPromptComposer();
    const { provider, streamSpy } = createFakeProvider({
      id: 'ollama',
      streamImpl: async (request, onDelta) => {
        onDelta('Olá, ');
        onDelta('Exilado!');
        return { content: 'Olá, Exilado!', model: request.model };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer,
    });

    const deltas: string[] = [];
    const result = await orchestrator.sendMessage({
      conversationId: 'conv-1',
      text: '  How much Spirit for Cast on Freeze?  ',
      onDelta: (accumulated) => deltas.push(accumulated),
    });

    expect(deltas).toEqual(['Olá, ', 'Olá, Exilado!']);
    expect(result.userMessage.role).toBe('user');
    expect(result.userMessage.content).toBe('How much Spirit for Cast on Freeze?');
    expect(result.assistantMessage.role).toBe('assistant');
    expect(result.assistantMessage.content).toBe('Olá, Exilado!');

    const persisted = await storage.getMessages('conv-1');
    expect(persisted).toHaveLength(2);
    expect(persisted[0].id).toBe(result.userMessage.id);
    expect(persisted[1].id).toBe(result.assistantMessage.id);

    expect(streamSpy).toHaveBeenCalledTimes(1);
    const request = streamSpy.mock.calls[0][0];
    const expectedSystemPrompt = promptComposer.compose({
      language: 'pt-BR',
      hasAttachedImage: false,
    });
    expect(request.model).toBe('qwen2.5vl:7b');
    expect(request.config.baseUrl).toBe('http://127.0.0.1:11434');
    expect(request.messages[0]).toEqual({ role: 'system', content: expectedSystemPrompt });
    expect(request.messages[1]).toEqual({
      role: 'user',
      content: 'How much Spirit for Cast on Freeze?',
    });
  });

  it('blocks screenshot before calling provider when active model lacks vision', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'llama3.2:latest',
      }),
    );
    const secrets = new InMemorySecrets();
    const { provider, streamSpy } = createFakeProvider({
      id: 'ollama',
      supportsVision: false,
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    await expect(
      orchestrator.sendMessage({
        conversationId: 'conv-vision',
        text: 'Evaluate this PoE 2 bow',
        attachments: [sampleAttachment],
        onDelta: vi.fn(),
      }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'VISION_NOT_SUPPORTED',
      providerId: 'ollama',
    });

    expect(streamSpy).not.toHaveBeenCalled();
    expect(await storage.getMessages('conv-vision')).toEqual([]);
  });

  it('blocks cloud request before persisting or calling provider when API key is missing', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'openai',
        activeModel: 'gpt-4o',
      }),
    );
    const secrets = new InMemorySecrets();
    const { provider, streamSpy } = createFakeProvider({
      id: 'openai',
      requiresApiKey: true,
      secretId: 'openai',
      supportsVision: true,
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    await expect(
      orchestrator.sendMessage({
        conversationId: 'conv-key',
        text: 'Suggest support gems for Spark',
        onDelta: vi.fn(),
      }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'MISSING_API_KEY',
      providerId: 'openai',
    });

    expect(streamSpy).not.toHaveBeenCalled();
    expect(await storage.getMessages('conv-key')).toEqual([]);
  });

  it('handles mid-stream abort cleanly without persisting corrupted assistant reply', async () => {
    const storage = new InMemoryStorage();
    const secrets = new InMemorySecrets();
    const controller = new AbortController();

    const { provider } = createFakeProvider({
      id: 'ollama',
      streamImpl: async (_request, onDelta, signal) => {
        onDelta('Partial ');
        controller.abort();
        if (signal?.aborted) {
          throw new LlmError('ABORTED', 'ollama', 'Ollama request was aborted.');
        }
        return { content: 'Partial ', model: 'qwen2.5vl:7b' };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    const deltas: string[] = [];
    await expect(
      orchestrator.sendMessage({
        conversationId: 'conv-abort',
        text: 'Explain Spirit reservation',
        onDelta: (accumulated) => deltas.push(accumulated),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'ABORTED',
      providerId: 'ollama',
    });

    expect(deltas).toEqual(['Partial ']);
    const saved = await storage.getMessages('conv-abort');
    expect(saved.every((msg) => msg.role !== 'assistant')).toBe(true);
  });

  it('supports switching active provider mid-conversation while preserving history', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'qwen2.5vl:7b',
      }),
    );
    const secrets = new InMemorySecrets();
    await secrets.saveApiKey('anthropic', 'sk-ant-test-key');

    const ollamaFake = createFakeProvider({
      id: 'ollama',
      streamImpl: async (request, onDelta) => {
        onDelta('Use Monk for evasion/ES.');
        return { content: 'Use Monk for evasion/ES.', model: request.model };
      },
    });

    const anthropicFake = createFakeProvider({
      id: 'anthropic',
      requiresApiKey: true,
      secretId: 'anthropic',
      supportsVision: true,
      streamImpl: async (request, onDelta) => {
        onDelta('Invoker scales elemental skills.');
        return { content: 'Invoker scales elemental skills.', model: request.model };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([ollamaFake.provider, anthropicFake.provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    await orchestrator.sendMessage({
      conversationId: 'conv-switch',
      text: 'Which PoE 2 class fits quarterstaff?',
      onDelta: vi.fn(),
    });

    await storage.updateSettings(
      createDefaultSettings({
        activeProvider: 'anthropic',
        activeModel: 'claude-sonnet-4-20250514',
      }),
    );

    const secondResult = await orchestrator.sendMessage({
      conversationId: 'conv-switch',
      text: 'And which ascendancy?',
      onDelta: vi.fn(),
    });

    expect(secondResult.assistantMessage.content).toBe('Invoker scales elemental skills.');
    expect(anthropicFake.streamSpy).toHaveBeenCalledTimes(1);

    const secondReq = anthropicFake.streamSpy.mock.calls[0][0];
    expect(secondReq.config.apiKey).toBe('sk-ant-test-key');
    expect(secondReq.config.baseUrl).toBeUndefined();
    expect(secondReq.messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
      {
        role: 'system',
        content: expect.stringContaining('Path of Exile 2'),
      },
      { role: 'user', content: 'Which PoE 2 class fits quarterstaff?' },
      { role: 'assistant', content: 'Use Monk for evasion/ES.' },
      { role: 'user', content: 'And which ascendancy?' },
    ]);

    const history = await storage.getMessages('conv-switch');
    expect(history).toHaveLength(4);
  });

  it('rejects empty messages without calling storage save or provider', async () => {
    const storage = new InMemoryStorage();
    const secrets = new InMemorySecrets();
    const { provider, streamSpy } = createFakeProvider({ id: 'ollama' });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    await expect(
      orchestrator.sendMessage({
        conversationId: 'conv-empty',
        text: '   \n\t  ',
        onDelta: vi.fn(),
      }),
    ).rejects.toThrow();

    expect(streamSpy).not.toHaveBeenCalled();
    expect(await storage.getMessages('conv-empty')).toEqual([]);
  });

  it('slices conversation history to maxHistoryMessages while preserving system prompt and image attachment prompt', async () => {
    const storage = new InMemoryStorage();
    const secrets = new InMemorySecrets();
    const { provider, streamSpy } = createFakeProvider({
      id: 'ollama',
      supportsVision: true,
    });

    await storage.saveMessage({
      conversationId: 'conv-slice',
      role: 'user',
      content: 'old-1',
      attachments: [],
    });
    await storage.saveMessage({
      conversationId: 'conv-slice',
      role: 'assistant',
      content: 'old-2',
      attachments: [],
    });
    await storage.saveMessage({
      conversationId: 'conv-slice',
      role: 'user',
      content: 'recent-3',
      attachments: [],
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
      maxHistoryMessages: 2,
    });

    await orchestrator.sendMessage({
      conversationId: 'conv-slice',
      text: '',
      attachments: [sampleAttachment],
      onDelta: vi.fn(),
    });

    const req = streamSpy.mock.calls[0][0];
    expect(req.messages).toHaveLength(4);
    expect(req.messages[0].role).toBe('system');
    expect(req.messages[0].content).toMatch(/attached screenshot/i);
    expect(req.messages[1].content).toBe('old-2');
    expect(req.messages[2].content).toBe('recent-3');
    expect(req.messages[3]).toEqual({
      role: 'user',
      content: '',
      attachments: [sampleAttachment],
    });
  });

  it('passes openaiCompatibleBaseUrl to openai-compatible and ollamaBaseUrl to ollama independently', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'openai-compatible',
        activeModel: 'local-vision',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        openaiCompatibleBaseUrl: 'http://127.0.0.1:8080/v1',
      }),
    );
    const secrets = new InMemorySecrets();
    const ollamaFake = createFakeProvider({ id: 'ollama' });
    const compatFake = createFakeProvider({ id: 'openai-compatible' });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([ollamaFake.provider, compatFake.provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    await orchestrator.sendMessage({
      conversationId: 'conv-urls',
      text: 'Test LM Studio URL',
      onDelta: vi.fn(),
    });
    expect(compatFake.streamSpy.mock.calls[0][0].config.baseUrl).toBe('http://127.0.0.1:8080/v1');

    await storage.updateSettings(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'qwen2.5vl:7b',
        ollamaBaseUrl: 'http://127.0.0.1:11435',
        openaiCompatibleBaseUrl: 'http://127.0.0.1:8080/v1',
      }),
    );

    await orchestrator.sendMessage({
      conversationId: 'conv-urls',
      text: 'Test Ollama URL',
      onDelta: vi.fn(),
    });
    expect(ollamaFake.streamSpy.mock.calls[0][0].config.baseUrl).toBe('http://127.0.0.1:11435');
  });

  it('strips and annotates historical image attachments when switching to a non-vision model without mutating SQLite', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'qwen2.5:7b',
      }),
    );
    const secrets = new InMemorySecrets();
    await storage.saveMessage({
      conversationId: 'conv-hist-vision',
      role: 'user',
      content: 'Rate this wand',
      attachments: [sampleAttachment],
    });
    await storage.saveMessage({
      conversationId: 'conv-hist-vision',
      role: 'assistant',
      content: 'Strong spell damage roll.',
      attachments: [],
    });

    const textOnlyFake = createFakeProvider({
      id: 'ollama',
      supportsVision: false,
    });
    const visionFake = createFakeProvider({
      id: 'openai',
      supportsVision: true,
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([textOnlyFake.provider, visionFake.provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });

    await orchestrator.sendMessage({
      conversationId: 'conv-hist-vision',
      text: 'What prefixes should I craft?',
      onDelta: vi.fn(),
    });

    const nonVisionReq = textOnlyFake.streamSpy.mock.calls[0][0];
    expect(nonVisionReq.messages[0].content).not.toMatch(/attached screenshot/i);
    expect(nonVisionReq.messages[1]).toEqual({
      role: 'user',
      content: `Rate this wand\n${OMITTED_IMAGE_NOTE}`,
    });
    expect(nonVisionReq.messages[1].attachments).toBeUndefined();

    // SQLite must still retain the original attachment untouched.
    const storedAfter = await storage.getMessages('conv-hist-vision');
    expect(storedAfter[0].attachments).toEqual([sampleAttachment]);

    // Switching back to a vision model includes historical image and enables image system prompt.
    await storage.updateSettings(
      createDefaultSettings({
        activeProvider: 'openai',
        activeModel: 'gpt-4o',
      }),
    );
    await orchestrator.sendMessage({
      conversationId: 'conv-hist-vision',
      text: 'Double check the implicits',
      onDelta: vi.fn(),
    });

    const visionReq = visionFake.streamSpy.mock.calls[0][0];
    expect(visionReq.messages[0].content).toMatch(/attached screenshot/i);
    expect(visionReq.messages[1].attachments).toEqual([sampleAttachment]);
  });

  it('runs agentic tool loop, invokes RAG and Web tools, deduplicates citations, and persists them on assistantMessage', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'openai',
        activeModel: 'gpt-4o',
        orchestrationMode: 'auto',
        ragEnabled: true,
        ragVectorEnabled: true,
        webSearchEnabled: true,
      }),
    );
    const secrets = new InMemorySecrets();
    await secrets.saveApiKey('openai', 'sk-test');

    const rag: RagPort = {
      search: vi.fn(async () => ({
        chunks: [
          {
            id: 'c1',
            title: 'Cast on Freeze',
            content: 'Reserves 60 Spirit.',
            category: 'skill_gem',
            entityName: 'Cast on Freeze',
            patch: '0.2.0',
            sourceUrl: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
            score: 0.9,
          },
          {
            id: 'c2',
            title: 'Cast on Freeze',
            content: 'Duplicate entry for same source.',
            category: 'skill_gem',
            entityName: 'Cast on Freeze',
            patch: '0.2.0',
            sourceUrl: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
            score: 0.8,
          },
        ],
        mode: 'hybridRrf' as const,
        packPatch: '0.2.0',
        fallbackReason: null,
      })),
      lookupEntity: vi.fn(),
      getPackStatus: vi.fn(),
      checkUpdate: vi.fn(),
      installUpdate: vi.fn(),
    };

    const webSearch: WebSearchPort = {
      search: vi.fn(async () => ({
        provider: 'official-poe2' as const,
        results: [
          {
            title: 'PoE 2 Patch Notes',
            url: 'https://www.pathofexile.com/patch',
            snippet: 'Latest Spirit tuning.',
            source: 'official-poe2',
          },
        ],
      })),
    };

    const toolRegistry = createDefaultToolRegistry({ rag, webSearch });
    const statuses: Array<string | null> = [];
    const { provider, streamSpy } = createFakeProvider({
      id: 'openai',
      requiresApiKey: true,
      secretId: 'openai',
      supportsTools: true,
      contextWindow: 128000,
      streamImpl: async (request, onDelta) => {
        if (streamSpy.mock.calls.length === 1) {
          return {
            content: '',
            model: request.model,
            toolCalls: [
              { id: 'call-1', name: 'search_poe2_knowledge', arguments: { query: 'Cast on Freeze' } },
              { id: 'call-2', name: 'search_web', arguments: { query: 'PoE 2 patch notes' } },
            ],
          };
        }
        onDelta('Cast on Freeze reserves 60 Spirit.');
        return { content: 'Cast on Freeze reserves 60 Spirit.', model: request.model };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
      rag,
      webSearch,
      toolRegistry,
      contextBudget: new ContextBudgetManager(),
    });

    const result = await orchestrator.sendMessage({
      conversationId: 'conv-agentic',
      text: 'How much Spirit does Cast on Freeze reserve in the latest patch?',
      onDelta: vi.fn(),
      onToolStatus: (status) => statuses.push(status),
    });

    expect(streamSpy).toHaveBeenCalledTimes(2);
    expect(streamSpy.mock.calls[0][0].tools?.map((t) => t.name)).toEqual([
      'search_poe2_knowledge',
      'lookup_game_entity',
      'search_web',
    ]);
    expect(streamSpy.mock.calls[1][0].messages.some((m) => m.role === 'tool' && m.toolCallId === 'call-1')).toBe(true);
    expect(streamSpy.mock.calls[1][0].messages.some((m) => m.role === 'tool' && m.toolCallId === 'call-2')).toBe(true);
    expect(statuses[statuses.length - 1]).toBeNull();
    expect(statuses.filter((s) => s !== null).length).toBeGreaterThanOrEqual(2);

    const expectedCitations = [
      {
        sourceType: 'rag',
        title: 'Cast on Freeze',
        url: 'https://poe2wiki.net/wiki/Cast_on_Freeze',
        category: 'skill_gem',
      },
      {
        sourceType: 'web',
        title: 'PoE 2 Patch Notes',
        url: 'https://www.pathofexile.com/patch',
      },
    ];
    expect(result.assistantMessage.citations).toEqual(expectedCitations);
    const persisted = await storage.getMessages('conv-agentic');
    expect(persisted[1].citations).toEqual(expectedCitations);
  });

  it('caps infinite tool-calling loop at MAX_TOOL_ROUNDS (3) and forces a final text answer without tools', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'openai',
        activeModel: 'gpt-4o',
        orchestrationMode: 'auto',
        ragEnabled: true,
      }),
    );
    const secrets = new InMemorySecrets();
    await secrets.saveApiKey('openai', 'sk-test');

    const rag: RagPort = {
      search: vi.fn(async () => ({
        chunks: [],
        mode: 'ftsOnly' as const,
        packPatch: '0.2.0',
        fallbackReason: null,
      })),
      lookupEntity: vi.fn(),
      getPackStatus: vi.fn(),
      checkUpdate: vi.fn(),
      installUpdate: vi.fn(),
    };

    const toolRegistry = createDefaultToolRegistry({ rag });
    const statuses: Array<string | null> = [];
    const { provider, streamSpy } = createFakeProvider({
      id: 'openai',
      requiresApiKey: true,
      secretId: 'openai',
      supportsTools: true,
      streamImpl: async (request, onDelta) => {
        if (request.tools && request.tools.length > 0) {
          const round = streamSpy.mock.calls.length;
          return {
            content: '',
            model: request.model,
            toolCalls: [
              { id: `loop-${round}`, name: 'search_poe2_knowledge', arguments: { query: 'spirit' } },
            ],
          };
        }
        onDelta('Final answer after reaching tool cap.');
        return { content: 'Final answer after reaching tool cap.', model: request.model };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
      rag,
      toolRegistry,
    });

    const result = await orchestrator.sendMessage({
      conversationId: 'conv-cap',
      text: 'Explain Spirit',
      onDelta: vi.fn(),
      onToolStatus: (status) => statuses.push(status),
    });

    expect(MAX_TOOL_ROUNDS).toBe(3);
    expect(streamSpy).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS + 1);
    expect(rag.search).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect(streamSpy.mock.calls[MAX_TOOL_ROUNDS][0].tools).toBeUndefined();
    expect(result.assistantMessage.content).toBe('Final answer after reaching tool cap.');
    expect(statuses[statuses.length - 1]).toBeNull();
  });

  it('uses deterministic pre-retrieval mode when supportsTools is false or orchestrationMode is deterministicLight', async () => {
    const rag: RagPort = {
      search: vi.fn(async () => ({
        chunks: [
          {
            id: 'det-1',
            title: 'Spirit Mechanics',
            content: 'Spirit is used for persistent buffs.',
            category: 'mechanic',
            entityName: null,
            patch: '0.2.0',
            sourceUrl: 'https://poe2wiki.net/wiki/Spirit',
            score: 0.9,
          },
        ],
        mode: 'ftsOnly' as const,
        packPatch: '0.2.0',
        fallbackReason: null,
      })),
      lookupEntity: vi.fn(),
      getPackStatus: vi.fn(),
      checkUpdate: vi.fn(),
      installUpdate: vi.fn(),
    };
    const toolRegistry = createDefaultToolRegistry({ rag });

    // Case 1: supportsTools === false even when orchestrationMode === 'auto'
    const storageNoTools = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'qwen2.5:7b',
        orchestrationMode: 'auto',
        ragEnabled: true,
      }),
    );
    const noToolsFake = createFakeProvider({
      id: 'ollama',
      supportsTools: false,
      contextWindow: 4096,
    });
    const orch1 = new ChatOrchestrator({
      providers: new FakeProviderLookup([noToolsFake.provider]),
      storage: storageNoTools,
      secrets: new InMemorySecrets(),
      promptComposer: new SystemPromptComposer(),
      rag,
      toolRegistry,
      contextBudget: new ContextBudgetManager(),
    });
    const statuses1: Array<string | null> = [];
    const res1 = await orch1.sendMessage({
      conversationId: 'conv-det-1',
      text: 'How does Spirit work?',
      onDelta: vi.fn(),
      onToolStatus: (s) => statuses1.push(s),
    });

    expect(noToolsFake.streamSpy).toHaveBeenCalledTimes(1);
    expect(noToolsFake.streamSpy.mock.calls[0][0].tools).toBeUndefined();
    expect(
      noToolsFake.streamSpy.mock.calls[0][0].messages.some(
        (m) => m.role === 'system' && m.content.includes('<retrieved_context>'),
      ),
    ).toBe(true);
    expect(res1.assistantMessage.citations).toEqual([
      {
        sourceType: 'rag',
        title: 'Spirit Mechanics',
        url: 'https://poe2wiki.net/wiki/Spirit',
        category: 'mechanic',
      },
    ]);
    expect(statuses1).toContain('Consultando base PoE 2...');
    expect(statuses1[statuses1.length - 1]).toBeNull();

    // Case 2: orchestrationMode === 'deterministicLight' even when supportsTools === true
    const storageLight = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'openai',
        activeModel: 'gpt-4o',
        orchestrationMode: 'deterministicLight',
        ragEnabled: true,
      }),
    );
    const secrets = new InMemorySecrets();
    await secrets.saveApiKey('openai', 'sk-test');
    const toolsFake = createFakeProvider({
      id: 'openai',
      requiresApiKey: true,
      secretId: 'openai',
      supportsTools: true,
    });
    const orch2 = new ChatOrchestrator({
      providers: new FakeProviderLookup([toolsFake.provider]),
      storage: storageLight,
      secrets,
      promptComposer: new SystemPromptComposer(),
      rag,
      toolRegistry,
      contextBudget: new ContextBudgetManager(),
    });
    await orch2.sendMessage({
      conversationId: 'conv-det-2',
      text: 'Explain Spirit reservation',
      onDelta: vi.fn(),
    });

    expect(toolsFake.streamSpy).toHaveBeenCalledTimes(1);
    expect(toolsFake.streamSpy.mock.calls[0][0].tools).toBeUndefined();
    expect(
      toolsFake.streamSpy.mock.calls[0][0].messages.some(
        (m) => m.role === 'system' && m.content.includes('<retrieved_context>'),
      ),
    ).toBe(true);
  });

  it('continues chat gracefully when deterministic web search fails (e.g. missing BYOK key), surfacing fallback note', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'qwen2.5:7b',
        orchestrationMode: 'deterministicLight',
        ragEnabled: false,
        webSearchEnabled: true,
      }),
    );
    const webSearch: WebSearchPort = {
      search: vi.fn(async () => {
        throw new Error('Missing Tavily API key');
      }),
    };
    const { provider, streamSpy } = createFakeProvider({
      id: 'ollama',
      supportsTools: false,
    });
    const statuses: Array<string | null> = [];

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets: new InMemorySecrets(),
      promptComposer: new SystemPromptComposer(),
      webSearch,
      contextBudget: new ContextBudgetManager(),
    });

    const result = await orchestrator.sendMessage({
      conversationId: 'conv-web-fail',
      text: 'What changed in PoE 2 today?',
      onDelta: vi.fn(),
      onToolStatus: (s) => statuses.push(s),
    });

    expect(result.assistantMessage.content).toBe('Hello Exile');
    expect(result.assistantMessage.citations).toEqual([]);
    expect(statuses).toContain('Pesquisando na web...');
    expect(statuses[statuses.length - 1]).toBeNull();
    expect(
      streamSpy.mock.calls[0][0].messages.some(
        (m) =>
          m.role === 'system' &&
          m.content.match(/web search/i) &&
          m.content.match(/Missing Tavily API key/i),
      ),
    ).toBe(true);
  });

  it('caps agentic tool output within COMPACT_CONTEXT_CHAR_BUDGET for 8192-context models and clamps limit: 500 to 10', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'ollama',
        activeModel: 'qwen2.5:7b',
        orchestrationMode: 'auto',
        ragEnabled: true,
        ragVectorEnabled: false,
        webSearchEnabled: false,
      }),
    );

    const rag: RagPort = {
      search: vi.fn(async () => ({
        chunks: [
          {
            id: 'huge-1',
            title: 'Huge Knowledge Entry',
            content: 'Z'.repeat(10000),
            category: 'mechanic',
            entityName: null,
            patch: '0.2.0',
            sourceUrl: 'https://poe2wiki.net/wiki/Huge',
            score: 0.99,
          },
        ],
        mode: 'ftsOnly' as const,
        packPatch: '0.2.0',
        fallbackReason: null,
      })),
      lookupEntity: vi.fn(),
      getPackStatus: vi.fn(),
      checkUpdate: vi.fn(),
      installUpdate: vi.fn(),
    };

    const toolRegistry = createDefaultToolRegistry({ rag });
    const { provider, streamSpy } = createFakeProvider({
      id: 'ollama',
      supportsTools: true,
      contextWindow: 8192,
      streamImpl: async (request, onDelta) => {
        if (streamSpy.mock.calls.length === 1) {
          return {
            content: '',
            model: request.model,
            toolCalls: [
              {
                id: 'huge-call',
                name: 'search_poe2_knowledge',
                arguments: { query: 'spirit mechanics', limit: 500 },
              },
            ],
          };
        }
        onDelta('Synthesized answer.');
        return { content: 'Synthesized answer.', model: request.model };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets: new InMemorySecrets(),
      promptComposer: new SystemPromptComposer(),
      rag,
      toolRegistry,
    });

    await orchestrator.sendMessage({
      conversationId: 'conv-budget-agentic',
      text: 'Summarize spirit mechanics',
      onDelta: vi.fn(),
    });

    expect(rag.search).toHaveBeenCalledWith({
      query: 'spirit mechanics',
      category: null,
      limit: 10,
      useVectors: false,
    });

    const toolMessage = streamSpy.mock.calls[1][0].messages.find((m) => m.role === 'tool');
    expect(toolMessage).toBeDefined();
    expect(toolMessage!.content.length).toBeLessThanOrEqual(COMPACT_CONTEXT_CHAR_BUDGET);
    expect(toolMessage!.content).toContain('...[truncated for context budget]');
  });

  it('clears transient preamble deltas with empty string before tool execution and saves final answer', async () => {
    const storage = new InMemoryStorage(
      createDefaultSettings({
        activeProvider: 'openai',
        activeModel: 'gpt-4o',
        orchestrationMode: 'auto',
        ragEnabled: true,
      }),
    );
    const secrets = new InMemorySecrets();
    await secrets.saveApiKey('openai', 'sk-test');

    const rag: RagPort = {
      search: vi.fn(async () => ({
        chunks: [],
        mode: 'ftsOnly' as const,
        packPatch: '0.2.0',
        fallbackReason: null,
      })),
      lookupEntity: vi.fn(),
      getPackStatus: vi.fn(),
      checkUpdate: vi.fn(),
      installUpdate: vi.fn(),
    };

    const toolRegistry = createDefaultToolRegistry({ rag });
    const deltas: string[] = [];
    const { provider, streamSpy } = createFakeProvider({
      id: 'openai',
      requiresApiKey: true,
      secretId: 'openai',
      supportsTools: true,
      streamImpl: async (request, onDelta) => {
        if (streamSpy.mock.calls.length === 1) {
          onDelta('Let me check...');
          return {
            content: 'Let me check...',
            model: request.model,
            toolCalls: [
              { id: 'pre-1', name: 'search_poe2_knowledge', arguments: { query: 'spirit' } },
            ],
          };
        }
        onDelta('Final answer');
        return { content: 'Final answer', model: request.model };
      },
    });

    const orchestrator = new ChatOrchestrator({
      providers: new FakeProviderLookup([provider]),
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
      rag,
      toolRegistry,
    });

    const result = await orchestrator.sendMessage({
      conversationId: 'conv-preamble',
      text: 'Check Spirit',
      onDelta: (accumulated) => deltas.push(accumulated),
    });

    expect(deltas).toEqual(['Let me check...', '', 'Final answer']);
    expect(result.assistantMessage.content).toBe('Final answer');
  });
});
