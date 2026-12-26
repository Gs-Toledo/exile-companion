import { describe, expect, it, vi } from 'vitest';
import { LlmError, type LlmRequest, type ToolDefinition } from '../../domain/llm';
import { AnthropicProvider } from './anthropicProvider';
import { GeminiProvider } from './geminiProvider';
import { OllamaProvider } from './ollamaProvider';
import { OpenAiProvider } from './openaiProvider';
import { createDefaultProviderRegistry, type FetchFn } from './providerRegistry';

function makeStreamResponse(
  chunks: string[],
  init: ResponseInit = { status: 200 },
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, init);
}

function getHeader(headers: HeadersInit | undefined, name: string): string | null {
  return new Headers(headers).get(name);
}

describe('LLM provider adapters', () => {
  it('OllamaProvider streams NDJSON chunks and passes base64 images on vision models', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        '{"message":{"content":"Exile "},"done":false}\n{"message":{"con',
        'tent":"stats"},"done":false}\n{"message":{"content":""},"done":true}',
      ]),
    );

    const provider = new OllamaProvider(fetchMock);
    const deltas: string[] = [];
    const request: LlmRequest = {
      model: 'qwen2.5vl:7b',
      config: { baseUrl: 'http://127.0.0.1:11434/' },
      messages: [
        { role: 'system', content: 'PoE 2 only.' },
        {
          role: 'user',
          content: 'Evaluate this tooltip',
          attachments: [{ mimeType: 'image/png', dataBase64: 'AAAABBBB' }],
        },
      ],
    };

    const response = await provider.streamChat(request, (delta) => deltas.push(delta));

    expect(deltas).toEqual(['Exile ', 'stats']);
    expect(response).toEqual({ content: 'Exile stats', model: 'qwen2.5vl:7b' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      model: 'qwen2.5vl:7b',
      stream: true,
      messages: [
        { role: 'system', content: 'PoE 2 only.' },
        { role: 'user', content: 'Evaluate this tooltip', images: ['AAAABBBB'] },
      ],
    });
  });

  it('OllamaProvider lists sorted model names from /api/tags', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          models: [{ name: 'qwen2.5vl:7b' }, { name: 'llama3.2:3b' }, { name: 'deepseek-r1:8b' }],
        }),
        { status: 200 },
      ),
    );

    const provider = new OllamaProvider(fetchMock);
    const models = await provider.listModels({ baseUrl: 'http://127.0.0.1:11434' });

    expect(models).toEqual(['deepseek-r1:8b', 'llama3.2:3b', 'qwen2.5vl:7b']);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/tags');
  });

  it('OllamaProvider reports PROVIDER_UNREACHABLE when local daemon is offline', async () => {
    const fetchMock = vi.fn<FetchFn>().mockRejectedValue(new TypeError('Failed to fetch'));
    const provider = new OllamaProvider(fetchMock);

    await expect(
      provider.streamChat(
        {
          model: 'llama3.2:3b',
          config: { baseUrl: 'http://127.0.0.1:11434' },
          messages: [{ role: 'user', content: 'hi' }],
        },
        () => {},
      ),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'PROVIDER_UNREACHABLE',
      providerId: 'ollama',
    });

    await expect(
      provider.listModels({ baseUrl: 'http://127.0.0.1:11434' }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'PROVIDER_UNREACHABLE',
      providerId: 'ollama',
    });
  });

  it('OllamaProvider maps AbortError to LlmError ABORTED', async () => {
    const abortErr = new DOMException('The operation was aborted.', 'AbortError');
    const fetchMock = vi.fn<FetchFn>().mockRejectedValueOnce(abortErr);
    const provider = new OllamaProvider(fetchMock);

    await expect(
      provider.streamChat(
        {
          model: 'qwen2.5vl:7b',
          config: {},
          messages: [{ role: 'user', content: 'cancel me' }],
        },
        () => {},
      ),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'ABORTED',
      providerId: 'ollama',
    });
  });

  it('OllamaProvider reports supportsVision: false for llama3.2:3b and true for qwen2.5vl:7b', () => {
    const provider = new OllamaProvider(vi.fn<FetchFn>());

    expect(provider.getCapabilities('llama3.2:3b')).toMatchObject({
      supportsVision: false,
      supportsNativeWebSearch: false,
    });
    expect(provider.getCapabilities('qwen2.5:7b').supportsVision).toBe(false);
    expect(provider.getCapabilities('deepseek-r1').supportsVision).toBe(false);

    expect(provider.getCapabilities('qwen2.5vl:7b')).toMatchObject({
      supportsVision: true,
      supportsTools: false,
      supportsNativeWebSearch: false,
    });
    expect(provider.getCapabilities('llama3.2-vision:11b').supportsVision).toBe(true);
    expect(provider.getCapabilities('llava:13b').supportsVision).toBe(true);
    expect(provider.getCapabilities('bakllava:7b').supportsVision).toBe(true);
    expect(provider.getCapabilities('minicpm-v:8b').supportsVision).toBe(true);
    expect(provider.getCapabilities('moondream:latest').supportsVision).toBe(true);
    expect(provider.getCapabilities('gemma3:12b').supportsVision).toBe(true);
    expect(provider.getCapabilities('pixtral:12b').supportsVision).toBe(true);
    expect(provider.getCapabilities('mistral-small3.1:24b').supportsVision).toBe(true);
  });

  it('OpenAiProvider streams SSE deltas, formats data URL images, and supports OpenRouter baseUrl override', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        ': keep-alive\n\n',
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Exile"}}]}\n',
        'data: [DONE]\n\n',
      ]),
    );

    const provider = new OpenAiProvider(
      {
        id: 'openrouter',
        displayName: 'OpenRouter',
        defaultBaseUrl: 'https://openrouter.ai/api/v1',
        requiresApiKey: true,
        secretId: 'openrouter',
        extraHeaders: {
          'HTTP-Referer': 'https://exile-companion.local',
          'X-Title': 'Exile Companion',
        },
      },
      fetchMock,
    );

    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'openai/gpt-4o-mini',
        config: {
          apiKey: 'or-secret-key',
          baseUrl: 'https://custom-proxy.example/v1/',
        },
        messages: [
          { role: 'system', content: 'PoE 2' },
          {
            role: 'user',
            content: 'Inspect item',
            attachments: [{ mimeType: 'image/jpeg', dataBase64: 'IMGDATA' }],
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Hello ', 'Exile']);
    expect(response).toEqual({ content: 'Hello Exile', model: 'openai/gpt-4o-mini' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://custom-proxy.example/v1/chat/completions');
    expect(getHeader(init?.headers, 'authorization')).toBe('Bearer or-secret-key');
    expect(getHeader(init?.headers, 'x-title')).toBe('Exile Companion');
    expect(getHeader(init?.headers, 'http-referer')).toBe('https://exile-companion.local');

    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      model: 'openai/gpt-4o-mini',
      stream: true,
      messages: [
        { role: 'system', content: 'PoE 2' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Inspect item' },
            {
              type: 'image_url',
              image_url: { url: 'data:image/jpeg;base64,IMGDATA' },
            },
          ],
        },
      ],
    });
  });

  it('OpenAiProvider maps HTTP 429 to LlmError RATE_LIMITED', async () => {
    const fetchMock = vi
      .fn<FetchFn>()
      .mockResolvedValueOnce(new Response('Too many requests', { status: 429 }));

    const provider = new OpenAiProvider(
      {
        id: 'openai',
        displayName: 'OpenAI',
        defaultBaseUrl: 'https://api.openai.com/v1',
        requiresApiKey: true,
        secretId: 'openai',
      },
      fetchMock,
    );

    await expect(
      provider.streamChat(
        {
          model: 'gpt-4o-mini',
          config: { apiKey: 'sk-test' },
          messages: [{ role: 'user', content: 'hi' }],
        },
        () => {},
      ),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'RATE_LIMITED',
      providerId: 'openai',
    });
  });

  it('GeminiProvider streams SSE deltas, sends API key in header (not URL), and formats inline_data image parts', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Divine "}]}}]}\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"Orb"}]}}]}\n',
        'data: [DONE]\n',
      ]),
    );

    const provider = new GeminiProvider(fetchMock);
    expect(provider.getCapabilities('gemini-2.5-flash')).toMatchObject({
      supportsVision: true,
      supportsTools: true,
      supportsNativeWebSearch: true,
    });

    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'gemini-2.5-flash',
        config: { apiKey: 'gem-secret-999' },
        messages: [
          { role: 'system', content: 'PoE 2 advisor' },
          { role: 'user', content: 'First question' },
          { role: 'assistant', content: 'First answer' },
          {
            role: 'user',
            content: 'Check this',
            attachments: [{ mimeType: 'image/png', dataBase64: 'PNG64' }],
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Divine ', 'Orb']);
    expect(response).toEqual({ content: 'Divine Orb', model: 'gemini-2.5-flash' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
    );
    expect(String(url)).not.toContain('gem-secret-999');
    expect(String(url)).not.toContain('key=');
    expect(getHeader(init?.headers, 'x-goog-api-key')).toBe('gem-secret-999');

    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'PoE 2 advisor' }] },
      contents: [
        { role: 'user', parts: [{ text: 'First question' }] },
        { role: 'model', parts: [{ text: 'First answer' }] },
        {
          role: 'user',
          parts: [
            { text: 'Check this' },
            { inline_data: { mime_type: 'image/png', data: 'PNG64' } },
          ],
        },
      ],
    });
  });

  it('AnthropicProvider streams SSE content_block_delta events and formats base64 image blocks', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'event: message_start\ndata: {"type":"message_start"}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Spirit "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"gem"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const provider = new AnthropicProvider(fetchMock);
    expect(provider.getCapabilities('claude-sonnet-4-20250514')).toMatchObject({
      supportsVision: true,
      supportsTools: true,
    });

    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'claude-sonnet-4-20250514',
        config: { apiKey: 'ant-secret-key' },
        messages: [
          { role: 'system', content: 'PoE 2 only' },
          {
            role: 'user',
            content: 'Rate this wand',
            attachments: [{ mimeType: 'image/png', dataBase64: 'WAND64' }],
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Spirit ', 'gem']);
    expect(response).toEqual({
      content: 'Spirit gem',
      model: 'claude-sonnet-4-20250514',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(getHeader(init?.headers, 'x-api-key')).toBe('ant-secret-key');
    expect(getHeader(init?.headers, 'anthropic-version')).toBe('2023-06-01');
    expect(getHeader(init?.headers, 'content-type')).toBe('application/json');
    expect(getHeader(init?.headers, 'anthropic-dangerous-direct-browser-access')).toBe('true');

    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      stream: true,
      system: 'PoE 2 only',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Rate this wand' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'WAND64',
              },
            },
          ],
        },
      ],
    });
  });

  it('Cloud providers throw MISSING_API_KEY when apiKey is empty', async () => {
    const fetchMock = vi.fn<FetchFn>();
    const registry = createDefaultProviderRegistry(fetchMock);
    const cloudIds = ['gemini', 'openai', 'anthropic', 'openrouter'] as const;

    for (const id of cloudIds) {
      const provider = registry.get(id);
      await expect(
        provider.streamChat(
          {
            model: 'test-model',
            config: { apiKey: '   ' },
            messages: [{ role: 'user', content: 'hi' }],
          },
          () => {},
        ),
      ).rejects.toMatchObject({
        code: 'MISSING_API_KEY',
        providerId: id,
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('createDefaultProviderRegistry registers all 6 providers and throws for unknown id', () => {
    const registry = createDefaultProviderRegistry(vi.fn<FetchFn>());
    const providers = registry.list();

    expect(providers.map((p) => p.id)).toEqual([
      'ollama',
      'openai-compatible',
      'gemini',
      'openai',
      'anthropic',
      'openrouter',
    ]);
    expect(registry.get('ollama').requiresApiKey).toBe(false);
    expect(registry.get('openai-compatible').requiresApiKey).toBe(false);
    expect(registry.get('openai-compatible').secretId).toBe('openai-compatible');
    expect(registry.get('gemini').secretId).toBe('gemini');
    expect(registry.get('openai').secretId).toBe('openai');
    expect(registry.get('anthropic').secretId).toBe('anthropic');
    expect(registry.get('openrouter').secretId).toBe('openrouter');

    expect(() => registry.get('nonexistent' as never)).toThrow(/nonexistent/);
    expect(new LlmError('UNKNOWN', 'ollama', 'x')).toBeInstanceOf(Error);
  });

  it('redacts API keys before slicing HTTP error response bodies at 200 chars', async () => {
    const secret = 'sk-boundary-secret-1234567890-abcdef';
    const body = `${'x'.repeat(190)}${secret}${'y'.repeat(40)}`;

    const openaiFetch = vi.fn<FetchFn>().mockResolvedValueOnce(new Response(body, { status: 500 }));
    const openai = new OpenAiProvider(
      {
        id: 'openai',
        displayName: 'OpenAI',
        defaultBaseUrl: 'https://api.openai.com/v1',
        requiresApiKey: true,
        secretId: 'openai',
      },
      openaiFetch,
    );
    await expect(
      openai.streamChat({ model: 'gpt-4o-mini', config: { apiKey: secret }, messages: [] }, () => {}),
    ).rejects.toThrow(/\[REDACTED\]/);

    const geminiFetch = vi.fn<FetchFn>().mockResolvedValueOnce(new Response(body, { status: 500 }));
    const gemini = new GeminiProvider(geminiFetch);
    let geminiErrMsg = '';
    try {
      await gemini.streamChat(
        { model: 'gemini-2.5-flash', config: { apiKey: secret }, messages: [] },
        () => {},
      );
    } catch (err) {
      geminiErrMsg = err instanceof Error ? err.message : '';
    }
    expect(geminiErrMsg).toContain('[REDACTED]');
    expect(geminiErrMsg).not.toContain('sk-boundary');

    const anthropicFetch = vi
      .fn<FetchFn>()
      .mockResolvedValueOnce(new Response(body, { status: 500 }));
    const anthropic = new AnthropicProvider(anthropicFetch);
    let anthropicErrMsg = '';
    try {
      await anthropic.streamChat(
        { model: 'claude-sonnet-4-20250514', config: { apiKey: secret }, messages: [] },
        () => {},
      );
    } catch (err) {
      anthropicErrMsg = err instanceof Error ? err.message : '';
    }
    expect(anthropicErrMsg).toContain('[REDACTED]');
    expect(anthropicErrMsg).not.toContain('sk-boundary');
  });

  const sampleTools: ToolDefinition[] = [
    {
      name: 'rag_search',
      description: 'Search the local PoE 2 knowledge pack.',
      parametersSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
        required: ['query'],
      },
    },
    {
      name: 'web_search',
      description: 'Search official PoE 2 web sources.',
      parametersSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
      },
    },
  ];

  it('OpenAiProvider serializes tools, handles tool role messages, and accumulates streamed delta tool_calls into LlmResponse.toolCalls', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_rag","type":"function","function":{"name":"rag_search","arguments":"{\\"query\\":\\"Spi"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"rit\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_web","type":"function","function":{"name":"web_search","arguments":""}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Checking sources."}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    );

    const provider = new OpenAiProvider(
      {
        id: 'openai',
        displayName: 'OpenAI',
        defaultBaseUrl: 'https://api.openai.com/v1',
        requiresApiKey: true,
        secretId: 'openai',
      },
      fetchMock,
    );

    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'gpt-4o-mini',
        config: { apiKey: 'sk-test' },
        tools: sampleTools,
        messages: [
          { role: 'system', content: 'PoE 2 only' },
          { role: 'user', content: 'How does Spirit work?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'call_prev', name: 'rag_search', arguments: { query: 'Spirit' } }],
          },
          {
            role: 'tool',
            toolCallId: 'call_prev',
            toolName: 'rag_search',
            content: '{"chunks":[{"title":"Spirit"}]}',
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Checking sources.']);
    expect(response).toEqual({
      content: 'Checking sources.',
      model: 'gpt-4o-mini',
      toolCalls: [
        { id: 'call_rag', name: 'rag_search', arguments: { query: 'Spirit' } },
        { id: 'call_web', name: 'web_search', arguments: {} },
      ],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'rag_search',
          description: 'Search the local PoE 2 knowledge pack.',
          parameters: sampleTools[0].parametersSchema,
        },
      },
      {
        type: 'function',
        function: {
          name: 'web_search',
          description: 'Search official PoE 2 web sources.',
          parameters: sampleTools[1].parametersSchema,
        },
      },
    ]);
    expect(body.messages).toEqual([
      { role: 'system', content: 'PoE 2 only' },
      { role: 'user', content: 'How does Spirit work?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_prev',
            type: 'function',
            function: {
              name: 'rag_search',
              arguments: JSON.stringify({ query: 'Spirit' }),
            },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_prev',
        content: '{"chunks":[{"title":"Spirit"}]}',
      },
    ]);
  });

  it('GeminiProvider serializes functionDeclarations and parses streamed functionCall parts into LlmResponse.toolCalls', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Searching... "},{"functionCall":{"name":"rag_search","args":{"query":"Spirit"}}}]}}]}\n',
        'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"web_search","args":{"query":"poe2 0.2 spirit"}}}]}}]}\n',
        'data: [DONE]\n',
      ]),
    );

    const provider = new GeminiProvider(fetchMock);
    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'gemini-2.5-flash',
        config: { apiKey: 'gem-key' },
        tools: sampleTools,
        messages: [
          { role: 'system', content: 'PoE 2 only' },
          { role: 'user', content: 'Spirit mechanics' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'gemini-prev-0', name: 'rag_search', arguments: { query: 'Spirit' } }],
          },
          {
            role: 'tool',
            toolCallId: 'gemini-prev-0',
            toolName: 'rag_search',
            content: '{"chunks":[]}',
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Searching... ']);
    expect(response).toEqual({
      content: 'Searching... ',
      model: 'gemini-2.5-flash',
      toolCalls: [
        { id: 'gemini-call-0', name: 'rag_search', arguments: { query: 'Spirit' } },
        { id: 'gemini-call-1', name: 'web_search', arguments: { query: 'poe2 0.2 spirit' } },
      ],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'PoE 2 only' }] },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'rag_search',
              description: 'Search the local PoE 2 knowledge pack.',
              parameters: sampleTools[0].parametersSchema,
            },
            {
              name: 'web_search',
              description: 'Search official PoE 2 web sources.',
              parameters: sampleTools[1].parametersSchema,
            },
          ],
        },
      ],
      contents: [
        { role: 'user', parts: [{ text: 'Spirit mechanics' }] },
        {
          role: 'model',
          parts: [{ functionCall: { name: 'rag_search', args: { query: 'Spirit' } } }],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'rag_search',
                response: { result: '{"chunks":[]}' },
              },
            },
          ],
        },
      ],
    });
  });

  it('AnthropicProvider serializes tools and accumulates input_json_delta tool_use blocks into LlmResponse.toolCalls', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Looking it up."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"rag_search","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"query\\":\\"Spi"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"rit\\",\\"limit\\":3}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const provider = new AnthropicProvider(fetchMock);
    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'claude-sonnet-4-20250514',
        config: { apiKey: 'ant-key' },
        tools: sampleTools,
        messages: [
          { role: 'system', content: 'PoE 2 only' },
          { role: 'user', content: 'Explain Spirit' },
          {
            role: 'assistant',
            content: 'Let me check.',
            toolCalls: [{ id: 'toolu_prev', name: 'rag_search', arguments: { query: 'Spirit' } }],
          },
          {
            role: 'tool',
            toolCallId: 'toolu_prev',
            toolName: 'rag_search',
            content: '{"chunks":[{"title":"Spirit"}]}',
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Looking it up.']);
    expect(response).toEqual({
      content: 'Looking it up.',
      model: 'claude-sonnet-4-20250514',
      toolCalls: [
        { id: 'toolu_1', name: 'rag_search', arguments: { query: 'Spirit', limit: 3 } },
      ],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      stream: true,
      system: 'PoE 2 only',
      tools: [
        {
          name: 'rag_search',
          description: 'Search the local PoE 2 knowledge pack.',
          input_schema: sampleTools[0].parametersSchema,
        },
        {
          name: 'web_search',
          description: 'Search official PoE 2 web sources.',
          input_schema: sampleTools[1].parametersSchema,
        },
      ],
      messages: [
        { role: 'user', content: 'Explain Spirit' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Let me check.' },
            {
              type: 'tool_use',
              id: 'toolu_prev',
              name: 'rag_search',
              input: { query: 'Spirit' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_prev',
              content: '{"chunks":[{"title":"Spirit"}]}',
            },
          ],
        },
      ],
    });
  });

  it('OllamaProvider serializes tools, parses message.tool_calls, and distinguishes supportsTools for small vs capable models', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        '{"message":{"content":"","tool_calls":[{"function":{"name":"rag_search","arguments":{"query":"Spirit"}}}]},"done":false}\n',
        '{"message":{"content":"Done."},"done":true}',
      ]),
    );

    const provider = new OllamaProvider(fetchMock);

    // Tiny / legacy / vision-only models -> supportsTools: false
    expect(provider.getCapabilities('qwen2.5vl:7b')).toMatchObject({
      supportsVision: true,
      supportsTools: false,
      contextWindow: 8192,
    });
    expect(provider.getCapabilities('qwen2.5:0.5b').supportsTools).toBe(false);
    expect(provider.getCapabilities('qwen2.5:1.5b').supportsTools).toBe(false);
    expect(provider.getCapabilities('deepseek-r1:1.5b').supportsTools).toBe(false);
    expect(provider.getCapabilities('llama3.2:1b')).toMatchObject({
      supportsTools: false,
      contextWindow: 8192,
    });
    expect(provider.getCapabilities('phi3:mini').supportsTools).toBe(false);
    expect(provider.getCapabilities('gemma2:2b').supportsTools).toBe(false);
    expect(provider.getCapabilities('tinyllama').supportsTools).toBe(false);
    expect(provider.getCapabilities('moondream:latest').supportsTools).toBe(false);
    expect(provider.getCapabilities('llava:13b').supportsTools).toBe(false);

    // Capable models -> supportsTools: true
    expect(provider.getCapabilities('qwen2.5:7b')).toMatchObject({
      supportsTools: true,
      contextWindow: 8192,
    });
    expect(provider.getCapabilities('qwen3:8b').supportsTools).toBe(true);
    expect(provider.getCapabilities('llama3.1:8b').supportsTools).toBe(true);
    expect(provider.getCapabilities('llama3.2:3b').supportsTools).toBe(true);
    expect(provider.getCapabilities('mistral:7b').supportsTools).toBe(true);
    expect(provider.getCapabilities('command-r:35b').supportsTools).toBe(true);
    expect(provider.getCapabilities('deepseek-r1:8b').supportsTools).toBe(true);

    const deltas: string[] = [];
    const response = await provider.streamChat(
      {
        model: 'qwen2.5:7b',
        config: { baseUrl: 'http://127.0.0.1:11434' },
        tools: sampleTools,
        messages: [
          { role: 'user', content: 'Spirit reservation?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'ollama-prev-0', name: 'rag_search', arguments: { query: 'Spirit' } }],
          },
          {
            role: 'tool',
            toolCallId: 'ollama-prev-0',
            toolName: 'rag_search',
            content: '{"chunks":[]}',
          },
        ],
      },
      (delta) => deltas.push(delta),
    );

    expect(deltas).toEqual(['Done.']);
    expect(response).toEqual({
      content: 'Done.',
      model: 'qwen2.5:7b',
      toolCalls: [
        { id: 'ollama-call-0', name: 'rag_search', arguments: { query: 'Spirit' } },
      ],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      model: 'qwen2.5:7b',
      stream: true,
      tools: [
        {
          type: 'function',
          function: {
            name: 'rag_search',
            description: 'Search the local PoE 2 knowledge pack.',
            parameters: sampleTools[0].parametersSchema,
          },
        },
        {
          type: 'function',
          function: {
            name: 'web_search',
            description: 'Search official PoE 2 web sources.',
            parameters: sampleTools[1].parametersSchema,
          },
        },
      ],
      messages: [
        { role: 'user', content: 'Spirit reservation?' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'rag_search', arguments: { query: 'Spirit' } } }],
        },
        { role: 'tool', content: '{"chunks":[]}', tool_name: 'rag_search' },
      ],
    });
  });

  it('AnthropicProvider coalesces consecutive tool messages into a single user message with multiple tool_result blocks', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Combined."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const provider = new AnthropicProvider(fetchMock);
    const response = await provider.streamChat(
      {
        model: 'claude-sonnet-4-20250514',
        config: { apiKey: 'ant-key' },
        tools: sampleTools,
        messages: [
          { role: 'user', content: 'Compare Spirit changes in patch 0.2' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              { id: 'toolu_rag', name: 'rag_search', arguments: { query: 'Spirit' } },
              { id: 'toolu_web', name: 'web_search', arguments: { query: 'poe2 0.2 spirit' } },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'toolu_rag',
            toolName: 'rag_search',
            content: '{"chunks":[{"title":"Spirit"}]}',
          },
          {
            role: 'tool',
            toolCallId: 'toolu_web',
            toolName: 'web_search',
            content: '{"results":[{"title":"Patch 0.2"}]}',
          },
        ],
      },
      () => {},
    );

    expect(response).toEqual({ content: 'Combined.', model: 'claude-sonnet-4-20250514' });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.messages).toEqual([
      { role: 'user', content: 'Compare Spirit changes in patch 0.2' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_rag',
            name: 'rag_search',
            input: { query: 'Spirit' },
          },
          {
            type: 'tool_use',
            id: 'toolu_web',
            name: 'web_search',
            input: { query: 'poe2 0.2 spirit' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_rag',
            content: '{"chunks":[{"title":"Spirit"}]}',
          },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_web',
            content: '{"results":[{"title":"Patch 0.2"}]}',
          },
        ],
      },
    ]);
  });

  it('GeminiProvider coalesces consecutive tool messages into a single user Content with multiple functionResponse parts', async () => {
    const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Combined."}]}}]}\n',
        'data: [DONE]\n',
      ]),
    );

    const provider = new GeminiProvider(fetchMock);
    const response = await provider.streamChat(
      {
        model: 'gemini-2.5-flash',
        config: { apiKey: 'gem-key' },
        tools: sampleTools,
        messages: [
          { role: 'user', content: 'Compare Spirit changes in patch 0.2' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              { id: 'gemini-call-0', name: 'rag_search', arguments: { query: 'Spirit' } },
              { id: 'gemini-call-1', name: 'web_search', arguments: { query: 'poe2 0.2 spirit' } },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'gemini-call-0',
            toolName: 'rag_search',
            content: '{"chunks":[{"title":"Spirit"}]}',
          },
          {
            role: 'tool',
            toolCallId: 'gemini-call-1',
            toolName: 'web_search',
            content: '{"results":[{"title":"Patch 0.2"}]}',
          },
        ],
      },
      () => {},
    );

    expect(response).toEqual({ content: 'Combined.', model: 'gemini-2.5-flash' });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Compare Spirit changes in patch 0.2' }] },
      {
        role: 'model',
        parts: [
          { functionCall: { name: 'rag_search', args: { query: 'Spirit' } } },
          { functionCall: { name: 'web_search', args: { query: 'poe2 0.2 spirit' } } },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'rag_search',
              response: { result: '{"chunks":[{"title":"Spirit"}]}' },
            },
          },
          {
            functionResponse: {
              name: 'web_search',
              response: { result: '{"results":[{"title":"Patch 0.2"}]}' },
            },
          },
        ],
      },
    ]);
  });
});
