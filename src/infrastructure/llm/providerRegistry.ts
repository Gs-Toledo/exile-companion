import type { LlmProvider, ProviderId } from '../../domain/llm';
import { AnthropicProvider } from './anthropicProvider';
import { GeminiProvider } from './geminiProvider';
import { OllamaProvider } from './ollamaProvider';
import { OpenAiProvider } from './openaiProvider';

export type FetchFn = typeof fetch;

export class LlmProviderRegistry {
  private readonly providers = new Map<ProviderId, LlmProvider>();

  register(provider: LlmProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(id: ProviderId): LlmProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`LLM provider "${id}" is not registered.`);
    }
    return provider;
  }

  list(): LlmProvider[] {
    return Array.from(this.providers.values());
  }
}

export function createDefaultProviderRegistry(fetchFn: FetchFn = fetch): LlmProviderRegistry {
  const registry = new LlmProviderRegistry();
  registry.register(new OllamaProvider(fetchFn));
  registry.register(
    new OpenAiProvider(
      {
        id: 'openai-compatible',
        displayName: 'OpenAI-Compatible (Local)',
        defaultBaseUrl: 'http://127.0.0.1:1234/v1',
        requiresApiKey: false,
        secretId: 'openai-compatible',
      },
      fetchFn,
    ),
  );
  registry.register(new GeminiProvider(fetchFn));
  registry.register(
    new OpenAiProvider(
      {
        id: 'openai',
        displayName: 'OpenAI',
        defaultBaseUrl: 'https://api.openai.com/v1',
        requiresApiKey: true,
        secretId: 'openai',
      },
      fetchFn,
    ),
  );
  registry.register(new AnthropicProvider(fetchFn));
  registry.register(
    new OpenAiProvider(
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
      fetchFn,
    ),
  );
  return registry;
}
