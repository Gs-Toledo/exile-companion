import type { ConversationSummary, NewMessage, StoredMessage } from './chat';
import type { ProviderSecretId } from './llm';
import type {
  EntityLookupResult,
  KnowledgeSearchQuery,
  KnowledgeSearchResult,
  PackStatus,
  PackUpdateInfo,
} from './rag';
import type {
  AppSettings,
  DockSide,
  HotkeyRegistrationReport,
  WindowMode,
} from './settings';
import type { WebSearchResponse } from './webSearch';

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapturedImage {
  mimeType: string;
  dataBase64: string;
  width: number;
  height: number;
  sourceRect: CaptureRect;
}

export interface MonitorInfo {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isPrimary: boolean;
}

export interface SecretsPort {
  saveApiKey(provider: ProviderSecretId, value: string): Promise<void>;
  hasApiKey(provider: ProviderSecretId): Promise<boolean>;
  deleteApiKey(provider: ProviderSecretId): Promise<void>;
  getApiKey(provider: ProviderSecretId): Promise<string | null>;
}

export interface StoragePort {
  getSettings(): Promise<AppSettings>;
  updateSettings(settings: AppSettings): Promise<void>;
  listConversations(): Promise<ConversationSummary[]>;
  createConversation(title: string): Promise<ConversationSummary>;
  getMessages(conversationId: string): Promise<StoredMessage[]>;
  saveMessage(message: NewMessage): Promise<StoredMessage>;
  deleteConversation(conversationId: string): Promise<void>;
}

export interface CapturePort {
  listMonitors(): Promise<MonitorInfo[]>;
  capturePrimaryScreen(): Promise<CapturedImage>;
  captureRegion(rect: CaptureRect): Promise<CapturedImage>;
  readClipboardText(): Promise<string | null>;
}

export interface WindowPort {
  setWindowMode(mode: WindowMode): Promise<WindowMode>;
  getWindowMode(): Promise<WindowMode>;
  hideToTray(): Promise<void>;
  showMainWindow(): Promise<void>;
  toggleMainWindow(): Promise<void>;
  setDockSide(side: DockSide): Promise<void>;
  updateHotkeys(
    toggleHotkey: string,
    screenshotHotkey: string,
  ): Promise<HotkeyRegistrationReport>;
  getHotkeyReport(): Promise<HotkeyRegistrationReport>;
}

export interface RagPort {
  search(query: KnowledgeSearchQuery): Promise<KnowledgeSearchResult>;
  lookupEntity(name: string, limit?: number): Promise<EntityLookupResult>;
  getPackStatus(): Promise<PackStatus>;
  checkUpdate(): Promise<PackUpdateInfo>;
  installUpdate(): Promise<PackStatus>;
}

export interface WebSearchPort {
  search(query: string, maxResults?: number): Promise<WebSearchResponse>;
}
