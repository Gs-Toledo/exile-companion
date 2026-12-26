import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
  type ProviderRuntimeConfig,
  type ToolCall,
  type ToolDefinition,
} from '../../domain/llm';
import type { FetchFn } from './providerRegistry';
import { parseNdjsonStream } from './sseParser';

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_CONTEXT_WINDOW = 8192;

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

// Heuristic tool-calling support for local Ollama models:
// Checked in order so tiny/legacy/vision-only models are always marked false
// even if a family prefix overlaps (e.g., llama3.2:1b vs llama3.2:3b).
const NON_TOOL_MODEL_PATTERNS: readonly RegExp[] = [
  /qwen2\.5vl/,
  /qwen2\.5:(0\.5|1\.5)b/,
  /deepseek-r1:1\.5b/,
  /llama3\.2:1b/,
  /phi3/,
  /gemma2:2b/,
  /tinyllama/,
  /moondream/,
  /llava/,
];

const TOOL_CAPABLE_MODEL_PATTERNS: readonly RegExp[] = [
  /qwen2\.5/,
  /qwen3/,
  /llama3\.1/,
  /llama3\.2:3b/,
  /mistral/,
  /command-r/,
  /deepseek-r1/,
];

interface OllamaToolPayload {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface OllamaToolCallPayload {
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

interface OllamaMessagePayload {
  role: LlmMessage['role'];
  content: string;
  images?: string[];
  tool_calls?: OllamaToolCallPayload[];
  tool_name?: string;
}

interface OllamaStreamToolCall {
  id?: string;
  function?: {
    name?: string;
    arguments?: unknown;
  };
}

interface OllamaChatChunk {
  message?: {
    content?: string;
    tool_calls?: OllamaStreamToolCall[];
  };
  error?: string;
}

interface OllamaTagsResponse {
  models?: Array<{ name?: string }>;
}

function normalizeBaseUrl(baseUrl?: string): string {
  return (baseUrl?.trim() || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, '');
}

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function toOllamaTools(tools: ToolDefinition[]): OllamaToolPayload[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parametersSchema,
    },
  }));
}

function toOllamaMessages(messages: LlmMessage[]): OllamaMessagePayload[] {
  return messages.map((msg) => {
    const payload: OllamaMessagePayload = {
      role: msg.role,
      content: msg.content,
    };
    if (msg.role === 'tool' && msg.toolName) {
      payload.tool_name = msg.toolName;
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      payload.tool_calls = msg.toolCalls.map((call) => ({
        function: {
          name: call.name,
          arguments: call.arguments,
        },
      }));
    }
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
    const isExcludedFromTools = NON_TOOL_MODEL_PATTERNS.some((pattern) => pattern.test(normalized));
    const supportsTools =
      !isExcludedFromTools && TOOL_CAPABLE_MODEL_PATTERNS.some((pattern) => pattern.test(normalized));
    return {
      supportsVision,
      supportsTools,
      supportsNativeWebSearch: false,
      contextWindow: DEFAULT_OLLAMA_CONTEXT_WINDOW,
    };
  }

  async streamChat(
    request: LlmRequest,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const url = `${normalizeBaseUrl(request.config.baseUrl)}/api/chat`;
    try {
      const requestBody: {
        model: string;
        stream: true;
        messages: OllamaMessagePayload[];
        tools?: OllamaToolPayload[];
      } = {
        model: request.model,
        stream: true,
        messages: toOllamaMessages(request.messages),
      };
      if (request.tools && request.tools.length > 0) {
        requestBody.tools = toOllamaTools(request.tools);
      }

      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal,
      });

      if (!response.ok) {
        throw await mapHttpError(response);
      }
      if (!response.body) {
        throw new LlmError('UNKNOWN', this.id, 'Ollama response did not include a stream body.');
      }

      let content = '';
      const toolCalls: ToolCall[] = [];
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

        for (const call of chunk.message?.tool_calls ?? []) {
          const name = call.function?.name;
          if (typeof name === 'string' && name.length > 0) {
            toolCalls.push({
              id: call.id || `ollama-call-${toolCalls.length}`,
              name,
              arguments: parseToolArguments(call.function?.arguments),
            });
          }
        }
      });

      if (toolCalls.length > 0) {
        return { content, model: request.model, toolCalls };
      }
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
