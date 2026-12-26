import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Database,
  Download,
  Globe,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { LlmProvider, ProviderId, ProviderSecretId } from '../../domain/llm';
import type { PackStatus, PackUpdateInfo } from '../../domain/rag';
import {
  DEFAULT_RAG_MANIFEST_URL,
  type AppSettings,
  type ConversationLanguage,
  type DockSide,
  type OrchestrationMode,
  type WebSearchProviderId,
} from '../../domain/settings';

const PROVIDER_MODEL_PRESETS: Record<ProviderId, readonly string[]> = {
  ollama: ['qwen2.5vl:7b', 'gemma3:4b', 'qwen2.5:7b', 'llama3.2:3b'],
  'openai-compatible': ['qwen2.5vl-7b', 'llama-3.2-11b-vision'],
  gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  openai: ['gpt-4o-mini', 'gpt-4o'],
  anthropic: ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest'],
  openrouter: ['google/gemini-2.5-flash', 'anthropic/claude-3.5-sonnet', 'openai/gpt-4o-mini'],
};

export interface SettingsModalProps {
  settings: AppSettings;
  providers: LlmProvider[];
  secretStatus: Record<ProviderSecretId, boolean>;
  ollamaModels: string[];
  isLoadingOllamaModels: boolean;
  hotkeyConflicts: string[];
  ragPackStatus: PackStatus | null;
  ragUpdateInfo: PackUpdateInfo | null;
  isCheckingRagUpdate: boolean;
  isInstallingRagUpdate: boolean;
  ragActionMessage: string | null;
  onUpdateSettings: (next: Partial<AppSettings>) => void | Promise<void>;
  onUpdateHotkeys: (toggleHotkey: string, screenshotHotkey: string) => void;
  onSaveApiKey: (secretId: ProviderSecretId, value: string) => Promise<void>;
  onDeleteApiKey: (secretId: ProviderSecretId) => Promise<void>;
  onRefreshOllamaModels: () => void;
  onCheckRagUpdate: () => void;
  onInstallRagUpdate: () => void;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  providers,
  secretStatus,
  ollamaModels,
  isLoadingOllamaModels,
  hotkeyConflicts,
  ragPackStatus,
  ragUpdateInfo,
  isCheckingRagUpdate,
  isInstallingRagUpdate,
  ragActionMessage,
  onUpdateSettings,
  onUpdateHotkeys,
  onSaveApiKey,
  onDeleteApiKey,
  onRefreshOllamaModels,
  onCheckRagUpdate,
  onInstallRagUpdate,
  onClose,
}: SettingsModalProps) {
  const activeBaseUrl =
    settings.activeProvider === 'openai-compatible'
      ? settings.openaiCompatibleBaseUrl
      : settings.ollamaBaseUrl;
  const localBaseUrlLabel =
    settings.activeProvider === 'openai-compatible'
      ? 'URL base (OpenAI-compatível)'
      : 'URL base do Ollama';

  const [modelDraft, setModelDraft] = useState(settings.activeModel);
  const [baseUrlDraft, setBaseUrlDraft] = useState(activeBaseUrl);
  const [opacityDraft, setOpacityDraft] = useState(settings.overlayOpacity);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [searchApiKeyDraft, setSearchApiKeyDraft] = useState('');
  const [ragManifestUrlDraft, setRagManifestUrlDraft] = useState(settings.ragManifestUrl);
  const [toggleHotkeyDraft, setToggleHotkeyDraft] = useState(settings.toggleHotkey);
  const [screenshotHotkeyDraft, setScreenshotHotkeyDraft] = useState(settings.screenshotHotkey);

  const selectedProvider = providers.find((item) => item.id === settings.activeProvider);
  const isLocalProvider =
    settings.activeProvider === 'ollama' || settings.activeProvider === 'openai-compatible';
  const presets = PROVIDER_MODEL_PRESETS[settings.activeProvider] ?? [];
  const activeSecretId = selectedProvider?.secretId;
  const hasSavedKey = activeSecretId ? secretStatus[activeSecretId] : false;
  const searchSecretId: Extract<ProviderSecretId, 'tavily' | 'brave'> | null =
    settings.webSearchProvider === 'tavily' || settings.webSearchProvider === 'brave'
      ? settings.webSearchProvider
      : null;
  const searchProviderLabel = searchSecretId === 'tavily' ? 'Tavily' : 'Brave';
  const hasSavedSearchKey = searchSecretId ? secretStatus[searchSecretId] : false;

  useEffect(() => {
    setModelDraft(settings.activeModel);
  }, [settings.activeModel]);

  useEffect(() => {
    setBaseUrlDraft(activeBaseUrl);
  }, [activeBaseUrl]);

  useEffect(() => {
    setOpacityDraft(settings.overlayOpacity);
  }, [settings.overlayOpacity]);

  useEffect(() => {
    setRagManifestUrlDraft(settings.ragManifestUrl);
  }, [settings.ragManifestUrl]);

  useEffect(() => {
    setSearchApiKeyDraft('');
  }, [settings.webSearchProvider]);

  useEffect(() => {
    setToggleHotkeyDraft(settings.toggleHotkey);
    setScreenshotHotkeyDraft(settings.screenshotHotkey);
  }, [settings.toggleHotkey, settings.screenshotHotkey]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const handleProviderChange = (providerId: ProviderId) => {
    const nextDefaultModel = PROVIDER_MODEL_PRESETS[providerId]?.[0] ?? settings.activeModel;
    setApiKeyDraft('');
    setModelDraft(nextDefaultModel);
    onUpdateSettings({
      activeProvider: providerId,
      activeModel: nextDefaultModel,
    });
  };

  const commitModel = (value = modelDraft) => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== settings.activeModel) {
      onUpdateSettings({ activeModel: trimmed });
    }
  };

  const commitBaseUrl = () => {
    const trimmed = baseUrlDraft.trim();
    if (!trimmed || trimmed === activeBaseUrl) {
      return;
    }
    if (settings.activeProvider === 'openai-compatible') {
      onUpdateSettings({ openaiCompatibleBaseUrl: trimmed });
    } else {
      onUpdateSettings({ ollamaBaseUrl: trimmed });
    }
  };

  const commitOpacity = (value = opacityDraft) => {
    if (value !== settings.overlayOpacity) {
      onUpdateSettings({ overlayOpacity: value });
    }
  };

  const handleSaveKey = async () => {
    if (!activeSecretId || !apiKeyDraft.trim()) {
      return;
    }
    const keyToSave = apiKeyDraft;
    setApiKeyDraft('');
    await onSaveApiKey(activeSecretId, keyToSave);
  };

  const handleSaveSearchKey = async () => {
    if (!searchSecretId || !searchApiKeyDraft.trim()) {
      return;
    }
    const keyToSave = searchApiKeyDraft;
    setSearchApiKeyDraft('');
    await onSaveApiKey(searchSecretId, keyToSave);
  };

  const manifestCommitRef = useRef<{ url: string; promise: Promise<void> } | null>(null);

  const commitRagManifestUrl = (): Promise<void> => {
    const normalized = ragManifestUrlDraft.trim() || DEFAULT_RAG_MANIFEST_URL;
    setRagManifestUrlDraft(normalized);
    if (manifestCommitRef.current?.url === normalized) {
      return manifestCommitRef.current.promise;
    }
    if (normalized === settings.ragManifestUrl) {
      return Promise.resolve();
    }
    const promise = Promise.resolve(onUpdateSettings({ ragManifestUrl: normalized })).finally(
      () => {
        if (manifestCommitRef.current?.promise === promise) {
          manifestCommitRef.current = null;
        }
      },
    );
    manifestCommitRef.current = { url: normalized, promise };
    return promise;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Configurações"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-3 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-obsidian-700 bg-obsidian-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-obsidian-700 px-4 py-3">
          <h2 className="text-sm font-semibold tracking-wide text-amber-gold">Configurações</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            className="rounded p-1 text-ash hover:bg-obsidian-800 hover:text-parchment"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 text-xs">
          {/* Provedor de IA & Modelo */}
          <section className="space-y-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ash">
              Provedor de IA &amp; Modelo
            </h3>

            <label className="flex flex-col gap-1 text-parchment/90">
              <span>Provedor de IA</span>
              <select
                aria-label="Provedor de IA"
                value={settings.activeProvider}
                onChange={(event) => handleProviderChange(event.target.value as ProviderId)}
                className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
              >
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.displayName}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <div className="flex flex-col gap-1 text-parchment/90">
                <label htmlFor="active-model-input">Modelo ativo</label>
                <div className="flex gap-2">
                  <input
                    id="active-model-input"
                    type="text"
                    aria-label="Modelo ativo"
                    value={modelDraft}
                    onChange={(event) => setModelDraft(event.target.value)}
                    onBlur={() => commitModel()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        commitModel();
                      }
                    }}
                    className="min-w-0 flex-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => commitModel()}
                    className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1 text-xs text-amber-gold hover:border-amber-gold-dim"
                  >
                    Aplicar
                  </button>
                </div>
              </div>

              {presets.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setModelDraft(preset);
                        commitModel(preset);
                      }}
                      className={`rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                        settings.activeModel === preset
                          ? 'border-amber-gold bg-amber-gold/15 text-amber-gold'
                          : 'border-obsidian-700 bg-obsidian-850 text-ash hover:border-amber-gold-dim hover:text-parchment'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {isLocalProvider && (
              <>
                <div
                  data-testid="gpu-vram-notice"
                  className="flex items-start gap-2 rounded-md border border-amber-gold/40 bg-amber-gold/10 px-3 py-2 text-[11px] leading-relaxed text-parchment/95"
                >
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-gold"
                    aria-hidden="true"
                  />
                  <p>
                    Modelos locais compartilham <strong>GPU/VRAM</strong> com o{' '}
                    <strong>Path of Exile 2</strong>. Prefira modelos quantizados leves (ex.: 3B–7B)
                    ou mude para uma API em nuvem se notar queda de FPS.
                  </p>
                </div>

                <div className="flex flex-col gap-1 text-parchment/90">
                  <label htmlFor="local-base-url-input">{localBaseUrlLabel}</label>
                  <div className="flex gap-2">
                    <input
                      id="local-base-url-input"
                      type="url"
                      aria-label={localBaseUrlLabel}
                      value={baseUrlDraft}
                      onChange={(event) => setBaseUrlDraft(event.target.value)}
                      onBlur={commitBaseUrl}
                      className="min-w-0 flex-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={commitBaseUrl}
                      className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1 text-xs text-ash hover:border-amber-gold-dim hover:text-parchment"
                    >
                      Salvar URL
                    </button>
                  </div>
                </div>
              </>
            )}

            {settings.activeProvider === 'ollama' && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={onRefreshOllamaModels}
                  disabled={isLoadingOllamaModels}
                  className="inline-flex items-center gap-1.5 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment hover:border-amber-gold-dim hover:text-amber-gold disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isLoadingOllamaModels ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Listar modelos do Ollama</span>
                </button>

                {ollamaModels.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {ollamaModels.map((model) => (
                      <button
                        key={model}
                        type="button"
                        onClick={() => {
                          setModelDraft(model);
                          commitModel(model);
                        }}
                        className="rounded border border-obsidian-700 bg-obsidian-850 px-2 py-0.5 font-mono text-[10px] text-parchment hover:border-amber-gold"
                      >
                        {model}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* API Key (Write-only) */}
          {activeSecretId && (
            <section className="space-y-2.5 border-t border-obsidian-700 pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ash">
                  <KeyRound className="h-3.5 w-3.5 text-amber-gold" aria-hidden="true" />
                  <span>Chave de API ({selectedProvider?.displayName})</span>
                </h3>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
                    hasSavedKey
                      ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
                      : 'border-obsidian-700 bg-obsidian-850 text-ash'
                  }`}
                >
                  {hasSavedKey && <ShieldCheck className="h-3 w-3" aria-hidden="true" />}
                  {hasSavedKey ? 'Salva no Windows Credential Manager' : 'Não configurada'}
                </span>
              </div>

              <div className="flex flex-col gap-1 text-parchment/90">
                <label htmlFor="api-key-input">Chave de API</label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="api-key-input"
                    type="password"
                    aria-label="Chave de API"
                    value={apiKeyDraft}
                    onChange={(event) => setApiKeyDraft(event.target.value)}
                    placeholder="Cole uma nova chave para substituir"
                    autoComplete="off"
                    className="min-w-0 flex-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment placeholder:font-sans placeholder:text-ash/60 focus:border-amber-gold-dim focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveKey()}
                    disabled={!apiKeyDraft.trim()}
                    className="rounded bg-amber-gold px-3 py-1.5 text-xs font-semibold text-obsidian-950 hover:bg-amber-gold-hover disabled:opacity-40"
                  >
                    Salvar chave
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteApiKey(activeSecretId)}
                    disabled={!hasSavedKey}
                    aria-label="Remover chave"
                    className="inline-flex items-center gap-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-ash hover:border-red-500/60 hover:text-red-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    <span>Remover</span>
                  </button>
                </div>
              </div>

              <p className="text-[10px] text-ash">
                A chave é gravada exclusivamente no Windows Credential Manager e nunca é salva nas
                configurações ou exibida novamente.
              </p>
            </section>
          )}

          {/* Base de Conhecimento (RAG PoE 2) */}
          <section className="space-y-3 border-t border-obsidian-700 pt-4">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ash">
              <Database className="h-3.5 w-3.5 text-amber-gold" aria-hidden="true" />
              <span>Base de Conhecimento (RAG PoE 2)</span>
            </h3>

            <div className="rounded-md border border-obsidian-700 bg-obsidian-850/80 px-3 py-2 text-[11px] text-parchment/90">
              {ragPackStatus?.installed ? (
                <div className="space-y-0.5">
                  <p>
                    Pacote <span className="font-mono text-amber-gold">{ragPackStatus.packVersion ?? '—'}</span>{' '}
                    · Patch <span className="font-mono">{ragPackStatus.patchVersion ?? '—'}</span>
                  </p>
                  <p className="text-ash">{ragPackStatus.chunkCount} chunks indexados</p>
                </div>
              ) : (
                <p className="text-ash">Nenhum pacote instalado</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void commitRagManifestUrl().then(() => onCheckRagUpdate());
                }}
                disabled={isCheckingRagUpdate || isInstallingRagUpdate}
                className="inline-flex items-center gap-1.5 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment hover:border-amber-gold-dim hover:text-amber-gold disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isCheckingRagUpdate ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Verificar atualizações</span>
              </button>

              {ragUpdateInfo?.updateAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    void commitRagManifestUrl().then(() => onInstallRagUpdate());
                  }}
                  disabled={isInstallingRagUpdate || isCheckingRagUpdate}
                  className="inline-flex items-center gap-1.5 rounded bg-amber-gold px-2.5 py-1.5 text-xs font-semibold text-obsidian-950 hover:bg-amber-gold-hover disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Instalar atualização</span>
                </button>
              )}
            </div>

            {ragUpdateInfo?.updateAvailable && (
              <p className="text-[11px] text-amber-gold">
                Nova versão disponível:{' '}
                <span className="font-mono">{ragUpdateInfo.latest.packVersion}</span> (patch{' '}
                <span className="font-mono">{ragUpdateInfo.latest.patchVersion}</span>)
              </p>
            )}

            {ragActionMessage && (
              <p role="status" className="text-[11px] text-parchment/90">
                {ragActionMessage}
              </p>
            )}

            <div className="space-y-1">
              <label className="flex cursor-pointer items-center gap-2 text-parchment/90">
                <input
                  type="checkbox"
                  aria-label="Busca híbrida vetorial (ONNX em CPU)"
                  checked={settings.ragVectorEnabled}
                  onChange={(event) =>
                    onUpdateSettings({ ragVectorEnabled: event.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-[#c9a25e]"
                />
                <span>Busca híbrida vetorial (ONNX em CPU)</span>
              </label>
              <p className="text-[10px] text-ash">
                Padrão ultraleve usa apenas FTS5; ativar baixa multilingual-e5-small (~120 MB) em
                CPU sem usar VRAM do PoE 2.
              </p>
            </div>

            <div className="flex flex-col gap-1 text-parchment/90">
              <label htmlFor="rag-manifest-url-input">URL do manifest RAG</label>
              <div className="flex gap-2">
                <input
                  id="rag-manifest-url-input"
                  type="url"
                  aria-label="URL do manifest RAG"
                  value={ragManifestUrlDraft}
                  onChange={(event) => setRagManifestUrlDraft(event.target.value)}
                  onBlur={() => void commitRagManifestUrl()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      void commitRagManifestUrl();
                    }
                  }}
                  className="min-w-0 flex-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void commitRagManifestUrl()}
                  className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1 text-xs text-ash hover:border-amber-gold-dim hover:text-parchment"
                >
                  Salvar manifest
                </button>
              </div>
            </div>
          </section>

          {/* Busca Web */}
          <section className="space-y-3 border-t border-obsidian-700 pt-4">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ash">
              <Globe className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <span>Busca Web</span>
            </h3>

            <label className="flex flex-col gap-1 text-parchment/90">
              <span>Provedor de busca web</span>
              <select
                aria-label="Provedor de busca web"
                value={settings.webSearchProvider}
                onChange={(event) =>
                  onUpdateSettings({
                    webSearchProvider: event.target.value as WebSearchProviderId,
                  })
                }
                className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment focus:border-sky-400/70 focus:outline-none"
              >
                <option value="official-poe2">
                  Fontes Oficiais PoE 2 (sem chave — poe2wiki + anúncios)
                </option>
                <option value="tavily">Tavily Search (BYOK)</option>
                <option value="brave">Brave Search (BYOK)</option>
              </select>
            </label>

            {searchSecretId && (
              <div className="space-y-2 rounded-md border border-obsidian-700 bg-obsidian-850/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="search-api-key-input"
                    className="text-[11px] font-medium text-parchment/90"
                  >
                    Chave de busca ({searchProviderLabel})
                  </label>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
                      hasSavedSearchKey
                        ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
                        : 'border-obsidian-700 bg-obsidian-850 text-ash'
                    }`}
                  >
                    {hasSavedSearchKey && <ShieldCheck className="h-3 w-3" aria-hidden="true" />}
                    {hasSavedSearchKey ? 'Salva no Windows Credential Manager' : 'Não configurada'}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <input
                    id="search-api-key-input"
                    type="password"
                    aria-label={`Chave de busca (${searchProviderLabel})`}
                    value={searchApiKeyDraft}
                    onChange={(event) => setSearchApiKeyDraft(event.target.value)}
                    placeholder="Cole uma nova chave de busca para substituir"
                    autoComplete="off"
                    className="min-w-0 flex-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment placeholder:font-sans placeholder:text-ash/60 focus:border-sky-400/70 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveSearchKey()}
                    disabled={!searchApiKeyDraft.trim()}
                    className="rounded bg-sky-500 px-3 py-1.5 text-xs font-semibold text-obsidian-950 hover:bg-sky-400 disabled:opacity-40"
                  >
                    Salvar chave de busca
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteApiKey(searchSecretId)}
                    disabled={!hasSavedSearchKey}
                    aria-label="Remover chave de busca"
                    className="inline-flex items-center gap-1 rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-ash hover:border-red-500/60 hover:text-red-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    <span>Remover</span>
                  </button>
                </div>

                <p className="text-[10px] text-ash">
                  Gravada exclusivamente no Windows Credential Manager e nunca salva nas
                  configurações.
                </p>
              </div>
            )}
          </section>

          {/* Modo de Execução IA */}
          <section className="space-y-2 border-t border-obsidian-700 pt-4">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ash">
              <Cpu className="h-3.5 w-3.5 text-amber-gold" aria-hidden="true" />
              <span>Modo de Execução IA</span>
            </h3>
            <label className="flex flex-col gap-1 text-parchment/90">
              <span>Modo de execução IA</span>
              <select
                aria-label="Modo de execução IA"
                value={settings.orchestrationMode}
                onChange={(event) =>
                  onUpdateSettings({
                    orchestrationMode: event.target.value as OrchestrationMode,
                  })
                }
                className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
              >
                <option value="auto">Automático (Tool Calling quando suportado)</option>
                <option value="deterministicLight">
                  Local Leve (Pré-recuperação determinística — ideal para modelos 3B–8B)
                </option>
              </select>
            </label>
          </section>

          {/* Janela & Atalhos */}
          <section className="space-y-3 border-t border-obsidian-700 pt-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ash">
              Janela &amp; Atalhos
            </h3>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-parchment/90">
                <span>Lado do overlay</span>
                <select
                  aria-label="Lado do overlay"
                  value={settings.dockSide}
                  onChange={(event) =>
                    onUpdateSettings({ dockSide: event.target.value as DockSide })
                  }
                  className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
                >
                  <option value="left">Esquerda</option>
                  <option value="right">Direita</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-parchment/90">
                <span>Opacidade do overlay ({Math.round(opacityDraft * 100)}%)</span>
                <input
                  type="range"
                  aria-label="Opacidade do overlay"
                  min={0.4}
                  max={1}
                  step={0.05}
                  value={opacityDraft}
                  onChange={(event) => setOpacityDraft(Number(event.target.value))}
                  onMouseUp={(event) => commitOpacity(Number(event.currentTarget.value))}
                  onTouchEnd={(event) => commitOpacity(Number(event.currentTarget.value))}
                  onKeyUp={(event) => commitOpacity(Number(event.currentTarget.value))}
                  onBlur={(event) => commitOpacity(Number(event.currentTarget.value))}
                  className="mt-1.5 accent-[#c9a25e]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-parchment/90">
                <span>Atalho abrir/ocultar</span>
                <input
                  type="text"
                  aria-label="Atalho abrir/ocultar"
                  value={toggleHotkeyDraft}
                  onChange={(event) => setToggleHotkeyDraft(event.target.value)}
                  className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-parchment/90">
                <span>Atalho screenshot</span>
                <input
                  type="text"
                  aria-label="Atalho screenshot"
                  value={screenshotHotkeyDraft}
                  onChange={(event) => setScreenshotHotkeyDraft(event.target.value)}
                  className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 font-mono text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onUpdateHotkeys(toggleHotkeyDraft, screenshotHotkeyDraft)}
                className="rounded border border-amber-gold-dim bg-obsidian-850 px-3 py-1 text-xs font-medium text-amber-gold hover:border-amber-gold"
              >
                Salvar atalhos
              </button>
              {hotkeyConflicts.length > 0 && (
                <span className="text-[11px] text-amber-gold">
                  Conflitos: {hotkeyConflicts.join(', ')}
                </span>
              )}
            </div>
          </section>

          {/* Idioma da conversa */}
          <section className="space-y-2 border-t border-obsidian-700 pt-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ash">
              Idioma da conversa
            </h3>
            <label className="flex flex-col gap-1 text-parchment/90">
              <span>Idioma da conversa</span>
              <select
                aria-label="Idioma da conversa"
                value={settings.conversationLanguage}
                onChange={(event) =>
                  onUpdateSettings({
                    conversationLanguage: event.target.value as ConversationLanguage,
                  })
                }
                className="rounded border border-obsidian-700 bg-obsidian-850 px-2.5 py-1.5 text-xs text-parchment focus:border-amber-gold-dim focus:outline-none"
              >
                <option value="pt-BR">Português (BR)</option>
                <option value="en">English</option>
              </select>
            </label>
            <p className="text-[10px] text-ash">
              Nomes oficiais de itens, gemas, ascendências e modificadores do PoE 2 permanecem em
              inglês para máxima precisão.
            </p>
          </section>
        </div>

        <div className="flex justify-end border-t border-obsidian-700 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-obsidian-800 px-3 py-1.5 text-xs font-medium text-parchment hover:bg-obsidian-700"
          >
            Concluir
          </button>
        </div>
      </div>
    </div>
  );
}
