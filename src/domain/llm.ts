import type { ImageAttachment } from './chat';

export type ProviderId =
  | 'ollama'
  | 'openai-compatible'
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter';

export type ProviderSecretId =
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'openrouter'
  | 'openai-compatible'
  | 'tavily'
  | 'brave';

export interface ProviderCapabilities {
  supportsVision: boolean;
  supportsTools: boolean;
  supportsNativeWebSearch: boolean;
  contextWindow?: number;
}

export type LlmErrorCode =
  | 'VISION_NOT_SUPPORTED'
  | 'MISSING_API_KEY'
  | 'PROVIDER_UNREACHABLE'
  | 'RATE_LIMITED'
  | 'ABORTED'
  | 'UNKNOWN';

/** Typed domain error raised by LLM providers and orchestrators. */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly providerId: ProviderId;

  constructor(code: LlmErrorCode, providerId: ProviderId, message: string) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.providerId = providerId;
  }
}

export interface ToolDefinition {
  name: string;
  description: string;
  parametersSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  attachments?: ImageAttachment[];
  toolCallId?: string;
  toolName?: string;
  toolCalls?: ToolCall[];
}

export interface ProviderRuntimeConfig {
  apiKey?: string | null;
  baseUrl?: string;
}

export interface LlmRequest {
  model: string;
  messages: LlmMessage[];
  config: ProviderRuntimeConfig;
  tools?: ToolDefinition[];
}

export interface LlmResponse {
  content: string;
  model: string;
  toolCalls?: ToolCall[];
}

export interface LlmProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly requiresApiKey: boolean;
  readonly secretId?: ProviderSecretId;
  getCapabilities(model: string): ProviderCapabilities;
  streamChat(
    request: LlmRequest,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse>;
  listModels?(config: ProviderRuntimeConfig): Promise<string[]>;
}

/** Narrow lookup port for resolving an LLM provider by identifier. */
export interface ProviderLookup {
  get(id: ProviderId): LlmProvider;
}
