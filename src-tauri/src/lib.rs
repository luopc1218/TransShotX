mod ai;
mod capture;
mod clipboard;
mod config;
mod feedback;
mod logger;
mod ocr;
mod permissions;
mod scroll_capture;
mod window;

use ai::{
    AiImageEditRequest, AiImageEditResult, AiStreamRequest, InplaceTranslateRequest,
    InplaceTranslateResult, fetch_models, run_ai_image_edit, run_ai_stream, test_connection,
    translate_ocr_blocks,
};
use base64::Engine as _;
use capture::{
    CaptureStore, CapturedMonitor, GlobalRect, MonitorBoundsSummary, OverlayMonitorInfo,
    PinnedImagePayload, encode_fast_png, encode_jpeg_base64, encode_jpeg_bytes,
};
use config::{
    AiProfile, AppConfig, ClipboardPolicy, ShortcutsConfig, ThemeMode, load_config,
    resolved_save_dir, save_config,
};
use permissions::PermissionStatus;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Theme, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct OcrPopupPayload {
    pub engine: String,
    pub text: String,
    pub loading: bool,
    pub image_data_url: String,
    pub img_width: u32,
    pub img_height: u32,
}

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub capture: CaptureStore,
    pub overlay_active: Arc<AtomicBool>,
    pub ocr_popup_payload: Mutex<Option<OcrPopupPayload>>,
    pub scroll_capture: scroll_capture::ScrollCaptureState,
    pub shortcuts_paused: AtomicBool,
    pub shortcut_conflicts: Mutex<HashMap<String, String>>,
    pub active_ai_streams: Mutex<HashMap<String, (String, tauri::async_runtime::JoinHandle<()>)>>,
}

#[cfg(target_os = "macos")]
fn os_left_mouse_down() -> Option<bool> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
    }
    // kCGEventSourceStateCombinedSessionState = 0, kCGMouseButtonLeft = 0
    Some(unsafe { CGEventSourceButtonState(0, 0) })
}

#[cfg(target_os = "windows")]
fn os_left_mouse_down() -> Option<bool> {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }
    // VK_LBUTTON = 0x01; high bit (0x8000) set means currently pressed
    Some(unsafe { (GetAsyncKeyState(0x01) as u16 & 0x8000) != 0 })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn os_left_mouse_down() -> Option<bool> {
    None
}

#[derive(Debug, Clone, serde::Serialize)]
struct OverlayCursorEvent {
    session_id: u64,
    lx: f64,
    ly: f64,
    left_down: Option<bool>,
}

static CAPTURE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct CaptureFlightGuard;
impl Drop for CaptureFlightGuard {
    fn drop(&mut self) {
        CAPTURE_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

/// Industry-standard OS-level hardware cursor & focus driver for overlays:
/// Runs ONLY while overlays are visible (~8ms / 120Hz, zero CPU when idle/closed).
/// 1. Automatically focuses whichever monitor's overlay the cursor enters (multi-screen).
/// 2. Drives crosshair / magnifier / drag updates / stuck-drag release directly from OS hardware cursor
///    so macOS WKWebView can NEVER freeze the first click-drag!
fn spawn_overlay_focus_watcher(
    app: AppHandle,
    monitors: Vec<MonitorBoundsSummary>,
    initial_idx: usize,
    session_id: u64,
    active_flag: Arc<AtomicBool>,
) {
    active_flag.store(true, Ordering::SeqCst);
    std::thread::spawn(move || {
        let mut last_idx = initial_idx;
        let mut last_pos: Option<(i32, i32)> = None;
        let mut last_down: Option<bool> = None;

        while active_flag.load(Ordering::SeqCst)
            && window::current_overlay_session_id() == session_id
        {
            std::thread::sleep(std::time::Duration::from_millis(8));
            if !active_flag.load(Ordering::SeqCst)
                || window::current_overlay_session_id() != session_id
            {
                break;
            }
            let left_down = os_left_mouse_down();
            let is_down = left_down.unwrap_or(false);

            let Some((gx, gy)) = window::current_cursor_global_point(&app) else {
                continue;
            };
            let pos_i = (gx.round() as i32, gy.round() as i32);
            if last_pos == Some(pos_i) && last_down == left_down {
                continue;
            }
            last_pos = Some(pos_i);
            last_down = left_down;

            let cur_idx = monitors
                .iter()
                .position(|m| {
                    gx >= m.log_x
                        && gx < (m.log_x + m.log_w)
                        && gy >= m.log_y
                        && gy < (m.log_y + m.log_h)
                })
                .unwrap_or(last_idx);

            // Never steal focus while user is actively holding left mouse button (cross-monitor drag)
            if !is_down && cur_idx != last_idx {
                let prev_label = format!("overlay-{last_idx}");
                let _ = app.emit_to(&prev_label, "overlay-cursor-leave", session_id);
                last_idx = cur_idx;
                let label = format!("overlay-{cur_idx}");
                if let Some(win) = app.get_webview_window(&label) {
                    let _ = win.set_focus();
                    window::activate_macos_overlay_window(&win);
                }
            }

            // Emit to the active monitor (or drag-origin monitor while holding left button)
            let target_idx = if is_down { last_idx } else { cur_idx };
            if let Some(m) = monitors.get(target_idx) {
                let cs = m.coord_scale.max(1.0);
                let label = format!("overlay-{target_idx}");
                let _ = app.emit_to(
                    &label,
                    "overlay-cursor",
                    OverlayCursorEvent {
                        session_id,
                        lx: (gx - m.log_x) / cs,
                        ly: (gy - m.log_y) / cs,
                        left_down,
                    },
                );
            }
        }
    });
}

fn current_cursor_logical(app: &AppHandle, _monitors: &[CapturedMonitor]) -> Option<(f64, f64)> {
    // Both macOS (global logical points) and Windows/Linux (global physical pixels)
    // directly match `CapturedMonitor.log_x/log_y/log_w/log_h`!
    window::current_cursor_global_point(app)
}

fn find_active_monitor_index(app: &AppHandle, monitors: &[CapturedMonitor]) -> usize {
    if let Some((cx, cy)) = current_cursor_logical(app, monitors) {
        if let Some(idx) = monitors.iter().position(|m| {
            cx >= m.log_x && cx < (m.log_x + m.log_w) && cy >= m.log_y && cy < (m.log_y + m.log_h)
        }) {
            return idx;
        }
    }
    0
}

fn monitor_bounds_summaries(monitors: &[CapturedMonitor]) -> Vec<MonitorBoundsSummary> {
    monitors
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
        .collect()
}

fn trigger_region_capture(app: &AppHandle) -> Result<(), String> {
    if CAPTURE_IN_FLIGHT.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let _guard = CaptureFlightGuard;

    if !permissions::check_permissions().all_granted {
        let _ = window::open_settings_window(app);
        return Err("请先授予录屏与系统录音权限后再使用截屏".into());
    }
    let state = app.state::<AppState>();

    // On macOS, enumerate visible windows (~1ms via CGWindowList) in parallel with screen capture
    // so both complete together with zero extra wait time.
    #[cfg(target_os = "macos")]
    let (monitors, windows) = {
        let (cap_res, win_list) = std::thread::scope(|s| {
            let h_win = s.spawn(|| state.capture.snapshot_visible_windows(&[]));
            let cap = state.capture.capture_all_screens();
            let wins = h_win.join().unwrap_or_default();
            (cap, wins)
        });
        (cap_res?, win_list)
    };

    #[cfg(not(target_os = "macos"))]
    let (monitors, windows) = {
        let mons = state.capture.capture_all_screens()?;
        (mons, Vec::new())
    };

    let cursor_log = current_cursor_logical(app, &monitors);
    let active_idx = find_active_monitor_index(app, &monitors);
    let freeze_screen = state.config.lock().freeze_screen_on_capture;
    let session_id = window::show_all_overlay_windows(
        app,
        &monitors,
        &windows,
        active_idx,
        cursor_log,
        None,
        freeze_screen,
    )?;

    // On Windows/Linux, populate visible window rects asynchronously right after showing the overlay
    // so EnumWindows never delays the overlay from appearing.
    #[cfg(not(target_os = "macos"))]
    {
        let app_bg = app.clone();
        let monitors_bg = monitors.clone();
        std::thread::spawn(move || {
            let st = app_bg.state::<AppState>();
            let wins = st.capture.snapshot_visible_windows(&monitors_bg);
            let _ = app_bg.emit("overlay-windows", &wins);
        });
    }

    let summaries = monitor_bounds_summaries(&monitors);
    spawn_overlay_focus_watcher(
        app.clone(),
        summaries,
        active_idx,
        session_id,
        state.overlay_active.clone(),
    );
    Ok(())
}

fn trigger_fullscreen_capture(app: &AppHandle) -> Result<(), String> {
    if CAPTURE_IN_FLIGHT.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let _guard = CaptureFlightGuard;

    if !permissions::check_permissions().all_granted {
        let _ = window::open_settings_window(app);
        return Err("请先授予录屏与系统录音权限后再使用截屏".into());
    }
    let state = app.state::<AppState>();
    let monitors = state.capture.capture_all_screens()?;
    let cursor_log = current_cursor_logical(app, &monitors);
    let active_idx = find_active_monitor_index(app, &monitors);
    let active = &monitors[active_idx];
    let full_rect = GlobalRect {
        x: active.log_x,
        y: active.log_y,
        w: active.log_w,
        h: active.log_h,
    };

    let freeze_screen = state.config.lock().freeze_screen_on_capture;
    let session_id = window::show_all_overlay_windows(
        app,
        &monitors,
        &[],
        active_idx,
        cursor_log,
        Some(full_rect),
        freeze_screen,
    )?;

    let app_bg = app.clone();
    let monitors_bg = monitors.clone();
    std::thread::spawn(move || {
        let st = app_bg.state::<AppState>();
        let wins = st.capture.snapshot_visible_windows(&monitors_bg);
        let _ = app_bg.emit("overlay-windows", &wins);
    });

    let summaries = monitor_bounds_summaries(&monitors);
    spawn_overlay_focus_watcher(
        app.clone(),
        summaries,
        active_idx,
        session_id,
        state.overlay_active.clone(),
    );
    Ok(())
}

/// Normalize OS-specific modifier aliases (Cmd/Option/Win/Windows/Ctrl) into
/// canonical tokens understood by `tauri-plugin-global-shortcut` across macOS, Windows, and Linux.
fn normalize_shortcut(raw: &str) -> String {
    let mut has_super = false;
    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut has_cmd_or_ctrl = false;
    let mut main_key: Option<String> = None;

    for part in raw.split('+') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        match trimmed.to_ascii_lowercase().as_str() {
            "cmd" | "command" | "⌘" | "win" | "windows" | "meta" | "super" => has_super = true,
            "option" | "opt" | "⌥" | "alt" => has_alt = true,
            "ctrl" | "control" | "⌃" => has_ctrl = true,
            "shift" | "⇧" => has_shift = true,
            "cmdorctrl" | "commandorcontrol" => has_cmd_or_ctrl = true,
            _ => {
                main_key = Some(if trimmed.len() == 1 {
                    trimmed.to_ascii_uppercase()
                } else {
                    trimmed.to_string()
                });
            }
        }
    }

    let Some(key) = main_key else {
        return String::new();
    };
    let mut tokens: Vec<&str> = Vec::with_capacity(5);
    if has_cmd_or_ctrl {
        tokens.push("CommandOrControl");
    }
    if has_super {
        tokens.push("Super");
    }
    if has_ctrl {
        tokens.push("Control");
    }
    if has_alt {
        tokens.push("Alt");
    }
    if has_shift {
        tokens.push("Shift");
    }
    tokens.push(&key);
    tokens.join("+")
}

fn register_shortcuts(app: &AppHandle, cfg: &AppConfig) -> HashMap<String, String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let state = app.state::<AppState>();
    if state.shortcuts_paused.load(Ordering::SeqCst) {
        return HashMap::new();
    }

