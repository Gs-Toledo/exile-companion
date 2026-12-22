import type { ImageAttachment, StoredMessage } from '../domain/chat';
import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type ProviderLookup,
  type ProviderRuntimeConfig,
} from '../domain/llm';
import type { SecretsPort, StoragePort } from '../domain/ports';
import type { AppSettings } from '../domain/settings';
import type { SystemPromptComposer } from './systemPromptComposer';

const DEFAULT_MAX_HISTORY_MESSAGES = 20;

export interface SendMessageParams {
  conversationId: string;
  text: string;
  attachments?: ImageAttachment[];
  onDelta: (accumulatedText: string) => void;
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
}

function toLlmMessage(message: StoredMessage): LlmMessage {
  return {
    role: message.role,
    content: message.content,
    ...(message.attachments.length > 0 ? { attachments: message.attachments } : {}),
  };
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return (
    Boolean(signal?.aborted) ||
    (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError')
  );
}

/** Coordinates pre-flight guards, prompt composition, streaming LLM calls, and persistence. */
export class ChatOrchestrator {
  private readonly providers: ProviderLookup;
  private readonly storage: StoragePort;
  private readonly secrets: SecretsPort;
  private readonly promptComposer: SystemPromptComposer;
  private readonly maxHistoryMessages: number;

  constructor(deps: ChatOrchestratorDeps) {
    this.providers = deps.providers;
    this.storage = deps.storage;
    this.secrets = deps.secrets;
    this.promptComposer = deps.promptComposer;
    this.maxHistoryMessages = deps.maxHistoryMessages ?? DEFAULT_MAX_HISTORY_MESSAGES;
  }

  async sendMessage(params: SendMessageParams): Promise<SendMessageResult> {
    const trimmedText = params.text.trim();
    const attachments = params.attachments ?? [];

    if (!trimmedText && attachments.length === 0) {
      throw new Error('Message must contain non-empty text or at least one image attachment.');
    }

    const settings = await this.storage.getSettings();
    const provider = this.providers.get(settings.activeProvider);

    if (attachments.length > 0 && !provider.getCapabilities(settings.activeModel).supportsVision) {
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

    const systemPrompt = this.promptComposer.compose({
      language: settings.conversationLanguage,
      hasAttachedImage: attachments.length > 0,
    });

    const llmMessages: LlmMessage[] = [
      { role: 'system', content: systemPrompt },
      ...recentHistory.map(toLlmMessage),
      {
        role: 'user',
        content: trimmedText,
        ...(attachments.length > 0 ? { attachments } : {}),
      },
    ];

    const userMessage = await this.storage.saveMessage({
      conversationId: params.conversationId,
      role: 'user',
      content: trimmedText,
      attachments,
    });

    const assistantContent = await this.streamReply(
      provider,
      settings.activeModel,
      llmMessages,
      runtimeConfig,
      params.onDelta,
      params.signal,
    );

    const assistantMessage = await this.storage.saveMessage({
      conversationId: params.conversationId,
      role: 'assistant',
      content: assistantContent,
      attachments: [],
    });

    return { userMessage, assistantMessage };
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

    return {
      apiKey,
      ...(provider.id === 'ollama' ? { baseUrl: settings.ollamaBaseUrl } : {}),
    };
  }

  private async streamReply(
    provider: LlmProvider,
    model: string,
    messages: LlmMessage[],
    config: ProviderRuntimeConfig,
    onDelta: (accumulatedText: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    let accumulated = '';
    try {
      if (signal?.aborted) {
        throw new LlmError('ABORTED', provider.id, `${provider.displayName} request was aborted.`);
      }

      const response = await provider.streamChat(
        { model, messages, config },
        (delta) => {
          accumulated += delta;
          onDelta(accumulated);
        },
        signal,
      );

      if (signal?.aborted) {
        throw new LlmError('ABORTED', provider.id, `${provider.displayName} request was aborted.`);
      }

      return response.content || accumulated;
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
