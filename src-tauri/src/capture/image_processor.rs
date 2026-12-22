use std::io::Cursor;

use base64::Engine;
use image::imageops::FilterType;
use image::ImageFormat;

use super::{CaptureError, CaptureRect, CapturedImage};

pub fn validate_and_clamp_rect(
    rect: CaptureRect,
    screen_width: u32,
    screen_height: u32,
) -> Result<CaptureRect, CaptureError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(CaptureError::InvalidRegion(
            "capture region width and height must be greater than zero".to_string(),
        ));
    }

    let x1 = i64::from(rect.x).max(0);
    let y1 = i64::from(rect.y).max(0);
    let x2 = (i64::from(rect.x) + i64::from(rect.width)).min(i64::from(screen_width));
    let y2 = (i64::from(rect.y) + i64::from(rect.height)).min(i64::from(screen_height));

    if x2 <= x1 || y2 <= y1 {
        return Err(CaptureError::InvalidRegion(
            "capture region lies outside screen bounds".to_string(),
        ));
    }

    Ok(CaptureRect {
        x: x1 as i32,
        y: y1 as i32,
        width: (x2 - x1) as u32,
        height: (y2 - y1) as u32,
    })
}

pub fn encode_rgba_to_captured_image(
    rgba: image::RgbaImage,
    max_edge: u32,
    source_rect: CaptureRect,
) -> Result<CapturedImage, CaptureError> {
    let (width, height) = rgba.dimensions();
    if width == 0 || height == 0 || max_edge == 0 {
        return Err(CaptureError::ImageEncodeFailed(
            "image dimensions and max_edge must be greater than zero".to_string(),
        ));
    }

    let processed = if width > max_edge || height > max_edge {
        let (target_w, target_h) = if width >= height {
            let scaled_h =
                ((u64::from(height) * u64::from(max_edge) + u64::from(width) / 2)
                    / u64::from(width))
                .max(1) as u32;
            (max_edge, scaled_h)
        } else {
            let scaled_w =
                ((u64::from(width) * u64::from(max_edge) + u64::from(height) / 2)
                    / u64::from(height))
                .max(1) as u32;
            (scaled_w, max_edge)
        };
        image::imageops::resize(&rgba, target_w, target_h, FilterType::Triangle)
    } else {
        rgba
    };

    let (out_width, out_height) = processed.dimensions();
    let mut png_bytes = Vec::new();
    processed
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|err| CaptureError::ImageEncodeFailed(err.to_string()))?;

    Ok(CapturedImage {
        mime_type: "image/png".to_string(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(&png_bytes),
        width: out_width,
        height: out_height,
        source_rect,
    })
}

#[cfg(test)]
mod tests {
    use base64::Engine;
    use image::{ImageFormat, Rgba, RgbaImage};

    use super::*;
    use crate::capture::DEFAULT_MAX_IMAGE_EDGE;

    fn solid_rgba(width: u32, height: u32) -> RgbaImage {
        RgbaImage::from_pixel(width, height, Rgba([24, 64, 128, 255]))
    }

    #[test]
    fn test_rejects_zero_width_or_height_capture_rect() {
        let zero_width = CaptureRect {
            x: 10,
            y: 20,
            width: 0,
            height: 100,
        };
        let zero_height = CaptureRect {
            x: 10,
            y: 20,
            width: 100,
            height: 0,
        };

        assert!(matches!(
            validate_and_clamp_rect(zero_width, 1920, 1080),
            Err(CaptureError::InvalidRegion(_))
        ));
        assert!(matches!(
            validate_and_clamp_rect(zero_height, 1920, 1080),
            Err(CaptureError::InvalidRegion(_))
        ));
    }

    #[test]
    fn test_clamps_partially_out_of_bounds_rect_to_screen() {
        let partial = CaptureRect {
            x: -20,
            y: 1000,
            width: 200,
            height: 200,
        };
        let clamped =
            validate_and_clamp_rect(partial, 1920, 1080).expect("partial rect should clamp");
        assert_eq!(
            clamped,
            CaptureRect {
                x: 0,
                y: 1000,
                width: 180,
                height: 80,
            }
        );

        let off_screen = CaptureRect {
            x: 2500,
            y: 100,
            width: 100,
            height: 100,
        };
        assert!(matches!(
            validate_and_clamp_rect(off_screen, 1920, 1080),
            Err(CaptureError::InvalidRegion(_))
        ));
    }

    #[test]
    fn test_downscales_oversized_image_preserving_aspect_ratio() {
        let rgba = solid_rgba(3840, 2160);
        let source_rect = CaptureRect {
            x: 1920,
            y: 0,
            width: 3840,
            height: 2160,
        };
        let captured = encode_rgba_to_captured_image(rgba, DEFAULT_MAX_IMAGE_EDGE, source_rect)
            .expect("oversized image should encode");

        assert_eq!(captured.mime_type, "image/png");
        assert_eq!(captured.width, 1600);
        assert_eq!(captured.height, 900);
        assert_eq!(captured.source_rect, source_rect);

        let serialized = serde_json::to_value(&captured).expect("serialize captured image");
        assert_eq!(
            serialized["sourceRect"],
            serde_json::json!({
                "x": 1920,
                "y": 0,
                "width": 3840,
                "height": 2160
            })
        );

        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&captured.data_base64)
            .expect("data_base64 should be valid standard base64");
        let decoded = image::load_from_memory_with_format(&png_bytes, ImageFormat::Png)
            .expect("decoded bytes should be valid PNG");
        assert_eq!(decoded.width(), 1600);
        assert_eq!(decoded.height(), 900);
    }

    #[test]
    fn test_preserves_small_image_dimensions_without_upscaling() {
        let rgba = solid_rgba(400, 300);
        let source_rect = CaptureRect {
            x: 0,
            y: 0,
            width: 400,
            height: 300,
        };
        let captured = encode_rgba_to_captured_image(rgba, DEFAULT_MAX_IMAGE_EDGE, source_rect)
            .expect("small image should encode");

        assert_eq!(captured.mime_type, "image/png");
        assert_eq!(captured.width, 400);
        assert_eq!(captured.height, 300);
        assert_eq!(captured.source_rect, source_rect);
    }
}
