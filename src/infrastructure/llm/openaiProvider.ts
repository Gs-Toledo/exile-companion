import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
  type ProviderId,
  type ProviderSecretId,
} from '../../domain/llm';
import type { FetchFn } from './providerRegistry';
import { parseSseStream } from './sseParser';

export interface OpenAiProviderOptions {
  id: ProviderId;
  displayName: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  secretId?: ProviderSecretId;
  extraHeaders?: Record<string, string>;
}

type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface OpenAiMessagePayload {
  role: LlmMessage['role'];
  content: string | OpenAiContentPart[];
}

interface OpenAiStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
}

function toOpenAiMessages(messages: LlmMessage[]): OpenAiMessagePayload[] {
  return messages.map((msg) => {
    if (!msg.attachments || msg.attachments.length === 0) {
      return { role: msg.role, content: msg.content };
    }

    const parts: OpenAiContentPart[] = [];
    if (msg.content.length > 0) {
      parts.push({ type: 'text', text: msg.content });
    }
    for (const attachment of msg.attachments) {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${attachment.mimeType};base64,${attachment.dataBase64}` },
      });
    }
    return { role: msg.role, content: parts };
  });
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return (
    Boolean(signal?.aborted) ||
    (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError')
  );
}

function redactSecret(text: string, apiKey?: string): string {
  if (!apiKey) {
    return text;
  }
  return text.split(apiKey).join('[REDACTED]');
}

export class OpenAiProvider implements LlmProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly requiresApiKey: boolean;
  readonly secretId?: ProviderSecretId;
  private readonly defaultBaseUrl: string;
  private readonly extraHeaders: Record<string, string>;

  constructor(
    options: OpenAiProviderOptions,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    this.id = options.id;
    this.displayName = options.displayName;
    this.defaultBaseUrl = options.defaultBaseUrl;
    this.requiresApiKey = options.requiresApiKey;
    this.secretId = options.secretId;
    this.extraHeaders = options.extraHeaders ?? {};
  }

  getCapabilities(_model: string): ProviderCapabilities {
    return {
      supportsVision: true,
      supportsTools: true,
      supportsNativeWebSearch: false,
    };
  }

  async streamChat(
    request: LlmRequest,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const apiKey = request.config.apiKey?.trim();
    if (this.requiresApiKey && !apiKey) {
      throw new LlmError(
        'MISSING_API_KEY',
        this.id,
        `API key is required for ${this.displayName}.`,
      );
    }

    const baseUrl = (request.config.baseUrl?.trim() || this.defaultBaseUrl).replace(/\/+$/, '');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.extraHeaders,
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    try {
      const response = await this.fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: request.model,
          stream: true,
          messages: toOpenAiMessages(request.messages),
        }),
        signal,
      });

      if (!response.ok) {
        throw await this.mapHttpError(response, apiKey);
      }
      if (!response.body) {
        throw new LlmError(
          'UNKNOWN',
          this.id,
          `${this.displayName} response did not include a stream body.`,
        );
      }

      let content = '';
      await parseSseStream(response.body, (data) => {
        let chunk: OpenAiStreamChunk;
        try {
          chunk = JSON.parse(data) as OpenAiStreamChunk;
        } catch {
          throw new LlmError('UNKNOWN', this.id, `Invalid SSE payload from ${this.displayName}.`);
        }

        if (chunk.error?.message) {
          throw new LlmError('UNKNOWN', this.id, redactSecret(chunk.error.message, apiKey));
        }

        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          content += delta;
          onDelta(delta);
        }
      });

      return { content, model: request.model };
    } catch (err) {
      throw this.mapTransportError(err, signal, apiKey);
    }
  }

  private async mapHttpError(response: Response, apiKey?: string): Promise<LlmError> {
    if (response.status === 429) {
      return new LlmError(
        'RATE_LIMITED',
        this.id,
        `${this.displayName} rate limit exceeded (HTTP 429).`,
      );
    }
    let detail = '';
    try {
      detail = redactSecret((await response.text()).trim().slice(0, 200), apiKey);
    } catch {
      detail = '';
    }
    return new LlmError(
      'UNKNOWN',
      this.id,
      `${this.displayName} returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
    );
  }

  private mapTransportError(err: unknown, signal?: AbortSignal, apiKey?: string): LlmError {
    if (err instanceof LlmError) {
      return err;
    }
    if (isAbortError(err, signal)) {
      return new LlmError('ABORTED', this.id, `${this.displayName} request was aborted.`);
    }
    if (err instanceof TypeError) {
      return new LlmError(
        'PROVIDER_UNREACHABLE',
        this.id,
        `${this.displayName} endpoint is unreachable.`,
      );
    }
    const rawMessage = err instanceof Error ? err.message : `Unexpected ${this.displayName} error.`;
    return new LlmError('UNKNOWN', this.id, redactSecret(rawMessage, apiKey));
  }
}
