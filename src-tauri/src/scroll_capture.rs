use crate::capture::{CaptureStore, GlobalRect};
use image::RgbaImage;
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

const MAX_STITCHED_HEIGHT: u32 = 24_000;
static SCROLL_LOOP_SESSION_ID: AtomicU64 = AtomicU64::new(0);

/// Growable row-major RGBA buffer so vertical stitching is O(1) amortized `memcpy`
/// instead of reallocating and pixel-copying the entire tall image on every frame.
pub struct StitchedBuffer {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl StitchedBuffer {
    fn from_image(img: &RgbaImage) -> Self {
        Self {
            width: img.width(),
            height: img.height(),
            data: img.as_raw().clone(),
        }
    }

    fn append_stitched(&mut self, last_frame_h: u32, curr: &RgbaImage, cut_prev_y: u32, cut_curr_y: u32) {
        if curr.width() != self.width {
            return;
        }
        let row_bytes = (self.width as usize) * 4;
        let base_keep_h = self
            .height
            .saturating_sub(last_frame_h)
            .saturating_add(cut_prev_y)
            .min(self.height);
        let max_append = MAX_STITCHED_HEIGHT.saturating_sub(base_keep_h);
        let append_h = curr.height().saturating_sub(cut_curr_y).min(max_append);
        if append_h == 0 {
            return;
        }

        // Truncate trailing overlap rows in-place and memcpy only the new bottom strip
        self.data.truncate((base_keep_h as usize) * row_bytes);
        let src_start = (cut_curr_y as usize) * row_bytes;
        let src_end = ((cut_curr_y + append_h) as usize) * row_bytes;
        let curr_raw = curr.as_raw();
        if src_end <= curr_raw.len() {
            self.data.extend_from_slice(&curr_raw[src_start..src_end]);
            self.height = base_keep_h + append_h;
        }
    }