    let mut conflicts: HashMap<String, String> = HashMap::new();
    let mut seen: HashMap<String, &'static str> = HashMap::new();

    let mut reg = |field_key: &'static str, accel: &str, action: &'static str| {
        let normalized = normalize_shortcut(accel);
        if normalized.is_empty() {
            return;
        }
        let canonical = normalized.to_ascii_lowercase();
        if let Some(prev_key) = seen.get(&canonical) {
            conflicts.insert(
                field_key.to_string(),
                format!("duplicate:{prev_key}"),
            );
            return;
        }
        seen.insert(canonical, field_key);

        let app_handle = app.clone();
        if let Err(err) = gs.on_shortcut(normalized.as_str(), move |_app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                let h = app_handle.clone();
                tauri::async_runtime::spawn_blocking(move || match action {
                    "region" => {
                        if let Err(e) = trigger_region_capture(&h) {
                            log::error!("[capture.region] {e}");
                        }
                    }
                    "fullscreen" => {
                        if let Err(e) = trigger_fullscreen_capture(&h) {
                            log::error!("[capture.fullscreen] {e}");
                        }
                    }
                    "quick_chat" => {
                        if let Err(e) = window::toggle_quick_chat_window(&h) {
                            log::error!("[window.quick_chat] {e}");
                        }
                    }
                    "quick_translate" => {
                        if let Err(e) = window::toggle_quick_translate_window(&h) {
                            log::error!("[window.quick_translate] {e}");
                        }
                    }
                    _ => {}
                });
            }
        }) {
            log::warn!("[shortcut.register] failed to register {field_key} ({normalized}): {err}");
            conflicts.insert(field_key.to_string(), format!("system:{err}"));
        }
    };

    reg("region_capture", &cfg.shortcuts.region_capture, "region");
    reg("fullscreen_capture", &cfg.shortcuts.fullscreen_capture, "fullscreen");
    if cfg.ai_enabled {
        reg("quick_chat", &cfg.shortcuts.quick_chat, "quick_chat");
        reg("quick_translate", &cfg.shortcuts.quick_translate, "quick_translate");
    }

    *state.shortcut_conflicts.lock() = conflicts.clone();
    let _ = app.emit("shortcut-conflicts-updated", &conflicts);
    conflicts
}

fn resolve_tray_locale(ui_language: &str) -> &'static str {
    match ui_language {
        "zh-CN" => "zh",
        "en" => "en",
        "ja" => "ja",
        _ => {
            let env_lang = std::env::var("LANG")
                .or_else(|_| std::env::var("LC_ALL"))
                .unwrap_or_default()
                .to_ascii_lowercase();
            if env_lang.starts_with("ja") {
                "ja"
            } else if env_lang.starts_with("zh") {
                "zh"
            } else {
                "en"
            }
        }
    }
}

fn build_tray_menu(
    app: &AppHandle,
    ai_enabled: bool,
    ui_language: &str,
) -> Result<Menu<tauri::Wry>, tauri::Error> {
    let (lbl_region, lbl_full, lbl_chat, lbl_quick, lbl_settings, lbl_quit) =
        match resolve_tray_locale(ui_language) {
            "en" => (
                "Capture Region",
                "Capture Fullscreen",
                "Quick AI Chat",
                "Quick Text Translate",
                "Settings",
                "Quit TransShotX",
            ),
            "ja" => (
                "範囲キャプチャ",
                "全画面キャプチャ",
                "クイック AI チャット",
                "クイック翻訳",
                "設定",
                "TransShotX を終了",
            ),
            _ => (
                "自定义区域截图",
                "全屏截图",
                "快速 AI 对话",
                "临时文本翻译",
                "设置",
                "退出 TransShotX",
            ),
        };

    let item_region = MenuItem::with_id(app, "region", lbl_region, true, None::<&str>)?;
    let item_full = MenuItem::with_id(app, "fullscreen", lbl_full, true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let item_settings = MenuItem::with_id(app, "settings", lbl_settings, true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let item_quit = MenuItem::with_id(app, "quit", lbl_quit, true, None::<&str>)?;

    if ai_enabled {
        let item_chat = MenuItem::with_id(app, "quick_chat", lbl_chat, true, None::<&str>)?;
        let item_quick = MenuItem::with_id(app, "quick", lbl_quick, true, None::<&str>)?;
        Menu::with_items(
            app,
            &[
                &item_region,
                &item_full,
                &item_chat,
                &item_quick,
                &sep1,
                &item_settings,
                &sep2,
                &item_quit,
            ],
        )
    } else {
        Menu::with_items(
            app,
            &[
                &item_region,
                &item_full,
                &sep1,
                &item_settings,
                &sep2,
                &item_quit,
            ],
        )
    }
}

fn sync_tray_menu(app: &AppHandle, ai_enabled: bool, ui_language: &str) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(app, ai_enabled, ui_language) {
            let _ = tray.set_menu(Some(menu));
        }
    }
    if !ai_enabled {
        if let Some(w) = app.get_webview_window("quick-chat") {
            let _ = w.hide();
        }
        if let Some(w) = app.get_webview_window("quick-translate") {
            let _ = w.hide();
        }
    }
}

