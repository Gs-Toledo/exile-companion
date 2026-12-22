import { useEffect, useMemo } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { ChatOrchestrator } from './application/chatOrchestrator';
import { SystemPromptComposer } from './application/systemPromptComposer';
import { TAURI_EVENTS } from './domain/constants';
import type { HotkeyRegistrationReport, WindowMode } from './domain/settings';
import { TauriCaptureClient } from './infrastructure/ipc/captureClient';
import { TauriSecretsClient } from './infrastructure/ipc/secretsClient';
import { TauriStorageClient } from './infrastructure/ipc/storageClient';
import { TauriWindowClient } from './infrastructure/ipc/windowClient';
import { createDefaultProviderRegistry } from './infrastructure/llm/providerRegistry';
import { ChatPanel } from './ui/components/ChatPanel';
import { HeaderBar } from './ui/components/HeaderBar';
import { SettingsModal } from './ui/components/SettingsModal';
import { SnippingOverlay } from './ui/components/SnippingOverlay';
import { createAppStore, type AppStore } from './ui/store/useAppStore';

let defaultProductionStore: AppStore | null = null;

function getProductionStore(): AppStore {
  if (!defaultProductionStore) {
    const storage = new TauriStorageClient();
    const secrets = new TauriSecretsClient();
    const capture = new TauriCaptureClient();
    const windowClient = new TauriWindowClient();
    const providers = createDefaultProviderRegistry();
    const orchestrator = new ChatOrchestrator({
      providers,
      storage,
      secrets,
      promptComposer: new SystemPromptComposer(),
    });
    defaultProductionStore = createAppStore({
      storage,
      secrets,
      capture,
      window: windowClient,
      orchestrator,
      providers,
    });
  }
  return defaultProductionStore;
}

export type AppEventListener = <T>(
  event: string,
  handler: (event: { payload: T }) => void,
) => Promise<UnlistenFn>;

export async function subscribeToTauriEvents(
  store: AppStore,
  listenFn: AppEventListener,
): Promise<UnlistenFn[]> {
  const unlistenMode = await listenFn<WindowMode>(TAURI_EVENTS.WINDOW_MODE_CHANGED, (event) => {
    store.getState().setWindowModeFromEvent(event.payload);
  });
  const unlistenShot = await listenFn<unknown>(TAURI_EVENTS.HOTKEY_SCREENSHOT_TRIGGERED, () => {
    void store.getState().handleScreenshotHotkey();
  });
  const unlistenConflict = await listenFn<HotkeyRegistrationReport>(
    TAURI_EVENTS.HOTKEY_CONFLICT,
    (event) => {
      store.getState().setHotkeyConflicts(event.payload.conflicts);
    },
  );
  return [unlistenMode, unlistenShot, unlistenConflict];
}

export interface AppProps {
  store?: AppStore;
  eventListener?: AppEventListener;
}

export function App({ store: injectedStore, eventListener }: AppProps) {
  const store = useMemo(() => injectedStore ?? getProductionStore(), [injectedStore]);
  const state = store();

  useEffect(() => {
    if (!store.getState().initialized) {
      void store.getState().initialize();
    }
  }, [store]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      const current = store.getState();
      if (current.isSettingsOpen || current.isSnipping) {
        return;
      }
      if (current.settings.windowMode === 'overlayDrawer') {
        void current.hideToTray();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [store]);

  useEffect(() => {
    const listenFn =
      eventListener ??
      (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window ? listen : null);
    if (!listenFn) {
      return;
    }

    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];

    const subscribe = async () => {
      try {
        const registered = await subscribeToTauriEvents(store, listenFn);
        if (cancelled) {
          for (const unlisten of registered) {
            unlisten();
          }
          return;
        }
        unlisteners.push(...registered);
      } catch {
        // Safely no-op outside Tauri webview runtime.
      }
    };

    void subscribe();
    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [store, eventListener]);

  const activeProvider = state.availableProviders.find(
    (item) => item.id === state.settings.activeProvider,
  );
  const rootOpacity = Math.min(1, Math.max(0.4, state.settings.overlayOpacity));
  const shellBackgroundColor =
    state.settings.windowMode === 'overlayDrawer'
      ? `rgba(14, 15, 18, ${rootOpacity})`
      : '#0e0f12';

  return (
    <>
      <div
        data-testid="overlay-shell"
        style={{ backgroundColor: shellBackgroundColor }}
        className="poe-shell flex h-screen w-full flex-col overflow-hidden text-parchment transition-colors duration-150"
      >
        <HeaderBar
          windowMode={state.settings.windowMode}
          conversations={state.conversations}
          activeConversationId={state.activeConversationId}
          activeProvider={activeProvider}
          activeModel={state.settings.activeModel}
          onNewConversation={() => void state.createNewConversation()}
          onSelectConversation={(id) => void state.selectConversation(id)}
          onDeleteConversation={(id) => void state.deleteConversation(id)}
          onToggleWindowMode={() => void state.toggleWindowMode()}
          onOpenSettings={state.openSettings}
          onHideToTray={() => void state.hideToTray()}
        />

        <ChatPanel
          messages={state.messages}
          pendingAttachments={state.pendingAttachments}
          streamingContent={state.streamingContent}
          isStreaming={state.isStreaming}
          errorBanner={state.errorBanner}
          hotkeyConflicts={state.hotkeyConflicts}
          activeModel={state.settings.activeModel}
          activeModelSupportsVision={state.activeModelSupportsVision}
          onSendMessage={(text) => void state.sendMessage(text)}
          onCancelStream={state.cancelStream}
          onAttachScreenshot={state.attachScreenshot}
          onRemoveAttachment={state.removePendingAttachment}
          onOpenSnipping={() => void state.openSnipping()}
          onOpenSettings={state.openSettings}
          onDismissError={state.dismissError}
          onDismissHotkeyConflicts={state.dismissHotkeyConflicts}
        />
      </div>

      {state.isSnipping && (
        <SnippingOverlay
          backdrop={state.snippingBackdrop}
          onCaptureFullScreen={() => void state.captureFullScreen()}
          onCaptureRegion={(rect) => void state.captureRegion(rect)}
          onClose={state.closeSnipping}
        />
      )}

      {state.isSettingsOpen && (
        <SettingsModal
          settings={state.settings}
          providers={state.availableProviders}
          secretStatus={state.secretStatus}
          ollamaModels={state.ollamaModels}
          isLoadingOllamaModels={state.isLoadingOllamaModels}
          hotkeyConflicts={state.hotkeyConflicts}
          onUpdateSettings={(next) => void state.updateSettings(next)}
          onUpdateHotkeys={(toggle, shot) => void state.updateHotkeys(toggle, shot)}
          onSaveApiKey={state.saveApiKey}
          onDeleteApiKey={state.deleteApiKey}
          onRefreshOllamaModels={() => void state.refreshOllamaModels()}
          onClose={state.closeSettings}
        />
      )}
    </>
  );
}
