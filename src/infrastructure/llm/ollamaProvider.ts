import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
  type ProviderRuntimeConfig,
} from '../../domain/llm';
import type { FetchFn } from './providerRegistry';
import { parseNdjsonStream } from './sseParser';

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

const VISION_MODEL_PATTERNS: readonly RegExp[] = [
  /(?:^|[^a-z])vl(?:$|[^a-z])/,
  /vision/,
  /llava/,
  /bakllava/,
  /minicpm-v/,
  /moondream/,
  /gemma3/,
  /pixtral/,
  /mistral-small3\.1/,
];

interface OllamaMessagePayload {
  role: LlmMessage['role'];
  content: string;
  images?: string[];
}

interface OllamaChatChunk {
  message?: {
    content?: string;
  };
  error?: string;
}

interface OllamaTagsResponse {
  models?: Array<{ name?: string }>;
}

function normalizeBaseUrl(baseUrl?: string): string {
  return (baseUrl?.trim() || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, '');
}

function toOllamaMessages(messages: LlmMessage[]): OllamaMessagePayload[] {
  return messages.map((msg) => {
    const payload: OllamaMessagePayload = {
      role: msg.role,
      content: msg.content,
    };
    if (msg.attachments && msg.attachments.length > 0) {
      payload.images = msg.attachments.map((attachment) => attachment.dataBase64);
    }
    return payload;
  });
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return (
    Boolean(signal?.aborted) ||
    (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError')
  );
}

function mapTransportError(err: unknown, signal?: AbortSignal): LlmError {
  if (err instanceof LlmError) {
    return err;
  }
  if (isAbortError(err, signal)) {
    return new LlmError('ABORTED', 'ollama', 'Ollama request was aborted.');
  }
  if (err instanceof TypeError) {
    return new LlmError(
      'PROVIDER_UNREACHABLE',
      'ollama',
      'Ollama daemon is unreachable. Ensure Ollama is running locally.',
    );
  }
  return new LlmError(
    'UNKNOWN',
    'ollama',
    err instanceof Error ? err.message : 'Unexpected Ollama error.',
  );
}

async function mapHttpError(response: Response): Promise<LlmError> {
  if (response.status === 429) {
    return new LlmError('RATE_LIMITED', 'ollama', 'Ollama rate limit exceeded (HTTP 429).');
  }
  let detail = '';
  try {
    detail = (await response.text()).trim().slice(0, 200);
  } catch {
    detail = '';
  }
  return new LlmError(
    'UNKNOWN',
    'ollama',
    `Ollama returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
  );
}

export class OllamaProvider implements LlmProvider {
  readonly id = 'ollama' as const;
  readonly displayName = 'Ollama (Local)';
  readonly requiresApiKey = false;

  constructor(private readonly fetchFn: FetchFn = fetch) {}

  getCapabilities(model: string): ProviderCapabilities {
    const normalized = model.toLowerCase();
    const supportsVision = VISION_MODEL_PATTERNS.some((pattern) => pattern.test(normalized));
    return {
      supportsVision,
      supportsTools: false,
      supportsNativeWebSearch: false,
    };
  }

  async streamChat(
    request: LlmRequest,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const url = `${normalizeBaseUrl(request.config.baseUrl)}/api/chat`;
    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          stream: true,
          messages: toOllamaMessages(request.messages),
        }),
        signal,
      });

      if (!response.ok) {
        throw await mapHttpError(response);
      }
      if (!response.body) {
        throw new LlmError('UNKNOWN', this.id, 'Ollama response did not include a stream body.');
      }

      let content = '';
      await parseNdjsonStream(response.body, (line) => {
        let chunk: OllamaChatChunk;
        try {
          chunk = JSON.parse(line) as OllamaChatChunk;
        } catch {
          throw new LlmError('UNKNOWN', this.id, 'Invalid NDJSON payload from Ollama.');
        }

        if (chunk.error) {
          throw new LlmError('UNKNOWN', this.id, chunk.error);
        }

        const delta = chunk.message?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          content += delta;
          onDelta(delta);
        }
      });

      return { content, model: request.model };
    } catch (err) {
      throw mapTransportError(err, signal);
    }
  }

  async listModels(config: ProviderRuntimeConfig): Promise<string[]> {
    const url = `${normalizeBaseUrl(config.baseUrl)}/api/tags`;
    try {
      const response = await this.fetchFn(url, { method: 'GET' });
      if (!response.ok) {
        throw await mapHttpError(response);
      }

      const data = (await response.json()) as OllamaTagsResponse;
      const uniqueNames = new Set<string>();
      for (const entry of data.models ?? []) {
        const name = entry.name?.trim();
        if (name) {
          uniqueNames.add(name);
        }
      }
      return Array.from(uniqueNames).sort((a, b) => a.localeCompare(b));
    } catch (err) {
      throw mapTransportError(err);
    }
  }
}
