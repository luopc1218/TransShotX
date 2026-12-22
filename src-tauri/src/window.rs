use crate::capture::{CapturedMonitor, GlobalRect, OverlayMonitorInfo, WindowRectInfo};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
#[cfg(target_os = "macos")]
use tauri::{ActivationPolicy, LogicalPosition, LogicalSize, TitleBarStyle};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

static OVERLAY_SESSION_ID: AtomicU64 = AtomicU64::new(0);
static SCROLL_MASK_ACTIVE: AtomicBool = AtomicBool::new(false);
static SCROLL_IS_PASSTHROUGH: AtomicBool = AtomicBool::new(false);
static SCROLL_PASSTHROUGH_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
static OVERLAY_BOUNDS_CACHE: Lazy<Mutex<HashMap<String, (i32, i32, u32, u32)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
extern "C" {
    fn transshotx_macos_set_window_capture_excluded(ns_window_ptr: *mut std::ffi::c_void, excluded: bool);
    fn transshotx_macos_set_scroll_monitor_active(active: bool);
    fn transshotx_macos_last_scroll_ms() -> i64;
}

pub fn set_window_capture_excluded(win: &tauri::WebviewWindow, excluded: bool) {
    #[cfg(target_os = "macos")]
    {
        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || unsafe {
            if let Ok(ns_win) = win_clone.ns_window() {
                if !ns_win.is_null() {
                    transshotx_macos_set_window_capture_excluded(
                        ns_win as *mut std::ffi::c_void,
                        excluded,
                    );
                }
            }
        });
    }
    #[cfg(target_os = "windows")]
    {
        #[link(name = "user32")]
        extern "system" {
            fn SetWindowDisplayAffinity(hwnd: isize, affinity: u32) -> i32;
        }
        if let Ok(hwnd) = win.hwnd() {
            // WDA_EXCLUDEFROMCAPTURE = 0x11, WDA_NONE = 0x00
            unsafe {
                let _ = SetWindowDisplayAffinity(hwnd.0 as isize, if excluded { 0x11 } else { 0x00 });
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (win, excluded);
    }
}

pub fn current_overlay_session_id() -> u64 {
    OVERLAY_SESSION_ID.load(Ordering::SeqCst)
}

/// Industry-standard macOS overlay window elevation (CleanShot X / Shottr / Snipaste):
/// - `setLevel: 1000` (NSScreenSaverWindowLevel) places the capture mask strictly ABOVE macOS Menu Bar (24) and Dock (20)
/// - `setCollectionBehavior: CanJoinAllSpaces | Stationary | FullScreenAuxiliary` allows capturing over full-screen Spaces/games
/// - `setAcceptsMouseMovedEvents: YES` ensures live mousemove events flow immediately
#[cfg(target_os = "macos")]
pub fn configure_macos_overlay_window(win: &tauri::WebviewWindow, activate_app: bool) {
    use std::ffi::{c_char, c_void};

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    extern "C" {
        fn transshotx_macos_focus_overlay_webview(ns_window_ptr: *mut c_void);
    }

    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        type MsgSendId = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
        type MsgSendBool = unsafe extern "C" fn(*mut c_void, *mut c_void, bool);
        type MsgSendIsize = unsafe extern "C" fn(*mut c_void, *mut c_void, isize);
        type MsgSendUsize = unsafe extern "C" fn(*mut c_void, *mut c_void, usize);

        let send_id: MsgSendId = std::mem::transmute(objc_msgSend as *const ());
        let send_bool: MsgSendBool = std::mem::transmute(objc_msgSend as *const ());
        let send_isize: MsgSendIsize = std::mem::transmute(objc_msgSend as *const ());
        let send_usize: MsgSendUsize = std::mem::transmute(objc_msgSend as *const ());

        if activate_app {
            let ns_app_cls = objc_getClass(b"NSApplication\0".as_ptr() as *const c_char);
            let shared_sel = sel_registerName(b"sharedApplication\0".as_ptr() as *const c_char);
            let ns_app = send_id(ns_app_cls, shared_sel);
            if !ns_app.is_null() {
                let activate_sel =
                    sel_registerName(b"activateIgnoringOtherApps:\0".as_ptr() as *const c_char);
                send_bool(ns_app, activate_sel, true);
            }
        }

        if let Ok(ns_win) = win_clone.ns_window() {
            let ns_win = ns_win as *mut c_void;
            if !ns_win.is_null() {
                // NSScreenSaverWindowLevel (1000) > NSMainMenuWindowLevel (24) > NSDockWindowLevel (20)
                let level_sel = sel_registerName(b"setLevel:\0".as_ptr() as *const c_char);
                send_isize(ns_win, level_sel, 1000);

                // CanJoinAllSpaces (1<<0) | Stationary (1<<4) | FullScreenAuxiliary (1<<8)
                let behavior_sel =
                    sel_registerName(b"setCollectionBehavior:\0".as_ptr() as *const c_char);
                send_usize(ns_win, behavior_sel, (1 << 0) | (1 << 4) | (1 << 8));

                let mouse_moved_sel =
                    sel_registerName(b"setAcceptsMouseMovedEvents:\0".as_ptr() as *const c_char);
                send_bool(ns_win, mouse_moved_sel, true);

                if activate_app {
                    transshotx_macos_focus_overlay_webview(ns_win);
                }
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn configure_macos_overlay_window(win: &tauri::WebviewWindow, activate_app: bool) {
    if activate_app {
        let _ = win.set_focus();
    }
}

#[cfg(target_os = "macos")]
pub fn elevate_macos_window_level(win: &tauri::WebviewWindow, level: isize) {
    use std::ffi::{c_char, c_void};

    #[link(name = "objc")]
    extern "C" {
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        type MsgSendIsize = unsafe extern "C" fn(*mut c_void, *mut c_void, isize);
        type MsgSendUsize = unsafe extern "C" fn(*mut c_void, *mut c_void, usize);
        let send_isize: MsgSendIsize = std::mem::transmute(objc_msgSend as *const ());
        let send_usize: MsgSendUsize = std::mem::transmute(objc_msgSend as *const ());
        if let Ok(ns_win) = win_clone.ns_window() {
            let ns_win = ns_win as *mut c_void;
            if !ns_win.is_null() {
                let level_sel = sel_registerName(b"setLevel:\0".as_ptr() as *const c_char);
                send_isize(ns_win, level_sel, level);
                let behavior_sel =
                    sel_registerName(b"setCollectionBehavior:\0".as_ptr() as *const c_char);
                send_usize(ns_win, behavior_sel, (1 << 0) | (1 << 4) | (1 << 8));
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn elevate_macos_window_level(_win: &tauri::WebviewWindow, _level: isize) {}

/// Dynamic macOS ActivationPolicy (CleanShot X / Raycast / Bob pattern):
/// - Regular while any main/feature window (settings, pin, quick-chat, quick-translate, ocr-result)
///   is visible so macOS Mission Control, Stage Manager, Cmd+Tab, and Window Tiling recognize it.
/// - Accessory as soon as all feature windows are hidden/closed so it stays a pure menu-bar app.
pub fn sync_macos_activation_policy(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let has_feature_win = app.webview_windows().iter().any(|(label, win)| {
            let is_feature = label == "settings"
                || label == "quick-translate"
                || label == "quick-chat"
                || label == "ocr-result"
                || label.starts_with("pin-");
            is_feature && win.is_visible().unwrap_or(false)
        });
        let policy = if has_feature_win {
            ActivationPolicy::Regular
        } else {
            ActivationPolicy::Accessory
        };
        let _ = app.set_activation_policy(policy);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

pub fn activate_macos_overlay_window(win: &tauri::WebviewWindow) {
    configure_macos_overlay_window(win, true);
}

/// Pre-warm one hidden overlay window per available monitor at startup so cross-screen capture opens in <30ms
pub fn prewarm_overlay_windows(app: &AppHandle) {
    let monitors = app.available_monitors().unwrap_or_default();
    let count = monitors.len().max(1);
    for (idx, m) in monitors.into_iter().enumerate() {
        let label = format!("overlay-{idx}");
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let sf = m.scale_factor().max(1.0);
        let s = m.size();
        let p = m.position();
        let _ = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::App(format!("/?window=overlay&idx={idx}").into()),
        )
        .title("TransShotX Capture")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .inner_size((s.width as f64) / sf, (s.height as f64) / sf)
        .position((p.x as f64) / sf, (p.y as f64) / sf)
        .build();
    }
    if count == 0 && app.get_webview_window("overlay-0").is_none() {
        let _ = WebviewWindowBuilder::new(
            app,
            "overlay-0",
            WebviewUrl::App("/?window=overlay&idx=0".into()),
        )
        .title("TransShotX Capture")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .inner_size(1440.0, 900.0)
        .build();
    }
}

pub fn show_all_overlay_windows(
    app: &AppHandle,
    monitors: &[CapturedMonitor],
    windows: &[WindowRectInfo],
    active_idx: usize,
    cursor_global: Option<(f64, f64)>,
    initial_selection: Option<GlobalRect>,
) -> Result<u64, String> {
    let session_id = OVERLAY_SESSION_ID.fetch_add(1, Ordering::SeqCst) + 1;
    let clamped_active = active_idx.min(monitors.len().saturating_sub(1));

    // Show non-active monitors first and the active monitor under the cursor LAST
    // so the active overlay always ends up as the OS key window (Space/Esc/C work on first press!).
    let mut order: Vec<usize> = Vec::with_capacity(monitors.len());
    if !monitors.is_empty() {
        for i in 0..monitors.len() {
            if i != clamped_active {
                order.push(i);
            }
        }
        order.push(clamped_active);
    }

    let mut bounds_cache = OVERLAY_BOUNDS_CACHE.lock();

    for idx in order {
        let m = &monitors[idx];
        let label = format!("overlay-{idx}");
        let local_cursor = cursor_global.and_then(|(cx, cy)| {
            if cx >= m.log_x && cx < (m.log_x + m.log_w) && cy >= m.log_y && cy < (m.log_y + m.log_h)
            {
                Some((cx - m.log_x, cy - m.log_y))
            } else {
                None
            }
        });

        let info = OverlayMonitorInfo {
            session_id,
            index: idx,
            log_x: m.log_x,
            log_y: m.log_y,
            log_w: m.log_w,
            log_h: m.log_h,
            scale_factor: m.scale_factor,
            initial_cursor: local_cursor,
            initial_selection: initial_selection.clone(),
            windows: windows.to_vec(),
        };

        let target_bounds = {
            #[cfg(target_os = "macos")]
            {
                (
                    m.log_x.round() as i32,
                    m.log_y.round() as i32,
                    m.log_w.round() as u32,
                    m.log_h.round() as u32,
                )
            }
            #[cfg(not(target_os = "macos"))]
            {
                (m.phys_x, m.phys_y, m.phys_w, m.phys_h)
            }
        };

        if let Some(win) = app.get_webview_window(&label) {
            // Skip redundant OS set_position/set_size when monitor geometry hasn't changed (~25ms saved)
            if bounds_cache.get(&label).copied() != Some(target_bounds) {
                #[cfg(target_os = "macos")]
                {
                    let _ = win.set_position(LogicalPosition::new(m.log_x, m.log_y));
                    let _ = win.set_size(LogicalSize::new(m.log_w, m.log_h));
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = win.set_position(PhysicalPosition::new(m.phys_x, m.phys_y));
                    let _ = win.set_size(PhysicalSize::new(m.phys_w, m.phys_h));
                }
                bounds_cache.insert(label.clone(), target_bounds);
            }
            let _ = app.emit_to(&label, "overlay-open", &info);
            let _ = win.show();
            configure_macos_overlay_window(&win, idx == clamped_active);
            if idx == clamped_active {
                let _ = win.set_focus();
            }
        } else {
            let win = WebviewWindowBuilder::new(
                app,
                &label,
                WebviewUrl::App(format!("/?window=overlay&idx={idx}").into()),
            )
            .title("TransShotX Capture")
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .inner_size(m.log_w, m.log_h)
            .position(m.log_x, m.log_y)
            .focused(idx == clamped_active)
            .build()
            .map_err(|e| format!("Failed to open overlay-{idx}: {e}"))?;
            bounds_cache.insert(label.clone(), target_bounds);
            let _ = win.set_ignore_cursor_events(false);
            let _ = app.emit_to(&label, "overlay-open", &info);
            let _ = win.show();
            configure_macos_overlay_window(&win, idx == clamped_active);
            if idx == clamped_active {
                let _ = win.set_focus();
            }
        }
    }

    Ok(session_id)
}

/// Keep the dim mask around the selected capture region during scrolling capture:
/// - Overlay stays shielded (`ignore_cursor_events = false`) so clicking or double-clicking
///   NEVER hits the underlying page, and double-click finishes & copies to clipboard.
/// - Excluded from OS screen capture (`NSWindowSharingNone` / `WDA_EXCLUDEFROMCAPTURE`) so
///   the captured frames are 100% raw, untouched pixels.
/// - On wheel/trackpad scroll, temporarily enables click-through for 260ms (extended live
///   via macOS global scroll monitor) so native scrolling flows smoothly without Accessibility permission.
pub fn enter_scroll_mask_mode(app: &AppHandle, gx: f64, gy: f64, gw: f64, gh: f64) {
    let rect = GlobalRect {
        x: gx,
        y: gy,
        w: gw,
        h: gh,
    };
    SCROLL_MASK_ACTIVE.store(true, Ordering::SeqCst);
    SCROLL_IS_PASSTHROUGH.store(false, Ordering::SeqCst);
    SCROLL_PASSTHROUGH_UNTIL_MS.store(0, Ordering::SeqCst);

    #[cfg(target_os = "macos")]
    unsafe {
        transshotx_macos_set_scroll_monitor_active(true);
    }

    let _ = app.emit("overlay-scroll-mode", &rect);
    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") {
            set_window_capture_excluded(&win, true);
            let _ = win.set_ignore_cursor_events(false);
        }
    }

    let app_clone = app.clone();
    std::thread::spawn(move || {
        while SCROLL_MASK_ACTIVE.load(Ordering::SeqCst) {
            let now = now_unix_ms();
            let until = SCROLL_PASSTHROUGH_UNTIL_MS.load(Ordering::SeqCst);
            #[cfg(target_os = "macos")]
            let recent_os_scroll = unsafe {
                let age = transshotx_macos_last_scroll_ms();
                age >= 0 && age < 260
            };
            #[cfg(not(target_os = "macos"))]
            let recent_os_scroll = false;

            let want_passthrough = now < until || recent_os_scroll;
            let cur = SCROLL_IS_PASSTHROUGH.load(Ordering::SeqCst);
            if want_passthrough != cur {
                SCROLL_IS_PASSTHROUGH.store(want_passthrough, Ordering::SeqCst);
                for (label, win) in app_clone.webview_windows() {
                    if label.starts_with("overlay-") {
                        let _ = win.set_ignore_cursor_events(want_passthrough);
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(35));
        }
    });
}

pub fn pulse_scroll_mask_passthrough(app: &AppHandle) {
    if !SCROLL_MASK_ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    SCROLL_PASSTHROUGH_UNTIL_MS.store(now_unix_ms() + 280, Ordering::SeqCst);
    if !SCROLL_IS_PASSTHROUGH.swap(true, Ordering::SeqCst) {
        for (label, win) in app.webview_windows() {
            if label.starts_with("overlay-") {
                let _ = win.set_ignore_cursor_events(true);
            }
        }
    }
}

pub fn hide_all_overlay_windows(app: &AppHandle) {
    SCROLL_MASK_ACTIVE.store(false, Ordering::SeqCst);
    SCROLL_IS_PASSTHROUGH.store(false, Ordering::SeqCst);
    SCROLL_PASSTHROUGH_UNTIL_MS.store(0, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    unsafe {
        transshotx_macos_set_scroll_monitor_active(false);
    }

    let _ = app.emit("overlay-close", ());
    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") {
            set_window_capture_excluded(&win, false);
            let _ = win.set_ignore_cursor_events(false);
            let _ = win.hide();
        }
    }
}

pub fn open_pin_window(
    app: &AppHandle,
    image_id: &str,
    img_width: u32,
    img_height: u32,
    auto_translate: bool,
    no_activate: bool,
) -> Result<String, String> {
    let label = format!("pin-{}", &image_id[..8.min(image_id.len())]);
    let url = format!(
        "/?window=pin&id={}&auto={}",
        image_id,
        if auto_translate { "1" } else { "0" }
    );

    let base_w = (img_width as f64).clamp(360.0, 680.0);
    let base_h = (img_height as f64).clamp(240.0, 540.0);
    let win_w = if auto_translate {
        (base_w + 390.0).min(1080.0)
    } else {
        base_w.max(380.0)
    };
    let win_h = (base_h + 84.0).clamp(380.0, 740.0);

    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("TransShotX")
        .always_on_top(false)
        .skip_taskbar(false)
        .resizable(true)
        .inner_size(win_w, win_h)
        .min_inner_size(640.0, 420.0)
        .maximized(true)
        .center()
        .focused(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false).transparent(true);
    }

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open pin window: {e}"))?;

    sync_macos_activation_policy(app);
    let _ = win.maximize();
    let _ = win.set_focus();
    let _ = no_activate;
    Ok(label)
}

/// Snipaste / CleanShot X style pure floating sticky image pinned on screen:
/// - Opens in-place at exact capture coordinates & logical size (zero extra chrome)
/// - Always on top, frameless, skip taskbar, freely draggable & resizable
pub fn open_sticky_pin_window(
    app: &AppHandle,
    image_id: &str,
    gx: f64,
    gy: f64,
    gw: f64,
    gh: f64,
) -> Result<String, String> {
    let label = format!("sticky-{}", &image_id[..8.min(image_id.len())]);
    let url = format!("/?window=sticky&id={image_id}");
    let w = gw.max(48.0);
    let h = gh.max(48.0);

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("TransShotX Pin")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(true)
        .position(gx, gy)
        .inner_size(w, h)
        .min_inner_size(32.0, 32.0)
        .focused(true)
        .build()
        .map_err(|e| format!("Failed to open sticky pin window: {e}"))?;

    let _ = win.set_focus();
    Ok(label)
}

pub fn set_sticky_bounds(
    app: &AppHandle,
    label: &str,
    x: Option<f64>,
    y: Option<f64>,
    w: f64,
    h: f64,
) -> Result<(), String> {
    let Some(win) = app.get_webview_window(label) else {
        return Ok(());
    };
    let clamped_w = w.max(32.0);
    let clamped_h = h.max(32.0);

    #[cfg(target_os = "macos")]
    {
        if let (Some(lx), Some(ly)) = (x, y) {
            let _ = win.set_position(LogicalPosition::new(lx, ly));
        }
        let _ = win.set_size(LogicalSize::new(clamped_w, clamped_h));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let sf = win.scale_factor().unwrap_or(1.0).max(1.0);
        if let (Some(lx), Some(ly)) = (x, y) {
            let _ = win.set_position(PhysicalPosition::new(
                (lx * sf).round() as i32,
                (ly * sf).round() as i32,
            ));
        }
        let _ = win.set_size(PhysicalSize::new(
            (clamped_w * sf).round() as u32,
            (clamped_h * sf).round() as u32,
        ));
    }

    Ok(())
}

pub fn toggle_quick_translate_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("quick-translate") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.center();
            let _ = win.show();
            let _ = win.set_focus();
        }
        sync_macos_activation_policy(app);
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(
        app,
        "quick-translate",
        WebviewUrl::App("/?window=quick-translate".into()),
    )
    .title("TransShotX")
    .always_on_top(false)
    .skip_taskbar(false)
    .resizable(true)
    .inner_size(700.0, 560.0)
    .min_inner_size(520.0, 360.0)
    .center()
    .focused(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false).transparent(true);
    }

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open quick-translate window: {e}"))?;

    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

/// Borderless fullscreen image preview window (no OS Space-switch animation, covers Dock & Menu Bar on macOS)
pub fn open_fullscreen_preview_window(app: &AppHandle, caller_label: &str) -> Result<(), String> {
    let target_monitor = app
        .get_webview_window(caller_label)
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| app.available_monitors().ok().and_then(|m| m.into_iter().next()));

    let (pos_x, pos_y, width, height, sf) = if let Some(m) = target_monitor {
        let sf = m.scale_factor().max(1.0);
        let p = m.position();
        let s = m.size();
        (p.x, p.y, s.width, s.height, sf)
    } else {
        (0, 0, 1440, 900, 1.0)
    };

    if let Some(win) = app.get_webview_window("preview-fullscreen") {
        #[cfg(target_os = "macos")]
        {
            let _ = win.set_position(LogicalPosition::new(pos_x as f64 / sf, pos_y as f64 / sf));
            let _ = win.set_size(LogicalSize::new(width as f64 / sf, height as f64 / sf));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = sf;
            let _ = win.set_position(PhysicalPosition::new(pos_x, pos_y));
            let _ = win.set_size(PhysicalSize::new(width, height));
        }
        let _ = app.emit_to("preview-fullscreen", "preview-refresh", ());
        let _ = win.show();
        configure_macos_overlay_window(&win, true);
        let _ = win.set_focus();
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(
        app,
        "preview-fullscreen",
        WebviewUrl::App("/?window=preview-fullscreen".into()),
    )
    .title("TransShotX Preview")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .position(pos_x as f64 / sf, pos_y as f64 / sf)
    .inner_size(width as f64 / sf, height as f64 / sf)
    .focused(true)
    .build()
    .map_err(|e| format!("Failed to open preview window: {e}"))?;

    configure_macos_overlay_window(&win, true);
    let _ = win.set_focus();
    Ok(())
}

pub fn close_fullscreen_preview_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("preview-fullscreen") {
        let _ = win.hide();
    }
}

pub fn open_ocr_result_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("ocr-result") {
        let _ = app.emit_to("ocr-result", "ocr-result-refresh", ());
        let _ = win.center();
        let _ = win.show();
        sync_macos_activation_policy(app);
        let _ = win.set_focus();
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(
        app,
        "ocr-result",
        WebviewUrl::App("/?window=ocr-result".into()),
    )
    .title("TransShotX OCR")
    .always_on_top(false)
    .skip_taskbar(false)
    .resizable(true)
    .inner_size(1080.0, 680.0)
    .min_inner_size(760.0, 480.0)
    .center()
    .focused(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false).transparent(true);
    }

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open OCR window: {e}"))?;

    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

pub fn toggle_quick_chat_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("quick-chat") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.center();
            let _ = win.show();
            let _ = win.set_focus();
        }
        sync_macos_activation_policy(app);
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(
        app,
        "quick-chat",
        WebviewUrl::App("/?window=quick-chat".into()),
    )
    .title("TransShotX")
    .always_on_top(false)
    .skip_taskbar(false)
    .resizable(true)
    .inner_size(640.0, 520.0)
    .min_inner_size(460.0, 360.0)
    .center()
    .focused(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false).transparent(true);
    }

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open quick-chat window: {e}"))?;

    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

pub fn open_settings_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.unminimize();
        sync_macos_activation_policy(app);
        let _ = win.set_focus();
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("/?window=settings".into()))
        .title("TransShotX")
        .decorations(true)
        .resizable(true)
        .inner_size(880.0, 620.0)
        .min_inner_size(760.0, 540.0)
        .center()
        .focused(true)
        .build()
        .map_err(|e| format!("Failed to open settings window: {e}"))?;

    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

