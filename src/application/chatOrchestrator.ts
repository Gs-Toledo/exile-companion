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
export const OMITTED_IMAGE_NOTE = '[image omitted — active model does not support vision]';

export interface SendMessageParams {
  conversationId: string;
  text: string;
  attachments?: ImageAttachment[];
  onDelta: (accumulatedText: string) => void;
  onUserMessageSaved?: (userMessage: StoredMessage) => void;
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
    const supportsVision = provider.getCapabilities(settings.activeModel).supportsVision;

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

    const systemPrompt = this.promptComposer.compose({
      language: settings.conversationLanguage,
      hasAttachedImage,
    });

    const llmMessages: LlmMessage[] = [
      { role: 'system', content: systemPrompt },
      ...recentHistory.map((msg) => toLlmMessage(msg, supportsVision)),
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
    params.onUserMessageSaved?.(userMessage);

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
