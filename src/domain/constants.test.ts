import { describe, expect, it } from 'vitest';
import {
  APP_NAME,
  APP_SERVICE_NAME,
  DEFAULT_SCREENSHOT_HOTKEY,
  DEFAULT_TOGGLE_HOTKEY,
  TAURI_EVENTS,
} from './constants';

describe('domain constants', () => {
  it('defines app identity constants matching spec', () => {
    expect(APP_NAME).toBe('Exile Companion');
    expect(APP_SERVICE_NAME).toBe('exile-companion');
  });

  it('defines default global hotkeys matching spec', () => {
    expect(DEFAULT_TOGGLE_HOTKEY).toBe('Alt+Space');
    expect(DEFAULT_SCREENSHOT_HOTKEY).toBe('Alt+S');
  });

  it('defines Tauri IPC event names matching spec', () => {
    expect(TAURI_EVENTS).toEqual({
      WINDOW_MODE_CHANGED: 'exile-companion://window-mode-changed',
      HOTKEY_SCREENSHOT_TRIGGERED: 'exile-companion://hotkey-screenshot-triggered',
      HOTKEY_CONFLICT: 'exile-companion://hotkey-conflict',
    });
  });
});
