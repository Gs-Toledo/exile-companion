import { invoke } from '@tauri-apps/api/core';
import type { WindowPort } from '../../domain/ports';
import type { DockSide, HotkeyRegistrationReport, WindowMode } from '../../domain/settings';

export class TauriWindowClient implements WindowPort {
  setWindowMode(mode: WindowMode): Promise<WindowMode> {
    return invoke<WindowMode>('set_window_mode', { mode });
  }

  getWindowMode(): Promise<WindowMode> {
    return invoke<WindowMode>('get_window_mode');
  }

  hideToTray(): Promise<void> {
    return invoke<void>('hide_to_tray');
  }

  showMainWindow(): Promise<void> {
    return invoke<void>('show_main_window');
  }

  toggleMainWindow(): Promise<void> {
    return invoke<void>('toggle_main_window');
  }

  setDockSide(side: DockSide): Promise<void> {
    return invoke<void>('set_dock_side', { side });
  }

  updateHotkeys(
    toggleHotkey: string,
    screenshotHotkey: string,
  ): Promise<HotkeyRegistrationReport> {
    return invoke<HotkeyRegistrationReport>('update_hotkeys', {
      toggleHotkey,
      screenshotHotkey,
    });
  }

  getHotkeyReport(): Promise<HotkeyRegistrationReport> {
    return invoke<HotkeyRegistrationReport>('get_hotkey_report');
  }
}
