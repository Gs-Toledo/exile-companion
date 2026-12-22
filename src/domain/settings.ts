import type { ProviderId } from './llm';

export type WindowMode = 'overlayDrawer' | 'detached';

export type DockSide = 'left' | 'right';

export type ConversationLanguage = 'pt-BR' | 'en';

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
  detachedBounds: WindowRect | null;
}

export interface HotkeyRegistrationReport {
  toggleRegistered: boolean;
  screenshotRegistered: boolean;
  conflicts: string[];
}
