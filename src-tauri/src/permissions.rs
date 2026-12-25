use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicBool;

#[cfg(target_os = "macos")]
static AUTO_RESET_PERFORMED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionStatus {
    pub platform: String,
    pub screen_recording: bool,
    pub all_granted: bool,
    pub auto_reset_performed: bool,
}

#[cfg(target_os = "macos")]
mod macos {
    use super::AUTO_RESET_PERFORMED;
    use std::process::Command;
    use std::sync::atomic::Ordering;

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
            auto_reset_performed: AUTO_RESET_PERFORMED.load(Ordering::SeqCst),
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

    /// Automatically reset stale macOS ScreenCapture TCC entry ONCE per launch when the user
    /// had already completed onboarding previously (meaning an update/reinstall changed the ad-hoc CDHash).
    /// Also pre-registers the new binary in System Settings via `CGRequestScreenCaptureAccess()`
    /// so the user only needs to toggle the switch ON without manually removing the old entry.
    pub fn auto_reset_stale_if_needed(onboarding_completed: bool) -> bool {
        if !onboarding_completed {
            return false;
        }
        if unsafe { CGPreflightScreenCaptureAccess() } {
            return false;
        }
        if AUTO_RESET_PERFORMED.swap(true, Ordering::SeqCst) {
            return false;
        }
        log::info!(
            "[permissions] Detected ungranted ScreenCapture after onboarding (likely app update/reinstall); auto-resetting stale TCC entry"
        );
        let _ = Command::new("tccutil")
            .args(["reset", "ScreenCapture", "com.transshotx.app"])
            .status();
        let _ = unsafe { CGRequestScreenCaptureAccess() };
        true
    }
}

pub fn auto_reset_stale_screen_recording_if_needed(onboarding_completed: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::auto_reset_stale_if_needed(onboarding_completed)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = onboarding_completed;
        false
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
            auto_reset_performed: false,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        PermissionStatus {
            platform: "linux".into(),
            screen_recording: true,
            all_granted: true,
            auto_reset_performed: false,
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
