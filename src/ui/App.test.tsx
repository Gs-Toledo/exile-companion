import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEventListener } from '../App';
import { ChatOrchestrator } from '../application/chatOrchestrator';
import { SystemPromptComposer } from '../application/systemPromptComposer';
import type { ConversationSummary, StoredMessage } from '../domain/chat';
import { TAURI_EVENTS } from '../domain/constants';
import { LlmError, type ProviderSecretId } from '../domain/llm';
import type { CapturePort, RagPort, SecretsPort, StoragePort, WebSearchPort, WindowPort } from '../domain/ports';
import type { PackStatus, PackUpdateInfo } from '../domain/rag';
import {
  DEFAULT_RAG_MANIFEST_URL,
  type AppSettings,
  type HotkeyRegistrationReport,
  type WindowMode,
} from '../domain/settings';
import { createDefaultProviderRegistry } from '../infrastructure/llm/providerRegistry';
import {
  computeContainedImageBox,
  mapSelectionToSourceRect,
  SnippingOverlay,
} from './components/SnippingOverlay';
import { createAppStore } from './store/useAppStore';

function createDefaultSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    windowMode: 'overlayDrawer',
    dockSide: 'right',
    overlayOpacity: 0.92,
    toggleHotkey: 'Alt+Space',
    screenshotHotkey: 'Alt+S',
    conversationLanguage: 'pt-BR',
    activeProvider: 'ollama',
    activeModel: 'qwen2.5:7b',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    openaiCompatibleBaseUrl: 'http://127.0.0.1:1234/v1',
    ragEnabled: true,
    ragVectorEnabled: false,
    ragManifestUrl: DEFAULT_RAG_MANIFEST_URL,
    webSearchEnabled: false,
    webSearchProvider: 'official-poe2',
    orchestrationMode: 'auto',
    detachedBounds: null,
    ...overrides,
  };
}

interface TestHarnessOptions {
  settings?: Partial<AppSettings>;
  hotkeyReport?: HotkeyRegistrationReport;
  conversations?: ConversationSummary[];
  messages?: StoredMessage[];
  secretPresence?: Partial<Record<ProviderSecretId, boolean>>;
  ragPackStatus?: PackStatus;
  ragUpdateInfo?: PackUpdateInfo;
  ragInstalledStatus?: PackStatus;
}

