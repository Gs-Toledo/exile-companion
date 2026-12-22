use tauri::AppHandle;
use tauri_plugin_clipboard_manager::{ClipboardExt, Error as ClipboardPluginError};
use xcap::Monitor;

use super::image_processor::{encode_rgba_to_captured_image, validate_and_clamp_rect};
use super::{
    CaptureError, CaptureRect, CapturedImage, ClipboardReader, MonitorInfo, ScreenCapturer,
    DEFAULT_MAX_IMAGE_EDGE,
};

const CONTENT_NOT_AVAILABLE_MSG: &str =
    "The clipboard contents were not available in the requested format or the clipboard is empty.";

pub struct XcapScreenCapturer;

fn map_capture_err(err: impl std::fmt::Display) -> CaptureError {
    CaptureError::CaptureFailed(err.to_string())
}

fn read_monitor_info(monitor: &Monitor) -> Result<MonitorInfo, CaptureError> {
    Ok(MonitorInfo {
        id: monitor.id().map_err(map_capture_err)?,
        name: monitor.name().map_err(map_capture_err)?,
        x: monitor.x().map_err(map_capture_err)?,
        y: monitor.y().map_err(map_capture_err)?,
        width: monitor.width().map_err(map_capture_err)?,
        height: monitor.height().map_err(map_capture_err)?,
        is_primary: monitor.is_primary().map_err(map_capture_err)?,
    })
}

fn select_primary_index(monitors: &[MonitorInfo]) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }
    monitors.iter().position(|m| m.is_primary).or(Some(0))
}

fn select_monitor_index_for_rect(monitors: &[MonitorInfo], rect: CaptureRect) -> Option<usize> {
    let center_x = i64::from(rect.x) + i64::from(rect.width) / 2;
    let center_y = i64::from(rect.y) + i64::from(rect.height) / 2;

    monitors
        .iter()
        .position(|m| {
            let left = i64::from(m.x);
            let top = i64::from(m.y);
            let right = left + i64::from(m.width);
            let bottom = top + i64::from(m.height);
            center_x >= left && center_x < right && center_y >= top && center_y < bottom
        })
        .or_else(|| select_primary_index(monitors))
}

fn to_monitor_local_rect(rect: CaptureRect, monitor: &MonitorInfo) -> CaptureRect {
    let local_x = (i64::from(rect.x) - i64::from(monitor.x))
        .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;
    let local_y = (i64::from(rect.y) - i64::from(monitor.y))
        .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;

    CaptureRect {
        x: local_x,
        y: local_y,
        width: rect.width,
        height: rect.height,
    }
}

fn list_monitors_with_info() -> Result<Vec<(Monitor, MonitorInfo)>, CaptureError> {
    let monitors = Monitor::all().map_err(map_capture_err)?;
    monitors
        .into_iter()
        .map(|monitor| {
            let info = read_monitor_info(&monitor)?;
            Ok((monitor, info))
        })
        .collect()
}

impl ScreenCapturer for XcapScreenCapturer {
    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError> {
        list_monitors_with_info().map(|pairs| pairs.into_iter().map(|(_, info)| info).collect())
    }

    fn capture_primary_screen(&self) -> Result<CapturedImage, CaptureError> {
        let monitors = list_monitors_with_info()?;
        let infos: Vec<MonitorInfo> = monitors.iter().map(|(_, info)| info.clone()).collect();
        let idx = select_primary_index(&infos).ok_or(CaptureError::NoMonitorFound)?;

        let (monitor, info) = &monitors[idx];
        let rgba = monitor.capture_image().map_err(map_capture_err)?;
        let source_rect = CaptureRect {
            x: info.x,
            y: info.y,
            width: rgba.width(),
            height: rgba.height(),
        };
        encode_rgba_to_captured_image(rgba, DEFAULT_MAX_IMAGE_EDGE, source_rect)
    }

    fn capture_region(&self, rect: CaptureRect) -> Result<CapturedImage, CaptureError> {
        if rect.width == 0 || rect.height == 0 {
            return Err(CaptureError::InvalidRegion(
                "capture region width and height must be greater than zero".to_string(),
            ));
        }

        let monitors = list_monitors_with_info()?;
        let infos: Vec<MonitorInfo> = monitors.iter().map(|(_, info)| info.clone()).collect();
        let idx = select_monitor_index_for_rect(&infos, rect).ok_or(CaptureError::NoMonitorFound)?;

        let (monitor, info) = &monitors[idx];
        let rgba = monitor.capture_image().map_err(map_capture_err)?;
        let local_rect = to_monitor_local_rect(rect, info);
        let clamped = validate_and_clamp_rect(local_rect, rgba.width(), rgba.height())?;

        let cropped = image::imageops::crop_imm(
            &rgba,
            clamped.x as u32,
            clamped.y as u32,
            clamped.width,
            clamped.height,
        )
        .to_image();

        let source_rect = CaptureRect {
            x: info.x.saturating_add(clamped.x),
            y: info.y.saturating_add(clamped.y),
            width: clamped.width,
            height: clamped.height,
        };
        encode_rgba_to_captured_image(cropped, DEFAULT_MAX_IMAGE_EDGE, source_rect)
    }
}

pub struct TauriClipboardReader {
    app_handle: AppHandle,
}

impl TauriClipboardReader {
    pub fn new(app_handle: AppHandle) -> Self {
        Self { app_handle }
    }
}

impl ClipboardReader for TauriClipboardReader {
    fn read_text(&self) -> Result<Option<String>, CaptureError> {
        match self.app_handle.clipboard().read_text() {
            Ok(text) if text.is_empty() => Ok(None),
            Ok(text) => Ok(Some(text)),
            Err(ClipboardPluginError::Clipboard(msg)) if msg == CONTENT_NOT_AVAILABLE_MSG => {
                Ok(None)
            }
            Err(err) => Err(CaptureError::ClipboardFailed(err.to_string())),
        }
    }
}
