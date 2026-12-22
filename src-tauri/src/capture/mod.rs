pub mod image_processor;
pub mod native;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const DEFAULT_MAX_IMAGE_EDGE: u32 = 1600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedImage {
    pub mime_type: String,
    pub data_base64: String,
    pub width: u32,
    pub height: u32,
    pub source_rect: CaptureRect,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: u32,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CaptureError {
    #[error("invalid capture region: {0}")]
    InvalidRegion(String),
    #[error("no monitor found for capture")]
    NoMonitorFound,
    #[error("screen capture failed: {0}")]
    CaptureFailed(String),
    #[error("image encoding failed: {0}")]
    ImageEncodeFailed(String),
    #[error("clipboard read failed: {0}")]
    ClipboardFailed(String),
}

pub trait ScreenCapturer: Send + Sync {
    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError>;
    fn capture_primary_screen(&self) -> Result<CapturedImage, CaptureError>;
    fn capture_region(&self, rect: CaptureRect) -> Result<CapturedImage, CaptureError>;
}

pub trait ClipboardReader: Send + Sync {
    fn read_text(&self) -> Result<Option<String>, CaptureError>;
}
