use once_cell::sync::Lazy;
use parking_lot::Mutex;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024; // 2 MB per file, keep 1 rotated backup (~4 MB max)

static LOG_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

pub fn log_dir() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("TransShotX").join("logs")
}

pub fn log_file_path() -> PathBuf {
    log_dir().join("transshotx.log")
}

/// Convert Unix timestamp (seconds) into UTC `YYYY-MM-DD HH:MM:SS` without external date crates.
fn format_utc_timestamp() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = now.as_secs() as i64;
    let millis = now.subsec_millis();

    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil-from-days algorithm
    let z = total_secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02} {hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn write_line(level: &str, scope: &str, message: &str) {
    let _guard = LOG_LOCK.lock();
    let dir = log_dir();
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join("transshotx.log");

    // Rotate if log exceeds MAX_LOG_BYTES
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() >= MAX_LOG_BYTES {
            let backup = dir.join("transshotx.prev.log");
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(&path, &backup);
        }
    }

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let ts = format_utc_timestamp();
        let clean_msg = message.replace('\r', " ").replace('\n', " \\n ");
        let _ = writeln!(file, "[{ts}] [{level}] [{scope}] {clean_msg}");
    }
}

pub fn log_info(scope: &str, message: &str) {
    write_line("INFO", scope, message);
}

pub fn log_warn(scope: &str, message: &str) {
    write_line("WARN", scope, message);
}

pub fn log_error(scope: &str, message: &str) {
    write_line("ERROR", scope, message);
}

/// Capture any Rust panic into `transshotx.log` before process termination.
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
        log_error("panic", &format!("at {loc}: {payload}"));
        prev(info);
    }));
}
