use crate::capture::{
    CapturedMonitor, GlobalRect, MonitorBoundsSummary, OverlayMonitorInfo, WindowRectInfo,
};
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
type OverlayBounds = (i32, i32, u32, u32);
static OVERLAY_BOUNDS_CACHE: Lazy<Mutex<HashMap<String, OverlayBounds>>> =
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
                    transshotx_macos_set_window_capture_excluded(ns_win, excluded);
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

/// Disable OS window open/close zoom & fade animations so screenshot overlays and HUDs
/// appear instantaneously at full screen with zero DWM / AppKit transition animation.
pub fn disable_window_transitions(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "dwmapi")]
        extern "system" {
            fn DwmSetWindowAttribute(
                hwnd: isize,
                dw_attribute: u32,
                pv_attribute: *const std::ffi::c_void,
                cb_attribute: u32,
            ) -> i32;
        }
        if let Ok(hwnd) = win.hwnd() {
            // DWMWA_TRANSITIONS_FORCEDISABLED = 3
            let disable: i32 = 1;
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0 as isize,
                    3,
                    (&disable as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_void};
        #[link(name = "objc")]
        extern "C" {
            fn sel_registerName(name: *const c_char) -> *mut c_void;
            fn objc_msgSend();
        }
        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || unsafe {
            type MsgSendIsize = unsafe extern "C" fn(*mut c_void, *mut c_void, isize);
            let send_isize: MsgSendIsize = std::mem::transmute(objc_msgSend as *const ());
            if let Ok(ns_win) = win_clone.ns_window() {
                if !ns_win.is_null() {
                    // NSWindowAnimationBehaviorNone = 2
                    let anim_sel = sel_registerName(c"setAnimationBehavior:".as_ptr());
                    send_isize(ns_win, anim_sel, 2);
                }
            }
        });
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = win;
    }
}

/// Show a floating HUD/toast window without stealing focus from fullscreen games or active apps.
pub fn show_window_no_activate(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "user32")]
        extern "system" {
            fn GetWindowLongPtrW(hwnd: isize, n_index: i32) -> isize;
            fn SetWindowLongPtrW(hwnd: isize, n_index: i32, dw_new_long: isize) -> isize;
            fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
        }
        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || {
            if let Ok(hwnd) = win_clone.hwnd() {
                const GWL_EXSTYLE: i32 = -20;
                const WS_EX_NOACTIVATE: isize = 0x0800_0000;
                const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
                const SW_SHOWNOACTIVATE: i32 = 4;
                unsafe {
                    let style = GetWindowLongPtrW(hwnd.0 as isize, GWL_EXSTYLE);
                    let desired = style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                    if desired != style {
                        SetWindowLongPtrW(hwnd.0 as isize, GWL_EXSTYLE, desired);
                    }
                    let _ = ShowWindow(hwnd.0 as isize, SW_SHOWNOACTIVATE);
                }
            } else {
                let _ = win_clone.show();
            }
        });
        return;
    }
    let _ = win.show();
}

/// Reliably hide a floating HUD/toast window that was shown via `show_window_no_activate`.
/// On Windows, raw `SW_SHOWNOACTIVATE` bypasses Tauri/tao's cached visibility state, so we
/// explicitly invoke both `ShowWindow(SW_HIDE)` and `win.hide()` on the UI thread.
pub fn hide_window_reliable(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "user32")]
        extern "system" {
            fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
        }
        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || {
            if let Ok(hwnd) = win_clone.hwnd() {
                const SW_HIDE: i32 = 0;
                unsafe {
                    let _ = ShowWindow(hwnd.0 as isize, SW_HIDE);
                }
            }
            let _ = win_clone.hide();
        });
        return;
    }
    let _ = win.hide();
}

pub fn current_overlay_session_id() -> u64 {
    OVERLAY_SESSION_ID.load(Ordering::SeqCst)
}

#[cfg(target_os = "macos")]
pub fn current_cursor_global_point(_app: &AppHandle) -> Option<(f64, f64)> {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> *const c_void;
        fn CGEventGetLocation(event: *const c_void) -> CGPoint;
        fn CFRelease(cf: *const c_void);
    }

    unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return None;
        }
        let pt = CGEventGetLocation(ev);
        CFRelease(ev);
        Some((pt.x, pt.y))
    }
}

#[cfg(not(target_os = "macos"))]
pub fn current_cursor_global_point(app: &AppHandle) -> Option<(f64, f64)> {
    app.cursor_position().ok().map(|c| (c.x, c.y))
}