function createTestHarness(options: TestHarnessOptions = {}) {
  let currentSettings = createDefaultSettings(options.settings);
  let currentMode: WindowMode = currentSettings.windowMode;
  const savedKeys = new Map<ProviderSecretId, string>();
  const conversations: ConversationSummary[] = options.conversations ?? [
    {
      id: 'conv-1',
      title: 'Starter Build',
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
    },
  ];
  const messages: StoredMessage[] = options.messages ?? [];
  const messagesByConversation = new Map<string, StoredMessage[]>();
  const firstConversationId = conversations[0]?.id;
  if (firstConversationId) {
    messagesByConversation.set(firstConversationId, [...messages]);
  }
  const hotkeyReport: HotkeyRegistrationReport = options.hotkeyReport ?? {
    toggleRegistered: true,
    screenshotRegistered: true,
    conflicts: [],
  };

  const storage: StoragePort = {
    getSettings: vi.fn(async () => ({ ...currentSettings })),
    updateSettings: vi.fn(async (next: AppSettings) => {
      currentSettings = { ...next };
    }),
    listConversations: vi.fn(async () => [...conversations]),
    createConversation: vi.fn(async (title: string) => {
      const created: ConversationSummary = {
        id: `conv-${conversations.length + 1}`,
        title,
        createdAt: '2026-12-22T00:01:00.000Z',
        updatedAt: '2026-12-22T00:01:00.000Z',
      };
      conversations.unshift(created);
      messagesByConversation.set(created.id, []);
      return created;
    }),
    getMessages: vi.fn(async (conversationId: string) => [
      ...(messagesByConversation.get(conversationId) ?? []),
    ]),
    saveMessage: vi.fn(async (msg) => {
      const list = messagesByConversation.get(msg.conversationId) ?? [];
      const stored: StoredMessage = {
        id: `msg-${list.length + 1}`,
        ...msg,
        citations: msg.citations ?? [],
        createdAt: '2026-12-22T00:02:00.000Z',
      };
      list.push(stored);
      messagesByConversation.set(msg.conversationId, list);
      return stored;
    }),
    deleteConversation: vi.fn(async () => {}),
  };

  const secrets: SecretsPort = {
    saveApiKey: vi.fn(async (provider: ProviderSecretId, value: string) => {
      savedKeys.set(provider, value);
    }),
    hasApiKey: vi.fn(async (provider: ProviderSecretId) => {
      return savedKeys.has(provider) || Boolean(options.secretPresence?.[provider]);
    }),
    deleteApiKey: vi.fn(async (provider: ProviderSecretId) => {
      savedKeys.delete(provider);
    }),
    getApiKey: vi.fn(async (provider: ProviderSecretId) => savedKeys.get(provider) ?? null),
  };

  const capture: CapturePort = {
    listMonitors: vi.fn(async () => []),
    capturePrimaryScreen: vi.fn(async () => ({
      mimeType: 'image/png',
      dataBase64: 'iVBORw0KGgo=',
      width: 1600,
      height: 900,
      sourceRect: { x: 0, y: 0, width: 1920, height: 1080 },
    })),
    captureRegion: vi.fn(async () => ({
      mimeType: 'image/png',
      dataBase64: 'iVBORw0KGgo=',
      width: 320,
      height: 240,
      sourceRect: { x: 100, y: 100, width: 320, height: 240 },
    })),
    readClipboardText: vi.fn(async () => null),
  };

  const windowPort: WindowPort = {
    setWindowMode: vi.fn(async (mode: WindowMode) => {
      currentMode = mode;
      currentSettings = { ...currentSettings, windowMode: mode };
      return currentMode;
    }),
    getWindowMode: vi.fn(async () => currentMode),
    hideToTray: vi.fn(async () => {}),
    showMainWindow: vi.fn(async () => {}),
    toggleMainWindow: vi.fn(async () => {}),
    setDockSide: vi.fn(async () => {}),
    updateHotkeys: vi.fn(async () => hotkeyReport),
    getHotkeyReport: vi.fn(async () => hotkeyReport),
  };

  const defaultPackStatus: PackStatus = options.ragPackStatus ?? {
    installed: false,
    packVersion: null,
    patchVersion: null,
    chunkCount: 0,
    embeddingModel: null,
    embeddingDim: null,
    dbPath: 'C:\\data\\knowledge.db',
  };
  let currentPackStatus: PackStatus = { ...defaultPackStatus };
  const defaultUpdateInfo: PackUpdateInfo = options.ragUpdateInfo ?? {
    updateAvailable: false,
    currentVersion: currentPackStatus.packVersion,
    latest: {
      packVersion: '2026.02.0',
      patchVersion: '0.2.1',
      downloadUrl: 'https://example.com/pack.zip',
      sha256: 'abc123',
      sizeBytes: 1024,
      embeddingModel: null,
      embeddingDim: null,
    },
  };
  const installedPackStatus: PackStatus = options.ragInstalledStatus ?? {
    installed: true,
    packVersion: defaultUpdateInfo.latest.packVersion,
    patchVersion: defaultUpdateInfo.latest.patchVersion,
    chunkCount: 1450,
    embeddingModel: null,
    embeddingDim: null,
    dbPath: 'C:\\data\\knowledge.db',
  };

  const rag: RagPort = {
    search: vi.fn(async () => ({
      chunks: [],
      mode: 'ftsOnly' as const,
      packPatch: currentPackStatus.patchVersion,
      fallbackReason: null,
    })),
    lookupEntity: vi.fn(async () => ({
      passiveNodes: [],
      itemBases: [],
      modPools: [],
      skillGems: [],
    })),
    getPackStatus: vi.fn(async () => ({ ...currentPackStatus })),
    checkUpdate: vi.fn(async () => defaultUpdateInfo),
    installUpdate: vi.fn(async () => {
      currentPackStatus = { ...installedPackStatus };
      return { ...currentPackStatus };
    }),
  };

  const webSearch: WebSearchPort = {
    search: vi.fn(async () => ({
      provider: currentSettings.webSearchProvider,
      results: [],
    })),
  };

  const providers = createDefaultProviderRegistry();
  const orchestrator = new ChatOrchestrator({
    providers,
    storage,
    secrets,
    promptComposer: new SystemPromptComposer(),
    rag,
    webSearch,
  });

  const store = createAppStore({
    storage,
    secrets,
    capture,
    window: windowPort,
    orchestrator,
    providers,
    rag,
    webSearch,
  });

  return {
    store,
    storage,
    secrets,
    capture,
    windowPort,
    providers,
    orchestrator,
    rag,
    webSearch,
    setBackendSettings: (patch: Partial<AppSettings>) => {
      currentSettings = { ...currentSettings, ...patch };
    },
    seedMessages: (conversationId: string, seeded: StoredMessage[]) => {
      messagesByConversation.set(conversationId, [...seeded]);
    },
  };
}

afterEach(() => {
  cleanup();
});