fn apply_theme_to_windows(app: &AppHandle, theme: &ThemeMode) {
    let tauri_theme = match theme {
        ThemeMode::Light => Some(Theme::Light),
        ThemeMode::Dark => Some(Theme::Dark),
        ThemeMode::System => None,
    };
    for (_label, win) in app.webview_windows() {
        let _ = win.set_theme(tauri_theme);
    }
}

#[derive(Debug, Clone, serde::Serialize)]
struct UpdateCheckResult {
    current_version: String,
    latest_version: String,
    has_update: bool,
    release_url: Option<String>,
    download_url: Option<String>,
    asset_name: Option<String>,
    message: String,
}

#[derive(Debug, Clone, serde::Serialize)]
struct UpdateDownloadProgress {
    stage: String,
    percent: u8,
    downloaded_mb: f64,
    total_mb: f64,
    message: String,
}

#[tauri::command]
fn preview_clipboard_sound(sound_name: String) {
    feedback::play_sound(&sound_name);
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn get_autostart_enabled(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let al = app.autolaunch();
    if enabled {
        al.enable().map_err(|e| format!("开启开机自启失败: {e}"))?;
    } else {
        al.disable().map_err(|e| format!("关闭开机自启失败: {e}"))?;
    }
    Ok(al.is_enabled().unwrap_or(enabled))
}

fn open_folder_in_os(dir: &std::path::Path) -> Result<(), String> {
    let _ = fs::create_dir_all(dir);
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn open_config_dir() -> Result<(), String> {
    let path = config::config_path();
    let dir = path
        .parent()
        .ok_or_else(|| "无法定位配置目录".to_string())?;
    open_folder_in_os(dir)
}

#[tauri::command]
fn open_log_dir() -> Result<(), String> {
    let dir = logger::log_dir();
    let _ = fs::create_dir_all(&dir);
    let log_path = logger::log_file_path();
    if !log_path.exists() {
        log::info!("[app] Log file initialized");
    }
    open_folder_in_os(&dir)
}

#[tauri::command]
fn write_frontend_error_log(scope: String, message: String) {
    log::error!("[frontend.{scope}] {message}");
}

#[tauri::command]
fn open_save_dir(state: State<AppState>) -> Result<(), String> {
    let cfg = state.config.lock().clone();
    let dir = resolved_save_dir(&cfg);
    open_folder_in_os(&dir)
}

#[tauri::command]
async fn pick_save_dir(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let path_str = folder
            .and_then(|f| f.as_path().map(|p| p.to_string_lossy().into_owned()));
        let _ = tx.send(path_str);
    });
    rx.await.map_err(|e| format!("选择目录失败: {e}"))
}

fn instant_save_png(app: &AppHandle, png_bytes: &[u8], suffix: &str) -> Result<String, String> {
    let cfg = app.state::<AppState>().config.lock().clone();
    let dir = resolved_save_dir(&cfg);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建保存目录: {e}"))?;

    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_millis())
        .unwrap_or(0);
    let filename = if suffix.is_empty() {
        format!("TransShotX_{secs}_{ms:03}.png")
    } else {
        format!("TransShotX_{suffix}_{secs}_{ms:03}.png")
    };
    let full_path = dir.join(&filename);
    fs::write(&full_path, png_bytes).map_err(|e| format!("保存图片失败: {e}"))?;

    let dir_label = if cfg.save_dir.trim().is_empty() {
        "桌面".to_string()
    } else {
        dir.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "指定目录".to_string())
    };
    feedback::notify_clipboard_copied(app, &format!("已保存到{dir_label}"));
    Ok(full_path.to_string_lossy().into_owned())
}

fn pick_platform_release_asset(assets: &[serde_json::Value]) -> Option<(String, String)> {
    let find_suffix = |suffix: &str| -> Option<(String, String)> {
        assets.iter().find_map(|a| {
            let name = a["name"].as_str()?;
            let url = a["browser_download_url"].as_str()?;
            if name.ends_with(suffix) {
                Some((name.to_string(), url.to_string()))
            } else {
                None
            }
        })
    };

    #[cfg(target_os = "windows")]
    {
        return find_suffix("_x64-setup.exe").or_else(|| find_suffix(".msi"));
    }
    #[cfg(target_os = "macos")]
    {
        let running_from_app = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().contains(".app/Contents/MacOS"))
            .unwrap_or(false);
        if running_from_app {
            if let Some(hit) = find_suffix("_aarch64.app.tar.gz").or_else(|| find_suffix(".app.tar.gz")) {
                return Some(hit);
            }
        }
        find_suffix("_aarch64.dmg").or_else(|| find_suffix(".dmg"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if std::env::var("APPIMAGE").is_ok() {
            if let Some(hit) = find_suffix(".AppImage") {
                return Some(hit);
            }
        }
        find_suffix("_amd64.deb").or_else(|| find_suffix(".AppImage"))
    }
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let mut parts = v
        .trim()
        .trim_start_matches('v')
        .split(['.', '-', '+'])
        .filter_map(|p| p.parse::<u64>().ok());
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn is_newer_version(latest: &str, current: &str) -> bool {
    !latest.trim().is_empty() && parse_semver(latest) > parse_semver(current)
}

#[tauri::command]
async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let client = config::build_http_client(12)?;

    let url = "https://api.github.com/repos/luopc1218/TransShotX/releases/latest";
    let resp = match client.get(url).send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(UpdateCheckResult {
                current_version: current.clone(),
                latest_version: current,
                has_update: false,
                release_url: None,
                download_url: None,
                asset_name: None,
                message: format!("网络检查失败，请检查网络或代理设置（{e}）"),
            });
        }
    };

    if resp.status().as_u16() == 404 {
        return Ok(UpdateCheckResult {
            current_version: current.clone(),
            latest_version: current.clone(),
            has_update: false,
            release_url: None,
            download_url: None,
            asset_name: None,
            message: format!("当前已是最新版本 (v{current})"),
        });
    }

    if !resp.status().is_success() {
        return Ok(UpdateCheckResult {
            current_version: current.clone(),
            latest_version: current,
            has_update: false,
            release_url: None,
            download_url: None,
            asset_name: None,
            message: format!("检查更新服务暂时不可用 (HTTP {})", resp.status()),
        });
    }

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析更新信息失败: {e}"))?;
    let tag = body["tag_name"]
        .as_str()
        .unwrap_or(&current)
        .trim_start_matches('v')
        .to_string();
    let html_url = body["html_url"].as_str().map(|s| s.to_string());
    let assets = body["assets"].as_array().cloned().unwrap_or_default();
    let (asset_name, download_url) = pick_platform_release_asset(&assets)
        .map(|(n, u)| (Some(n), Some(u)))
        .unwrap_or((None, None));
    let has_update = is_newer_version(&tag, &current);

    Ok(UpdateCheckResult {
        current_version: current.clone(),
        latest_version: tag.clone(),
        has_update,
        release_url: html_url,
        download_url,
        asset_name,
        message: if has_update {
            format!("发现新版本 v{tag}（当前 v{current}）")
        } else {
            format!("当前已是最新版本 (v{current})")
        },
    })
}

