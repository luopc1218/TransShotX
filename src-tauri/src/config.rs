use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

static ACTIVE_PROXY: Lazy<Mutex<(String, String)>> =
    Lazy::new(|| Mutex::new(("system".into(), String::new())));

type HttpClientCacheKey = (String, String, u64);
static HTTP_CLIENT_POOL: Lazy<Mutex<HashMap<HttpClientCacheKey, reqwest::Client>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub fn sync_active_proxy(mode: &str, url: &str) {
    let next_mode = mode.trim().to_string();
    let next_url = url.trim().to_string();
    let mut g = ACTIVE_PROXY.lock();
    if g.0 != next_mode || g.1 != next_url {
        g.0 = next_mode;
        g.1 = next_url;
        // Invalidate pooled HTTP clients so new proxy settings take effect immediately
        HTTP_CLIENT_POOL.lock().clear();
    }
}

/// Return a pooled `reqwest::Client` that reuses live TCP/TLS Keep-Alive connections
/// and obeys the user's proxy preference (`system` | `direct` | `custom`).
pub fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    let (mode, url) = ACTIVE_PROXY.lock().clone();
    let key = (mode.clone(), url.clone(), timeout_secs);
    if let Some(existing) = HTTP_CLIENT_POOL.lock().get(&key) {
        return Ok(existing.clone());
    }

    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(60))
        .user_agent("TransShotX");

    match mode.as_str() {
        "direct" => {
            builder = builder.no_proxy();
        }
        "custom" => {
            if !url.is_empty() {
                let normalized = if url.contains("://") {
                    url
                } else {
                    format!("http://{url}")
                };
                let proxy = reqwest::Proxy::all(&normalized)
                    .map_err(|e| format!("代理地址无效 ({normalized}): {e}"))?;
                builder = builder.proxy(proxy);
            }
        }
        _ => {}
    }

    let client = builder
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let mut pool = HTTP_CLIENT_POOL.lock();
    if pool.len() > 16 {
        pool.clear();
    }
    pool.insert(key, client.clone());
    Ok(client)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderType {
    OpenaiCompatible,
    Gemini,
    Anthropic,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ModelCapability {
    #[default]
    Chat,
    Image,
}

pub fn is_image_model_name(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    [
        "image",
        "imagen",
        "dall-e",
        "dalle",
        "flux",
        "kontext",
        "seedream",
        "seededit",
        "ideogram",
        "midjourney",
        "recraft",
        "kolors",
        "wanx",
        "cogview",
        "stable-diffusion",
        "sdxl",
        "sd3",
        "nano-banana",
    ]
    .iter()
    .any(|kw| m.contains(kw))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProfile {
    pub id: String,
    pub name: String,
    pub provider: ProviderType,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub vision_supported: bool,
    #[serde(default)]
    pub capability: ModelCapability,
    #[serde(default = "default_true")]
    pub chat_supported: bool,
    #[serde(default)]
    pub image_gen_supported: bool,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub top_p: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlossaryPreset {
    pub id: String,
    pub name: String,
    pub system_prompt: String,
    pub glossary_terms: String,
}

fn default_quick_chat_shortcut() -> String {
    #[cfg(target_os = "macos")]
    {
        "Cmd+Option+C".into()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Alt+Shift+C".into()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutsConfig {
    pub region_capture: String,
    pub fullscreen_capture: String,
    #[serde(default = "default_quick_chat_shortcut", alias = "repeat_region")]
    pub quick_chat: String,
    pub quick_translate: String,
}

impl Default for ShortcutsConfig {
    fn default() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self {
                region_capture: "Cmd+Option+A".into(),
                fullscreen_capture: "Cmd+Option+F".into(),
                quick_chat: "Cmd+Option+C".into(),
                quick_translate: "Cmd+Option+T".into(),
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            Self {
                region_capture: "Alt+Shift+A".into(),
                fullscreen_capture: "Alt+Shift+F".into(),
                quick_chat: "Alt+Shift+C".into(),
                quick_translate: "Alt+Shift+T".into(),
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ClipboardPolicy {
    Manual,
    AutoImage,
    AutoTranslation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub display_x: i32,
    pub display_y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

fn default_true() -> bool {
    true
}

fn default_sound_name() -> String {
    "Pop".into()
}

fn default_ui_language() -> String {
    "system".into()
}

fn default_ocr_engine() -> String {
    "auto".into()
}

fn default_proxy_mode() -> String {
    "system".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default = "default_true")]
    pub ai_enabled: bool,
    #[serde(default)]
    pub freeze_screen_on_capture: bool,
    #[serde(default = "default_true")]
    pub ocr_mode_enabled: bool,
    #[serde(default = "default_ocr_engine")]
    pub ocr_engine: String,
    #[serde(default = "default_true")]
    pub clipboard_notify: bool,
    #[serde(default = "default_true")]
    pub clipboard_sound_enabled: bool,
    #[serde(default = "default_sound_name")]
    pub clipboard_sound_name: String,
    #[serde(default = "default_true")]
    pub show_in_dock: bool,
    #[serde(default = "default_true")]
    pub show_in_tray: bool,
    #[serde(default)]
    pub save_dir: String,
    #[serde(default = "default_ui_language")]
    pub ui_language: String,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default = "default_proxy_mode")]
    pub proxy_mode: String,
    #[serde(default)]
    pub proxy_url: String,
    pub active_profile_id: String,
    #[serde(default)]
    pub active_image_profile_id: String,
    pub profiles: Vec<AiProfile>,
    pub active_preset_id: String,
    pub presets: Vec<GlossaryPreset>,
    pub target_language: String,
    #[serde(default)]
    pub theme: ThemeMode,
    pub shortcuts: ShortcutsConfig,
    pub clipboard_policy: ClipboardPolicy,
    pub auto_translate_on_pin: bool,
    pub game_mode_no_activate: bool,
    pub auto_read_clipboard_in_quick_translate: bool,
    pub last_region: Option<CaptureRegion>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            ai_enabled: true,
            freeze_screen_on_capture: false,
            ocr_mode_enabled: true,
            ocr_engine: default_ocr_engine(),
            clipboard_notify: true,
            clipboard_sound_enabled: true,
            clipboard_sound_name: default_sound_name(),
            show_in_dock: true,
            show_in_tray: true,
            save_dir: String::new(),
            ui_language: default_ui_language(),
            onboarding_completed: false,
            proxy_mode: default_proxy_mode(),
            proxy_url: String::new(),
            active_profile_id: String::new(),
            active_image_profile_id: String::new(),
            profiles: Vec::new(),
            active_preset_id: String::new(),
            presets: Vec::new(),
            target_language: "auto".into(),
            theme: ThemeMode::System,
            shortcuts: ShortcutsConfig::default(),
            clipboard_policy: ClipboardPolicy::Manual,
            auto_translate_on_pin: true,
            game_mode_no_activate: true,
            auto_read_clipboard_in_quick_translate: false,
            last_region: None,
        }
    }
}

pub fn resolve_target_language(target_lang: &str, ui_language: &str) -> String {
    let trimmed = target_lang.trim();
    if !trimmed.is_empty() && trimmed != "auto" {
        return trimmed.to_string();
    }
    match ui_language.trim() {
        "zh-CN" => "简体中文".into(),
        "ja" => "日本語".into(),
        "en" => "English".into(),
        _ => {
            let env_locale = std::env::var("LC_ALL")
                .or_else(|_| std::env::var("LANG"))
                .unwrap_or_default()
                .to_lowercase();
            if env_locale.starts_with("ja") {
                "日本語".into()
            } else if env_locale.starts_with("en") {
                "English".into()
            } else {
                "简体中文".into()
            }
        }
    }
}

pub fn config_path() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("TransShotX").join("config.json")
}

pub fn resolved_save_dir(cfg: &AppConfig) -> PathBuf {
    let custom = cfg.save_dir.trim();
    if !custom.is_empty() {
        return PathBuf::from(custom);
    }
    dirs::desktop_dir()
        .or_else(dirs::picture_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn load_config() -> AppConfig {
    let path = config_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&content) {
            let mut changed = false;
            if !content.contains("\"image_gen_supported\"") {
                for p in &mut cfg.profiles {
                    if p.capability == ModelCapability::Image
                        || p.id == cfg.active_image_profile_id
                        || is_image_model_name(&p.model)
                    {
                        p.image_gen_supported = true;
                        if p.capability == ModelCapability::Image || is_image_model_name(&p.model) {
                            p.chat_supported = false;
                        }
                        changed = true;
                    }
                }
            }
            if !cfg.active_profile_id.is_empty()
                && !cfg
                    .profiles
                    .iter()
                    .any(|p| p.id == cfg.active_profile_id && p.chat_supported)
            {
                cfg.active_profile_id = cfg
                    .profiles
                    .iter()
                    .find(|p| p.chat_supported)
                    .map(|p| p.id.clone())
                    .unwrap_or_default();
                changed = true;
            }
            if !cfg.active_image_profile_id.is_empty()
                && !cfg
                    .profiles
                    .iter()
                    .any(|p| p.id == cfg.active_image_profile_id && p.image_gen_supported)
            {
                cfg.active_image_profile_id = cfg
                    .profiles
                    .iter()
                    .find(|p| p.image_gen_supported)
                    .map(|p| p.id.clone())
                    .unwrap_or_default();
                changed = true;
            }
            if changed {
                let _ = save_config(&cfg);
            }
            sync_active_proxy(&cfg.proxy_mode, &cfg.proxy_url);
            return cfg;
        }
    }
    let default_cfg = AppConfig::default();
    let _ = save_config(&default_cfg);
    sync_active_proxy(&default_cfg.proxy_mode, &default_cfg.proxy_url);
    default_cfg
}

pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    sync_active_proxy(&cfg.proxy_mode, &cfg.proxy_url);
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Failed to serialize config: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write config: {e}"))?;
    Ok(())
}
