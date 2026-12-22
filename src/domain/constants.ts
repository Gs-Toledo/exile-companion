export const APP_NAME = 'Exile Companion';
export const APP_SERVICE_NAME = 'exile-companion';

export const DEFAULT_TOGGLE_HOTKEY = 'Alt+Space';
export const DEFAULT_SCREENSHOT_HOTKEY = 'Alt+S';

export const TAURI_EVENTS = {
  WINDOW_MODE_CHANGED: 'exile-companion://window-mode-changed',
  HOTKEY_SCREENSHOT_TRIGGERED: 'exile-companion://hotkey-screenshot-triggered',
  HOTKEY_CONFLICT: 'exile-companion://hotkey-conflict',
} as const;
