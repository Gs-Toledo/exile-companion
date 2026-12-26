import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { ChatOrchestrator } from '../../application/chatOrchestrator';
import {
  DEFAULT_SCREENSHOT_HOTKEY,
  DEFAULT_TOGGLE_HOTKEY,
} from '../../domain/constants';
import type { ConversationSummary, ImageAttachment, StoredMessage } from '../../domain/chat';
import {
  LlmError,
  type LlmProvider,
  type ProviderId,
  type ProviderSecretId,
} from '../../domain/llm';
import type {
  CapturedImage,
  CapturePort,
  CaptureRect,
  RagPort,
  SecretsPort,
  StoragePort,
  WebSearchPort,
  WindowPort,
} from '../../domain/ports';
import type { PackStatus, PackUpdateInfo } from '../../domain/rag';
import {
  DEFAULT_RAG_MANIFEST_URL,
  type AppSettings,
  type WindowMode,
} from '../../domain/settings';
import type { LlmProviderRegistry } from '../../infrastructure/llm/providerRegistry';

export const ALL_SECRET_IDS: readonly ProviderSecretId[] = [
  'openai',
  'gemini',
  'anthropic',
  'openrouter',
  'openai-compatible',
  'tavily',
  'brave',
] as const;

export const INITIAL_SETTINGS: AppSettings = {
  windowMode: 'overlayDrawer',
  dockSide: 'right',
  overlayOpacity: 0.94,
  toggleHotkey: DEFAULT_TOGGLE_HOTKEY,
  screenshotHotkey: DEFAULT_SCREENSHOT_HOTKEY,
  conversationLanguage: 'pt-BR',
  activeProvider: 'ollama',
  activeModel: 'qwen2.5vl:7b',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  openaiCompatibleBaseUrl: 'http://127.0.0.1:1234/v1',
  ragEnabled: true,
  ragVectorEnabled: false,
  ragManifestUrl: DEFAULT_RAG_MANIFEST_URL,
  webSearchEnabled: false,
  webSearchProvider: 'official-poe2',
  orchestrationMode: 'auto',
  detachedBounds: null,
};

function createEmptySecretStatus(): Record<ProviderSecretId, boolean> {
  return {
    openai: false,
    gemini: false,
    anthropic: false,
    openrouter: false,
    'openai-compatible': false,
    tavily: false,
    brave: false,
  };
}

/** Explicitly picks only allowed AppSettings fields so secrets can never leak into storage. */
function sanitizeSettings(settings: AppSettings): AppSettings {
  return {
    windowMode: settings.windowMode,
    dockSide: settings.dockSide,
    overlayOpacity: Math.min(1, Math.max(0.4, settings.overlayOpacity)),
    toggleHotkey: settings.toggleHotkey,
    screenshotHotkey: settings.screenshotHotkey,
    conversationLanguage: settings.conversationLanguage,
    activeProvider: settings.activeProvider,
    activeModel: settings.activeModel,
    ollamaBaseUrl: settings.ollamaBaseUrl,
    openaiCompatibleBaseUrl: settings.openaiCompatibleBaseUrl,
    ragEnabled: Boolean(settings.ragEnabled),
    ragVectorEnabled: Boolean(settings.ragVectorEnabled),
    ragManifestUrl: settings.ragManifestUrl.trim() || DEFAULT_RAG_MANIFEST_URL,
    webSearchEnabled: Boolean(settings.webSearchEnabled),
    webSearchProvider: settings.webSearchProvider ?? 'official-poe2',
    orchestrationMode: settings.orchestrationMode ?? 'auto',
    detachedBounds: settings.detachedBounds ? { ...settings.detachedBounds } : null,
  };
}

function computeSupportsVision(
  providers: LlmProviderRegistry,
  providerId: ProviderId,
  model: string,
): boolean {
  try {
    return providers.get(providerId).getCapabilities(model).supportsVision;
  } catch {
    return false;
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return 'Ocorreu um erro inesperado.';
}

function toConversationTitle(text: string, fallback: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return fallback;
  }
  return normalized.length > 42 ? `${normalized.slice(0, 39)}...` : normalized;
}

