use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{DynamicImage, ImageEncoder, RgbaImage};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Cursor;
use uuid::Uuid;
use xcap::Monitor;
#[cfg(not(target_os = "macos"))]
use xcap::Window as XcapWindow;

#[derive(Debug, Clone)]
pub struct CapturedMonitor {
    pub rgba: RgbaImage,
    /// Logical coordinates in unified global desktop space
    pub log_x: f64,
    pub log_y: f64,
    pub log_w: f64,
    pub log_h: f64,
    pub phys_x: i32,
    pub phys_y: i32,
    pub phys_w: u32,
    pub phys_h: u32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowRectInfo {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub title: String,
    pub app_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverlayMonitorInfo {
    pub session_id: u64,
    pub index: usize,
    pub log_x: f64,
    pub log_y: f64,
    pub log_w: f64,
    pub log_h: f64,
    pub scale_factor: f64,
    pub initial_cursor: Option<(f64, f64)>,
    pub initial_selection: Option<GlobalRect>,
    pub windows: Vec<WindowRectInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone)]
pub struct PinnedImage {
    pub id: String,
    pub rgba: RgbaImage,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PinnedImagePayload {
    pub id: String,
    pub image_data_url: String,
    pub width: u32,
    pub height: u32,
}

pub struct CaptureStore {
    pub captured_monitors: Mutex<Vec<CapturedMonitor>>,
    pub visible_windows: Mutex<Vec<WindowRectInfo>>,
    pub pinned_images: Mutex<HashMap<String, PinnedImage>>,
}

impl Default for CaptureStore {
    fn default() -> Self {
        Self {
            captured_monitors: Mutex::new(Vec::new()),
            visible_windows: Mutex::new(Vec::new()),
            pinned_images: Mutex::new(HashMap::new()),
        }
    }
}

/// Detect dominant background color from the perimeter of a cropped region.
/// Returns `Some([r, g, b])` when the region sits on a reasonably uniform UI/page background
/// (at least 35% of perimeter pixels match within tolerance), or `None` for complex photos.
fn detect_uniform_background(img: &RgbaImage) -> Option<[u8; 3]> {
    let w = img.width();
    let h = img.height();
    if w < 4 || h < 4 {
        return None;
    }

    let mut samples: Vec<[u8; 3]> = Vec::with_capacity(((w + h) * 2) as usize);
    let step_x = (w / 60).max(1);
    let step_y = (h / 60).max(1);

    for x in (0..w).step_by(step_x as usize) {
        let top = img.get_pixel(x, 0);
        let bot = img.get_pixel(x, h - 1);
        samples.push([top[0], top[1], top[2]]);
        samples.push([bot[0], bot[1], bot[2]]);
    }
    for y in (0..h).step_by(step_y as usize) {
        let left = img.get_pixel(0, y);
        let right = img.get_pixel(w - 1, y);
        samples.push([left[0], left[1], left[2]]);
        samples.push([right[0], right[1], right[2]]);
    }

    if samples.is_empty() {
        return None;
    }

    // Quantize into 8-step buckets to find the dominant (mode) perimeter color
    let mut counts: HashMap<(u8, u8, u8), (usize, u64, u64, u64)> = HashMap::new();
    for s in &samples {
        let key = (s[0] >> 3, s[1] >> 3, s[2] >> 3);
        let entry = counts.entry(key).or_insert((0, 0, 0, 0));
        entry.0 += 1;
        entry.1 += s[0] as u64;
        entry.2 += s[1] as u64;
        entry.3 += s[2] as u64;
    }

    let (_, (best_cnt, sum_r, sum_g, sum_b)) = counts.into_iter().max_by_key(|(_, v)| v.0)?;
    if best_cnt * 100 < samples.len() * 35 {
        return None;
    }

    Some([
        (sum_r / best_cnt as u64) as u8,
        (sum_g / best_cnt as u64) as u8,
        (sum_b / best_cnt as u64) as u8,
    ])
}

/// Knock out empty background pixels so ONLY the actual redacted text / foreground content
/// is drawn — eliminating any dark/shifted rectangular box backdrop on UI & document screenshots.
fn knockout_uniform_background(processed: &mut RgbaImage, original: &RgbaImage, bg: [u8; 3]) {
    let color_diff = |p: &[u8; 4], bg: [u8; 3]| -> i32 {
        (p[0] as i32 - bg[0] as i32)
            .abs()
            .max((p[1] as i32 - bg[1] as i32).abs())
            .max((p[2] as i32 - bg[2] as i32).abs())
    };

    for (pp, op) in processed.pixels_mut().zip(original.pixels()) {
        let orig_d = color_diff(&op.0, bg);
        let proc_d = color_diff(&pp.0, bg);

        // If original pixel contains foreground content (text/icon), keep 100% opaque so it's fully redacted
        if orig_d >= 14 {
            pp[3] = 255;
            continue;
        }

        // Otherwise, alpha follows how much blurred foreground energy bled into this pixel
        let d = proc_d.max(orig_d);
        if d <= 6 {
            pp[3] = 0;
        } else if d < 18 {
            let t = (d - 6) as f32 / 12.0;
            let smooth = t * t * (3.0 - 2.0 * t);
            pp[3] = (255.0 * smooth).round().clamp(0.0, 255.0) as u8;
        } else {
            pp[3] = 255;
        }
    }
}

/// Fast lossless PNG encoding (CompressionType::Fast + NoFilter is ~8x faster than default)
pub fn encode_fast_png(rgba: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity((rgba.width() * rgba.height()) as usize);
    let encoder = PngEncoder::new_with_quality(&mut buf, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(rgba.as_raw(), rgba.width(), rgba.height(), image::ExtendedColorType::Rgba8)
        .map_err(|e| format!("PNG encode failed: {e}"))?;
    Ok(buf)
}

/// Fast JPEG encoding for AI vision upload
pub fn encode_jpeg_base64(rgba: &RgbaImage, quality: u8) -> Result<String, String> {
    let rgb = DynamicImage::ImageRgba8(rgba.clone()).to_rgb8();
    let mut buf = Cursor::new(Vec::with_capacity((rgba.width() * rgba.height() / 4) as usize));
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
    encoder
        .encode_image(&rgb)
        .map_err(|e| format!("JPEG encode failed: {e}"))?;
    Ok(BASE64.encode(buf.into_inner()))
}

impl CaptureStore {
    /// Capture ALL monitors concurrently in parallel threads (~25ms total regardless of monitor count).
    pub fn capture_all_screens(&self) -> Result<Vec<CapturedMonitor>, String> {
        let monitors = Monitor::all().map_err(|e| format!("Failed to list monitors: {e}"))?;
        if monitors.is_empty() {
            return Err("No monitors detected".into());
        }

        let results: Vec<Result<CapturedMonitor, String>> = std::thread::scope(|s| {
            let handles: Vec<_> = monitors
                .into_iter()
                .map(|m| {
                    s.spawn(move || {
                        let captured = m.capture_image().map_err(|e| {
                            format!("Screen capture failed (check Screen Recording permission): {e}")
                        })?;
                        let phys_w = captured.width();
                        let phys_h = captured.height();
                        let sf = (m.scale_factor().unwrap_or(1.0) as f64).max(1.0);
                        let raw_x = m.x().unwrap_or(0);
                        let raw_y = m.y().unwrap_or(0);

                        // On macOS, xcap x()/y() are already global logical points;
                        // on Windows/Linux, x()/y() are physical pixels.
                        #[cfg(target_os = "macos")]
                        let (log_x, log_y, phys_x, phys_y) = (
                            raw_x as f64,
                            raw_y as f64,
                            (raw_x as f64 * sf).round() as i32,
                            (raw_y as f64 * sf).round() as i32,
                        );
                        #[cfg(not(target_os = "macos"))]
                        let (log_x, log_y, phys_x, phys_y) = (
                            raw_x as f64 / sf,
                            raw_y as f64 / sf,
                            raw_x,
                            raw_y,
                        );

                        let log_w = (phys_w as f64) / sf;
                        let log_h = (phys_h as f64) / sf;

                        Ok(CapturedMonitor {
                            rgba: captured,
                            log_x,
                            log_y,
                            log_w,
                            log_h,
                            phys_x,
                            phys_y,
                            phys_w,
                            phys_h,
                            scale_factor: sf,
                        })
                    })
                })
                .collect();

            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_else(|_| Err("Capture thread panicked".into())))
                .collect()
        });

        let mut captured_list = Vec::with_capacity(results.len());
        for res in results {
            captured_list.push(res?);
        }

        *self.captured_monitors.lock() = captured_list.clone();
        Ok(captured_list)
    }

    /// High-performance targeted capture: ONLY captures monitor(s) intersecting `(gx, gy, gw, gh)`
    /// and directly returns the cropped RGBA buffer (used by scrolling capture for 50-70% less CPU/GPU work).
    pub fn capture_region_fast(
        &self,
        gx: f64,
        gy: f64,
        gw: f64,
        gh: f64,
    ) -> Result<RgbaImage, String> {
        let monitors = Monitor::all().map_err(|e| format!("Failed to list monitors: {e}"))?;
        if monitors.is_empty() {
            return Err("No monitors detected".into());
        }

        let gx2 = gx + gw.max(1.0);
        let gy2 = gy + gh.max(1.0);

        let target_monitors: Vec<Monitor> = monitors
            .into_iter()
            .filter(|m| {
                let sf = (m.scale_factor().unwrap_or(1.0) as f64).max(1.0);
                let raw_x = m.x().unwrap_or(0) as f64;
                let raw_y = m.y().unwrap_or(0) as f64;
                let raw_w = m.width().unwrap_or(0) as f64;
                let raw_h = m.height().unwrap_or(0) as f64;
                #[cfg(target_os = "macos")]
                let (lx, ly, lw, lh) = {
                    let _ = sf;
                    (raw_x, raw_y, raw_w, raw_h)
                };
                #[cfg(not(target_os = "macos"))]
                let (lx, ly, lw, lh) = (raw_x / sf, raw_y / sf, raw_w / sf, raw_h / sf);

                gx < lx + lw && gx2 > lx && gy < ly + lh && gy2 > ly
            })
            .collect();

        if target_monitors.is_empty() {
            return Err("Region outside monitor bounds".into());
        }

        let results: Vec<Result<CapturedMonitor, String>> = std::thread::scope(|s| {
            let handles: Vec<_> = target_monitors
                .into_iter()
                .map(|m| {
                    s.spawn(move || {
                        let captured = m.capture_image().map_err(|e| {
                            format!("Screen capture failed: {e}")
                        })?;
                        let phys_w = captured.width();
                        let phys_h = captured.height();
                        let sf = (m.scale_factor().unwrap_or(1.0) as f64).max(1.0);
                        let raw_x = m.x().unwrap_or(0);
                        let raw_y = m.y().unwrap_or(0);

                        #[cfg(target_os = "macos")]
                        let (log_x, log_y, phys_x, phys_y) = (
                            raw_x as f64,
                            raw_y as f64,
                            (raw_x as f64 * sf).round() as i32,
                            (raw_y as f64 * sf).round() as i32,
                        );
                        #[cfg(not(target_os = "macos"))]
                        let (log_x, log_y, phys_x, phys_y) = (
                            raw_x as f64 / sf,
                            raw_y as f64 / sf,
                            raw_x,
                            raw_y,
                        );

                        Ok(CapturedMonitor {
                            rgba: captured,
                            log_x,
                            log_y,
                            log_w: (phys_w as f64) / sf,
                            log_h: (phys_h as f64) / sf,
                            phys_x,
                            phys_y,
                            phys_w,
                            phys_h,
                            scale_factor: sf,
                        })
                    })
                })
                .collect();

            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_else(|_| Err("Capture thread panicked".into())))
                .collect()
        });

        let mut captured_list = Vec::with_capacity(results.len());
        for res in results {
            captured_list.push(res?);
        }
        *self.captured_monitors.lock() = captured_list;
        self.crop_global_region_raw(gx, gy, gw, gh)
    }

