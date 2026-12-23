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

const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: { result: string } } };

interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiRequestBody {
  contents: GeminiContent[];
  systemInstruction?: { parts: Array<{ text: string }> };
  tools?: Array<{ functionDeclarations: GeminiFunctionDeclaration[] }>;
}

interface GeminiStreamChunk {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        functionCall?: {
          id?: string;
          name?: string;
          args?: unknown;
        };
      }>;
    };
  }>;
  error?: {
    message?: string;
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function buildGeminiBody(messages: LlmMessage[], tools?: ToolDefinition[]): GeminiRequestBody {
  const systemParts: string[] = [];
  const contents: GeminiContent[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const trimmed = msg.content.trim();
      if (trimmed) {
        systemParts.push(trimmed);
      }
      continue;
    }

    if (msg.role === 'tool') {
      const responsePart: GeminiPart = {
        functionResponse: {
          name: msg.toolName ?? '',
          response: { result: msg.content },
        },
      };
      const prev = contents[contents.length - 1];
      if (
        prev &&
        prev.role === 'user' &&
        prev.parts.length > 0 &&
        prev.parts.every((part) => 'functionResponse' in part)
      ) {
        prev.parts.push(responsePart);
      } else {
        contents.push({
          role: 'user',
          parts: [responsePart],
        });
      }
      continue;
    }

    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const parts: GeminiPart[] = [];
      if (msg.content.length > 0) {
        parts.push({ text: msg.content });
      }
      for (const call of msg.toolCalls) {
        parts.push({
          functionCall: {
            name: call.name,
            args: call.arguments,
          },
        });
      }
      contents.push({ role: 'model', parts });
      continue;
    }

    const parts: GeminiPart[] = [];
    if (msg.content.length > 0 || !msg.attachments?.length) {
      parts.push({ text: msg.content });
    }
    for (const attachment of msg.attachments ?? []) {
      parts.push({
        inline_data: {
          mime_type: attachment.mimeType,
          data: attachment.dataBase64,
        },
      });
    }

    contents.push({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts,
    });
  }

  const body: GeminiRequestBody = { contents };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  }
  if (tools && tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parametersSchema,
        })),
      },
    ];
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

export class GeminiProvider implements LlmProvider {
  readonly id = 'gemini' as const;
  readonly displayName = 'Google Gemini';
  readonly requiresApiKey = true;
  readonly secretId = 'gemini' as const;

  constructor(private readonly fetchFn: FetchFn = fetch) {}

  getCapabilities(_model: string): ProviderCapabilities {
    return {
      supportsVision: true,
      supportsTools: true,
      supportsNativeWebSearch: true,
    };
  }

  async streamChat(
    request: LlmRequest,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const apiKey = request.config.apiKey?.trim();
    if (!apiKey) {
      throw new LlmError('MISSING_API_KEY', this.id, 'API key is required for Google Gemini.');
    }

    const baseUrl = (request.config.baseUrl?.trim() || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
    const url = `${baseUrl}/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`;

    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(buildGeminiBody(request.messages, request.tools)),
        signal,
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new LlmError(
            'RATE_LIMITED',
            this.id,
            'Google Gemini rate limit exceeded (HTTP 429).',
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
          `Google Gemini returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
        );
      }

      if (!response.body) {
        throw new LlmError(
          'UNKNOWN',
          this.id,
          'Google Gemini response did not include a stream body.',
        );
      }

      let content = '';
      const toolCalls: ToolCall[] = [];
      await parseSseStream(response.body, (data) => {
        let chunk: GeminiStreamChunk;
        try {
          chunk = JSON.parse(data) as GeminiStreamChunk;
        } catch {
          throw new LlmError('UNKNOWN', this.id, 'Invalid SSE payload from Google Gemini.');
        }

        if (chunk.error?.message) {
          throw new LlmError('UNKNOWN', this.id, redactSecret(chunk.error.message, apiKey));
        }

        const parts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            content += part.text;
            onDelta(part.text);
          }
          if (
            part.functionCall &&
            typeof part.functionCall.name === 'string' &&
            part.functionCall.name.length > 0
          ) {
            toolCalls.push({
              id: part.functionCall.id || `gemini-call-${toolCalls.length}`,
              name: part.functionCall.name,
              arguments: toRecord(part.functionCall.args),
            });
          }
        }
      });

      if (toolCalls.length > 0) {
        return { content, model: request.model, toolCalls };
      }
      return { content, model: request.model };
    } catch (err) {
      if (err instanceof LlmError) {
        throw err;
      }
      if (isAbortError(err, signal)) {
        throw new LlmError('ABORTED', this.id, 'Google Gemini request was aborted.');
      }
      if (err instanceof TypeError) {
        throw new LlmError('PROVIDER_UNREACHABLE', this.id, 'Google Gemini endpoint is unreachable.');
      }
      const message = err instanceof Error ? err.message : 'Unexpected Google Gemini error.';
      throw new LlmError('UNKNOWN', this.id, redactSecret(message, apiKey));
    }
  }
}
