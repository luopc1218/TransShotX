use std::path::PathBuf;

pub fn log_dir() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("TransShotX").join("logs")
}

pub fn log_file_path() -> PathBuf {
    log_dir().join("transshotx.log")
}

/// Forward any Rust panic to `log::error!` (persisted by `tauri-plugin-log`) before process termination.
pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".into()
        };
        log::error!("[panic] at {loc}: {payload}");
        prev(info);
    }));
}