    fn into_image(self) -> Option<RgbaImage> {
        RgbaImage::from_raw(self.width, self.height, self.data)
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScrollProgressEvent {
    pub width: u32,
    pub height: u32,
    pub frames: u32,
}

pub struct ScrollCaptureState {
    pub active: Arc<AtomicBool>,
    pub stitched: Arc<Mutex<Option<StitchedBuffer>>>,
    pub frames: Arc<AtomicU32>,
}

impl Default for ScrollCaptureState {
    fn default() -> Self {
        Self {
            active: Arc::new(AtomicBool::new(false)),
            stitched: Arc::new(Mutex::new(None)),
            frames: Arc::new(AtomicU32::new(0)),
        }
    }
}

/// Fast coarse difference check to skip identical frames when the user pauses scrolling
fn frames_nearly_identical(a: &RgbaImage, b: &RgbaImage) -> bool {
    if a.width() != b.width() || a.height() != b.height() {
        return false;
    }
    let w = a.width();
    let h = a.height();
    let x_start = (w as f32 * 0.06) as u32;
    let x_end = (w as f32 * 0.92) as u32;
    let y_start = (h as f32 * 0.10) as u32;
    let y_end = (h as f32 * 0.90) as u32;
    if x_end <= x_start || y_end <= y_start {
        return false;
    }

    let step_x = ((x_end - x_start) / 16).max(1);
    let step_y = ((y_end - y_start) / 12).max(1);
    let mut diff_sum: u64 = 0;
    let mut count: u64 = 0;

    let mut y = y_start;
    while y < y_end {
        let mut x = x_start;
        while x < x_end {
            let pa = a.get_pixel(x, y);
            let pb = b.get_pixel(x, y);
            diff_sum += (pa[0] as i32 - pb[0] as i32).unsigned_abs() as u64
                + (pa[1] as i32 - pb[1] as i32).unsigned_abs() as u64
                + (pa[2] as i32 - pb[2] as i32).unsigned_abs() as u64;
            count += 3;
            x += step_x;
        }
        y += step_y;
    }

    count > 0 && (diff_sum as f64 / count as f64) < 1.2
}

/// Compute horizontal edge energy of a row (ignoring left/right scrollbar margins)
/// so we pick a content-rich template strip rather than a blank white/solid strip.
fn row_energy(img: &RgbaImage, y: u32, x0: u32, x1: u32) -> u64 {
    let mut energy: u64 = 0;
    let step = ((x1 - x0) / 80).max(1);
    let mut prev = img.get_pixel(x0, y);
    let mut x = x0 + step;
    while x < x1 {
        let cur = img.get_pixel(x, y);
        energy += (cur[0] as i32 - prev[0] as i32).unsigned_abs() as u64
            + (cur[1] as i32 - prev[1] as i32).unsigned_abs() as u64
            + (cur[2] as i32 - prev[2] as i32).unsigned_abs() as u64;
        prev = cur;
        x += step;
    }
    energy
}

/// Industry-standard 2-stage coarse-to-fine strip template matching (Shottr / PixPin style).
/// Returns `Some((cut_prev_y, cut_curr_y))` where rows `0..cut_prev_y` of `prev` connect seamlessly
/// to rows `cut_curr_y..curr.height()` of `curr`, meaning `dy = cut_prev_y - cut_curr_y` new pixels scrolled in.
fn find_stitch_seam(prev: &RgbaImage, curr: &RgbaImage) -> Option<(u32, u32)> {
    let w = prev.width().min(curr.width());
    let h = prev.height().min(curr.height());
    if w < 40 || h < 60 {
        return None;
    }

    // Trim outer 6% left & 8% right to ignore scrollbars and window edges
    let x0 = (w as f32 * 0.06) as u32;
    let x1 = (w as f32 * 0.92) as u32;
    if x1 <= x0 + 16 {
        return None;
    }

    let strip_h: u32 = 24.min(h / 5).max(12);
    // Search for the most texture-rich template strip in the lower half of `prev`
    // (avoiding bottom 6% in case of sticky footers / status bars)
    let tpl_min_y = (h as f32 * 0.45) as u32;
    let tpl_max_y = (h as f32 * 0.92).min((h - strip_h) as f32) as u32;
    if tpl_max_y <= tpl_min_y {
        return None;
    }

    let mut best_tpl_y = tpl_max_y.saturating_sub(strip_h);
    let mut best_energy: u64 = 0;
    let mut cand_y = tpl_min_y;
    while cand_y + strip_h <= tpl_max_y {
        let e = row_energy(prev, cand_y, x0, x1)
            + row_energy(prev, cand_y + strip_h / 2, x0, x1)
            + row_energy(prev, cand_y + strip_h - 1, x0, x1);
        if e > best_energy {
            best_energy = e;
            best_tpl_y = cand_y;
        }
        cand_y += 6;
    }

    // If the region has almost no horizontal texture at all, fall back to lower-middle strip
    let coarse_step_x = ((x1 - x0) / 48).max(1);
    let fine_step_x = ((x1 - x0) / 160).max(1);

    // A downward scroll moves content UPWARD in `curr`, so `matched_y < best_tpl_y`
    let search_max_y = best_tpl_y.saturating_sub(4);
    let mut best_curr_y: Option<u32> = None;
    let mut best_mad: f64 = f64::INFINITY;

    for cy in 0..=search_max_y {
        // Stage 1: fast coarse check on 3 rows of the strip
        let mut coarse_diff: u64 = 0;
        let mut coarse_cnt: u64 = 0;
        for dy in [0, strip_h / 2, strip_h - 1] {
            let mut x = x0;
            while x < x1 {
                let pa = prev.get_pixel(x, best_tpl_y + dy);
                let pb = curr.get_pixel(x, cy + dy);
                coarse_diff += (pa[0] as i32 - pb[0] as i32).unsigned_abs() as u64
                    + (pa[1] as i32 - pb[1] as i32).unsigned_abs() as u64
                    + (pa[2] as i32 - pb[2] as i32).unsigned_abs() as u64;
                coarse_cnt += 3;
                x += coarse_step_x;
            }
        }
        let coarse_mad = coarse_diff as f64 / coarse_cnt.max(1) as f64;
        if coarse_mad > 14.0 || coarse_mad >= best_mad + 3.0 {
            continue;
        }

        // Stage 2: fine verification across the entire 24px strip
        let mut fine_diff: u64 = 0;
        let mut fine_cnt: u64 = 0;
        for dy in (0..strip_h).step_by(2) {
            let mut x = x0;
            while x < x1 {
                let pa = prev.get_pixel(x, best_tpl_y + dy);
                let pb = curr.get_pixel(x, cy + dy);
                fine_diff += (pa[0] as i32 - pb[0] as i32).unsigned_abs() as u64
                    + (pa[1] as i32 - pb[1] as i32).unsigned_abs() as u64
                    + (pa[2] as i32 - pb[2] as i32).unsigned_abs() as u64;
                fine_cnt += 3;
                x += fine_step_x;
            }
        }
        let fine_mad = fine_diff as f64 / fine_cnt.max(1) as f64;
        if fine_mad < best_mad {
            best_mad = fine_mad;
            best_curr_y = Some(cy);
        }
    }

    // Accept only confident matches (MAD < 6.5 out of 255)
    let matched_cy = best_curr_y?;
    if best_mad > 6.5 {
        return None;
    }

    let cut_prev_y = best_tpl_y + strip_h;
    let cut_curr_y = matched_cy + strip_h;
    if cut_prev_y <= cut_curr_y {
        return None;
    }
    Some((cut_prev_y, cut_curr_y))
}

/// Start live background scrolling capture & real-time overlap stitching for the selected global region.
pub fn start_scroll_loop(
    app: AppHandle,
    region: GlobalRect,
    state: ScrollCaptureStateHandles,
) {
    let loop_sid = SCROLL_LOOP_SESSION_ID.fetch_add(1, Ordering::SeqCst) + 1;
    state.active.store(true, Ordering::SeqCst);
    state.frames.store(0, Ordering::SeqCst);
    *state.stitched.lock() = None;

    std::thread::spawn(move || {
        // Give the overlay window ~100ms to settle into scroll-mask mode before capturing frame #1
        std::thread::sleep(std::time::Duration::from_millis(100));

        let local_store = CaptureStore::default();
        let mut last_frame: Option<RgbaImage> = None;

        while state.active.load(Ordering::SeqCst)
            && SCROLL_LOOP_SESSION_ID.load(Ordering::SeqCst) == loop_sid
        {
            if let Ok(frame) = local_store.capture_region_fast(region.x, region.y, region.w, region.h) {
                if !state.active.load(Ordering::SeqCst)
                    || SCROLL_LOOP_SESSION_ID.load(Ordering::SeqCst) != loop_sid
                {
                    break;
                }

                match &last_frame {
                    None => {
                        let w = frame.width();
                        let h = frame.height();
                        *state.stitched.lock() = Some(StitchedBuffer::from_image(&frame));
                        last_frame = Some(frame);
                        state.frames.store(1, Ordering::SeqCst);
                        let _ = app.emit_to(
                            "scroll-hud",
                            "scroll-capture-progress",
                            ScrollProgressEvent {
                                width: w,
                                height: h,
                                frames: 1,
                            },
                        );
                    }
                    Some(prev) => {
                        if !frames_nearly_identical(prev, &frame) {
                            if let Some((cut_prev_y, cut_curr_y)) = find_stitch_seam(prev, &frame) {
                                let mut guard = state.stitched.lock();
                                if let Some(ref mut cur_stitched) = *guard {
                                    if cur_stitched.height < MAX_STITCHED_HEIGHT {
                                        cur_stitched.append_stitched(
                                            prev.height(),
                                            &frame,
                                            cut_prev_y,
                                            cut_curr_y,
                                        );
                                        let w = cur_stitched.width;
                                        let h = cur_stitched.height;
                                        let f = state.frames.fetch_add(1, Ordering::SeqCst) + 1;
                                        let _ = app.emit_to(
                                            "scroll-hud",
                                            "scroll-capture-progress",
                                            ScrollProgressEvent {
                                                width: w,
                                                height: h,
                                                frames: f,
                                            },
                                        );
                                        last_frame = Some(frame);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            std::thread::sleep(std::time::Duration::from_millis(120));
        }
    });
}

#[derive(Clone)]
pub struct ScrollCaptureStateHandles {
    pub active: Arc<AtomicBool>,
    pub stitched: Arc<Mutex<Option<StitchedBuffer>>>,
    pub frames: Arc<AtomicU32>,
}

impl ScrollCaptureState {
    pub fn handles(&self) -> ScrollCaptureStateHandles {
        ScrollCaptureStateHandles {
            active: self.active.clone(),
            stitched: self.stitched.clone(),
            frames: self.frames.clone(),
        }
    }

    pub fn stop_and_take(&self) -> Option<RgbaImage> {
        self.active.store(false, Ordering::SeqCst);
        self.stitched.lock().take().and_then(|b| b.into_image())
    }

    pub fn cancel(&self) {
        self.active.store(false, Ordering::SeqCst);
        *self.stitched.lock() = None;
        self.frames.store(0, Ordering::SeqCst);
    }
}
