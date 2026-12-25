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

#[cfg(target_os = "windows")]
fn synth_windows_wav(sound_name: &str) -> Vec<u8> {
    use std::f32::consts::TAU;

    const SR: u32 = 44_100;
    let duration_ms: u32 = match sound_name {
        "Pop" => 70,
        "Tink" => 85,
        "Ping" => 165,
        "Glass" => 210,
        "Hero" => 220,
        "Submarine" => 210,
        _ => 70,
    };
    let num_samples = (SR as usize * duration_ms as usize) / 1000;
    let data_bytes = (num_samples * 2) as u32;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);

    // Standard 44-byte PCM WAV header (mono, 16-bit, 44.1 kHz)
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&SR.to_le_bytes());
    wav.extend_from_slice(&(SR * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());

    let mut phase1 = 0.0_f32;
    let mut phase2 = 0.0_f32;
    let mut phase3 = 0.0_f32;

    for i in 0..num_samples {
        let t = i as f32 / SR as f32;
        let progress = i as f32 / num_samples as f32;
        // Smooth 3ms attack to eliminate clicks
        let attack = (t / 0.003).min(1.0);

        let sample = match sound_name {
            "Glass" => {
                // Bright crystalline chime (C6 + G6 + C7 harmonics)
                let env = attack * (-14.0 * t).exp();
                let s = 0.50 * (TAU * 1046.5 * t).sin()
                    + 0.32 * (TAU * 1568.0 * t).sin()
                    + 0.18 * (TAU * 2093.0 * t).sin();
                s * env * 0.42
            }
            "Tink" => {
                // Crisp high metallic tap
                let env = attack * (-38.0 * t).exp();
                let s = 0.65 * (TAU * 1760.0 * t).sin() + 0.35 * (TAU * 3520.0 * t).sin();
                s * env * 0.40
            }
            "Ping" => {
                // Clean pure E6 ping with gentle tail
                let env = attack * (-18.0 * t).exp();
                let s = 0.80 * (TAU * 1318.5 * t).sin() + 0.20 * (TAU * 2637.0 * t).sin();
                s * env * 0.42
            }
            "Hero" => {
                // Uplifting two-note chime (C5 -> G5)
                let split = 0.085;
                if t < split {
                    let env = attack * (-12.0 * t).exp();
                    (0.75 * (TAU * 523.25 * t).sin() + 0.25 * (TAU * 1046.5 * t).sin())
                        * env
                        * 0.42
                } else {
                    let t2 = t - split;
                    let a2 = (t2 / 0.003).min(1.0);
                    let env = a2 * (-15.0 * t2).exp();
                    (0.75 * (TAU * 783.99 * t2).sin() + 0.25 * (TAU * 1568.0 * t2).sin())
                        * env
                        * 0.45
                }
            }
            "Submarine" => {
                // Warm mellow resonant low ping (E4 + B4)
                let env = attack * (-13.0 * t).exp();
                let s = 0.72 * (TAU * 329.63 * t).sin() + 0.28 * (TAU * 493.88 * t).sin();
                s * env * 0.48
            }
            _ => {
                // "Pop": soft upward bubble pop (360Hz -> 780Hz)
                let freq = 360.0 + 420.0 * progress;
                phase1 += TAU * freq / SR as f32;
                phase2 += TAU * (freq * 1.5) / SR as f32;
                phase3 += TAU * (freq * 2.0) / SR as f32;
                let env = attack * (-36.0 * t).exp();
                (0.75 * phase1.sin() + 0.18 * phase2.sin() + 0.07 * phase3.sin()) * env * 0.50
            }
        };

        let pcm = (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
        wav.extend_from_slice(&pcm.to_le_bytes());
    }

    wav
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
            if name == "System" {
                #[link(name = "AppKit", kind = "framework")]
                extern "C" {
                    fn NSBeep();
                }
                unsafe {
                    NSBeep();
                }
            } else {
                let allowed = ["Pop", "Glass", "Tink", "Ping", "Hero", "Submarine"];
                let safe = if allowed.contains(&name.as_str()) {
                    name.as_str()
                } else {
                    "Pop"
                };
                let path = format!("/System/Library/Sounds/{safe}.aiff");
                let _ = Command::new("afplay").arg(&path).status();
            }
        }

        #[cfg(target_os = "windows")]
        {
            if name == "System" {
                #[link(name = "user32")]
                extern "system" {
                    fn MessageBeep(u_type: u32) -> i32;
                }
                // MB_ICONASTERISK (0x40): Windows system default notification sound
                unsafe {
                    let _ = MessageBeep(0x00000040);
                }
            } else {
                #[link(name = "winmm")]
                extern "system" {
                    fn PlaySoundW(
                        psz_sound: *const u8,
                        hmod: *mut std::ffi::c_void,
                        fdw_sound: u32,
                    ) -> i32;
                }
                // SND_SYNC (0x0000) | SND_NODEFAULT (0x0002) | SND_MEMORY (0x0004)
                // Runs inside our background thread so UI never blocks and buffer stays valid during playback.
                let wav = synth_windows_wav(&name);
                unsafe {
                    let _ = PlaySoundW(wav.as_ptr(), std::ptr::null_mut(), 0x0006);
                }
            }
        }

        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let file = match name.as_str() {
                "System" => "/usr/share/sounds/freedesktop/stereo/bell.oga",
                "Glass" | "Hero" => "/usr/share/sounds/freedesktop/stereo/complete.oga",
                "Tink" | "Ping" => "/usr/share/sounds/freedesktop/stereo/message.oga",
                _ => "/usr/share/sounds/freedesktop/stereo/camera-shutter.oga",
            };
            if Command::new("paplay").arg(file).status().is_err() {
                let _ = Command::new("canberra-gtk-play")
                    .args(["-i", if name == "System" { "bell" } else { "camera-shutter" }])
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
        crate::window::disable_window_transitions(&win);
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
        crate::window::disable_window_transitions(&win);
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
        crate::window::show_window_no_activate(&win);

        // Auto-hide after 1.6s unless a newer toast superseded this one
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1600));
            if TOAST_SEQ.load(Ordering::SeqCst) == seq {
                if let Some(w) = app_clone.get_webview_window("toast") {
                    crate::window::hide_window_reliable(&w);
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
