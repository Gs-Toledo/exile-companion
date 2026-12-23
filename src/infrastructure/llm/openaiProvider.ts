import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
  type ProviderId,
  type ProviderSecretId,
  type ToolCall,
  type ToolDefinition,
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

interface OpenAiToolPayload {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface OpenAiToolCallPayload {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiMessagePayload {
  role: LlmMessage['role'];
  content: string | OpenAiContentPart[] | null;
  tool_call_id?: string;
  tool_calls?: OpenAiToolCallPayload[];
}

interface OpenAiStreamToolCallDelta {
  index?: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface OpenAiStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: OpenAiStreamToolCallDelta[];
    };
  }>;
  error?: {
    message?: string;
  };
}

function parseJsonObject(raw: string): Record<string, unknown> {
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

function toOpenAiTools(tools: ToolDefinition[]): OpenAiToolPayload[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parametersSchema,
    },
  }));
}

function toOpenAiMessages(messages: LlmMessage[]): OpenAiMessagePayload[] {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: msg.content,
      };
    }

    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: msg.content.length > 0 ? msg.content : null,
        tool_calls: msg.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        })),
      };
    }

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
      const requestBody: {
        model: string;
        stream: true;
        messages: OpenAiMessagePayload[];
        tools?: OpenAiToolPayload[];
      } = {
        model: request.model,
        stream: true,
        messages: toOpenAiMessages(request.messages),
      };
      if (request.tools && request.tools.length > 0) {
        requestBody.tools = toOpenAiTools(request.tools);
      }

      const response = await this.fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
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
      const toolCallBuffers = new Map<number, { id: string; name: string; argumentsText: string }>();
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

        const deltaObj = chunk.choices?.[0]?.delta;
        const delta = deltaObj?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          content += delta;
          onDelta(delta);
        }

        for (const callDelta of deltaObj?.tool_calls ?? []) {
          const index = typeof callDelta.index === 'number' ? callDelta.index : 0;
          let entry = toolCallBuffers.get(index);
          if (!entry) {
            entry = { id: '', name: '', argumentsText: '' };
            toolCallBuffers.set(index, entry);
          }
          if (typeof callDelta.id === 'string' && callDelta.id.length > 0) {
            entry.id = callDelta.id;
          }
          if (
            !entry.name &&
            typeof callDelta.function?.name === 'string' &&
            callDelta.function.name.length > 0
          ) {
            entry.name = callDelta.function.name;
          }
          if (typeof callDelta.function?.arguments === 'string') {
            entry.argumentsText += callDelta.function.arguments;
          }
        }
      });

      const toolCalls: ToolCall[] = Array.from(toolCallBuffers.entries())
        .sort(([a], [b]) => a - b)
        .filter(([, entry]) => entry.name.length > 0)
        .map(([index, entry]) => ({
          id: entry.id || `openai-call-${index}`,
          name: entry.name,
          arguments: parseJsonObject(entry.argumentsText),
        }));

      if (toolCalls.length > 0) {
        return { content, model: request.model, toolCalls };
      }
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
      detail = redactSecret((await response.text()).trim(), apiKey).slice(0, 200);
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