/// Resolve the target monitor containing `anchor_global` (in unified global space),
/// or the current OS cursor, falling back to the primary monitor.
pub fn resolve_active_monitor(
    app: &AppHandle,
    anchor_global: Option<(f64, f64)>,
) -> Option<tauri::Monitor> {
    let pt = anchor_global.or_else(|| current_cursor_global_point(app));
    if let (Some((gx, gy)), Ok(mons)) = (pt, app.available_monitors()) {
        if let Some(found) = mons.into_iter().find(|m| {
            #[cfg(target_os = "macos")]
            let (mx, my, mw, mh) = {
                let sf = m.scale_factor().max(1.0);
                (
                    m.position().x as f64 / sf,
                    m.position().y as f64 / sf,
                    m.size().width as f64 / sf,
                    m.size().height as f64 / sf,
                )
            };
            #[cfg(not(target_os = "macos"))]
            let (mx, my, mw, mh) = (
                m.position().x as f64,
                m.position().y as f64,
                m.size().width as f64,
                m.size().height as f64,
            );
            gx >= mx && gx < mx + mw && gy >= my && gy < my + mh
        }) {
            return Some(found);
        }
    }
    app.primary_monitor().ok().flatten()
}

/// Center a standard window on the active monitor (or the monitor containing `anchor_global`).
pub fn center_window_on_active_monitor(
    app: &AppHandle,
    win: &tauri::WebviewWindow,
    logical_w: f64,
    logical_h: f64,
    anchor_global: Option<(f64, f64)>,
) {
    let Some(mon) = resolve_active_monitor(app, anchor_global) else {
        let _ = win.center();
        return;
    };
    let sf = mon.scale_factor().max(1.0);
    #[cfg(target_os = "macos")]
    {
        let mx = mon.position().x as f64 / sf;
        let my = mon.position().y as f64 / sf;
        let mw = mon.size().width as f64 / sf;
        let mh = mon.size().height as f64 / sf;
        let (ww, wh) = win
            .outer_size()
            .ok()
            .map(|s| (s.width as f64 / sf, s.height as f64 / sf))
            .unwrap_or((logical_w, logical_h));
        let px = mx + ((mw - ww) / 2.0).max(0.0);
        let py = my + ((mh - wh) / 2.0).max(0.0);
        let _ = win.set_position(LogicalPosition::new(px, py));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mx = mon.position().x as f64;
        let my = mon.position().y as f64;
        let mw = mon.size().width as f64;
        let mh = mon.size().height as f64;
        let (ww, wh) = win
            .outer_size()
            .ok()
            .map(|s| (s.width as f64, s.height as f64))
            .unwrap_or((logical_w * sf, logical_h * sf));
        let px = (mx + ((mw - ww) / 2.0).max(0.0)).round() as i32;
        let py = (my + ((mh - wh) / 2.0).max(0.0)).round() as i32;
        let _ = win.set_position(PhysicalPosition::new(px, py));
    }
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
            let ns_app_cls = objc_getClass(c"NSApplication".as_ptr());
            let shared_sel = sel_registerName(c"sharedApplication".as_ptr());
            let ns_app = send_id(ns_app_cls, shared_sel);
            if !ns_app.is_null() {
                let activate_sel = sel_registerName(c"activateIgnoringOtherApps:".as_ptr());
                send_bool(ns_app, activate_sel, true);
            }
        }

        if let Ok(ns_win) = win_clone.ns_window() {
            if !ns_win.is_null() {
                // NSScreenSaverWindowLevel (1000) > NSMainMenuWindowLevel (24) > NSDockWindowLevel (20)
                let level_sel = sel_registerName(c"setLevel:".as_ptr());
                send_isize(ns_win, level_sel, 1000);

                // CanJoinAllSpaces (1<<0) | Stationary (1<<4) | FullScreenAuxiliary (1<<8)
                let behavior_sel = sel_registerName(c"setCollectionBehavior:".as_ptr());
                send_usize(ns_win, behavior_sel, (1 << 0) | (1 << 4) | (1 << 8));

                let mouse_moved_sel = sel_registerName(c"setAcceptsMouseMovedEvents:".as_ptr());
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
            if !ns_win.is_null() {
                let level_sel = sel_registerName(c"setLevel:".as_ptr());
                send_isize(ns_win, level_sel, level);
                let behavior_sel = sel_registerName(c"setCollectionBehavior:".as_ptr());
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
    let count = monitors.len();
    let mut bounds_cache = OVERLAY_BOUNDS_CACHE.lock();
    for (idx, m) in monitors.into_iter().enumerate() {
        let label = format!("overlay-{idx}");
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let sf = m.scale_factor().max(1.0);
        let s = m.size();
        let p = m.position();
        let log_w = (s.width as f64) / sf;
        let log_h = (s.height as f64) / sf;
        let log_x = (p.x as f64) / sf;
        let log_y = (p.y as f64) / sf;
        if let Ok(win) = WebviewWindowBuilder::new(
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
        .inner_size(log_w, log_h)
        .position(log_x, log_y)
        .build()
        {
            disable_window_transitions(&win);
            #[cfg(target_os = "macos")]
            {
                configure_macos_overlay_window(&win, false);
                bounds_cache.insert(
                    label,
                    (
                        log_x.round() as i32,
                        log_y.round() as i32,
                        log_w.round() as u32,
                        log_h.round() as u32,
                    ),
                );
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = win.set_position(PhysicalPosition::new(p.x, p.y));
                let _ = win.set_size(PhysicalSize::new(s.width, s.height));
                bounds_cache.insert(label, (p.x, p.y, s.width, s.height));
            }
        }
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
    freeze_screen: bool,
) -> Result<u64, String> {
    let session_id = OVERLAY_SESSION_ID.fetch_add(1, Ordering::SeqCst) + 1;
    let clamped_active = active_idx.min(monitors.len().saturating_sub(1));

    let all_monitors: Vec<MonitorBoundsSummary> = monitors
        .iter()
        .enumerate()
        .map(|(i, m)| MonitorBoundsSummary {
            index: i,
            log_x: m.log_x,
            log_y: m.log_y,
            log_w: m.log_w,
            log_h: m.log_h,
            scale_factor: m.scale_factor,
            coord_scale: m.coord_scale,
        })
        .collect();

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

    // Clean up any stale overlay windows from disconnected monitors (hot-plug cleanup)
    let stale_labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter_map(|label| {
            let idx = label.strip_prefix("overlay-")?.parse::<usize>().ok()?;
            if idx >= monitors.len() {
                Some(label.clone())
            } else {
                None
            }
        })
        .collect();
    for stale in stale_labels {
        bounds_cache.remove(&stale);
        if let Some(w) = app.get_webview_window(&stale) {
            let _ = w.destroy();
        }
    }

    for idx in order {
        let m = &monitors[idx];
        let label = format!("overlay-{idx}");
        let cs = m.coord_scale.max(1.0);
        let local_cursor = cursor_global.and_then(|(cx, cy)| {
            if cx >= m.log_x && cx < (m.log_x + m.log_w) && cy >= m.log_y && cy < (m.log_y + m.log_h)
            {
                Some(((cx - m.log_x) / cs, (cy - m.log_y) / cs))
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
            coord_scale: m.coord_scale,
            freeze_screen,
            initial_cursor: local_cursor,
            initial_selection: initial_selection.clone(),
            windows: windows.to_vec(),
            all_monitors: all_monitors.clone(),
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
            disable_window_transitions(&win);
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
            let init_w = m.log_w / cs;
            let init_h = m.log_h / cs;
            let init_x = m.log_x / cs;
            let init_y = m.log_y / cs;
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
            .inner_size(init_w, init_h)
            .position(init_x, init_y)
            .focused(idx == clamped_active)
            .build()
            .map_err(|e| format!("Failed to open overlay-{idx}: {e}"))?;
            disable_window_transitions(&win);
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
                (0..260).contains(&age)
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
    anchor_global: Option<(f64, f64)>,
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

    // Position on the monitor where capture happened (or cursor monitor) BEFORE maximizing
    center_window_on_active_monitor(app, &win, win_w, win_h, anchor_global);
    sync_macos_activation_policy(app);
    let _ = win.maximize();
    let _ = win.set_focus();
    Ok(label)
}

/// Snipaste / CleanShot X style pure floating sticky image pinned on screen:
/// - Opens in-place at exact capture coordinates & logical/physical size (zero extra chrome)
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

    #[cfg(target_os = "macos")]
    let (init_x, init_y, init_w, init_h) = (gx, gy, gw.max(48.0), gh.max(48.0));

    #[cfg(not(target_os = "macos"))]
    let (init_x, init_y, init_w, init_h) = {
        let sf = resolve_active_monitor(app, Some((gx + gw / 2.0, gy + gh / 2.0)))
            .map(|m| m.scale_factor().max(1.0))
            .unwrap_or(1.0);
        (
            gx / sf,
            gy / sf,
            (gw / sf).max(48.0),
            (gh / sf).max(48.0),
        )
    };

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("TransShotX Pin")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(true)
        .position(init_x, init_y)
        .inner_size(init_w, init_h)
        .min_inner_size(32.0, 32.0)
        .focused(true)
        .build()
        .map_err(|e| format!("Failed to open sticky pin window: {e}"))?;

    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_position(PhysicalPosition::new(gx.round() as i32, gy.round() as i32));
        let _ = win.set_size(PhysicalSize::new(
            gw.round().max(48.0) as u32,
            gh.round().max(48.0) as u32,
        ));
    }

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
            center_window_on_active_monitor(app, &win, 700.0, 560.0, None);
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

    center_window_on_active_monitor(app, &win, 700.0, 560.0, None);
    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

pub fn open_ocr_result_window(
    app: &AppHandle,
    anchor_global: Option<(f64, f64)>,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("ocr-result") {
        let _ = app.emit_to("ocr-result", "ocr-result-refresh", ());
        center_window_on_active_monitor(app, &win, 1080.0, 680.0, anchor_global);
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

    center_window_on_active_monitor(app, &win, 1080.0, 680.0, anchor_global);
    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

pub fn toggle_quick_chat_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("quick-chat") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            center_window_on_active_monitor(app, &win, 640.0, 520.0, None);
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

    center_window_on_active_monitor(app, &win, 640.0, 520.0, None);
    sync_macos_activation_policy(app);
    let _ = win.set_focus();
    Ok(())
}

pub fn open_settings_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        if !win.is_visible().unwrap_or(false) {
            center_window_on_active_monitor(app, &win, 880.0, 620.0, None);
        }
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
        .focused(true)
        .build()
        .map_err(|e| format!("Failed to open settings window: {e}"))?;

    center_window_on_active_monitor(app, &win, 880.0, 620.0, None);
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
    let hud_log_w = 520.0;
    let hud_log_h = 56.0;

    // Resolve actual bounds of the monitor containing the capture region (multi-monitor & mixed-DPI safe)
    let cx = gx + gw / 2.0;
    let cy = gy + gh / 2.0;
    let target_mon = resolve_active_monitor(app, Some((cx, cy)));

    #[cfg(target_os = "macos")]
    let (mon_x, mon_y, mon_w, mon_h, hud_w, hud_h, margin, bottom_pad, top_pad, gap) = {
        let (mx, my, mw, mh) = target_mon
            .map(|m| {
                let sf = m.scale_factor().max(1.0);
                (
                    m.position().x as f64 / sf,
                    m.position().y as f64 / sf,
                    m.size().width as f64 / sf,
                    m.size().height as f64 / sf,
                )
            })
            .unwrap_or((0.0, 0.0, 1440.0, 900.0));
        (mx, my, mw, mh, hud_log_w, hud_log_h, 16.0, 84.0, 36.0, 12.0)
    };

    #[cfg(not(target_os = "macos"))]
    let (mon_x, mon_y, mon_w, mon_h, hud_w, hud_h, margin, bottom_pad, top_pad, gap) = {
        let (mx, my, mw, mh, sf) = target_mon
            .map(|m| {
                let sf = m.scale_factor().max(1.0);
                (
                    m.position().x as f64,
                    m.position().y as f64,
                    m.size().width as f64,
                    m.size().height as f64,
                    sf,
                )
            })
            .unwrap_or((0.0, 0.0, 1920.0, 1080.0, 1.0));
        (
            mx,
            my,
            mw,
            mh,
            hud_log_w * sf,
            hud_log_h * sf,
            16.0 * sf,
            84.0 * sf,
            36.0 * sf,
            12.0 * sf,
        )
    };

    let hud_x = (gx + (gw - hud_w) / 2.0)
        .max(mon_x + margin)
        .min((mon_x + mon_w - hud_w - margin).max(mon_x + margin));
    let safe_bottom = mon_y + mon_h - bottom_pad;
    let hud_y = if gy + gh + hud_h + margin <= safe_bottom {
        gy + gh + gap
    } else if gy - hud_h - margin >= mon_y + top_pad {
        gy - hud_h - gap
    } else {
        (safe_bottom - hud_h).max(mon_y + top_pad)
    };

    if let Some(win) = app.get_webview_window("scroll-hud") {
        #[cfg(target_os = "macos")]
        {
            let _ = win.set_position(LogicalPosition::new(hud_x, hud_y));
            let _ = win.set_size(LogicalSize::new(hud_w, hud_h));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.set_position(PhysicalPosition::new(hud_x.round() as i32, hud_y.round() as i32));
            let _ = win.set_size(PhysicalSize::new(hud_w.round() as u32, hud_h.round() as u32));
        }
        let _ = app.emit_to("scroll-hud", "scroll-hud-reset", ());
        set_window_capture_excluded(&win, true);
        disable_window_transitions(&win);
        let _ = win.set_always_on_top(true);
        show_window_no_activate(&win);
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
    .inner_size(hud_log_w, hud_log_h)
    .focused(false)
    .build()
    .map_err(|e| format!("Failed to open scroll HUD: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        let _ = win.set_position(LogicalPosition::new(hud_x, hud_y));
        let _ = win.set_size(LogicalSize::new(hud_w, hud_h));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_position(PhysicalPosition::new(hud_x.round() as i32, hud_y.round() as i32));
        let _ = win.set_size(PhysicalSize::new(hud_w.round() as u32, hud_h.round() as u32));
    }

    set_window_capture_excluded(&win, true);
    disable_window_transitions(&win);
    elevate_macos_window_level(&win, 1001);
    Ok(())
}

pub fn close_scroll_hud_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("scroll-hud") {
        hide_window_reliable(&win);
    }
}
