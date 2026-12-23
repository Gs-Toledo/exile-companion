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
import type { SecretsPort, StoragePort } from '../domain/ports';
import { DEFAULT_RAG_MANIFEST_URL, type AppSettings } from '../domain/settings';
import { ChatOrchestrator, OMITTED_IMAGE_NOTE } from './chatOrchestrator';
import { SystemPromptComposer } from './systemPromptComposer';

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
    supportsTools: false,
    supportsNativeWebSearch: false,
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
});