#[tauri::command]
async fn download_and_install_update(
    app: AppHandle,
    url: String,
    asset_name: String,
) -> Result<(), String> {
    use futures_util::StreamExt;
    use std::io::Write;

    let emit_prog = |stage: &str, percent: u8, dl: u64, total: u64, msg: &str| {
        let _ = app.emit(
            "update-download-progress",
            UpdateDownloadProgress {
                stage: stage.into(),
                percent,
                downloaded_mb: dl as f64 / (1024.0 * 1024.0),
                total_mb: total as f64 / (1024.0 * 1024.0),
                message: msg.into(),
            },
        );
    };

    emit_prog("connecting", 0, 0, 0, "正在连接下载服务器...");
    let client = config::build_http_client(300)?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载更新失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载更新失败 (HTTP {})", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);
    let safe_name = asset_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect::<String>();
    let target_path = std::env::temp_dir().join(format!("transshotx_upd_{safe_name}"));
    let mut file = fs::File::create(&target_path).map_err(|e| format!("创建临时安装包失败: {e}"))?;

    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 255;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("下载中断: {e}"))?;
        file.write_all(&bytes)
            .map_err(|e| format!("写入更新文件失败: {e}"))?;
        downloaded += bytes.len() as u64;
        let pct = if total > 0 {
            ((downloaded * 100) / total).min(100) as u8
        } else {
            0
        };
        if pct != last_pct {
            last_pct = pct;
            emit_prog(
                "downloading",
                pct,
                downloaded,
                total,
                &format!("正在下载更新 {pct}%..."),
            );
        }
    }
    let _ = file.flush();
    drop(file);

    emit_prog("installing", 100, downloaded, total, "下载完成，正在自动安装并重启...");

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let installer_str = target_path.to_string_lossy().into_owned();
        let relaunch_exe = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();

        // Tauri's NSIS `/S` and MSI `/passive` silent upgrades skip the finish page and do NOT
        // relaunch the app automatically. Run installer synchronously in a hidden helper shell,
        // clean up the temp installer, then relaunch the updated executable.
        let install_step = if safe_name.ends_with(".exe") {
            format!("start /wait \"\" \"{installer_str}\" /S")
        } else {
            format!("msiexec /i \"{installer_str}\" /passive")
        };
        let relaunch_step = if relaunch_exe.is_empty() {
            String::new()
        } else {
            format!(" & start \"\" \"{relaunch_exe}\"")
        };
        let cmd_script = format!(
            "ping 127.0.0.1 -n 2 >nul & {install_step} & del /f /q \"{installer_str}\" >nul 2>&1{relaunch_step}"
        );

        Command::new("cmd")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["/C", &cmd_script])
            .spawn()
            .map_err(|e| format!("启动静默更新安装程序失败: {e}"))?;

        let app_exit = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            app_exit.exit(0);
        });
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        if safe_name.ends_with(".app.tar.gz") {
            if let Ok(cur_exe) = std::env::current_exe() {
                if let Some(app_bundle) = cur_exe
                    .ancestors()
                    .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
                {
                    let parent_dir = app_bundle.parent().unwrap_or(std::path::Path::new("/Applications"));
                    let tmp_extract = std::env::temp_dir().join(format!("transshotx_app_{}", uuid::Uuid::new_v4()));
                    let _ = fs::create_dir_all(&tmp_extract);
                    let tar_ok = Command::new("tar")
                        .args(["-xzf", &target_path.to_string_lossy(), "-C", &tmp_extract.to_string_lossy()])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                    if tar_ok {
                        let new_app = tmp_extract.join("TransShotX.app");
                        if new_app.exists() {
                            let sh_quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
                            let dest_app = parent_dir.join("TransShotX.app");
                            let dest_q = sh_quote(&dest_app.to_string_lossy());
                            // Atomic replace via shell after process exits, strip Gatekeeper quarantine, clean up temps, then relaunch
                            let script = format!(
                                "sleep 1; rm -rf {old} && mv {src} {dest} && (xattr -cr {dest} 2>/dev/null || true) && rm -rf {tmp} {tar} && open {dest}",
                                old = sh_quote(&app_bundle.to_string_lossy()),
                                src = sh_quote(&new_app.to_string_lossy()),
                                dest = dest_q,
                                tmp = sh_quote(&tmp_extract.to_string_lossy()),
                                tar = sh_quote(&target_path.to_string_lossy()),
                            );
                            let _ = Command::new("sh").args(["-c", &script]).spawn();
                            let app_exit = app.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_millis(400));
                                app_exit.exit(0);
                            });
                            return Ok(());
                        }
                    }
                }
            }
        }
        // Fallback: open .dmg directly
        let _ = Command::new("open").arg(&target_path).spawn();
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        use std::process::Command;
        if safe_name.ends_with(".AppImage") {
            if let Ok(appimage_path) = std::env::var("APPIMAGE") {
                let _ = Command::new("chmod").args(["+x", &target_path.to_string_lossy()]).status();
                let script = format!(
                    "sleep 1; mv -f '{}' '{}' && '{}' &",
                    target_path.to_string_lossy(),
                    appimage_path,
                    appimage_path
                );
                let _ = Command::new("sh").args(["-c", &script]).spawn();
                let app_exit = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    app_exit.exit(0);
                });
                return Ok(());
            }
        }
        let _ = Command::new("xdg-open").arg(&target_path).spawn();
    }

    Ok(())
}

#[tauri::command]
fn check_system_permissions() -> PermissionStatus {
    permissions::check_permissions()
}

#[tauri::command]
fn request_system_permission(kind: String) -> PermissionStatus {
    permissions::request_permission(&kind)
}

#[tauri::command]
fn get_default_shortcuts() -> ShortcutsConfig {
    ShortcutsConfig::default()
}

#[tauri::command]
fn set_shortcuts_paused(app: AppHandle, state: State<AppState>, paused: bool) {
    state.shortcuts_paused.store(paused, Ordering::SeqCst);
    if paused {
        let _ = app.global_shortcut().unregister_all();
    } else {
        let cfg = state.config.lock().clone();
        register_shortcuts(&app, &cfg);
    }
}

#[tauri::command]
fn get_shortcut_conflicts(state: State<AppState>) -> HashMap<String, String> {
    state.shortcut_conflicts.lock().clone()
}

#[tauri::command]
fn get_available_ocr_engines() -> Vec<ocr::OcrEngineOption> {
    ocr::list_available_engines()
}

#[tauri::command]
async fn install_rapidocr(app: AppHandle) -> Result<Vec<ocr::OcrEngineOption>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ocr::install_rapidocr(&app)?;
        Ok(ocr::list_available_engines())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn uninstall_rapidocr() -> Result<Vec<ocr::OcrEngineOption>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ocr::uninstall_rapidocr()?;
        Ok(ocr::list_available_engines())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn get_config(state: State<AppState>) -> AppConfig {
    state.config.lock().clone()
}

fn apply_visibility_preferences(app: &AppHandle, show_in_tray: bool) {
    window::sync_macos_activation_policy(app);

    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_visible(show_in_tray);
    }
}

#[tauri::command]
fn update_config(app: AppHandle, state: State<AppState>, config: AppConfig) -> Result<(), String> {
    save_config(&config)?;
    *state.config.lock() = config.clone();
    register_shortcuts(&app, &config);
    apply_theme_to_windows(&app, &config.theme);
    sync_tray_menu(&app, config.ai_enabled, &config.ui_language);
    apply_visibility_preferences(&app, config.show_in_tray);
    let _ = app.emit("config-updated", &config);
    Ok(())
}