export interface AppDependencies {
  storage: StoragePort;
  secrets: SecretsPort;
  capture: CapturePort;
  window: WindowPort;
  orchestrator: ChatOrchestrator;
  providers: LlmProviderRegistry;
  rag?: RagPort;
  webSearch?: WebSearchPort;
}

export interface AppState {
  settings: AppSettings;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  messages: StoredMessage[];
  pendingAttachments: ImageAttachment[];
  streamingContent: string;
  isStreaming: boolean;
  toolStatus: string | null;
  ragPackStatus: PackStatus | null;
  ragUpdateInfo: PackUpdateInfo | null;
  isCheckingRagUpdate: boolean;
  isInstallingRagUpdate: boolean;
  ragActionMessage: string | null;
  errorBanner: string | null;
  hotkeyConflicts: string[];
  isSettingsOpen: boolean;
  isSnipping: boolean;
  snippingBackdrop: CapturedImage | null;
  ollamaModels: string[];
  isLoadingOllamaModels: boolean;
  secretStatus: Record<ProviderSecretId, boolean>;
  activeModelSupportsVision: boolean;
  availableProviders: LlmProvider[];
  initialized: boolean;

  initialize: () => Promise<void>;
  createNewConversation: () => Promise<void>;
  selectConversation: (id: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  toggleWindowMode: () => Promise<void>;
  hideToTray: () => Promise<void>;
  attachScreenshot: (img: ImageAttachment) => void;
  removePendingAttachment: (index: number) => void;
  captureFullScreen: () => Promise<void>;
  captureRegion: (rect: CaptureRect) => Promise<void>;
  sendMessage: (text: string) => Promise<void>;
  cancelStream: () => void;
  updateSettings: (next: Partial<AppSettings>) => Promise<void>;
  toggleRag: () => Promise<void>;
  toggleWebSearch: () => Promise<void>;
  refreshRagPackStatus: () => Promise<void>;
  checkRagUpdate: () => Promise<void>;
  installRagUpdate: () => Promise<void>;
  updateHotkeys: (toggleHotkey: string, screenshotHotkey: string) => Promise<void>;
  saveApiKey: (secretId: ProviderSecretId, value: string) => Promise<void>;
  deleteApiKey: (secretId: ProviderSecretId) => Promise<void>;
  refreshOllamaModels: () => Promise<void>;
  setWindowModeFromEvent: (mode: WindowMode) => void;
  setHotkeyConflicts: (conflicts: string[]) => void;
  dismissHotkeyConflicts: () => void;
  dismissError: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  openSnipping: () => Promise<void>;
  handleScreenshotHotkey: () => Promise<void>;
  closeSnipping: () => void;
}

export type AppStore = UseBoundStore<StoreApi<AppState>>;

export function createAppStore(deps: AppDependencies): AppStore {
  let activeAbortController: AbortController | null = null;
  let pendingSettingsWrite: Promise<void> = Promise.resolve();
  const availableProviders = deps.providers.list();

  return create<AppState>()((set, get) => {
    const abortActiveStream = () => {
      activeAbortController?.abort();
      activeAbortController = null;
      set({ isStreaming: false, streamingContent: '', toolStatus: null });
    };

    const runWithHiddenWindow = async <T>(action: () => Promise<T>): Promise<T> => {
      let hidWindow = false;
      try {
        await deps.window.hideToTray();
        hidWindow = true;
        return await action();
      } finally {
        if (hidWindow) {
          try {
            await deps.window.showMainWindow();
          } catch (err) {
            set({ errorBanner: formatErrorMessage(err) });
          }
        }
      }
    };

    const openSnippingWithFreshBackdrop = async () => {
      let backdrop: CapturedImage | null = null;
      try {
        // Hide overlay before capturing so it never appears inside the backdrop.
        await deps.window.hideToTray();
        backdrop = await deps.capture.capturePrimaryScreen();
      } catch {
        backdrop = null;
      }

      set({ isSnipping: true, snippingBackdrop: backdrop });
      try {
        await deps.window.showMainWindow();
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    };

    return {
    settings: INITIAL_SETTINGS,
    conversations: [],
    activeConversationId: null,
    messages: [],
    pendingAttachments: [],
    streamingContent: '',
    isStreaming: false,
    toolStatus: null,
    ragPackStatus: null,
    ragUpdateInfo: null,
    isCheckingRagUpdate: false,
    isInstallingRagUpdate: false,
    ragActionMessage: null,
    errorBanner: null,
    hotkeyConflicts: [],
    isSettingsOpen: false,
    isSnipping: false,
    snippingBackdrop: null,
    ollamaModels: [],
    isLoadingOllamaModels: false,
    secretStatus: createEmptySecretStatus(),
    activeModelSupportsVision: computeSupportsVision(
      deps.providers,
      INITIAL_SETTINGS.activeProvider,
      INITIAL_SETTINGS.activeModel,
    ),
    availableProviders,
    initialized: false,

    async initialize() {
      try {
        const [rawSettings, conversations, hotkeyReport, secretEntries, ragPackStatus] =
          await Promise.all([
            deps.storage.getSettings(),
            deps.storage.listConversations(),
            deps.window.getHotkeyReport(),
            Promise.all(
              ALL_SECRET_IDS.map(async (id) => [id, await deps.secrets.hasApiKey(id)] as const),
            ),
            deps.rag ? deps.rag.getPackStatus().catch(() => null) : Promise.resolve(null),
          ]);

        const settings = sanitizeSettings(rawSettings);
        const secretStatus = createEmptySecretStatus();
        for (const [id, present] of secretEntries) {
          secretStatus[id] = present;
        }

        const activeConversationId = conversations[0]?.id ?? null;
        const messages = activeConversationId
          ? await deps.storage.getMessages(activeConversationId)
          : [];

        set({
          settings,
          conversations,
          activeConversationId,
          messages,
          hotkeyConflicts: hotkeyReport.conflicts,
          secretStatus,
          ragPackStatus,
          activeModelSupportsVision: computeSupportsVision(
            deps.providers,
            settings.activeProvider,
            settings.activeModel,
          ),
          errorBanner: null,
          initialized: true,
        });
      } catch (err) {
        set({
          errorBanner: formatErrorMessage(err),
          initialized: true,
        });
      }
    },

    async createNewConversation() {
      abortActiveStream();
      const title =
        get().settings.conversationLanguage === 'en' ? 'New chat' : 'Nova conversa';
      try {
        const created = await deps.storage.createConversation(title);
        set((state) => ({
          conversations: [created, ...state.conversations],
          activeConversationId: created.id,
          messages: [],
          pendingAttachments: [],
          streamingContent: '',
          errorBanner: null,
        }));
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async selectConversation(id) {
      abortActiveStream();
      try {
        const messages = await deps.storage.getMessages(id);
        set({
          activeConversationId: id,
          messages,
          streamingContent: '',
          errorBanner: null,
        });
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async deleteConversation(id) {
      if (get().activeConversationId === id) {
        abortActiveStream();
      }
      try {
        await deps.storage.deleteConversation(id);
        const remaining = get().conversations.filter((conv) => conv.id !== id);
        const wasActive = get().activeConversationId === id;
        const nextActiveId = wasActive ? (remaining[0]?.id ?? null) : get().activeConversationId;
        const nextMessages =
          wasActive && nextActiveId
            ? await deps.storage.getMessages(nextActiveId)
            : wasActive
              ? []
              : get().messages;

        set({
          conversations: remaining,
          activeConversationId: nextActiveId,
          messages: nextMessages,
          ...(wasActive ? { pendingAttachments: [] } : {}),
          errorBanner: null,
        });
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async toggleWindowMode() {
      const currentMode = get().settings.windowMode;
      const targetMode: WindowMode = currentMode === 'overlayDrawer' ? 'detached' : 'overlayDrawer';
      try {
        const appliedMode = await deps.window.setWindowMode(targetMode);
        set((state) => ({
          settings: { ...state.settings, windowMode: appliedMode },
          errorBanner: null,
        }));
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async hideToTray() {
      try {
        await deps.window.hideToTray();
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    attachScreenshot(img) {
      set((state) => ({
        pendingAttachments: [...state.pendingAttachments, img],
      }));
    },

    removePendingAttachment(index) {
      set((state) => ({
        pendingAttachments: state.pendingAttachments.filter((_, i) => i !== index),
      }));
    },

    async captureFullScreen() {
      const backdrop = get().snippingBackdrop;
      if (backdrop) {
        get().attachScreenshot({
          mimeType: backdrop.mimeType,
          dataBase64: backdrop.dataBase64,
          width: backdrop.width,
          height: backdrop.height,
        });
        set({ isSnipping: false, snippingBackdrop: null, errorBanner: null });
        return;
      }

      try {
        const captured = await runWithHiddenWindow(() => deps.capture.capturePrimaryScreen());
        get().attachScreenshot({
          mimeType: captured.mimeType,
          dataBase64: captured.dataBase64,
          width: captured.width,
          height: captured.height,
        });
        set({ isSnipping: false, snippingBackdrop: null, errorBanner: null });
      } catch (err) {
        set({
          isSnipping: false,
          snippingBackdrop: null,
          errorBanner: formatErrorMessage(err),
        });
      }
    },

    async captureRegion(rect) {
      try {
        const captured = await runWithHiddenWindow(() => deps.capture.captureRegion(rect));
        get().attachScreenshot({
          mimeType: captured.mimeType,
          dataBase64: captured.dataBase64,
          width: captured.width,
          height: captured.height,
        });
        set({ isSnipping: false, snippingBackdrop: null, errorBanner: null });
      } catch (err) {
        set({
          isSnipping: false,
          snippingBackdrop: null,
          errorBanner: formatErrorMessage(err),
        });
      }
    },

    async sendMessage(text) {
      const trimmed = text.trim();
      const attachments = get().pendingAttachments;

      if ((!trimmed && attachments.length === 0) || get().isStreaming) {
        return;
      }

      if (attachments.length > 0 && !get().activeModelSupportsVision) {
        const { activeModel } = get().settings;
        set({
          errorBanner: `O modelo "${activeModel}" não suporta visão/imagens. Troque para um modelo com suporte a visão (ex.: qwen2.5vl:7b, Gemini, OpenAI ou Claude) nas Configurações.`,
        });
        return;
      }

      let conversationId = get().activeConversationId;
      if (!conversationId) {
        const fallbackTitle =
          get().settings.conversationLanguage === 'en' ? 'New chat' : 'Nova conversa';
        try {
          const created = await deps.storage.createConversation(
            toConversationTitle(trimmed, fallbackTitle),
          );
          conversationId = created.id;
          set((state) => ({
            conversations: [created, ...state.conversations],
            activeConversationId: created.id,
          }));
        } catch (err) {
          set({ errorBanner: formatErrorMessage(err) });
          return;
        }
      }

      const controller = new AbortController();
      activeAbortController = controller;
      const isCurrentStream = () =>
        activeAbortController === controller &&
        get().activeConversationId === conversationId &&
        !controller.signal.aborted;
      const canRefreshAbortedStream = () =>
        activeAbortController === controller && get().activeConversationId === conversationId;

      set({
        isStreaming: true,
        streamingContent: '',
        toolStatus: null,
        errorBanner: null,
        pendingAttachments: [],
      });

      let userMessageSaved = false;

      try {
        const result = await deps.orchestrator.sendMessage({
          conversationId,
          text: trimmed,
          attachments,
          onUserMessageSaved: (userMessage) => {
            userMessageSaved = true;
            if (!isCurrentStream()) {
              return;
            }
            set((state) => ({
              messages: state.messages.some((m) => m.id === userMessage.id)
                ? state.messages
                : [...state.messages, userMessage],
            }));
          },
          onDelta: (accumulatedText) => {
            if (!isCurrentStream()) {
              return;
            }
            set({ streamingContent: accumulatedText });
          },
          onToolStatus: (status) => {
            if (!isCurrentStream()) {
              return;
            }
            set({ toolStatus: status });
          },
          signal: controller.signal,
        });

        if (!isCurrentStream()) {
          return;
        }
        set((state) => {
          const hasUserMessage = state.messages.some((m) => m.id === result.userMessage.id);
          return {
            messages: hasUserMessage
              ? [...state.messages, result.assistantMessage]
              : [...state.messages, result.userMessage, result.assistantMessage],
            isStreaming: false,
            streamingContent: '',
            toolStatus: null,
          };
        });
      } catch (err) {
        if (err instanceof LlmError && err.code === 'ABORTED') {
          if (!canRefreshAbortedStream()) {
            return;
          }
          try {
            const refreshed = await deps.storage.getMessages(conversationId);
            if (!canRefreshAbortedStream()) {
              return;
            }
            set({
              messages: refreshed,
              isStreaming: false,
              streamingContent: '',
              toolStatus: null,
            });
          } catch {
            if (!canRefreshAbortedStream()) {
              return;
            }
            set({ isStreaming: false, streamingContent: '', toolStatus: null });
          }
          return;
        }

        if (!isCurrentStream()) {
          return;
        }
        set({
          isStreaming: false,
          streamingContent: '',
          toolStatus: null,
          ...(userMessageSaved ? {} : { pendingAttachments: attachments }),
          errorBanner: formatErrorMessage(err),
        });
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
      }
    },

    cancelStream() {
      // Keep activeAbortController pointing to this request until it settles so an ABORTED
      // catch can still refresh the saved user message unless superseded by a new stream or switch.
      activeAbortController?.abort();
      set({ isStreaming: false, streamingContent: '', toolStatus: null });
    },

    async updateSettings(next) {
      const previous = get().settings;
      const previousSupportsVision = get().activeModelSupportsVision;
      const optimistic = sanitizeSettings({ ...previous, ...next });

      set({
        settings: optimistic,
        activeModelSupportsVision: computeSupportsVision(
          deps.providers,
          optimistic.activeProvider,
          optimistic.activeModel,
        ),
      });

      const run = async () => {
        try {
          if (next.dockSide !== undefined && next.dockSide !== previous.dockSide) {
            await deps.window.setDockSide(next.dockSide);
          }
          const latest = sanitizeSettings(await deps.storage.getSettings());
          const merged = sanitizeSettings({
            ...latest,
            ...next,
            detachedBounds:
              next.detachedBounds !== undefined ? next.detachedBounds : latest.detachedBounds,
            windowMode: next.windowMode !== undefined ? next.windowMode : latest.windowMode,
          });
          await deps.storage.updateSettings(merged);
          set({
            settings: merged,
            activeModelSupportsVision: computeSupportsVision(
              deps.providers,
              merged.activeProvider,
              merged.activeModel,
            ),
          });
        } catch (err) {
          set({
            settings: previous,
            activeModelSupportsVision: previousSupportsVision,
            errorBanner: formatErrorMessage(err),
          });
        }
      };

      const currentWrite = pendingSettingsWrite.then(run, run);
      pendingSettingsWrite = currentWrite.catch(() => {});
      return currentWrite;
    },

    async toggleRag() {
      await get().updateSettings({ ragEnabled: !get().settings.ragEnabled });
    },

    async toggleWebSearch() {
      await get().updateSettings({ webSearchEnabled: !get().settings.webSearchEnabled });
    },

    async refreshRagPackStatus() {
      if (!deps.rag) {
        return;
      }
      try {
        const status = await deps.rag.getPackStatus();
        set({ ragPackStatus: status });
      } catch (err) {
        set({ ragActionMessage: formatErrorMessage(err) });
      }
    },

    async checkRagUpdate() {
      if (!deps.rag) {
        set({ ragActionMessage: 'Base de conhecimento RAG indisponível.' });
        return;
      }
      set({ isCheckingRagUpdate: true, ragActionMessage: null });
      try {
        await pendingSettingsWrite;
        const info = await deps.rag.checkUpdate();
        set({
          ragUpdateInfo: info,
          isCheckingRagUpdate: false,
          ragActionMessage: info.updateAvailable
            ? 'Nova atualização pronta para instalação.'
            : 'Sua base de conhecimento PoE 2 já está atualizada.',
        });
      } catch (err) {
        set({
          isCheckingRagUpdate: false,
          ragActionMessage: `Falha ao verificar atualizações: ${formatErrorMessage(err)}`,
        });
      }
    },

    async installRagUpdate() {
      if (!deps.rag) {
        set({ ragActionMessage: 'Base de conhecimento RAG indisponível.' });
        return;
      }
      set({ isInstallingRagUpdate: true, ragActionMessage: null });
      try {
        await pendingSettingsWrite;
        const status = await deps.rag.installUpdate();
        set((state) => ({
          ragPackStatus: status,
          ragUpdateInfo: state.ragUpdateInfo
            ? {
                ...state.ragUpdateInfo,
                updateAvailable: false,
                currentVersion: status.packVersion,
              }
            : null,
          isInstallingRagUpdate: false,
          ragActionMessage: status.packVersion
            ? `Pacote ${status.packVersion} (patch ${status.patchVersion ?? '—'}) instalado com sucesso.`
            : 'Atualização da base PoE 2 instalada com sucesso.',
        }));
      } catch (err) {
        set({
          isInstallingRagUpdate: false,
          ragActionMessage: `Falha ao instalar atualização: ${formatErrorMessage(err)}`,
        });
      }
    },

    async updateHotkeys(toggleHotkey, screenshotHotkey) {
      try {
        const report = await deps.window.updateHotkeys(toggleHotkey, screenshotHotkey);
        set((state) => ({
          settings: {
            ...state.settings,
            toggleHotkey,
            screenshotHotkey,
          },
          hotkeyConflicts: report.conflicts,
          errorBanner: null,
        }));
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async saveApiKey(secretId, value) {
      const trimmed = value.trim();
      if (!trimmed) {
        set({ errorBanner: 'Informe uma chave de API válida antes de salvar.' });
        return;
      }

      try {
        await deps.secrets.saveApiKey(secretId, trimmed);
        set((state) => ({
          secretStatus: { ...state.secretStatus, [secretId]: true },
          errorBanner: null,
        }));
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async deleteApiKey(secretId) {
      try {
        await deps.secrets.deleteApiKey(secretId);
        set((state) => ({
          secretStatus: { ...state.secretStatus, [secretId]: false },
          errorBanner: null,
        }));
      } catch (err) {
        set({ errorBanner: formatErrorMessage(err) });
      }
    },

    async refreshOllamaModels() {
      const ollama = deps.providers.get('ollama');
      if (!ollama.listModels) {
        return;
      }

      set({ isLoadingOllamaModels: true, errorBanner: null });
      try {
        const models = await ollama.listModels({
          baseUrl: get().settings.ollamaBaseUrl,
        });
        set({ ollamaModels: models, isLoadingOllamaModels: false });
      } catch (err) {
        set({
          isLoadingOllamaModels: false,
          errorBanner: formatErrorMessage(err),
        });
      }
    },

    setWindowModeFromEvent(mode) {
      set((state) => ({
        settings: { ...state.settings, windowMode: mode },
      }));
    },

    setHotkeyConflicts(conflicts) {
      set({ hotkeyConflicts: conflicts });
    },

    dismissHotkeyConflicts() {
      set({ hotkeyConflicts: [] });
    },

    dismissError() {
      set({ errorBanner: null });
    },

    openSettings() {
      set({ isSettingsOpen: true });
    },

    closeSettings() {
      set({ isSettingsOpen: false });
    },

    async openSnipping() {
      await openSnippingWithFreshBackdrop();
    },

    async handleScreenshotHotkey() {
      await openSnippingWithFreshBackdrop();
    },

    closeSnipping() {
      set({ isSnipping: false, snippingBackdrop: null });
    },
  };
  });
}