    pub fn store_pinned_rgba(&self, rgba: RgbaImage) -> PinnedImage {
        let width = rgba.width();
        let height = rgba.height();
        let id = Uuid::new_v4().to_string();

        let pinned = PinnedImage {
            id: id.clone(),
            rgba,
            width,
            height,
        };

        self.pinned_images.lock().insert(id, pinned.clone());
        pinned
    }

    /// Render a real pixel-accurate blur/mosaic patch for the given global rect & style.
    /// Automatically knocks out uniform background pixels so ONLY the actual content (text/icons)
    /// is redacted without leaving a dark/discolored rectangular box backdrop.
    pub fn render_blur_patch(
        &self,
        gx: f64,
        gy: f64,
        gw: f64,
        gh: f64,
        _pad: f64,
        style: &str,
        strength: u32,
    ) -> Result<String, String> {
        let base = self.crop_global_region_raw(gx, gy, gw, gh)?;
        let w = base.width().max(1);
        let h = base.height().max(1);

        let mut processed: RgbaImage = match style {
            "pixelate" => {
                // True area-averaged pixel mosaic using real underlying screenshot colors
                let block: u32 = match strength {
                    0..=2 => 10,
                    3..=5 => 18,
                    _ => 28,
                };
                let sw = (w / block).max(2);
                let sh = (h / block).max(2);
                let small = image::imageops::resize(&base, sw, sh, image::imageops::FilterType::Triangle);
                image::imageops::resize(&small, w, h, image::imageops::FilterType::Nearest)
            }
            _ => {
                let factor: u32 = if w > 400 || h > 400 { 3 } else { 2 };
                let sw = (w / factor).max(4);
                let sh = (h / factor).max(4);
                let sigma: f32 = match strength {
                    0..=2 => 4.0,
                    3..=5 => 7.5,
                    _ => 12.5,
                };
                let small = image::imageops::resize(&base, sw, sh, image::imageops::FilterType::Triangle);
                let blurred = image::imageops::blur(&small, sigma);
                image::imageops::resize(&blurred, w, h, image::imageops::FilterType::Triangle)
            }
        };

        // Knock out empty uniform background pixels so only the actual redacted content is drawn
        if let Some(bg) = detect_uniform_background(&base) {
            knockout_uniform_background(&mut processed, &base, bg);
        }

        let png_bytes = encode_fast_png(&processed)?;
        Ok(format!("data:image/png;base64,{}", BASE64.encode(&png_bytes)))
    }

