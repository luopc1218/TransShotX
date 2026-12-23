export type ProviderType = "openai_compatible" | "gemini" | "anthropic";

export type ModelCapability = "chat" | "image";

export interface AiProfile {
  id: string;
  name: string;
  provider: ProviderType;
  base_url: string;
  api_key: string;
  model: string;
  vision_supported: boolean;
  capability?: ModelCapability;
  chat_supported?: boolean;
  image_gen_supported?: boolean;
  temperature?: number | null;
  top_p?: number | null;
  max_tokens?: number | null;
  timeout_secs?: number | null;
}

const IMAGE_MODEL_KEYWORDS = [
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
];

export function isImageModelName(model: string): boolean {
  const m = model.toLowerCase();
  return IMAGE_MODEL_KEYWORDS.some((kw) => m.includes(kw));
}

export function hasChatCapability(p: AiProfile): boolean {
  if (typeof p.chat_supported === "boolean") return p.chat_supported;
  if (p.capability === "image") return false;
  return !isImageModelName(p.model);
}

export function hasImageCapability(p: AiProfile): boolean {
  if (typeof p.image_gen_supported === "boolean") return p.image_gen_supported;
  if (p.capability === "image") return true;
  return isImageModelName(p.model);
}

export function getProfileCapability(p: AiProfile): ModelCapability {
  return hasImageCapability(p) && !hasChatCapability(p) ? "image" : "chat";
}

export interface GlossaryPreset {
  id: string;
  name: string;
  system_prompt: string;
  glossary_terms: string;
}

export interface ShortcutsConfig {
  region_capture: string;
  fullscreen_capture: string;
  quick_chat: string;
  quick_translate: string;
}

export type ClipboardPolicy = "manual" | "auto_image" | "auto_translation";

export type ThemeMode = "system" | "light" | "dark";

export type UiLanguage = "system" | "zh-CN" | "en" | "ja";

export interface CaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  display_x: number;
  display_y: number;
}

export interface OcrEngineOption {
  id: string;
  name: string;
  available: boolean;
  recommended: boolean;
  installable: boolean;
  managed_installed: boolean;
  note: string;
  pros: string;
  cons: string;
}

export type ProxyMode = "system" | "direct" | "custom";

export interface AppConfig {
  ai_enabled: boolean;
  freeze_screen_on_capture?: boolean;
  ocr_mode_enabled?: boolean;
  ocr_engine?: string;
  proxy_mode?: ProxyMode;
  proxy_url?: string;
  clipboard_notify: boolean;
  clipboard_sound_enabled: boolean;
  clipboard_sound_name: string;
  show_in_dock?: boolean;
  show_in_tray?: boolean;
  save_dir?: string;
  ui_language?: UiLanguage;
  onboarding_completed?: boolean;
  active_profile_id: string;
  active_image_profile_id: string;
  profiles: AiProfile[];
  active_preset_id: string;
  presets: GlossaryPreset[];
  target_language: string;
  theme: ThemeMode;
  shortcuts: ShortcutsConfig;
  clipboard_policy: ClipboardPolicy;
  auto_translate_on_pin: boolean;
  game_mode_no_activate: boolean;
  auto_read_clipboard_in_quick_translate: boolean;
  last_region: CaptureRegion | null;
}

export interface GlobalRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WindowRectInfo {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  app_name: string;
}

export interface MonitorBoundsSummary {
  index: number;
  log_x: number;
  log_y: number;
  log_w: number;
  log_h: number;
  scale_factor: number;
  coord_scale?: number;
}

export interface OverlayMonitorInfo {
  session_id: number;
  index: number;
  log_x: number;
  log_y: number;
  log_w: number;
  log_h: number;
  scale_factor: number;
  coord_scale?: number;
  freeze_screen?: boolean;
  initial_cursor: [number, number] | null;
  initial_selection: GlobalRect | null;
  windows: WindowRectInfo[];
  all_monitors?: MonitorBoundsSummary[];
}

export interface PinnedImagePayload {
  id: string;
  image_data_url: string;
  width: number;
  height: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiStreamRequest {
  request_id: string;
  window_label: string;
  profile_id?: string | null;
  preset_id?: string | null;
  image_id?: string | null;
  text?: string | null;
  target_language: string;
  mode: "ocr_translate" | "text_translate" | "qa" | "chat";
  history: ChatMessage[];
}

export interface StreamChunkEvent {
  request_id: string;
  delta: string;
}

export interface StreamDoneEvent {
  request_id: string;
}

export interface StreamErrorEvent {
  request_id: string;
  error: string;
}

export const AUTO_TARGET_LANGUAGE = "auto";

export const TARGET_LANGUAGES = [
  "简体中文",
  "繁體中文",
  "English",
  "日本語",
  "한국어",
  "Français",
  "Deutsch",
  "Español",
  "Русский",
];
