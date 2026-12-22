import { invoke } from '@tauri-apps/api/core';
import type { ProviderSecretId } from '../../domain/llm';
import type { SecretsPort } from '../../domain/ports';

export class TauriSecretsClient implements SecretsPort {
  saveApiKey(provider: ProviderSecretId, value: string): Promise<void> {
    return invoke<void>('save_api_key', { provider, value });
  }

  hasApiKey(provider: ProviderSecretId): Promise<boolean> {
    return invoke<boolean>('has_api_key', { provider });
  }

  deleteApiKey(provider: ProviderSecretId): Promise<void> {
    return invoke<void>('delete_api_key', { provider });
  }

  getApiKey(provider: ProviderSecretId): Promise<string | null> {
    return invoke<string | null>('get_api_key', { provider });
  }
}