    fn crop_global_region_raw(&self, gx: f64, gy: f64, gw: f64, gh: f64) -> Result<RgbaImage, String> {
        let monitors = self.captured_monitors.lock().clone();
        if monitors.is_empty() {
            return Err("No captured screens in memory".into());
        }

        let gx2 = gx + gw.max(1.0);
        let gy2 = gy + gh.max(1.0);

        let intersecting: Vec<&CapturedMonitor> = monitors
            .iter()
            .filter(|m| {
                let mx2 = m.log_x + m.log_w;
                let my2 = m.log_y + m.log_h;
                gx < mx2 && gx2 > m.log_x && gy < my2 && gy2 > m.log_y
            })
            .collect();

        if intersecting.is_empty() {
            return Err("Selection is outside all monitors".into());
        }

        if intersecting.len() == 1 {
            let m = intersecting[0];
            let sx = ((gx - m.log_x).max(0.0) * m.scale_factor).round() as u32;
            let sy = ((gy - m.log_y).max(0.0) * m.scale_factor).round() as u32;
            let sw = (gw.max(1.0) * m.scale_factor).round() as u32;
            let sh = (gh.max(1.0) * m.scale_factor).round() as u32;

            let safe_x = sx.min(m.phys_w.saturating_sub(1));
            let safe_y = sy.min(m.phys_h.saturating_sub(1));
            let safe_w = sw.max(1).min(m.phys_w.saturating_sub(safe_x));
            let safe_h = sh.max(1).min(m.phys_h.saturating_sub(safe_y));
            Ok(image::imageops::crop_imm(&m.rgba, safe_x, safe_y, safe_w, safe_h).to_image())
        } else {
            let out_sf = intersecting
                .iter()
                .map(|m| m.scale_factor)
                .fold(1.0_f64, f64::max);
            let out_w = (gw.max(1.0) * out_sf).round().max(1.0) as u32;
            let out_h = (gh.max(1.0) * out_sf).round().max(1.0) as u32;
            let mut canvas = RgbaImage::new(out_w, out_h);

            for m in intersecting {
                let ix1 = gx.max(m.log_x);
                let iy1 = gy.max(m.log_y);
                let ix2 = gx2.min(m.log_x + m.log_w);
                let iy2 = gy2.min(m.log_y + m.log_h);
                if ix2 <= ix1 || iy2 <= iy1 {
                    continue;
                }

                let src_x = ((ix1 - m.log_x) * m.scale_factor).round() as u32;
                let src_y = ((iy1 - m.log_y) * m.scale_factor).round() as u32;
                let src_w = ((ix2 - ix1) * m.scale_factor).round().max(1.0) as u32;
                let src_h = ((iy2 - iy1) * m.scale_factor).round().max(1.0) as u32;

                let safe_sx = src_x.min(m.phys_w.saturating_sub(1));
                let safe_sy = src_y.min(m.phys_h.saturating_sub(1));
                let safe_sw = src_w.min(m.phys_w.saturating_sub(safe_sx)).max(1);
                let safe_sh = src_h.min(m.phys_h.saturating_sub(safe_sy)).max(1);

                let slice = image::imageops::crop_imm(&m.rgba, safe_sx, safe_sy, safe_sw, safe_sh).to_image();

                let dst_x = ((ix1 - gx) * out_sf).round() as i64;
                let dst_y = ((iy1 - gy) * out_sf).round() as i64;
                let dst_w = ((ix2 - ix1) * out_sf).round().max(1.0) as u32;
                let dst_h = ((iy2 - iy1) * out_sf).round().max(1.0) as u32;

                let fitted = if slice.width() != dst_w || slice.height() != dst_h {
                    image::imageops::resize(&slice, dst_w, dst_h, image::imageops::FilterType::Triangle)
                } else {
                    slice
                };
                image::imageops::overlay(&mut canvas, &fitted, dst_x, dst_y);
            }
            Ok(canvas)
        }
    }

