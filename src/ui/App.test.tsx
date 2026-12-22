import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ChatOrchestrator } from '../application/chatOrchestrator';
import { SystemPromptComposer } from '../application/systemPromptComposer';
import type { ConversationSummary, StoredMessage } from '../domain/chat';
import type { ProviderSecretId } from '../domain/llm';
import type { CapturePort, SecretsPort, StoragePort, WindowPort } from '../domain/ports';
import type { AppSettings, HotkeyRegistrationReport, WindowMode } from '../domain/settings';
import { createDefaultProviderRegistry } from '../infrastructure/llm/providerRegistry';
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
      return created;
    }),
    getMessages: vi.fn(async () => [...messages]),
    saveMessage: vi.fn(async (msg) => {
      const stored: StoredMessage = {
        id: `msg-${messages.length + 1}`,
        ...msg,
        createdAt: '2026-12-22T00:02:00.000Z',
      };
      messages.push(stored);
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
      width: 1920,
      height: 1080,
    })),
    captureRegion: vi.fn(async () => ({
      mimeType: 'image/png',
      dataBase64: 'iVBORw0KGgo=',
      width: 320,
      height: 240,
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

  const providers = createDefaultProviderRegistry();
  const orchestrator = new ChatOrchestrator({
    providers,
    storage,
    secrets,
    promptComposer: new SystemPromptComposer(),
  });

  const store = createAppStore({
    storage,
    secrets,
    capture,
    window: windowPort,
    orchestrator,
    providers,
  });

  return { store, storage, secrets, capture, windowPort, providers };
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
});
