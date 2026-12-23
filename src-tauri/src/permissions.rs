use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionStatus {
    pub platform: String,
    pub screen_recording: bool,
    pub all_granted: bool,
}

#[cfg(target_os = "macos")]
mod macos {
    use std::process::Command;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    pub fn check() -> super::PermissionStatus {
        let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
        super::PermissionStatus {
            platform: "macos".into(),
            screen_recording,
            all_granted: screen_recording,
        }
    }

    pub fn request_screen_recording() -> bool {
        let granted = unsafe { CGRequestScreenCaptureAccess() };
        if !granted {
            let _ = Command::new("open")
                .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
                .spawn();
        }
        granted
    }

    pub fn open_screen_recording_settings() {
        let _ = Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn();
    }

    /// Clear stale macOS TCC ScreenCapture entry (common after updating/reinstalling ad-hoc signed builds)
    /// and immediately open System Settings so the user can re-grant once cleanly.
    pub fn reset_screen_recording() {
        let _ = Command::new("tccutil")
            .args(["reset", "ScreenCapture", "com.transshotx.app"])
            .status();
        let _ = unsafe { CGRequestScreenCaptureAccess() };
        open_screen_recording_settings();
    }
}

pub fn check_permissions() -> PermissionStatus {
    #[cfg(target_os = "macos")]
    {
        macos::check()
    }
    #[cfg(target_os = "windows")]
    {
        PermissionStatus {
            platform: "windows".into(),
            screen_recording: true,
            all_granted: true,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        PermissionStatus {
            platform: "linux".into(),
            screen_recording: true,
            all_granted: true,
        }
    }
}

pub fn request_permission(kind: &str) -> PermissionStatus {
    #[cfg(target_os = "macos")]
    {
        match kind {
            "screen_recording" => {
                macos::request_screen_recording();
            }
            "screen_recording_settings" => {
                macos::open_screen_recording_settings();
            }
            "reset_screen_recording" => {
                macos::reset_screen_recording();
            }
            _ => {}
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
    }
    check_permissions()
}