    /// Crop any rectangle in global logical desktop coordinates — seamlessly spans 1 or N monitors
    /// (including mixed-DPI setups like Retina 2x + external 1x monitors).
    pub fn crop_global_region(
        &self,
        gx: f64,
        gy: f64,
        gw: f64,
        gh: f64,
        overlay_data_url: Option<&str>,
    ) -> Result<PinnedImage, String> {
        let mut output = self.crop_global_region_raw(gx, gy, gw, gh)?;

        // Composite transparent annotation overlay if user drew annotations
        if let Some(data_url) = overlay_data_url {
            let raw_b64 = data_url
                .split_once(',')
                .map(|(_, b)| b)
                .unwrap_or(data_url);
            if let Ok(bytes) = BASE64.decode(raw_b64) {
                if let Ok(overlay_img) = image::load_from_memory(&bytes) {
                    let ow = output.width();
                    let oh = output.height();
                    let overlay_rgba = if overlay_img.width() != ow || overlay_img.height() != oh {
                        image::imageops::resize(
                            &overlay_img.to_rgba8(),
                            ow,
                            oh,
                            image::imageops::FilterType::Triangle,
                        )
                    } else {
                        overlay_img.to_rgba8()
                    };
                    image::imageops::overlay(&mut output, &overlay_rgba, 0, 0);
                }
            }
        }

        Ok(self.store_pinned_rgba(output))
    }