#[tauri::command]
fn reset_all_data(app: AppHandle, state: State<AppState>) -> Result<AppConfig, String> {
    let default_cfg = AppConfig::default();
    let cfg_path = config::config_path();
    let _ = fs::remove_file(&cfg_path);
    save_config(&default_cfg)?;

    let _ = app.autolaunch().disable();

    *state.config.lock() = default_cfg.clone();
    state.overlay_active.store(false, Ordering::SeqCst);
    state.scroll_capture.cancel();
    window::close_scroll_hud_window(&app);
    window::hide_all_overlay_windows(&app);
    state.capture.clear_captured_screens();
    state.capture.pinned_images.lock().clear();
    *state.ocr_popup_payload.lock() = None;
    state.shortcuts_paused.store(false, Ordering::SeqCst);

    // Close or hide secondary feature windows so the user returns cleanly to first-launch onboarding
    for (label, win) in app.webview_windows() {
        if label.starts_with("pin-") || label.starts_with("sticky-") {
            let _ = win.destroy();
        } else if label == "quick-translate" || label == "quick-chat" || label == "ocr-result" {
            let _ = win.hide();
        }
    }

    register_shortcuts(&app, &default_cfg);
    apply_theme_to_windows(&app, &default_cfg.theme);
    sync_tray_menu(&app, default_cfg.ai_enabled, &default_cfg.ui_language);
    apply_visibility_preferences(&app, default_cfg.show_in_tray);
    let _ = app.emit("config-updated", &default_cfg);
    let _ = app.emit("app-reset", &default_cfg);
    Ok(default_cfg)
}

#[tauri::command]
async fn fetch_ai_models(profile: AiProfile) -> Result<Vec<String>, String> {
    fetch_models(&profile).await
}

#[tauri::command]
async fn test_ai_profile(profile: AiProfile) -> Result<String, String> {
    test_connection(&profile).await
}

#[tauri::command]
async fn start_region_capture(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || trigger_region_capture(&app))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn start_fullscreen_capture(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || trigger_fullscreen_capture(&app))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn open_quick_chat(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    if !state.config.lock().ai_enabled {
        return Ok(());
    }
    window::toggle_quick_chat_window(&app)
}

#[tauri::command]
fn open_quick_translate(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    if !state.config.lock().ai_enabled {
        return Ok(());
    }
    window::toggle_quick_translate_window(&app)
}

