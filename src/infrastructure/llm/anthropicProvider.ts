import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
} from '../../domain/llm';
import type { FetchFn } from './providerRegistry';
import { parseSseStream } from './sseParser';

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      source: {
        type: 'base64';
        media_type: string;
        data: string;
      };
    };

interface AnthropicMessagePayload {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

interface AnthropicRequestBody {
  model: string;
  max_tokens: number;
  stream: true;
  system?: string;
  messages: AnthropicMessagePayload[];
}

interface AnthropicStreamEvent {
  type?: string;
  delta?: {
    type?: string;
    text?: string;
  };
  error?: {
    message?: string;
  };
}

function buildAnthropicBody(model: string, messages: LlmMessage[]): AnthropicRequestBody {
  const systemParts: string[] = [];
  const mappedMessages: AnthropicMessagePayload[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const trimmed = msg.content.trim();
      if (trimmed) {
        systemParts.push(trimmed);
      }
      continue;
    }

    if (!msg.attachments || msg.attachments.length === 0) {
      mappedMessages.push({ role: msg.role, content: msg.content });
      continue;
    }

    const blocks: AnthropicContentBlock[] = [];
    if (msg.content.length > 0) {
      blocks.push({ type: 'text', text: msg.content });
    }
    for (const attachment of msg.attachments) {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: attachment.mimeType,
          data: attachment.dataBase64,
        },
      });
    }
    mappedMessages.push({ role: msg.role, content: blocks });
  }

  const body: AnthropicRequestBody = {
    model,
    max_tokens: DEFAULT_MAX_TOKENS,
    stream: true,
    messages: mappedMessages,
  };
  if (systemParts.length > 0) {
    body.system = systemParts.join('\n\n');
  }
  return body;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return (
    Boolean(signal?.aborted) ||
    (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError')
  );
}

function redactSecret(text: string, apiKey: string): string {
  return text.split(apiKey).join('[REDACTED]');
}

export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly displayName = 'Anthropic Claude';
  readonly requiresApiKey = true;
  readonly secretId = 'anthropic' as const;

  constructor(private readonly fetchFn: FetchFn = fetch) {}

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
    if (!apiKey) {
      throw new LlmError('MISSING_API_KEY', this.id, 'API key is required for Anthropic Claude.');
    }

    const baseUrl = (request.config.baseUrl?.trim() || DEFAULT_ANTHROPIC_BASE_URL).replace(
      /\/+$/,
      '',
    );

    try {
      const response = await this.fetchFn(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify(buildAnthropicBody(request.model, request.messages)),
        signal,
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new LlmError(
            'RATE_LIMITED',
            this.id,
            'Anthropic Claude rate limit exceeded (HTTP 429).',
          );
        }
        let detail = '';
        try {
          detail = redactSecret((await response.text()).trim(), apiKey).slice(0, 200);
        } catch {
          detail = '';
        }
        throw new LlmError(
          'UNKNOWN',
          this.id,
          `Anthropic Claude returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
        );
      }

      if (!response.body) {
        throw new LlmError(
          'UNKNOWN',
          this.id,
          'Anthropic Claude response did not include a stream body.',
        );
      }

      let content = '';
      await parseSseStream(response.body, (data) => {
        let event: AnthropicStreamEvent;
        try {
          event = JSON.parse(data) as AnthropicStreamEvent;
        } catch {
          throw new LlmError('UNKNOWN', this.id, 'Invalid SSE payload from Anthropic Claude.');
        }

        if (event.error?.message) {
          throw new LlmError('UNKNOWN', this.id, redactSecret(event.error.message, apiKey));
        }

        if (
          event.type === 'content_block_delta' &&
          event.delta?.type === 'text_delta' &&
          typeof event.delta.text === 'string' &&
          event.delta.text.length > 0
        ) {
          content += event.delta.text;
          onDelta(event.delta.text);
        }
      });

      return { content, model: request.model };
    } catch (err) {
      if (err instanceof LlmError) {
        throw err;
      }
      if (isAbortError(err, signal)) {
        throw new LlmError('ABORTED', this.id, 'Anthropic Claude request was aborted.');
      }
      if (err instanceof TypeError) {
        throw new LlmError(
          'PROVIDER_UNREACHABLE',
          this.id,
          'Anthropic Claude endpoint is unreachable.',
        );
      }
      const message = err instanceof Error ? err.message : 'Unexpected Anthropic Claude error.';
      throw new LlmError('UNKNOWN', this.id, redactSecret(message, apiKey));
    }
  }
}
