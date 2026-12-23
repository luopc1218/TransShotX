use crate::AppState;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

static TOAST_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, serde::Serialize)]
struct ToastPayload {
    message: String,
    seq: u64,
}

/// Play a crisp native OS sound asynchronously (zero UI blocking)
pub fn play_sound(sound_name: &str) {
    let name = sound_name.trim().to_string();
    if name.is_empty() {
        return;
    }

    std::thread::spawn(move || {
        #[cfg(target_os = "macos")]
        {
            let allowed = ["Pop", "Glass", "Tink", "Ping", "Hero", "Submarine"];
            let safe = if allowed.contains(&name.as_str()) {
                name.as_str()
            } else {
                "Pop"
            };
            let path = format!("/System/Library/Sounds/{safe}.aiff");
            let _ = Command::new("afplay").arg(&path).status();
        }

        #[cfg(target_os = "windows")]
        {
            #[link(name = "user32")]
            extern "system" {
                fn MessageBeep(u_type: u32) -> i32;
            }
            // Instant native Win32 sound (<0.1ms, zero PowerShell spawn):
            // MB_OK (0x00), MB_ICONHAND (0x10), MB_ICONQUESTION (0x20),
            // MB_ICONEXCLAMATION (0x30), MB_ICONASTERISK (0x40)
            let code: u32 = match name.as_str() {
                "Glass" | "Hero" => 0x00000030,
                "Tink" | "Ping" => 0x00000000,
                "Submarine" => 0x00000020,
                _ => 0x00000040,
            };
            unsafe {
                let _ = MessageBeep(code);
            }
        }

        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let file = match name.as_str() {
                "Glass" | "Hero" => "/usr/share/sounds/freedesktop/stereo/complete.oga",
                "Tink" | "Ping" => "/usr/share/sounds/freedesktop/stereo/message.oga",
                _ => "/usr/share/sounds/freedesktop/stereo/camera-shutter.oga",
            };
            if Command::new("paplay").arg(file).status().is_err() {
                let _ = Command::new("canberra-gtk-play")
                    .args(["-i", "camera-shutter"])
                    .status();
            }
        }
    });
}

/// Pre-warm hidden click-through HUD toast window for instant zero-focus clipboard feedback
pub fn prewarm_toast_window(app: &AppHandle) {
    if app.get_webview_window("toast").is_some() {
        return;
    }
    if let Ok(win) = WebviewWindowBuilder::new(
        app,
        "toast",
        WebviewUrl::App("/?window=toast".into()),
    )
    .title("TransShotX Toast")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .focused(false)
    .visible(false)
    .inner_size(260.0, 52.0)
    .build()
    {
        let _ = win.set_ignore_cursor_events(true);
    }
}

/// Show a non-focusing, click-through HUD toast near bottom-center of the active cursor monitor
pub fn show_toast(app: &AppHandle, message: &str) {
    let seq = TOAST_SEQ.fetch_add(1, Ordering::SeqCst) + 1;

    if app.get_webview_window("toast").is_none() {
        prewarm_toast_window(app);
    }

    if let Some(win) = app.get_webview_window("toast") {
        let _ = win.set_ignore_cursor_events(true);
        // Position bottom-center above Dock/Taskbar on the active monitor
        if let Some(mon) = crate::window::resolve_active_monitor(app, None) {
            let sf = mon.scale_factor().max(1.0);
            #[cfg(target_os = "macos")]
            {
                let sw = (mon.size().width as f64) / sf;
                let sh = (mon.size().height as f64) / sf;
                let px = (mon.position().x as f64) / sf + (sw - 260.0) / 2.0;
                let py = (mon.position().y as f64) / sf + sh - 130.0;
                let _ = win.set_position(tauri::LogicalPosition::new(px, py));
            }
            #[cfg(not(target_os = "macos"))]
            {
                let tw = (260.0 * sf).round();
                let px = (mon.position().x as f64 + (mon.size().width as f64 - tw) / 2.0).round() as i32;
                let py = (mon.position().y as f64 + mon.size().height as f64 - 130.0 * sf).round() as i32;
                let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
            }
        }

        let _ = app.emit_to(
            "toast",
            "toast-show",
            ToastPayload {
                message: message.to_string(),
                seq,
            },
        );
        let _ = win.show();

        // Auto-hide after 1.6s unless a newer toast superseded this one
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1600));
            if TOAST_SEQ.load(Ordering::SeqCst) == seq {
                if let Some(w) = app_clone.get_webview_window("toast") {
                    let _ = w.hide();
                }
            }
        });
    }
}

/// Trigger configured clipboard feedback (HUD toast + sound) on any successful copy
pub fn notify_clipboard_copied(app: &AppHandle, message: &str) {
    let state = app.state::<AppState>();
    let (notify, sound_enabled, sound_name) = {
        let cfg = state.config.lock();
        (
            cfg.clipboard_notify,
            cfg.clipboard_sound_enabled,
            cfg.clipboard_sound_name.clone(),
        )
    };

    if sound_enabled {
        play_sound(&sound_name);
    }
    if notify {
        show_toast(app, message);
    }
}
