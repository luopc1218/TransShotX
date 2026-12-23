use arboard::{Clipboard, ImageData};
use image::RgbaImage;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use std::borrow::Cow;

// Keep a single persistent OS clipboard handle:
// - Prevents Linux X11 clipboard selection from disappearing when the temporary handle drops
// - Avoids repeated clipboard handle initialization across macOS / Windows / Linux
static CLIPBOARD: Lazy<Mutex<Option<Clipboard>>> = Lazy::new(|| Mutex::new(None));

fn with_clipboard<T>(f: impl FnOnce(&mut Clipboard) -> Result<T, String>) -> Result<T, String> {
    let mut guard = CLIPBOARD.lock();
    let cb = match guard.as_mut() {
        Some(cb) => cb,
        None => {
            let created = Clipboard::new().map_err(|e| format!("Clipboard init failed: {e}"))?;
            guard.insert(created)
        }
    };
    let res = f(cb);
    if res.is_err() {
        // Re-create handle on next call in case OS display/clipboard session reset
        *guard = None;
    }
    res
}

pub fn copy_text(text: &str) -> Result<(), String> {
    with_clipboard(|cb| {
        cb.set_text(text.to_string())
            .map_err(|e| format!("Failed to copy text: {e}"))
    })
}

pub fn read_text() -> Result<String, String> {
    with_clipboard(|cb| {
        cb.get_text()
            .map_err(|e| format!("Failed to read clipboard text: {e}"))
    })
}

/// Zero-decode direct RGBA copy to OS clipboard (sub-5ms!)
pub fn copy_rgba_image(rgba: &RgbaImage) -> Result<(), String> {
    let (width, height) = rgba.dimensions();
    let img_data = ImageData {
        width: width as usize,
        height: height as usize,
        bytes: Cow::Borrowed(rgba.as_raw()),
    };
    with_clipboard(|cb| {
        cb.set_image(img_data)
            .map_err(|e| format!("Failed to copy image to clipboard: {e}"))
    })
}