/// Compact floating HUD placed strictly outside the scrolling capture region
pub fn open_scroll_hud_window(
    app: &AppHandle,
    gx: f64,
    gy: f64,
    gw: f64,
    gh: f64,
) -> Result<(), String> {
    let hud_w = 520.0;
    let hud_h = 56.0;

    // Resolve actual logical bounds of the monitor containing the capture region (multi-monitor & 2K/4K safe)
    let cx = gx + gw / 2.0;
    let cy = gy + gh / 2.0;
    let (mon_x, mon_y, mon_w, mon_h) = app
        .available_monitors()
        .ok()
        .and_then(|mons| {
            mons.into_iter()
                .map(|m| {
                    let sf = m.scale_factor().max(1.0);
                    (
                        m.position().x as f64 / sf,
                        m.position().y as f64 / sf,
                        m.size().width as f64 / sf,
                        m.size().height as f64 / sf,
                    )
                })
                .find(|&(mx, my, mw, mh)| cx >= mx && cx < mx + mw && cy >= my && cy < my + mh)
        })
        .unwrap_or((0.0, 0.0, 1440.0, 900.0));

    let hud_x = (gx + (gw - hud_w) / 2.0)
        .max(mon_x + 16.0)
        .min((mon_x + mon_w - hud_w - 16.0).max(mon_x + 16.0));
    let safe_bottom = mon_y + mon_h - 84.0;
    let hud_y = if gy + gh + hud_h + 16.0 <= safe_bottom {
        gy + gh + 12.0
    } else if gy - hud_h - 16.0 >= mon_y + 36.0 {
        gy - hud_h - 12.0
    } else {
        (safe_bottom - hud_h).max(mon_y + 36.0)
    };

    if let Some(win) = app.get_webview_window("scroll-hud") {
        #[cfg(target_os = "macos")]
        {
            let _ = win.set_position(LogicalPosition::new(hud_x, hud_y));
            let _ = win.set_size(LogicalSize::new(hud_w, hud_h));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let sf = win.scale_factor().unwrap_or(1.0).max(1.0);
            let _ = win.set_position(PhysicalPosition::new(
                (hud_x * sf).round() as i32,
                (hud_y * sf).round() as i32,
            ));
            let _ = win.set_size(PhysicalSize::new(
                (hud_w * sf).round() as u32,
                (hud_h * sf).round() as u32,
            ));
        }
        let _ = app.emit_to("scroll-hud", "scroll-hud-reset", ());
        set_window_capture_excluded(&win, true);
        let _ = win.set_always_on_top(true);
        let _ = win.show();
        elevate_macos_window_level(&win, 1001);
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(
        app,
        "scroll-hud",
        WebviewUrl::App("/?window=scroll-hud".into()),
    )
    .title("TransShotX Scroll Capture")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .position(hud_x, hud_y)
    .inner_size(hud_w, hud_h)
    .focused(false)
    .build()
    .map_err(|e| format!("Failed to open scroll HUD: {e}"))?;

    set_window_capture_excluded(&win, true);
    elevate_macos_window_level(&win, 1001);
    Ok(())
}

pub fn close_scroll_hud_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("scroll-hud") {
        let _ = win.hide();
    }
}