describe('Exile Companion UI', () => {
  it('toggles between overlay drawer and detached window mode from HeaderBar', async () => {
    const user = userEvent.setup();
    const { store, windowPort } = createTestHarness({
      settings: { windowMode: 'overlayDrawer' },
    });
    await store.getState().initialize();

    render(<App store={store} />);

    const popOutButton = screen.getByRole('button', { name: /soltar janela/i });
    await user.click(popOutButton);

    await waitFor(() => {
      expect(windowPort.setWindowMode).toHaveBeenCalledWith('detached');
    });
    expect(screen.getByRole('button', { name: /voltar ao overlay/i })).toBeInTheDocument();
  });

  it('pressing Escape in overlay drawer mode calls hideToTray, but does not hide in detached mode', async () => {
    const user = userEvent.setup();
    const overlayHarness = createTestHarness({
      settings: { windowMode: 'overlayDrawer' },
    });
    await overlayHarness.store.getState().initialize();

    const { unmount } = render(<App store={overlayHarness.store} />);
    await user.keyboard('{Escape}');
    expect(overlayHarness.windowPort.hideToTray).toHaveBeenCalledTimes(1);
    unmount();

    const detachedHarness = createTestHarness({
      settings: { windowMode: 'detached' },
    });
    await detachedHarness.store.getState().initialize();

    render(<App store={detachedHarness.store} />);
    await user.keyboard('{Escape}');
    expect(detachedHarness.windowPort.hideToTray).not.toHaveBeenCalled();
  });

  it('saving API key in SettingsModal calls secretsPort.saveApiKey and never includes key in storagePort.updateSettings', async () => {
    const user = userEvent.setup();
    const secretValue = 'sk-super-secret-poe2-key';
    const { store, secrets, storage } = createTestHarness({
      settings: { activeProvider: 'openai', activeModel: 'gpt-4o-mini' },
    });
    await store.getState().initialize();

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    const keyInput = screen.getByLabelText(/chave de api/i);
    await user.type(keyInput, secretValue);
    await user.click(screen.getByRole('button', { name: /salvar chave/i }));

    await waitFor(() => {
      expect(secrets.saveApiKey).toHaveBeenCalledWith('openai', secretValue);
    });
    expect(keyInput).toHaveValue('');
    expect(screen.getByText(/salva no windows credential manager/i)).toBeInTheDocument();

    // Trigger a settings persistence too and assert secret never appears in any call.
    await user.selectOptions(screen.getByLabelText(/idioma da conversa/i), 'en');
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalled();
    });

    for (const [persistedSettings] of vi.mocked(storage.updateSettings).mock.calls) {
      const serialized = JSON.stringify(persistedSettings);
      expect(serialized).not.toContain(secretValue);
      expect(persistedSettings).not.toHaveProperty('apiKey');
    }
  });

  it('selecting Ollama in SettingsModal displays friendly GPU/VRAM notice alongside PoE 2', async () => {
    const user = userEvent.setup();
    const { store } = createTestHarness({
      settings: { activeProvider: 'gemini', activeModel: 'gemini-2.5-flash' },
    });
    await store.getState().initialize();

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    expect(screen.queryByTestId('gpu-vram-notice')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/provedor de ia/i), 'ollama');
    const notice = await screen.findByTestId('gpu-vram-notice');
    expect(notice).toHaveTextContent(/gpu/i);
    expect(notice).toHaveTextContent(/vram/i);
    expect(notice).toHaveTextContent(/path of exile 2/i);
  });

  it('attaching a screenshot with a non-vision model shows actionable warning banner in ChatPanel', async () => {
    const { store } = createTestHarness({
      settings: { activeProvider: 'ollama', activeModel: 'qwen2.5:7b' },
    });
    await store.getState().initialize();

    render(<App store={store} />);

    act(() => {
      store.getState().attachScreenshot({
        mimeType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        width: 400,
        height: 300,
      });
    });

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(/qwen2\.5:7b/i);
    expect(warning).toHaveTextContent(/visão|vision|imagem|screenshot/i);
    expect(warning).toHaveTextContent(/qwen2\.5vl/i);
    expect(screen.getByRole('button', { name: /enviar/i })).toBeDisabled();
  });

  it('displays hotkey conflict banner when hotkey conflicts are present', async () => {
    const { store } = createTestHarness({
      hotkeyReport: {
        toggleRegistered: false,
        screenshotRegistered: true,
        conflicts: ['Alt+Space'],
      },
    });
    await store.getState().initialize();

    render(<App store={store} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Alt+Space');
    expect(screen.getByRole('button', { name: /abrir configurações/i })).toBeInTheDocument();
  });

  it('renders hotkey conflict banner from a HOTKEY_CONFLICT HotkeyRegistrationReport event payload', async () => {
    const { store } = createTestHarness();
    await store.getState().initialize();

    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const eventListener: AppEventListener = async (event, handler) => {
      handlers.set(event, handler as (event: { payload: unknown }) => void);
      return () => {
        handlers.delete(event);
      };
    };

    render(<App store={store} eventListener={eventListener} />);

    await waitFor(() => {
      expect(handlers.has(TAURI_EVENTS.HOTKEY_CONFLICT)).toBe(true);
    });

    const report: HotkeyRegistrationReport = {
      toggleRegistered: false,
      screenshotRegistered: true,
      conflicts: ['Alt+Space'],
    };
    act(() => {
      handlers.get(TAURI_EVENTS.HOTKEY_CONFLICT)?.({ payload: report });
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Alt+Space');
    expect(store.getState().hotkeyConflicts).toEqual(['Alt+Space']);
  });

  it('updateSettings preserves backend-updated detachedBounds and windowMode', async () => {
    const { store, storage, setBackendSettings } = createTestHarness({
      settings: { windowMode: 'overlayDrawer', detachedBounds: null, overlayOpacity: 0.9 },
    });
    await store.getState().initialize();

    const updatedBounds = { x: 1920, y: 40, width: 960, height: 720 };
    setBackendSettings({ detachedBounds: updatedBounds, windowMode: 'detached' });

    await store.getState().updateSettings({ overlayOpacity: 0.7 });

    expect(storage.getSettings).toHaveBeenCalledTimes(2);
    expect(storage.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        overlayOpacity: 0.7,
        detachedBounds: updatedBounds,
        windowMode: 'detached',
      }),
    );
    expect(store.getState().settings.detachedBounds).toEqual(updatedBounds);
    expect(store.getState().settings.windowMode).toBe('detached');
  });

  it('updateHotkeys updates local state without redundantly writing settings to storage', async () => {
    const { store, storage, windowPort } = createTestHarness();
    await store.getState().initialize();
    vi.mocked(storage.updateSettings).mockClear();

    const report: HotkeyRegistrationReport = {
      toggleRegistered: false,
      screenshotRegistered: true,
      conflicts: ['Ctrl+Shift+Space'],
    };
    vi.mocked(windowPort.updateHotkeys).mockResolvedValueOnce(report);

    await store.getState().updateHotkeys('Ctrl+Shift+Space', 'Alt+Shift+S');

    expect(windowPort.updateHotkeys).toHaveBeenCalledWith('Ctrl+Shift+Space', 'Alt+Shift+S');
    expect(storage.updateSettings).not.toHaveBeenCalled();
    expect(store.getState().settings.toggleHotkey).toBe('Ctrl+Shift+Space');
    expect(store.getState().settings.screenshotHotkey).toBe('Alt+Shift+S');
    expect(store.getState().hotkeyConflicts).toEqual(['Ctrl+Shift+Space']);
  });

  it('canceling and immediately resending prevents the stale stream from clobbering the new stream', async () => {
    const { store, orchestrator } = createTestHarness();
    await store.getState().initialize();

    interface DeferredCall {
      onDelta: (text: string) => void;
      resolve: (value: { userMessage: StoredMessage; assistantMessage: StoredMessage }) => void;
      reject: (err: unknown) => void;
      signal?: AbortSignal;
    }
    const calls: DeferredCall[] = [];
    vi.spyOn(orchestrator, 'sendMessage').mockImplementation((params) => {
      return new Promise((resolve, reject) => {
        calls.push({
          onDelta: params.onDelta,
          resolve,
          reject,
          signal: params.signal,
        });
      });
    });

    const firstPromise = store.getState().sendMessage('First');
    calls[0].onDelta('Old partial');
    expect(store.getState().streamingContent).toBe('Old partial');

    store.getState().cancelStream();
    expect(calls[0].signal?.aborted).toBe(true);

    const secondPromise = store.getState().sendMessage('Second');
    calls[1].onDelta('New partial');
    expect(store.getState().isStreaming).toBe(true);
    expect(store.getState().streamingContent).toBe('New partial');

    // Late delta and abort rejection from the first stream must be ignored.
    calls[0].onDelta('Stale overwrite');
    calls[0].reject(new LlmError('ABORTED', 'ollama', 'aborted'));
    await firstPromise;

    expect(store.getState().isStreaming).toBe(true);
    expect(store.getState().streamingContent).toBe('New partial');
    expect(store.getState().messages).toEqual([]);

    const user2: StoredMessage = {
      id: 'u2',
      conversationId: 'conv-1',
      role: 'user',
      content: 'Second',
      attachments: [],
      citations: [],
      createdAt: '2026-12-22T00:03:00.000Z',
    };
    const assistant2: StoredMessage = {
      id: 'a2',
      conversationId: 'conv-1',
      role: 'assistant',
      content: 'New final',
      attachments: [],
      citations: [],
      createdAt: '2026-12-22T00:03:01.000Z',
    };
    calls[1].resolve({ userMessage: user2, assistantMessage: assistant2 });
    await secondPromise;

    expect(store.getState().isStreaming).toBe(false);
    expect(store.getState().streamingContent).toBe('');
    expect(store.getState().messages).toEqual([user2, assistant2]);
  });

  it('switching, creating, or deleting the active conversation mid-stream aborts and isolates messages', async () => {
    const conv2Message: StoredMessage = {
      id: 'c2-m1',
      conversationId: 'conv-2',
      role: 'assistant',
      content: 'Existing conv-2 message',
      attachments: [],
      citations: [],
      createdAt: '2026-12-22T00:00:30.000Z',
    };
    const { store, orchestrator, seedMessages } = createTestHarness({
      conversations: [
        {
          id: 'conv-1',
          title: 'Conv 1',
          createdAt: '2026-12-22T00:00:00.000Z',
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
        {
          id: 'conv-2',
          title: 'Conv 2',
          createdAt: '2026-12-22T00:00:00.000Z',
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
      ],
    });
    seedMessages('conv-2', [conv2Message]);
    await store.getState().initialize();

    const calls: Array<{
      onDelta: (text: string) => void;
      resolve: (value: { userMessage: StoredMessage; assistantMessage: StoredMessage }) => void;
      signal?: AbortSignal;
    }> = [];
    vi.spyOn(orchestrator, 'sendMessage').mockImplementation((params) => {
      return new Promise((resolve) => {
        calls.push({ onDelta: params.onDelta, resolve, signal: params.signal });
      });
    });

    // Switch conversation mid-stream
    const switchStream = store.getState().sendMessage('Message in conv-1');
    await store.getState().selectConversation('conv-2');
    expect(calls[0].signal?.aborted).toBe(true);
    expect(store.getState().activeConversationId).toBe('conv-2');
    expect(store.getState().isStreaming).toBe(false);

    calls[0].onDelta('Leak from conv-1');
    calls[0].resolve({
      userMessage: { ...conv2Message, id: 'c1-u1', conversationId: 'conv-1', role: 'user' },
      assistantMessage: { ...conv2Message, id: 'c1-a1', conversationId: 'conv-1' },
    });
    await switchStream;

    expect(store.getState().messages).toEqual([conv2Message]);
    expect(store.getState().streamingContent).toBe('');

    // Create new conversation mid-stream
    const createStream = store.getState().sendMessage('Message in conv-2');
    await store.getState().createNewConversation();
    expect(calls[1].signal?.aborted).toBe(true);
    expect(store.getState().isStreaming).toBe(false);
    const createdConvId = store.getState().activeConversationId;
    calls[1].resolve({
      userMessage: { ...conv2Message, id: 'c2-u2', conversationId: 'conv-2', role: 'user' },
      assistantMessage: { ...conv2Message, id: 'c2-a2', conversationId: 'conv-2' },
    });
    await createStream;
    expect(store.getState().messages).toEqual([]);

    // Delete active conversation mid-stream
    const deleteStream = store.getState().sendMessage('Message in created conv');
    await store.getState().deleteConversation(createdConvId!);
    expect(calls[2].signal?.aborted).toBe(true);
    expect(store.getState().isStreaming).toBe(false);
    calls[2].resolve({
      userMessage: { ...conv2Message, id: 'c3-u1', conversationId: createdConvId!, role: 'user' },
      assistantMessage: { ...conv2Message, id: 'c3-a1', conversationId: createdConvId! },
    });
    await deleteStream;
    expect(store.getState().activeConversationId).toBe('conv-1');
    expect(store.getState().messages).toEqual([]);
  });

  it('applies translucent backgroundColor only to the drawer shell so SettingsModal and SnippingOverlay stay crisp and un-dimmed', async () => {
    const { store } = createTestHarness({
      settings: { windowMode: 'overlayDrawer', overlayOpacity: 0.4 },
    });
    await store.getState().initialize();

    await act(async () => {
      store.getState().openSettings();
      await store.getState().openSnipping();
    });

    const { unmount } = render(<App store={store} />);

    const shell = screen.getByTestId('overlay-shell');
    const settingsDialog = screen.getByRole('dialog', { name: /configurações/i });
    const snippingDialog = screen.getByRole('dialog', { name: /captura de tela/i });

    expect(shell).toHaveStyle({ backgroundColor: 'rgba(14, 15, 18, 0.4)' });
    expect(shell).not.toHaveStyle({ opacity: '0.4' });
    expect(shell).not.toContainElement(settingsDialog);
    expect(shell).not.toContainElement(snippingDialog);
    unmount();

    const detached = createTestHarness({
      settings: { windowMode: 'detached', overlayOpacity: 0.4 },
    });
    await detached.store.getState().initialize();
    render(<App store={detached.store} />);
    expect(screen.getByTestId('overlay-shell')).toHaveStyle({ backgroundColor: '#0e0f12' });
  });

  it('openSnipping hides overlay before capturing backdrop and re-shows after', async () => {
    const order: string[] = [];
    const { store, windowPort, capture } = createTestHarness();
    vi.mocked(windowPort.hideToTray).mockImplementation(async () => {
      order.push('hide');
    });
    vi.mocked(capture.capturePrimaryScreen).mockImplementation(async () => {
      order.push('capture');
      return {
        mimeType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        width: 1600,
        height: 900,
        sourceRect: { x: 0, y: 0, width: 3840, height: 2160 },
      };
    });
    vi.mocked(windowPort.showMainWindow).mockImplementation(async () => {
      order.push('show');
    });

    await store.getState().initialize();
    await store.getState().openSnipping();

    expect(order).toEqual(['hide', 'capture', 'show']);
    expect(store.getState().isSnipping).toBe(true);
    expect(store.getState().snippingBackdrop?.sourceRect).toEqual({
      x: 0,
      y: 0,
      width: 3840,
      height: 2160,
    });
  });

  it('maps dragged selections on a 1600x900 preview of a 4K monitor to exact physical CaptureRect coordinates', () => {
    const renderedBox = computeContainedImageBox(800, 600, 1600, 900);
    expect(renderedBox).toEqual({ left: 0, top: 75, width: 800, height: 450 });

    const mapped = mapSelectionToSourceRect(
      { left: 200, top: 187.5, width: 400, height: 225 },
      renderedBox,
      { x: 0, y: 0, width: 3840, height: 2160 },
    );
    expect(mapped).toEqual({ x: 960, y: 540, width: 1920, height: 1080 });

    const onCaptureRegion = vi.fn();
    render(
      <SnippingOverlay
        backdrop={{
          mimeType: 'image/png',
          dataBase64: 'iVBORw0KGgo=',
          width: 1600,
          height: 900,
          sourceRect: { x: 0, y: 0, width: 3840, height: 2160 },
        }}
        onCaptureFullScreen={vi.fn()}
        onCaptureRegion={onCaptureRegion}
        onClose={vi.fn()}
      />,
    );

    const previewImg = screen.getByAltText(/prévia da tela capturada/i);
    expect(previewImg).toHaveClass('object-contain');
    const surface = previewImg.parentElement!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });

    fireEvent.mouseDown(surface, { clientX: 200, clientY: 187.5, button: 0 });
    fireEvent.mouseMove(window, { clientX: 600, clientY: 412.5 });
    fireEvent.mouseUp(window);

    expect(onCaptureRegion).toHaveBeenCalledWith({ x: 960, y: 540, width: 1920, height: 1080 });
  });

  it('keeps persisted user message visible without duplicating attachments on post-save provider error', async () => {
    const { store, providers } = createTestHarness({
      settings: { activeProvider: 'ollama', activeModel: 'qwen2.5vl:7b' },
    });
    vi.spyOn(providers.get('ollama'), 'streamChat').mockRejectedValueOnce(
      new LlmError('PROVIDER_UNREACHABLE', 'ollama', 'Ollama offline'),
    );
    await store.getState().initialize();

    act(() => {
      store.getState().attachScreenshot({
        mimeType: 'image/png',
        dataBase64: 'IMGDATA',
        width: 100,
        height: 100,
      });
    });

    await store.getState().sendMessage('Evaluate this bow');

    expect(store.getState().errorBanner).toContain('Ollama offline');
    expect(store.getState().pendingAttachments).toEqual([]);
    expect(store.getState().messages).toHaveLength(1);
    expect(store.getState().messages[0]).toMatchObject({
      role: 'user',
      content: 'Evaluate this bow',
      attachments: [{ mimeType: 'image/png', dataBase64: 'IMGDATA' }],
    });
  });

  it('rolls back updateSettings on IPC failure and clears pendingAttachments when deleting active conversation', async () => {
    const { store, storage } = createTestHarness({
      settings: { activeProvider: 'ollama', activeModel: 'qwen2.5vl:7b' },
    });
    await store.getState().initialize();
    expect(store.getState().activeModelSupportsVision).toBe(true);

    vi.mocked(storage.updateSettings).mockRejectedValueOnce(new Error('disk full'));
    await store.getState().updateSettings({ activeModel: 'qwen2.5:7b' });

    expect(store.getState().settings.activeModel).toBe('qwen2.5vl:7b');
    expect(store.getState().activeModelSupportsVision).toBe(true);
    expect(store.getState().errorBanner).toContain('disk full');

    act(() => {
      store.getState().attachScreenshot({
        mimeType: 'image/png',
        dataBase64: 'IMGDATA',
      });
    });
    expect(store.getState().pendingAttachments).toHaveLength(1);

    await store.getState().deleteConversation('conv-1');
    expect(store.getState().pendingAttachments).toEqual([]);
  });

  it('binds openai-compatible URL input separately and commits opacity slider only on release', async () => {
    const user = userEvent.setup();
    const { store, storage } = createTestHarness({
      settings: {
        activeProvider: 'openai-compatible',
        activeModel: 'qwen2.5vl-7b',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        openaiCompatibleBaseUrl: 'http://127.0.0.1:1234/v1',
        overlayOpacity: 0.9,
      },
    });
    await store.getState().initialize();
    vi.mocked(storage.updateSettings).mockClear();

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    const urlInput = screen.getByLabelText(/url base \(openai-compatível\)/i);
    expect(urlInput).toHaveValue('http://127.0.0.1:1234/v1');
    await user.clear(urlInput);
    await user.type(urlInput, 'http://127.0.0.1:8080/v1');
    await user.click(screen.getByRole('button', { name: /salvar url/i }));

    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ollamaBaseUrl: 'http://127.0.0.1:11434',
          openaiCompatibleBaseUrl: 'http://127.0.0.1:8080/v1',
        }),
      );
    });

    vi.mocked(storage.updateSettings).mockClear();
    const slider = screen.getByLabelText(/opacidade do overlay/i);
    fireEvent.change(slider, { target: { value: '0.6' } });
    expect(storage.updateSettings).not.toHaveBeenCalled();

    fireEvent.mouseUp(slider, { target: { value: '0.6' } });
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ overlayOpacity: 0.6 }),
      );
    });
  });

  it('toggles RAG and Web Search pills in ChatPanel and persists settings via storagePort', async () => {
    const user = userEvent.setup();
    const { store, storage, orchestrator } = createTestHarness({
      settings: {
        ragEnabled: true,
        webSearchEnabled: false,
        webSearchProvider: 'official-poe2',
      },
    });
    await store.getState().initialize();
    vi.mocked(storage.updateSettings).mockClear();

    render(<App store={store} />);

    const ragButton = screen.getByRole('button', { name: /alternar rag poe 2/i });
    const webButton = screen.getByRole('button', { name: /alternar busca web/i });

    expect(ragButton).toHaveAttribute('aria-pressed', 'true');
    expect(webButton).toHaveAttribute('aria-pressed', 'false');
    expect(webButton).toHaveAttribute('title', expect.stringMatching(/PoE2 Oficial/i));

    await user.click(ragButton);
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ ragEnabled: false }),
      );
    });
    expect(ragButton).toHaveAttribute('aria-pressed', 'false');

    await user.click(webButton);
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ webSearchEnabled: true }),
      );
    });
    expect(webButton).toHaveAttribute('aria-pressed', 'true');

    // Verify live toolStatus pill renders while streaming and clears when finished.
    let resolveStream!: (value: { userMessage: StoredMessage; assistantMessage: StoredMessage }) => void;
    let triggerStatus: ((status: string | null) => void) | undefined;
    vi.spyOn(orchestrator, 'sendMessage').mockImplementation((params) => {
      triggerStatus = params.onToolStatus;
      return new Promise((resolve) => {
        resolveStream = resolve;
      });
    });

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = store.getState().sendMessage('Como funciona Spirit?');
    });
    act(() => {
      triggerStatus?.('Consultando base PoE 2...');
    });
    expect(await screen.findByText('Consultando base PoE 2...')).toBeInTheDocument();

    const msgBase: Omit<StoredMessage, 'id' | 'role' | 'content'> = {
      conversationId: 'conv-1',
      attachments: [],
      citations: [],
      createdAt: '2026-12-23T00:00:00.000Z',
    };
    await act(async () => {
      resolveStream({
        userMessage: { ...msgBase, id: 'u-rag', role: 'user', content: 'Como funciona Spirit?' },
        assistantMessage: { ...msgBase, id: 'a-rag', role: 'assistant', content: 'Spirit reserva auras.' },
      });
      await sendPromise;
    });
    expect(screen.queryByText('Consultando base PoE 2...')).not.toBeInTheDocument();
  });

  it('renders RAG and Web source citation chips under assistant messages and ignores unsafe non-http URLs', async () => {
    const seededMessages: StoredMessage[] = [
      {
        id: 'm-citations',
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Aqui estão as fontes verificadas sobre Spirit.',
        attachments: [],
        citations: [
          {
            sourceType: 'rag',
            title: 'Spirit Mechanic',
            url: 'https://poe2wiki.net/wiki/Spirit',
            category: 'mechanic',
          },
          {
            sourceType: 'web',
            title: 'PoE 2 Patch 0.2 Notes',
            url: 'http://example.com/patch-0-2',
          },
          {
            sourceType: 'web',
            title: 'Unsafe Link',
            url: 'javascript:alert(1)',
          },
        ],
        createdAt: '2026-12-23T00:00:00.000Z',
      },
    ];
    const { store } = createTestHarness({ messages: seededMessages });
    await store.getState().initialize();

    render(<App store={store} />);

    expect(screen.getByText(/^Fontes$/)).toBeInTheDocument();

    const ragLink = screen.getByRole('link', { name: /spirit mechanic/i });
    expect(ragLink).toHaveAttribute('href', 'https://poe2wiki.net/wiki/Spirit');
    expect(ragLink).toHaveAttribute('target', '_blank');
    expect(ragLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(ragLink).toHaveTextContent('RAG');

    const webLink = screen.getByRole('link', { name: /poe 2 patch 0\.2 notes/i });
    expect(webLink).toHaveAttribute('href', 'http://example.com/patch-0-2');
    expect(webLink).toHaveAttribute('target', '_blank');
    expect(webLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(webLink).toHaveTextContent('Web');

    expect(screen.getByText('Unsafe Link')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /unsafe link/i })).not.toBeInTheDocument();
  });

  it('displays RAG pack status, checks updates, and installs update from SettingsModal', async () => {
    const user = userEvent.setup();
    const { store, rag, storage } = createTestHarness({
      settings: {
        ragManifestUrl: 'https://custom.example/manifest.json',
      },
      ragPackStatus: {
        installed: true,
        packVersion: '2026.01.0',
        patchVersion: '0.2.0',
        chunkCount: 1200,
        embeddingModel: null,
        embeddingDim: null,
        dbPath: 'C:\\data\\knowledge.db',
      },
      ragUpdateInfo: {
        updateAvailable: true,
        currentVersion: '2026.01.0',
        latest: {
          packVersion: '2026.02.0',
          patchVersion: '0.2.1',
          downloadUrl: 'https://example.com/pack.zip',
          sha256: 'abc123',
          sizeBytes: 2048,
          embeddingModel: null,
          embeddingDim: null,
        },
      },
      ragInstalledStatus: {
        installed: true,
        packVersion: '2026.02.0',
        patchVersion: '0.2.1',
        chunkCount: 1450,
        embeddingModel: null,
        embeddingDim: null,
        dbPath: 'C:\\data\\knowledge.db',
      },
    });
    await store.getState().initialize();

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    expect(screen.getByText(/2026\.01\.0/)).toBeInTheDocument();
    expect(screen.getByText(/0\.2\.0/)).toBeInTheDocument();
    expect(screen.getByText(/1200/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /verificar atualizações/i }));
    await waitFor(() => {
      expect(rag.checkUpdate).toHaveBeenCalledTimes(1);
    });

    const installButton = await screen.findByRole('button', { name: /instalar atualização/i });
    expect(screen.getByText(/2026\.02\.0/)).toBeInTheDocument();
    expect(screen.getByText(/0\.2\.1/)).toBeInTheDocument();

    await user.click(installButton);
    await waitFor(() => {
      expect(rag.installUpdate).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/1450/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /instalar atualização/i })).not.toBeInTheDocument();

    // Vector toggle persists ragVectorEnabled
    const vectorCheckbox = screen.getByLabelText(/busca híbrida vetorial/i);
    await user.click(vectorCheckbox);
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ ragVectorEnabled: true }),
      );
    });

    // Whitespace manifest URL falls back to DEFAULT_RAG_MANIFEST_URL
    const manifestInput = screen.getByLabelText(/url do manifest rag/i);
    await user.clear(manifestInput);
    await user.type(manifestInput, '   ');
    fireEvent.blur(manifestInput);
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ ragManifestUrl: DEFAULT_RAG_MANIFEST_URL }),
      );
    });
  });

  it('saves Tavily search API key via secretsPort only and never includes it in storagePort.updateSettings', async () => {
    const user = userEvent.setup();
    const tavilySecret = 'tvly-super-secret-poe2-search-key';
    const { store, secrets, storage } = createTestHarness({
      settings: {
        activeProvider: 'ollama',
        webSearchProvider: 'official-poe2',
      },
    });
    await store.getState().initialize();

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    await user.selectOptions(screen.getByLabelText(/provedor de busca web/i), 'tavily');
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ webSearchProvider: 'tavily' }),
      );
    });

    const searchKeyInput = screen.getByLabelText(/chave de busca \(tavily\)/i);
    await user.type(searchKeyInput, tavilySecret);
    await user.click(screen.getByRole('button', { name: /salvar chave de busca/i }));

    await waitFor(() => {
      expect(secrets.saveApiKey).toHaveBeenCalledWith('tavily', tavilySecret);
    });
    expect(searchKeyInput).toHaveValue('');
    expect(screen.getByText(/salva no windows credential manager/i)).toBeInTheDocument();

    for (const [persistedSettings] of vi.mocked(storage.updateSettings).mock.calls) {
      const serialized = JSON.stringify(persistedSettings);
      expect(serialized).not.toContain(tavilySecret);
      expect(persistedSettings).not.toHaveProperty('apiKey');
      expect(persistedSettings).not.toHaveProperty('searchApiKey');
      expect(persistedSettings).not.toHaveProperty('tavilyApiKey');
    }
  });

  it('allows changing orchestration mode between auto and deterministicLight in SettingsModal', async () => {
    const user = userEvent.setup();
    const { store, storage } = createTestHarness({
      settings: { orchestrationMode: 'auto' },
    });
    await store.getState().initialize();

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    const modeSelect = screen.getByLabelText(/modo de execução ia/i);
    expect(modeSelect).toHaveValue('auto');

    await user.selectOptions(modeSelect, 'deterministicLight');
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ orchestrationMode: 'deterministicLight' }),
      );
    });
    expect(store.getState().settings.orchestrationMode).toBe('deterministicLight');

    await user.selectOptions(modeSelect, 'auto');
    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ orchestrationMode: 'auto' }),
      );
    });
    expect(store.getState().settings.orchestrationMode).toBe('auto');
  });

  it('waits for RAG manifest URL persistence before calling rag.checkUpdate', async () => {
    const user = userEvent.setup();
    const { store, storage, rag } = createTestHarness({
      settings: {
        ragManifestUrl: 'https://old.example/manifest.json',
      },
    });
    await store.getState().initialize();

    const callOrder: string[] = [];
    let resolveUpdate!: () => void;
    const originalUpdate = vi.mocked(storage.updateSettings).getMockImplementation()!;
    vi.mocked(storage.updateSettings).mockImplementation(async (next) => {
      callOrder.push('updateSettings:start');
      await new Promise<void>((resolve) => {
        resolveUpdate = resolve;
      });
      await originalUpdate(next);
      callOrder.push('updateSettings:done');
    });
    const originalCheckUpdate = vi.mocked(rag.checkUpdate).getMockImplementation()!;
    vi.mocked(rag.checkUpdate).mockImplementation(async () => {
      callOrder.push('checkUpdate');
      return originalCheckUpdate();
    });

    render(<App store={store} />);
    await user.click(screen.getByRole('button', { name: /configurações/i }));

    const manifestInput = screen.getByLabelText(/url do manifest rag/i);
    await user.clear(manifestInput);
    await user.type(manifestInput, 'https://new.example/manifest.json');
    await user.click(screen.getByRole('button', { name: /verificar atualizações/i }));

    await waitFor(() => {
      expect(storage.updateSettings).toHaveBeenCalledTimes(1);
    });
    expect(storage.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ ragManifestUrl: 'https://new.example/manifest.json' }),
    );
    expect(rag.checkUpdate).not.toHaveBeenCalled();

    await act(async () => {
      resolveUpdate();
    });

    await waitFor(() => {
      expect(rag.checkUpdate).toHaveBeenCalledTimes(1);
    });
    expect(callOrder).toEqual(['updateSettings:start', 'updateSettings:done', 'checkUpdate']);
  });
});