    pub fn get_pinned(&self, id: &str) -> Option<PinnedImage> {
        self.pinned_images.lock().get(id).cloned()
    }

    pub fn get_pinned_payload(&self, id: &str) -> Result<PinnedImagePayload, String> {
        let img = self
            .get_pinned(id)
            .ok_or_else(|| "Pinned image not found".to_string())?;
        let png_bytes = encode_fast_png(&img.rgba)?;
        let image_data_url = format!("data:image/png;base64,{}", BASE64.encode(&png_bytes));
        Ok(PinnedImagePayload {
            id: img.id,
            image_data_url,
            width: img.width,
            height: img.height,
        })
    }

    pub fn remove_pinned(&self, id: &str) {
        self.pinned_images.lock().remove(id);
    }

    /// Enumerate visible on-screen windows in front-to-back Z-order (native CGWindowList / EnumWindows)
    pub fn snapshot_visible_windows(&self, monitors: &[CapturedMonitor]) -> Vec<WindowRectInfo> {
        #[cfg(target_os = "macos")]
        {
            use std::ffi::{c_char, CStr};
            extern "C" {
                fn transshotx_macos_list_visible_windows_json() -> *mut c_char;
                fn transshotx_free_cstring(ptr: *mut c_char);
            }
            let _ = monitors;
            let out: Vec<WindowRectInfo> = unsafe {
                let ptr = transshotx_macos_list_visible_windows_json();
                if ptr.is_null() {
                    Vec::new()
                } else {
                    let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
                    transshotx_free_cstring(ptr);
                    serde_json::from_str::<Vec<WindowRectInfo>>(&s).unwrap_or_default()
                }
            };
            *self.visible_windows.lock() = out.clone();
            return out;
        }

        #[cfg(not(target_os = "macos"))]
        {
            let mut out = Vec::new();
            let Ok(wins) = XcapWindow::all() else {
                return out;
            };

            for w in wins {
                if w.is_minimized().unwrap_or(false) {
                    continue;
                }
                let title = w.title().unwrap_or_default();
                let app_name = w.app_name().unwrap_or_default();

                if title == "TransShotX Capture" || title == "TransShotX Scroll Capture" {
                    continue;
                }

                let raw_x = w.x().unwrap_or(0) as f64;
                let raw_y = w.y().unwrap_or(0) as f64;
                let raw_w = w.width().unwrap_or(0) as f64;
                let raw_h = w.height().unwrap_or(0) as f64;

                if raw_w < 40.0 || raw_h < 40.0 {
                    continue;
                }

                // Convert physical window bounds to logical desktop coordinates using the containing monitor's DPI
                let cx = raw_x + raw_w / 2.0;
                let cy = raw_y + raw_h / 2.0;
                let sf = monitors
                    .iter()
                    .find(|m| {
                        cx >= m.phys_x as f64
                            && cx < (m.phys_x as f64 + m.phys_w as f64)
                            && cy >= m.phys_y as f64
                            && cy < (m.phys_y as f64 + m.phys_h as f64)
                    })
                    .map(|m| m.scale_factor)
                    .unwrap_or(1.0);
                let (lx, ly, lw, lh) = (raw_x / sf, raw_y / sf, raw_w / sf, raw_h / sf);

                out.push(WindowRectInfo {
                    x: lx,
                    y: ly,
                    w: lw,
                    h: lh,
                    title,
                    app_name,
                });
            }

            *self.visible_windows.lock() = out.clone();
            out
        }
    }

    pub fn clear_captured_screens(&self) {
        self.captured_monitors.lock().clear();
        self.visible_windows.lock().clear();
    }
}
