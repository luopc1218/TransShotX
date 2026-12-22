use arboard::{Clipboard, ImageData};
use image::RgbaImage;
use std::borrow::Cow;

pub fn copy_text(text: &str) -> Result<(), String> {
    let mut clipboard = Clipboard::new().map_err(|e| format!("Clipboard init failed: {e}"))?;
    clipboard
        .set_text(text.to_string())
        .map_err(|e| format!("Failed to copy text: {e}"))
}

pub fn read_text() -> Result<String, String> {
    let mut clipboard = Clipboard::new().map_err(|e| format!("Clipboard init failed: {e}"))?;
    clipboard
        .get_text()
        .map_err(|e| format!("Failed to read clipboard text: {e}"))
}

/// Zero-decode direct RGBA copy to OS clipboard (sub-5ms!)
pub fn copy_rgba_image(rgba: &RgbaImage) -> Result<(), String> {
    let (width, height) = rgba.dimensions();
    let img_data = ImageData {
        width: width as usize,
        height: height as usize,
        bytes: Cow::Borrowed(rgba.as_raw()),
    };
    let mut clipboard = Clipboard::new().map_err(|e| format!("Clipboard init failed: {e}"))?;
    clipboard
        .set_image(img_data)
        .map_err(|e| format!("Failed to copy image to clipboard: {e}"))
}