#[tauri::command]
fn open_settings(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    window::open_settings_window(&app)?;
    if let Some(t) = tab {
        if let Some(win) = app.get_webview_window("settings") {
            let _ = win.emit("settings-navigate", t);
        }
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn render_blur_patch(
    app: AppHandle,
    gx: f64,
    gy: f64,
    gw: f64,
    gh: f64,
    pad: f64,
    style: String,
    strength: u32,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state
            .capture
            .render_blur_patch(gx, gy, gw, gh, pad, &style, strength)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn sample_magnifier(state: State<AppState>, idx: usize, lx: f64, ly: f64) -> tauri::ipc::Response {
    const RADIUS: i32 = 10;
    const SIDE: usize = (RADIUS * 2 + 1) as usize; // 21x21
    let mut buf = vec![0u8; SIDE * SIDE * 4];

    let list = state.capture.captured_monitors.lock();
    if let Some(m) = list.get(idx) {
        let cx = (lx * m.scale_factor).round() as i32;
        let cy = (ly * m.scale_factor).round() as i32;
        let w = m.phys_w as i32;
        let h = m.phys_h as i32;
        let raw = m.rgba.as_raw();
        let stride = (m.phys_w as usize) * 4;

        for dy in -RADIUS..=RADIUS {
            let py = cy + dy;
            let row_out = ((dy + RADIUS) as usize) * SIDE * 4;
            if py < 0 || py >= h {
                for dx in 0..SIDE {
                    buf[row_out + dx * 4 + 3] = 255;
                }
                continue;
            }
            let row_in = (py as usize) * stride;
            for dx in -RADIUS..=RADIUS {
                let px = cx + dx;
                let dst = row_out + ((dx + RADIUS) as usize) * 4;
                if px < 0 || px >= w {
                    buf[dst + 3] = 255;
                } else {
                    let src = row_in + (px as usize) * 4;
                    buf[dst..dst + 4].copy_from_slice(&raw[src..src + 4]);
                }
            }
        }
    }

    tauri::ipc::Response::new(buf)
}

#[tauri::command]
fn get_overlay_screen(state: State<AppState>, idx: usize) -> Result<OverlayMonitorInfo, String> {
    let list = state.capture.captured_monitors.lock();
    let m = list
        .get(idx)
        .ok_or_else(|| "No captured screen available".to_string())?;
    let all_monitors: Vec<MonitorBoundsSummary> = list
        .iter()
        .enumerate()
        .map(|(i, mon)| MonitorBoundsSummary {
            index: i,
            log_x: mon.log_x,
            log_y: mon.log_y,
            log_w: mon.log_w,
            log_h: mon.log_h,
            scale_factor: mon.scale_factor,
            coord_scale: mon.coord_scale,
        })
        .collect();
    let windows = state.capture.visible_windows.lock().clone();
    let freeze_screen = state.config.lock().freeze_screen_on_capture;
    Ok(OverlayMonitorInfo {
        session_id: window::current_overlay_session_id(),
        index: idx,
        log_x: m.log_x,
        log_y: m.log_y,
        log_w: m.log_w,
        log_h: m.log_h,
        scale_factor: m.scale_factor,
        coord_scale: m.coord_scale,
        freeze_screen,
        initial_cursor: None,
        initial_selection: None,
        windows,
        all_monitors,
    })
}

#[tauri::command]
async fn get_overlay_frame(app: AppHandle, idx: usize) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let rgba = {
            let list = state.capture.captured_monitors.lock();
            list.get(idx)
                .map(|m| m.rgba.clone())
                .ok_or_else(|| "No captured screen available".to_string())?
        };
        let jpeg = encode_jpeg_bytes(rgba.as_ref(), 92)?;
        Ok(tauri::ipc::Response::new(jpeg))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn cancel_overlay(app: AppHandle, state: State<AppState>) {
    state.overlay_active.store(false, Ordering::SeqCst);
    state.capture.clear_captured_screens();
    window::hide_all_overlay_windows(&app);
}

#[tauri::command]
fn start_scroll_capture(
    app: AppHandle,
    state: State<AppState>,
    gx: f64,
    gy: f64,
    gw: f64,
    gh: f64,
) -> Result<(), String> {
    state.overlay_active.store(false, Ordering::SeqCst);
    window::enter_scroll_mask_mode(&app, gx, gy, gw, gh);
    window::open_scroll_hud_window(&app, gx, gy, gw, gh)?;
    let region = GlobalRect {
        x: gx,
        y: gy,
        w: gw,
        h: gh,
    };
    scroll_capture::start_scroll_loop(app, region, state.scroll_capture.handles());
    Ok(())
}

#[tauri::command]
async fn finish_scroll_capture(app: AppHandle, action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        window::close_scroll_hud_window(&app);
        window::hide_all_overlay_windows(&app);
        let state = app.state::<AppState>();
        let Some(rgba) = state.scroll_capture.stop_and_take() else {
            return Err("未采集到滚动截图画面".into());
        };

        match action.as_str() {
            "copy_only" => {
                clipboard::copy_rgba_image(&rgba)?;
                feedback::notify_clipboard_copied(&app, "长截图已复制到剪贴板");
            }
            "save_only" => {
                let png_bytes = encode_fast_png(&rgba)?;
                instant_save_png(&app, &png_bytes, "scroll")?;
            }
            _ => {
                let pinned = state.capture.store_pinned_rgba(rgba);
                window::open_pin_window(
                    &app,
                    &pinned.id,
                    pinned.width,
                    pinned.height,
                    true,
                    None,
                )?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn cancel_scroll_capture(app: AppHandle, state: State<AppState>) {
    state.scroll_capture.cancel();
    window::close_scroll_hud_window(&app);
    window::hide_all_overlay_windows(&app);
}

#[tauri::command]
fn scroll_mask_passthrough_pulse(app: AppHandle) {
    window::pulse_scroll_mask_passthrough(&app);
}

#[tauri::command]
async fn complete_region_capture(
    app: AppHandle,
    gx: f64,
    gy: f64,
    gw: f64,
    gh: f64,
    annotated_png_base64: Option<String>,
    action: String, // "pin_translate" | "pin_only" | "copy_only" | "save_only"
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let pinned = state
            .capture
            .crop_global_region(gx, gy, gw, gh, annotated_png_base64.as_deref())?;

        // Hide all overlay windows immediately (keep pre-warmed for next instant capture!)
        state.overlay_active.store(false, Ordering::SeqCst);
        state.capture.clear_captured_screens();
        window::hide_all_overlay_windows(&app);

        let cfg = state.config.lock().clone();

        match action.as_str() {
            "copy_only" => {
                clipboard::copy_rgba_image(&pinned.rgba)?;
                state.capture.remove_pinned(&pinned.id);
                feedback::notify_clipboard_copied(&app, "截图已复制到剪贴板");
            }
            "ocr_copy" => {
                let rgba = pinned.rgba.clone();
                let img_w = pinned.width;
                let img_h = pinned.height;
                state.capture.remove_pinned(&pinned.id);
                let img_data_url = encode_fast_png(&rgba)
                    .map(|b| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)))
                    .unwrap_or_default();
                let engine_pref = cfg.ocr_engine.clone();
                let init_label = match engine_pref.as_str() {
                    "rapidocr" => "RapidOCR",
                    "tesseract" => "Tesseract OCR",
                    "apple_vision" => "Apple Vision OCR",
                    "windows_winrt" => "Windows OCR",
                    _ => "OCR",
                };
                *state.ocr_popup_payload.lock() = Some(OcrPopupPayload {
                    engine: init_label.into(),
                    text: String::new(),
                    loading: true,
                    image_data_url: img_data_url.clone(),
                    img_width: img_w,
                    img_height: img_h,
                });
                window::open_ocr_result_window(&app, Some((gx + gw / 2.0, gy + gh / 2.0)))?;

                let app_ocr = app.clone();
                std::thread::spawn(move || {
                    let ocr_res = ocr::recognize_rgba_with_engine(&rgba, &engine_pref);
                    let st = app_ocr.state::<AppState>();
                    *st.ocr_popup_payload.lock() = Some(OcrPopupPayload {
                        engine: ocr_res.engine,
                        text: ocr_res.full_text,
                        loading: false,
                        image_data_url: img_data_url,
                        img_width: img_w,
                        img_height: img_h,
                    });
                    let _ = app_ocr.emit_to("ocr-result", "ocr-result-refresh", ());
                });
            }
            "save_only" => {
                let png_bytes = encode_fast_png(&pinned.rgba)?;
                state.capture.remove_pinned(&pinned.id);
                instant_save_png(&app, &png_bytes, "")?;
            }
            "pin_only" => {
                window::open_sticky_pin_window(&app, &pinned.id, gx, gy, gw, gh)?;
            }
            _ => {
                // pin_translate
                if cfg.clipboard_policy == ClipboardPolicy::AutoImage
                    && clipboard::copy_rgba_image(&pinned.rgba).is_ok()
                {
                    feedback::notify_clipboard_copied(&app, "截图已复制到剪贴板");
                }
                window::open_pin_window(
                    &app,
                    &pinned.id,
                    pinned.width,
                    pinned.height,
                    true,
                    Some((gx + gw / 2.0, gy + gh / 2.0)),
                )?;
            }
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn get_pinned_image(app: AppHandle, id: String) -> Result<PinnedImagePayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.capture.get_pinned_payload(&id)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn set_sticky_window_bounds(
    app: AppHandle,
    label: String,
    x: Option<f64>,
    y: Option<f64>,
    w: f64,
    h: f64,
) -> Result<(), String> {
    window::set_sticky_bounds(&app, &label, x, y, w, h)
}

fn abort_window_ai_stream(state: &AppState, label: &str) {
    if let Some((_, handle)) = state.active_ai_streams.lock().remove(label) {
        handle.abort();
    }
}

#[tauri::command]
fn hide_feature_window(app: AppHandle, state: State<AppState>, label: String) {
    abort_window_ai_stream(&state, &label);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.hide();
    }
    window::sync_macos_activation_policy_excluding(&app, Some(&label));
}

#[tauri::command]
fn close_pin_window(app: AppHandle, state: State<AppState>, id: String, label: String) {
    abort_window_ai_stream(&state, &label);
    state.capture.remove_pinned(&id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.destroy();
    }
    window::sync_macos_activation_policy_excluding(&app, Some(&label));
}

#[tauri::command]
async fn extract_pinned_ocr(app: AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let img = state
            .capture
            .get_pinned(&id)
            .ok_or_else(|| "Pinned image not found".to_string())?;
        let img_data_url = encode_fast_png(&img.rgba)
            .map(|b| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)))
            .unwrap_or_default();
        let ocr_engine = state.config.lock().ocr_engine.clone();
        let init_label = match ocr_engine.as_str() {
            "rapidocr" => "RapidOCR",
            "tesseract" => "Tesseract OCR",
            "apple_vision" => "Apple Vision OCR",
            "windows_winrt" => "Windows OCR",
            _ => "OCR",
        };
        *state.ocr_popup_payload.lock() = Some(OcrPopupPayload {
            engine: init_label.into(),
            text: String::new(),
            loading: true,
            image_data_url: img_data_url.clone(),
            img_width: img.width,
            img_height: img.height,
        });
        window::open_ocr_result_window(&app, None)?;

        let ocr_res = ocr::recognize_rgba_with_engine(&img.rgba, &ocr_engine);
        *state.ocr_popup_payload.lock() = Some(OcrPopupPayload {
            engine: ocr_res.engine,
            text: ocr_res.full_text.clone(),
            loading: false,
            image_data_url: img_data_url,
            img_width: img.width,
            img_height: img.height,
        });
        let _ = app.emit_to("ocr-result", "ocr-result-refresh", ());
        Ok(ocr_res.full_text)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn get_ocr_result(state: State<AppState>) -> Option<OcrPopupPayload> {
    state.ocr_popup_payload.lock().clone()
}

#[tauri::command]
async fn copy_pinned_image(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let img = state
            .capture
            .get_pinned(&id)
            .ok_or_else(|| "Pinned image not found".to_string())?;
        clipboard::copy_rgba_image(&img.rgba)?;
        feedback::notify_clipboard_copied(&app, "图片已复制到剪贴板");
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn save_pinned_image(app: AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let img = state
            .capture
            .get_pinned(&id)
            .ok_or_else(|| "Pinned image not found".to_string())?;
        let png_bytes = encode_fast_png(&img.rgba)?;
        instant_save_png(&app, &png_bytes, "")
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn copy_text_to_clipboard(app: AppHandle, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        clipboard::copy_text(&text)?;
        feedback::notify_clipboard_copied(&app, "已复制到剪贴板");
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn read_text_from_clipboard() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(clipboard::read_text)
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn copy_base64_image(app: AppHandle, data_url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw_b64 = data_url
            .split_once(',')
            .map(|(_, b)| b)
            .unwrap_or(&data_url);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(raw_b64)
            .map_err(|e| format!("Invalid base64 image: {e}"))?;
        let dyn_img = image::load_from_memory(&bytes)
            .map_err(|e| format!("Failed to decode image: {e}"))?;
        clipboard::copy_rgba_image(&dyn_img.to_rgba8())?;
        feedback::notify_clipboard_copied(&app, "图片已复制到剪贴板");
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn save_base64_image(app: AppHandle, data_url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw_b64 = data_url
            .split_once(',')
            .map(|(_, b)| b)
            .unwrap_or(&data_url);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(raw_b64)
            .map_err(|e| format!("Invalid base64 image: {e}"))?;
        instant_save_png(&app, &bytes, "edited")
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Debug, Clone, serde::Serialize)]
struct OcrExtractedEvent {
    request_id: String,
    engine: String,
    full_text: String,
}

#[tauri::command]
async fn ai_edit_image(
    state: State<'_, AppState>,
    request: AiImageEditRequest,
) -> Result<AiImageEditResult, String> {
    let cfg = state.config.lock().clone();
    let image_profiles: Vec<&AiProfile> = cfg
        .profiles
        .iter()
        .filter(|p| p.image_gen_supported)
        .collect();
    let profile = request
        .profile_id
        .as_deref()
        .and_then(|id| image_profiles.iter().find(|p| p.id == id).copied())
        .or_else(|| {
            image_profiles
                .iter()
                .find(|p| p.id == cfg.active_image_profile_id)
                .copied()
        })
        .or_else(|| image_profiles.first().copied())
        .cloned()
        .ok_or("尚未配置生图 / 修图模型，请先在「设置 → AI 模型 & Key」中添加生图模型。")?;

    let ocr_engine_edit = cfg.ocr_engine.clone();
    let ocr_enabled_edit = cfg.ocr_mode_enabled;
    let (png_b64, ocr_text) = if let Some(src_b64) = request.source_image_base64 {
        tauri::async_runtime::spawn_blocking(move || {
            let raw = src_b64.split_once(',').map(|(_, b)| b).unwrap_or(&src_b64);
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(raw)
                .map_err(|e| format!("Invalid source image: {e}"))?;
            let dyn_img = image::load_from_memory(&bytes)
                .map_err(|e| format!("Decode source image failed: {e}"))?;
            let rgba = dyn_img.to_rgba8();
            let txt = if ocr_enabled_edit {
                let ocr_res = ocr::recognize_rgba_with_engine(&rgba, &ocr_engine_edit);
                if ocr_res.full_text.trim().is_empty() {
                    None
                } else {
                    Some(ocr_res.full_text)
                }
            } else {
                None
            };
            let png_bytes = encode_fast_png(&rgba)?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
            Ok::<_, String>((b64, txt))
        })
        .await
        .map_err(|e| format!("Task join error: {e}"))??
    } else {
        let img = state
            .capture
            .get_pinned(&request.image_id)
            .ok_or("未找到当前截图数据")?;
        tauri::async_runtime::spawn_blocking(move || {
            let txt = if ocr_enabled_edit {
                let ocr_res = ocr::recognize_rgba_with_engine(&img.rgba, &ocr_engine_edit);
                if ocr_res.full_text.trim().is_empty() {
                    None
                } else {
                    Some(ocr_res.full_text)
                }
            } else {
                None
            };
            let png_bytes = encode_fast_png(&img.rgba)?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
            Ok::<_, String>((b64, txt))
        })
        .await
        .map_err(|e| format!("Task join error: {e}"))??
    };

    run_ai_image_edit(&profile, &png_b64, &request.prompt, ocr_text.as_deref()).await
}

#[tauri::command]
async fn ai_translate_image_inplace(
    state: State<'_, AppState>,
    request: InplaceTranslateRequest,
) -> Result<InplaceTranslateResult, String> {
    let cfg = state.config.lock().clone();
    let chat_profiles: Vec<&AiProfile> = cfg
        .profiles
        .iter()
        .filter(|p| p.chat_supported)
        .collect();
    let profile = request
        .profile_id
        .as_deref()
        .and_then(|id| chat_profiles.iter().find(|p| p.id == id).copied())
        .or_else(|| {
            chat_profiles
                .iter()
                .find(|p| p.id == cfg.active_profile_id)
                .copied()
        })
        .or_else(|| chat_profiles.first().copied())
        .cloned()
        .ok_or("原位译图需要对话 / 翻译模型，请先在「设置 → AI 模型 & Key」中添加对话模型。")?;

    let preset_id = request
        .preset_id
        .as_deref()
        .unwrap_or(&cfg.active_preset_id);
    let preset = cfg.presets.iter().find(|p| p.id == preset_id).cloned();

    let img = state
        .capture
        .get_pinned(&request.image_id)
        .ok_or("未找到当前截图数据")?;

    // Pure-text pipeline: local native OCR only, ZERO image encoding / ZERO image tokens!
    let ocr_engine_for_inplace = cfg.ocr_engine.clone();
    let ocr_res = tauri::async_runtime::spawn_blocking(move || {
        ocr::recognize_rgba_with_engine(&img.rgba, &ocr_engine_for_inplace)
    })
        .await
        .map_err(|e| format!("Task join error: {e}"))?;

    if ocr_res.blocks.is_empty() {
        return Err("本地 OCR 未检测到文字，请尝试切换至「AI 修图」高级模式或「文字翻译」。".into());
    }

    let resolved_target_lang =
        config::resolve_target_language(&request.target_language, &cfg.ui_language);
    let translated_blocks = translate_ocr_blocks(
        &profile,
        preset.as_ref(),
        &resolved_target_lang,
        &ocr_res.blocks,
    )
    .await?;

    let full_translated_text = translated_blocks
        .iter()
        .map(|b| b.translated.as_str())
        .collect::<Vec<_>>()
        .join("\n");

    Ok(InplaceTranslateResult {
        engine: ocr_res.engine,
        blocks: translated_blocks,
        full_ocr_text: ocr_res.full_text,
        full_translated_text,
    })
}

#[tauri::command]
fn cancel_ai_stream(state: State<AppState>, request_id: String) {
    let mut map = state.active_ai_streams.lock();
    let target_key = map
        .iter()
        .find(|(_, (rid, _))| rid == &request_id)
        .map(|(k, _)| k.clone());
    if let Some(k) = target_key {
        if let Some((_, handle)) = map.remove(&k) {
            handle.abort();
        }
    }
}

#[tauri::command]
fn start_ai_stream(
    app: AppHandle,
    state: State<AppState>,
    mut request: AiStreamRequest,
) -> Result<(), String> {
    let cfg = state.config.lock().clone();
    request.target_language =
        config::resolve_target_language(&request.target_language, &cfg.ui_language);
    let chat_profiles: Vec<&AiProfile> = cfg
        .profiles
        .iter()
        .filter(|p| p.chat_supported)
        .collect();
    let profile = request
        .profile_id
        .as_deref()
        .and_then(|id| chat_profiles.iter().find(|p| p.id == id).copied())
        .or_else(|| {
            chat_profiles
                .iter()
                .find(|p| p.id == cfg.active_profile_id)
                .copied()
        })
        .or_else(|| chat_profiles.first().copied())
        .cloned()
        .ok_or("尚未配置对话 / 识图模型，请先在「设置 → AI 模型 & Key」中添加对话模型。")?;

    let preset_id = request
        .preset_id
        .as_deref()
        .unwrap_or(&cfg.active_preset_id);
    let preset = cfg.presets.iter().find(|p| p.id == preset_id).cloned();

    let pinned_rgba = request
        .image_id
        .as_deref()
        .and_then(|id| state.capture.get_pinned(id))
        .map(|img| img.rgba);

    let need_ocr = request.mode == "ocr_translate" && cfg.ocr_mode_enabled;
    let ocr_engine = cfg.ocr_engine.clone();
    let win_label = request.window_label.clone();
    let win_label_key = win_label.clone();
    let win_label_cleanup = win_label.clone();
    let req_id = request.request_id.clone();
    let req_id_key = req_id.clone();
    let req_id_cleanup = req_id.clone();
    let app_for_task = app.clone();

    // Automatically abort any previous in-flight AI stream for this window (prevents wasted tokens on retry/new query)
    abort_window_ai_stream(&state, &win_label_key);

    let handle = tauri::async_runtime::spawn(async move {
        let (jpeg_b64, ocr_text) = match pinned_rgba {
            Some(rgba) => tauri::async_runtime::spawn_blocking(move || {
                if need_ocr {
                    let ocr_res = ocr::recognize_rgba_with_engine(&rgba, &ocr_engine);
                    if !ocr_res.full_text.trim().is_empty() {
                        // Local OCR succeeded -> skip JPEG encoding (0 image tokens!)
                        (None, Some(ocr_res))
                    } else {
                        // Local OCR empty -> fallback to Vision LLM with JPEG
                        (encode_jpeg_base64(&rgba, 88).ok(), None)
                    }
                } else {
                    (encode_jpeg_base64(&rgba, 88).ok(), None)
                }
            })
            .await
            .map(|(j, o)| {
                if let Some(ref res) = o {
                    if !res.full_text.trim().is_empty() {
                        let _ = app_for_task.emit_to(
                            &win_label,
                            "ocr-extracted",
                            OcrExtractedEvent {
                                request_id: req_id.clone(),
                                engine: res.engine.clone(),
                                full_text: res.full_text.clone(),
                            },
                        );
                    }
                }
                let txt = o.and_then(|res| {
                    if res.full_text.trim().is_empty() {
                        None
                    } else {
                        Some(res.full_text)
                    }
                });
                (j, txt)
            })
            .unwrap_or((None, None)),
            None => (None, None),
        };
        run_ai_stream(app_for_task.clone(), profile, preset, jpeg_b64, ocr_text, request).await;
        let st = app_for_task.state::<AppState>();
        let mut map = st.active_ai_streams.lock();
        if map.get(&win_label_cleanup).map(|(rid, _)| rid.as_str()) == Some(req_id_cleanup.as_str()) {
            map.remove(&win_label_cleanup);
        }
    });

    state
        .active_ai_streams
        .lock()
        .insert(win_label_key, (req_id_key, handle));

    Ok(())
}

fn setup_tray(
    app: &tauri::App,
    ai_enabled: bool,
    ui_language: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let menu = build_tray_menu(app.handle(), ai_enabled, ui_language)?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;

    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("TransShotX")
        .menu(&menu)
        .show_menu_on_left_click(false);

    #[cfg(target_os = "macos")]
    {
        tray_builder = tray_builder.icon_templated(icon);
    }
    #[cfg(not(target_os = "macos"))]
    {
        tray_builder = tray_builder.icon(icon);
    }

    tray_builder
        .on_menu_event(|app, event| {
            let h = app.clone();
            match event.id.as_ref() {
                "region" => {
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = trigger_region_capture(&h);
                    });
                }
                "fullscreen" => {
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = trigger_fullscreen_capture(&h);
                    });
                }
                "quick_chat" => {
                    let _ = window::toggle_quick_chat_window(app);
                }
                "quick" => {
                    let _ = window::toggle_quick_translate_window(app);
                }
                "settings" => {
                    let _ = window::open_settings_window(app);
                }
                "quit" => {
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = window::open_settings_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    logger::install_panic_hook();
    let initial_config = load_config();
    let app_state = AppState {
        config: Mutex::new(initial_config.clone()),
        capture: CaptureStore::default(),
        overlay_active: Arc::new(AtomicBool::new(false)),
        ocr_popup_payload: Mutex::new(None),
        scroll_capture: scroll_capture::ScrollCaptureState::default(),
        shortcuts_paused: AtomicBool::new(false),
        shortcut_conflicts: Mutex::new(HashMap::new()),
        active_ai_streams: Mutex::new(HashMap::new()),
    };

    let log_plugin = tauri_plugin_log::Builder::new()
        .level(log::LevelFilter::Info)
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
        .clear_targets()
        .target(tauri_plugin_log::Target::new(
            tauri_plugin_log::TargetKind::Folder {
                path: logger::log_dir(),
                file_name: Some("transshotx".into()),
            },
        ))
        .build();

    tauri::Builder::default()
        .plugin(log_plugin)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = window::open_settings_window(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .manage(app_state)
        .setup(move |app| {
            log::info!(
                "[app.startup] TransShotX v{} started on {} ({})",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS,
                std::env::consts::ARCH
            );
            setup_tray(app, initial_config.ai_enabled, &initial_config.ui_language)?;
            register_shortcuts(app.handle(), &initial_config);
            apply_theme_to_windows(app.handle(), &initial_config.theme);
            apply_visibility_preferences(app.handle(), initial_config.show_in_tray);
            window::prewarm_overlay_windows(app.handle());
            feedback::prewarm_toast_window(app.handle());

            // On macOS, if the user already completed onboarding but Screen Recording is ungranted
            // (typical after updating/reinstalling an unsigned build), auto-clear the stale TCC entry once
            // so the user only needs to toggle the switch ON without manually removing the old record.
            permissions::auto_reset_stale_screen_recording_if_needed(
                initial_config.onboarding_completed,
            );

            // Industry-standard launch lifecycle:
            // - Autostart at login (--autostart): stay silent in menu bar / system tray
            // - User manually opens .app / .exe (or permissions missing): show main Settings window
            let launched_by_autostart = std::env::args().any(|a| a == "--autostart");
            if !launched_by_autostart
                || !initial_config.onboarding_completed
                || !permissions::check_permissions().all_granted
            {
                let _ = window::open_settings_window(app.handle());
            }
            Ok(())
        })
        .on_window_event(|win, event| {
            // Keep app alive in system tray when user closes Settings / Quick windows
            let label = win.label();
            if label == "settings"
                || label == "quick-translate"
                || label == "quick-chat"
                || label == "ocr-result"
            {
                if label == "settings" {
                    if let WindowEvent::Focused(false) | WindowEvent::CloseRequested { .. } = event {
                        let state = win.state::<AppState>();
                        if state.shortcuts_paused.swap(false, Ordering::SeqCst) {
                            let cfg = state.config.lock().clone();
                            register_shortcuts(win.app_handle(), &cfg);
                        }
                    }
                }
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    abort_window_ai_stream(&win.state::<AppState>(), label);
                    let _ = win.hide();
                    window::sync_macos_activation_policy_excluding(win.app_handle(), Some(label));
                }
            } else if label.starts_with("pin-") || label.starts_with("sticky-") {
                if let WindowEvent::Destroyed = event {
                    let prefix = label
                        .trim_start_matches("pin-")
                        .trim_start_matches("sticky-");
                    let state = win.state::<AppState>();
                    abort_window_ai_stream(&state, label);
                    let mut map = state.capture.pinned_images.lock();
                    map.retain(|k, _| !k.starts_with(prefix));
                    window::sync_macos_activation_policy_excluding(win.app_handle(), Some(label));
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            preview_clipboard_sound,
            get_app_version,
            get_autostart_enabled,
            set_autostart_enabled,
            open_config_dir,
            open_log_dir,
            write_frontend_error_log,
            open_save_dir,
            pick_save_dir,
            check_for_updates,
            download_and_install_update,
            check_system_permissions,
            request_system_permission,
            get_default_shortcuts,
            set_shortcuts_paused,
            get_shortcut_conflicts,
            get_available_ocr_engines,
            install_rapidocr,
            uninstall_rapidocr,
            get_config,
            update_config,
            reset_all_data,
            fetch_ai_models,
            test_ai_profile,
            start_region_capture,
            start_fullscreen_capture,
            open_quick_chat,
            open_quick_translate,
            open_settings,
            render_blur_patch,
            sample_magnifier,
            get_overlay_screen,
            get_overlay_frame,
            cancel_overlay,
            complete_region_capture,
            start_scroll_capture,
            finish_scroll_capture,
            cancel_scroll_capture,
            scroll_mask_passthrough_pulse,
            get_pinned_image,
            set_sticky_window_bounds,
            hide_feature_window,
            close_pin_window,
            extract_pinned_ocr,
            get_ocr_result,
            copy_pinned_image,
            save_pinned_image,
            copy_base64_image,
            save_base64_image,
            copy_text_to_clipboard,
            read_text_from_clipboard,
            start_ai_stream,
            cancel_ai_stream,
            ai_edit_image,
            ai_translate_image_inplace,
        ])
        .build(tauri::generate_context!())
        .expect("error while building TransShotX")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                ocr::shutdown_rapidocr_daemon();
            }
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                // Clicking the Dock icon or re-launching TransShotX.app opens the main window
                let _ = window::open_settings_window(app_handle);
            }
            let _ = (app_handle, event);
        });
}
