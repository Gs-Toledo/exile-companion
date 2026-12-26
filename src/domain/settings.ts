import type { ProviderId } from './llm';

export type WindowMode = 'overlayDrawer' | 'detached';

export type DockSide = 'left' | 'right';

export type ConversationLanguage = 'pt-BR' | 'en';

export type WebSearchProviderId = 'official-poe2' | 'tavily' | 'brave';

export type OrchestrationMode = 'auto' | 'deterministicLight';

export const DEFAULT_RAG_MANIFEST_URL =
  'https://github.com/Gs-Toledo/exile-companion/releases/download/knowledge-pack-latest/manifest.json';

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AppSettings {
  windowMode: WindowMode;
  dockSide: DockSide;
  overlayOpacity: number;
  toggleHotkey: string;
  screenshotHotkey: string;
  conversationLanguage: ConversationLanguage;
  activeProvider: ProviderId;
  activeModel: string;
  ollamaBaseUrl: string;
  openaiCompatibleBaseUrl: string;
  ragEnabled: boolean;
  ragVectorEnabled: boolean;
  ragManifestUrl: string;
  webSearchEnabled: boolean;
  webSearchProvider: WebSearchProviderId;
  orchestrationMode: OrchestrationMode;
  detachedBounds: WindowRect | null;
}

export interface HotkeyRegistrationReport {
  toggleRegistered: boolean;
  screenshotRegistered: boolean;
  conflicts: string[];
}
