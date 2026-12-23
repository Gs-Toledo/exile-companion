import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ProviderCapabilities,
  type ToolCall,
  type ToolDefinition,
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
    }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

interface AnthropicToolPayload {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

interface AnthropicMessagePayload {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

interface AnthropicRequestBody {
  model: string;
  max_tokens: number;
  stream: true;
  system?: string;
  tools?: AnthropicToolPayload[];
  messages: AnthropicMessagePayload[];
}

interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  content_block?: {
    type?: string;
    id?: string;
    name?: string;
    input?: unknown;
  };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
  };
  error?: {
    message?: string;
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  try {
    return toRecord(JSON.parse(trimmed));
  } catch {
    return {};
  }
}

function buildAnthropicBody(
  model: string,
  messages: LlmMessage[],
  tools?: ToolDefinition[],
): AnthropicRequestBody {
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

    if (msg.role === 'tool') {
      const toolResultBlock: AnthropicContentBlock = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId ?? '',
        content: msg.content,
      };
      const prev = mappedMessages[mappedMessages.length - 1];
      if (
        prev &&
        prev.role === 'user' &&
        Array.isArray(prev.content) &&
        prev.content.length > 0 &&
        prev.content.every((block) => block.type === 'tool_result')
      ) {
        prev.content.push(toolResultBlock);
      } else {
        mappedMessages.push({
          role: 'user',
          content: [toolResultBlock],
        });
      }
      continue;
    }

    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const blocks: AnthropicContentBlock[] = [];
      if (msg.content.length > 0) {
        blocks.push({ type: 'text', text: msg.content });
      }
      for (const call of msg.toolCalls) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.arguments,
        });
      }
      mappedMessages.push({ role: 'assistant', content: blocks });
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
  if (tools && tools.length > 0) {
    body.tools = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parametersSchema,
    }));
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
        body: JSON.stringify(buildAnthropicBody(request.model, request.messages, request.tools)),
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
      const toolBlocks = new Map<
        number,
        { id: string; name: string; initialInput: Record<string, unknown>; jsonText: string }
      >();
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
          event.type === 'content_block_start' &&
          event.content_block?.type === 'tool_use' &&
          typeof event.content_block.name === 'string' &&
          event.content_block.name.length > 0
        ) {
          const index = typeof event.index === 'number' ? event.index : toolBlocks.size;
          toolBlocks.set(index, {
            id: event.content_block.id || `anthropic-call-${index}`,
            name: event.content_block.name,
            initialInput: toRecord(event.content_block.input),
            jsonText: '',
          });
          return;
        }

        if (
          event.type === 'content_block_delta' &&
          event.delta?.type === 'text_delta' &&
          typeof event.delta.text === 'string' &&
          event.delta.text.length > 0
        ) {
          content += event.delta.text;
          onDelta(event.delta.text);
          return;
        }

        if (
          event.type === 'content_block_delta' &&
          event.delta?.type === 'input_json_delta' &&
          typeof event.delta.partial_json === 'string'
        ) {
          const index = typeof event.index === 'number' ? event.index : 0;
          const block = toolBlocks.get(index);
          if (block) {
            block.jsonText += event.delta.partial_json;
          }
        }
      });

      const toolCalls: ToolCall[] = Array.from(toolBlocks.entries())
        .sort(([a], [b]) => a - b)
        .map(([, block]) => ({
          id: block.id,
          name: block.name,
          arguments:
            block.jsonText.trim().length > 0
              ? parseJsonObject(block.jsonText)
              : block.initialInput,
        }));

      if (toolCalls.length > 0) {
        return { content, model: request.model, toolCalls };
      }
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
