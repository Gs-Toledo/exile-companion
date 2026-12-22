import { invoke } from '@tauri-apps/api/core';
import type { CapturedImage, CapturePort, CaptureRect, MonitorInfo } from '../../domain/ports';

export class TauriCaptureClient implements CapturePort {
  listMonitors(): Promise<MonitorInfo[]> {
    return invoke<MonitorInfo[]>('list_monitors');
  }

  capturePrimaryScreen(): Promise<CapturedImage> {
    return invoke<CapturedImage>('capture_primary_screen');
  }

  captureRegion(rect: CaptureRect): Promise<CapturedImage> {
    return invoke<CapturedImage>('capture_region', { rect });
  }

  readClipboardText(): Promise<string | null> {
    return invoke<string | null>('read_clipboard_text');
  }
}
