import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Languages,
  KeyRound,
  Keyboard,
  BookOpen,
  SlidersHorizontal,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Save,
  Sun,
  Moon,
  Laptop,
  RotateCcw,
  RefreshCw,
  Power,
  ShieldCheck,
  DownloadCloud,
  FolderOpen,
  ExternalLink,
  Sparkles,
  Bell,
  Volume2,
  Wand2,
  MessageSquare,
  X,
  ChevronDown,
  ChevronRight,
  Sliders,
  AppWindow,
} from "lucide-react";
import {
  TARGET_LANGUAGES,
  hasChatCapability,
  hasImageCapability,
  isImageModelName,
  type AiProfile,
  type AppConfig,
  type ProviderType,
  type ShortcutsConfig,
  type ThemeMode,
} from "../types";
import { applyDomTheme } from "../hooks/useTheme";
import {
  detectOs,
  formatShortcut,
  isCloseWindowShortcut,
  keyboardEventToShortcut,
} from "../utils/shortcuts";

import type { PermissionStatus } from "../components/PermissionGate";

type TabKey = "general" | "models" | "shortcuts" | "presets";

interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_url: string | null;
  message: string;
}

export const SettingsWindow: React.FC = () => {
  const [tab, setTab] = useState<TabKey>("general");
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveToast, setSaveToast] = useState("");
  const [showKeyIds, setShowKeyIds] = useState<Record<string, boolean>>({});
  const [expandedAdvIds, setExpandedAdvIds] = useState<Record<string, boolean>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [fetchingModelsId, setFetchingModelsId] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
  const [modelPickerId, setModelPickerId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [recordingKey, setRecordingKey] = useState<keyof ShortcutsConfig | null>(null);

  // General tab states
  const [appVersion, setAppVersion] = useState("0.1.0");
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [permStatus, setPermStatus] = useState<PermissionStatus | null>(null);
  const [checkingPerm, setCheckingPerm] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const os = detectOs();

  useEffect(() => {
    if (!recordingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingKey(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        setConfig((prev) => {
          if (!prev) return prev;
          const next = { ...prev, shortcuts: { ...prev.shortcuts, [recordingKey]: "" } };
          void persistConfig(next);
          return next;
        });
        setRecordingKey(null);
        return;
      }
      const combo = keyboardEventToShortcut(e, os);
      if (combo) {
        setConfig((prev) => {
          if (!prev) return prev;
          const next = { ...prev, shortcuts: { ...prev.shortcuts, [recordingKey]: combo } };
          void persistConfig(next);
          return next;
        });
        setRecordingKey(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingKey, os]);

  useEffect(() => {
    if (recordingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCloseWindowShortcut(e)) {
        e.preventDefault();
        getCurrentWindow().hide();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recordingKey]);

  const resetDefaultShortcuts = async () => {
    if (!config) return;
    try {
      const defaults = await invoke<ShortcutsConfig>("get_default_shortcuts");
      persistConfig({ ...config, shortcuts: defaults });
    } catch (err) {
      setActionError(String(err));
    }
  };

  useEffect(() => {
    invoke<AppConfig>("get_config").then(setConfig);
    invoke<string>("get_app_version").then(setAppVersion).catch(() => {});
    invoke<boolean>("get_autostart_enabled").then(setAutostart).catch(() => {});
    invoke<PermissionStatus>("check_system_permissions").then(setPermStatus).catch(() => {});

    let unlisten: (() => void) | null = null;
    getCurrentWindow()
      .listen<string>("settings-navigate", (ev) => {
        const target = ev.payload as TabKey;
        if (target === "general" || target === "models" || target === "shortcuts" || target === "presets") {
          setTab(target);
        }
      })
      .then((u) => {
        unlisten = u;
      });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleToggleAutostart = async () => {
    if (autostartBusy) return;
    setAutostartBusy(true);
    setActionError("");
    try {
      const next = await invoke<boolean>("set_autostart_enabled", { enabled: !autostart });
      setAutostart(next);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setAutostartBusy(false);
    }
  };

  const handleRefreshPermissions = async () => {
    setCheckingPerm(true);
    try {
      const res = await invoke<PermissionStatus>("check_system_permissions");
      setPermStatus(res);
    } finally {
      setCheckingPerm(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setActionError("");
    try {
      const res = await invoke<UpdateCheckResult>("check_for_updates");
      setUpdateInfo(res);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const persistConfig = async (next: AppConfig) => {
    setConfig(next);
    applyDomTheme(next.theme || "system");
    setSaving(true);
    try {
      await invoke("update_config", { config: next });
      setSaveToast("设置已保存");
      setTimeout(() => setSaveToast(""), 1800);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleThemeSwitch = (theme: ThemeMode) => {
    if (!config) return;
    persistConfig({ ...config, theme });
  };

  const updateProfile = (id: string, patch: Partial<AiProfile>, persist = false) => {
    if (!config) return;
    const profiles = config.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p));
    const next = { ...config, profiles };
    if (persist) {
      persistConfig(next);
    } else {
      setConfig(next);
    }
  };

  const toggleCapabilityTag = (
    id: string,
    field: "chat_supported" | "vision_supported" | "image_gen_supported"
  ) => {
    if (!config) return;
    const profiles = config.profiles.map((p) => {
      if (p.id !== id) return p;
      const curChat = hasChatCapability(p);
      const curImg = hasImageCapability(p);
      const nextProfile: AiProfile = {
        ...p,
        chat_supported: field === "chat_supported" ? !curChat : curChat,
        vision_supported: field === "vision_supported" ? !p.vision_supported : p.vision_supported,
        image_gen_supported: field === "image_gen_supported" ? !curImg : curImg,
      };
      // Prevent turning off both chat and image at the same time
      if (!nextProfile.chat_supported && !nextProfile.image_gen_supported) {
        nextProfile.chat_supported = true;
      }
      nextProfile.capability =
        nextProfile.image_gen_supported && !nextProfile.chat_supported ? "image" : "chat";
      return nextProfile;
    });

    let active_profile_id = config.active_profile_id;
    let active_image_profile_id = config.active_image_profile_id;
    if (!profiles.some((p) => p.id === active_profile_id && hasChatCapability(p))) {
      active_profile_id = profiles.find((p) => hasChatCapability(p))?.id ?? "";
    }
    if (!profiles.some((p) => p.id === active_image_profile_id && hasImageCapability(p))) {
      active_image_profile_id = profiles.find((p) => hasImageCapability(p))?.id ?? "";
    }

    persistConfig({ ...config, profiles, active_profile_id, active_image_profile_id });
  };

  const addCustomProfile = () => {
    if (!config) return;
    const id = `profile-${Date.now()}`;
    const newProfile: AiProfile = {
      id,
      name: "",
      provider: "openai_compatible",
      base_url: "",
      api_key: "",
      model: "",
      vision_supported: true,
      capability: "chat",
      chat_supported: true,
      image_gen_supported: false,
      temperature: null,
      top_p: null,
      max_tokens: null,
      timeout_secs: null,
    };
    const active_profile_id = config.active_profile_id || id;
    persistConfig({
      ...config,
      active_profile_id,
      profiles: [...config.profiles, newProfile],
    });
  };

  const deleteProfile = (id: string) => {
    if (!config) return;
    const profiles = config.profiles.filter((p) => p.id !== id);
    const active_profile_id =
      config.active_profile_id === id
        ? (profiles.find((p) => hasChatCapability(p))?.id ?? "")
        : config.active_profile_id;
    const active_image_profile_id =
      config.active_image_profile_id === id
        ? (profiles.find((p) => hasImageCapability(p))?.id ?? "")
        : config.active_image_profile_id;
    persistConfig({ ...config, profiles, active_profile_id, active_image_profile_id });
  };

  const addCustomPreset = () => {
    if (!config) return;
    const id = `preset-${Date.now()}`;
    const nextPreset = {
      id,
      name: "",
      system_prompt: "",
      glossary_terms: "",
    };
    const active_preset_id = config.active_preset_id || id;
    setConfig({ ...config, active_preset_id, presets: [...config.presets, nextPreset] });
  };

  const deletePreset = (id: string) => {
    if (!config) return;
    const presets = config.presets.filter((p) => p.id !== id);
    const active_preset_id =
      config.active_preset_id === id ? (presets[0]?.id ?? "") : config.active_preset_id;
    persistConfig({ ...config, presets, active_preset_id });
  };

  const testProfile = async (profile: AiProfile) => {
    setTestingId(profile.id);
    try {
      const msg = await invoke<string>("test_ai_profile", { profile });
      setTestResult((prev) => ({ ...prev, [profile.id]: { ok: true, msg } }));
    } catch (err) {
      setTestResult((prev) => ({ ...prev, [profile.id]: { ok: false, msg: String(err) } }));
    } finally {
      setTestingId(null);
    }
  };

  const handleFetchModels = async (profile: AiProfile) => {
    setFetchingModelsId(profile.id);
    try {
      const models = await invoke<string[]>("fetch_ai_models", { profile });
      setFetchedModels((prev) => ({ ...prev, [profile.id]: models }));
      setModelPickerId(profile.id);
      if (models.length === 0) {
        setTestResult((prev) => ({
          ...prev,
          [profile.id]: { ok: false, msg: "接口未返回模型列表，请手动输入模型名" },
        }));
      }
    } catch (err) {
      setTestResult((prev) => ({ ...prev, [profile.id]: { ok: false, msg: String(err) } }));
    } finally {
      setFetchingModelsId(null);
    }
  };

  if (!config) {
    return (
      <div className="w-screen h-screen bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 flex items-center justify-center text-sm">
        正在加载 TransShotX...
      </div>
    );
  }

  const chatProfiles = config.profiles.filter((p) => hasChatCapability(p));
  const imageProfiles = config.profiles.filter((p) => hasImageCapability(p));
  const activeProfile =
    chatProfiles.find((p) => p.id === config.active_profile_id) || chatProfiles[0];
  const activeImageProfile = imageProfiles.find((p) => p.id === config.active_image_profile_id);
  const currentTheme: ThemeMode = config.theme || "system";
  const aiEnabled = config.ai_enabled ?? true;

  const handleToggleAiMode = () => {
    const nextAi = !aiEnabled;
    if (!nextAi && (tab === "models" || tab === "presets")) {
      setTab("general");
    }
    persistConfig({ ...config, ai_enabled: nextAi });
  };

  return (
    <div className="w-screen h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex overflow-hidden select-none transition-colors duration-150">
      {/* Sidebar */}
      <aside className="w-56 bg-white/90 dark:bg-slate-900/80 border-r border-slate-200/90 dark:border-slate-800/90 flex flex-col p-4 shrink-0">
        <div className="flex items-center gap-2.5 px-2 mb-6">
          <img src="/app-icon.png" alt="TransShotX" className="w-8 h-8 object-contain" />
          <div>
            <div className="font-bold text-sm tracking-tight text-slate-900 dark:text-white">
              TransShotX
            </div>
          </div>
        </div>

        <nav className="space-y-1 flex-1">
          {[
            { key: "general" as TabKey, label: "通用", icon: SlidersHorizontal, show: true },
            { key: "models" as TabKey, label: "AI 模型 & Key", icon: KeyRound, show: aiEnabled },
            { key: "shortcuts" as TabKey, label: "外观与快捷键", icon: Keyboard, show: true },
            { key: "presets" as TabKey, label: "场景与游戏术语表", icon: BookOpen, show: aiEnabled },
          ]
            .filter((item) => item.show)
            .map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => setTab(item.key)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                  active
                    ? "bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-300 border border-blue-200 dark:border-cyan-500/30"
                    : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-200 border border-transparent"
                }`}
              >
                <Icon className="w-4 h-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Quick Theme Switcher in Sidebar Footer */}
        <div className="mt-auto pt-3 border-t border-slate-200/90 dark:border-slate-800/80 space-y-2.5 px-1">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950/80 border border-slate-200/80 dark:border-slate-800">
            {[
              { value: "light" as ThemeMode, label: "亮色", icon: Sun },
              { value: "dark" as ThemeMode, label: "暗色", icon: Moon },
              { value: "system" as ThemeMode, label: "自动", icon: Laptop },
            ].map((item) => {
              const Icon = item.icon;
              const isSelected = currentTheme === item.value;
              return (
                <button
                  key={item.value}
                  onClick={() => handleThemeSwitch(item.value)}
                  className={`flex items-center justify-center gap-1 py-1 rounded-lg text-[10px] font-medium transition cursor-pointer ${
                    isSelected
                      ? "bg-white dark:bg-slate-800 text-blue-600 dark:text-cyan-300 shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
            {aiEnabled && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0">对话模型</span>
                  <span
                    title={activeProfile?.name || activeProfile?.model || "未配置"}
                    className="min-w-0 flex-1 text-right text-blue-600 dark:text-cyan-400 truncate"
                  >
                    {activeProfile?.name || activeProfile?.model || "未配置"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0">生图模型</span>
                  <span
                    title={activeImageProfile?.name || activeImageProfile?.model || "未配置"}
                    className="min-w-0 flex-1 text-right text-violet-600 dark:text-violet-400 truncate"
                  >
                    {activeImageProfile?.name || activeImageProfile?.model || "未配置"}
                  </span>
                </div>
              </>
            )}
            <div className="text-[10px] text-slate-400 dark:text-slate-500">
              关闭此窗口将自动最小化到系统托盘
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Bar */}
        <header className="h-14 px-6 border-b border-slate-200/90 dark:border-slate-800/80 flex items-center justify-between shrink-0 bg-white/70 dark:bg-slate-950/80 backdrop-blur">
          <h1 className="text-sm font-semibold text-slate-900 dark:text-white">
            {tab === "general" && "通用设置"}
            {tab === "models" && "AI 服务商与 API Key 配置 (BYOK)"}
            {tab === "shortcuts" && "外观主题与全局快捷键"}
            {tab === "presets" && "翻译场景预设与游戏专有名词表"}
          </h1>
          <div className="flex items-center gap-3">
            {saveToast && (
              <span className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {saveToast}
              </span>
            )}
            {tab !== "general" && (
              <button
                onClick={() => persistConfig(config)}
                disabled={saving}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? "保存中..." : "保存配置"}
              </button>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {actionError && (
            <div className="rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 p-3 text-xs text-red-700 dark:text-red-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          )}

          {/* TAB 1: GENERAL */}
          {tab === "general" && (
            <div className="space-y-4 max-w-2xl">
              {/* AI Mode Switch */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-gradient-to-br from-blue-500/15 to-cyan-500/15 text-blue-600 dark:text-cyan-400">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      AI 模式
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      关闭后隐藏所有 AI 入口，仅作为轻量截图软件使用
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={aiEnabled}
                  onClick={handleToggleAiMode}
                  className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                    aiEnabled
                      ? "bg-blue-600 dark:bg-cyan-500"
                      : "bg-slate-300 dark:bg-slate-700"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                      aiEnabled ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {/* Launch at Login */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400">
                    <Power className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      开机自动启动
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      登录系统时静默驻留后台；手动打开应用时显示主界面
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autostart}
                  disabled={autostartBusy}
                  onClick={handleToggleAutostart}
                  className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                    autostart
                      ? "bg-blue-600 dark:bg-cyan-500"
                      : "bg-slate-300 dark:bg-slate-700"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                      autostart ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {/* Dock / Menu Bar (macOS) or Taskbar / System Tray (Windows/Linux) Visibility */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3.5 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-violet-50 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400">
                      <AppWindow className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {os === "macos" ? "在程序坞 (Dock) 中显示" : "在任务栏中显示"}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {os === "macos"
                          ? "关闭后仅作为顶部菜单栏应用运行"
                          : "关闭后隐藏任务栏图标，仅保留系统托盘"}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.show_in_dock ?? true}
                    onClick={() => {
                      const nextDock = !(config.show_in_dock ?? true);
                      const nextTray = nextDock ? (config.show_in_tray ?? true) : true;
                      persistConfig({ ...config, show_in_dock: nextDock, show_in_tray: nextTray });
                    }}
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                      (config.show_in_dock ?? true)
                        ? "bg-blue-600 dark:bg-cyan-500"
                        : "bg-slate-300 dark:bg-slate-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        (config.show_in_dock ?? true) ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-4">
                  <div className="pl-11">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {os === "macos" ? "在顶部菜单栏显示" : "在系统托盘中显示"}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {os === "macos"
                        ? "至少保留程序坞或菜单栏之一以便随时呼出"
                        : "至少保留任务栏或系统托盘之一以便随时呼出"}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.show_in_tray ?? true}
                    onClick={() => {
                      const nextTray = !(config.show_in_tray ?? true);
                      const nextDock = nextTray ? (config.show_in_dock ?? true) : true;
                      persistConfig({ ...config, show_in_dock: nextDock, show_in_tray: nextTray });
                    }}
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                      (config.show_in_tray ?? true)
                        ? "bg-blue-600 dark:bg-cyan-500"
                        : "bg-slate-300 dark:bg-slate-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        (config.show_in_tray ?? true) ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Clipboard Feedback (HUD Toast + Sound) */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-4 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      <Bell className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        复制成功提示
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        写入剪贴板后在屏幕底部弹出轻提示
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.clipboard_notify ?? true}
                    onClick={() =>
                      persistConfig({
                        ...config,
                        clipboard_notify: !(config.clipboard_notify ?? true),
                      })
                    }
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                      (config.clipboard_notify ?? true)
                        ? "bg-blue-600 dark:bg-cyan-500"
                        : "bg-slate-300 dark:bg-slate-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        (config.clipboard_notify ?? true) ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400">
                        <Volume2 className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          复制提示音
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          点击下方音效可立即试听
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={config.clipboard_sound_enabled ?? true}
                      onClick={() =>
                        persistConfig({
                          ...config,
                          clipboard_sound_enabled: !(config.clipboard_sound_enabled ?? true),
                        })
                      }
                      className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                        (config.clipboard_sound_enabled ?? true)
                          ? "bg-blue-600 dark:bg-cyan-500"
                          : "bg-slate-300 dark:bg-slate-700"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                          (config.clipboard_sound_enabled ?? true) ? "translate-x-5" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {(config.clipboard_sound_enabled ?? true) && (
                    <div className="flex flex-wrap gap-2 pl-11">
                      {["Pop", "Glass", "Tink", "Ping", "Hero", "Submarine"].map((sound) => {
                        const selected = (config.clipboard_sound_name || "Pop") === sound;
                        return (
                          <button
                            key={sound}
                            type="button"
                            onClick={() => {
                              persistConfig({ ...config, clipboard_sound_name: sound });
                              invoke("preview_clipboard_sound", { soundName: sound });
                            }}
                            className={`px-3 py-1 rounded-xl text-xs font-medium border transition cursor-pointer ${
                              selected
                                ? "bg-blue-50 dark:bg-cyan-500/20 border-blue-400 dark:border-cyan-500/50 text-blue-600 dark:text-cyan-300"
                                : "bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700"
                            }`}
                          >
                            {sound}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* System Permissions */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                        系统授权状态
                        {permStatus?.all_granted ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium">
                            <CheckCircle2 className="w-3 h-3" />
                            已授权
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-medium">
                            未授权
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {os === "macos" ? "录屏与系统录音权限" : "当前系统无需额外隐私授权"}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={handleRefreshPermissions}
                      disabled={checkingPerm}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingPerm ? "animate-spin" : ""}`} />
                      检查
                    </button>
                    {os === "macos" && (
                      <button
                        onClick={() =>
                          invoke("request_system_permission", {
                            kind: "screen_recording_settings",
                          })
                        }
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        系统设置
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Check for Updates */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                      <DownloadCloud className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                        版本与更新
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          v{appVersion}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {updateInfo ? updateInfo.message : "检查 GitHub Releases 最新版本"}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={handleCheckUpdates}
                    disabled={checkingUpdate}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer shrink-0"
                  >
                    {checkingUpdate ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    检查更新
                  </button>
                </div>

                {updateInfo?.has_update && updateInfo.release_url && (
                  <div className="flex items-center justify-between pt-2 border-t border-slate-200/80 dark:border-slate-800 text-xs">
                    <span className="text-blue-600 dark:text-cyan-400 font-medium">
                      新版本 v{updateInfo.latest_version} 已发布
                    </span>
                    <a
                      href={updateInfo.release_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 text-white hover:brightness-110"
                    >
                      前往下载
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}
              </div>

              {/* Default Screenshot Save Directory */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2 rounded-xl bg-sky-50 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400 shrink-0">
                    <FolderOpen className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      截图默认保存目录
                    </div>
                    <div
                      title={config.save_dir || "桌面 (Desktop)"}
                      className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate font-mono"
                    >
                      {config.save_dir?.trim() ? config.save_dir : "默认（桌面）"}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={async () => {
                      const picked = await invoke<string | null>("pick_save_dir");
                      if (picked) {
                        persistConfig({ ...config, save_dir: picked });
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    更改目录
                  </button>
                  <button
                    onClick={() => invoke("open_save_dir")}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    打开
                  </button>
                </div>
              </div>

              {/* Config Directory */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <FolderOpen className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      本地配置文件
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      查看或备份 config.json
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => invoke("open_config_dir")}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                >
                  打开目录
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: AI MODELS & API KEYS */}
          {tab === "models" && (
            <div className="space-y-5">
              {/* Prominent Target Language Selector Card */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400">
                      <Languages className="w-4 h-4" />
                    </div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      默认翻译目标语言
                    </span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-300 text-xs font-medium">
                    {config.target_language}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {TARGET_LANGUAGES.map((lang) => {
                    const active = config.target_language === lang;
                    return (
                      <button
                        key={lang}
                        onClick={() => persistConfig({ ...config, target_language: lang })}
                        className={`px-3.5 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                          active
                            ? "bg-gradient-to-r from-blue-600 to-cyan-500 border-transparent text-white shadow-sm shadow-cyan-500/20"
                            : "bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-blue-300 dark:hover:border-cyan-500/40"
                        }`}
                      >
                        {lang}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Default Model Assignment Dropdowns (Unified Top Control) */}
              {config.profiles.length > 0 && (
                <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    默认模型分配
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1.5">
                      <label className="block text-slate-500 dark:text-slate-400">
                        默认对话 / 翻译模型
                      </label>
                      <select
                        value={activeProfile?.id || ""}
                        onChange={(e) =>
                          persistConfig({ ...config, active_profile_id: e.target.value })
                        }
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:border-blue-500 dark:focus:border-cyan-500 rounded-xl px-3 py-2 text-xs text-slate-800 dark:text-slate-200 outline-none"
                      >
                        {chatProfiles.length === 0 ? (
                          <option value="">暂无可用对话模型</option>
                        ) : (
                          chatProfiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name || p.model || "未命名模型"}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-slate-500 dark:text-slate-400">
                        默认修图 / 生图模型（可选）
                      </label>
                      <select
                        value={config.active_image_profile_id || ""}
                        onChange={(e) =>
                          persistConfig({ ...config, active_image_profile_id: e.target.value })
                        }
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:border-violet-500 dark:focus:border-violet-400 rounded-xl px-3 py-2 text-xs text-slate-800 dark:text-slate-200 outline-none"
                      >
                        <option value="">暂不指定</option>
                        {imageProfiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name || p.model || "未命名模型"}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* AI Services Section Header */}
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  AI 模型服务 ({config.profiles.length})
                </h2>
                <button
                  onClick={addCustomProfile}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-50 dark:bg-cyan-500/15 hover:bg-blue-100 dark:hover:bg-cyan-500/25 border border-blue-200 dark:border-cyan-500/30 text-xs font-medium text-blue-700 dark:text-cyan-300 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新增模型
                </button>
              </div>

              <div className="space-y-3">
                {config.profiles.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700/80 bg-white/70 dark:bg-slate-900/40 p-8 text-center space-y-3">
                    <KeyRound className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto" />
                    <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      暂无 AI 服务配置
                    </div>
                    <button
                      onClick={addCustomProfile}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      新增模型
                    </button>
                  </div>
                )}

                {config.profiles.map((p) => {
                  const canChat = hasChatCapability(p);
                  const canImage = hasImageCapability(p);
                  const isDefaultChat = activeProfile?.id === p.id;
                  const isDefaultImage = activeImageProfile?.id === p.id;
                  const advOpen = !!expandedAdvIds[p.id];
                  const res = testResult[p.id];
                  const modelsList = fetchedModels[p.id] || [];
                  const filteredModels = modelsList.filter((m) =>
                    !p.model.trim()
                      ? true
                      : m.toLowerCase().includes(p.model.trim().toLowerCase())
                  );
                  const officialBaseUrl =
                    p.provider === "gemini"
                      ? "https://generativelanguage.googleapis.com/v1beta"
                      : p.provider === "anthropic"
                        ? "https://api.anthropic.com/v1"
                        : "https://api.openai.com/v1";
                  const modelPlaceholder = canImage && !canChat
                    ? p.provider === "gemini"
                      ? "gemini-3.1-flash-image-preview"
                      : "gpt-image-1"
                    : p.provider === "gemini"
                      ? "gemini-2.5-flash"
                      : p.provider === "anthropic"
                        ? "claude-3-7-sonnet-latest"
                        : "gpt-4o-mini";

                  return (
                    <div
                      key={p.id}
                      className={`rounded-2xl p-4 border transition space-y-3.5 ${
                        isDefaultChat || isDefaultImage
                          ? "bg-white dark:bg-slate-900/90 border-blue-300/90 dark:border-cyan-500/40 shadow-sm"
                          : "bg-white/75 dark:bg-slate-900/50 border-slate-200 dark:border-slate-800"
                      }`}
                    >
                      {/* Row 1: Name + Inline Test Result + Test + Delete */}
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          value={p.name}
                          onChange={(e) => updateProfile(p.id, { name: e.target.value })}
                          onBlur={() => persistConfig(config)}
                          placeholder="配置名称（如：Gemini / DeepSeek / OpenAI）"
                          className="flex-1 min-w-0 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:border-blue-500 dark:focus:border-cyan-500 rounded-xl px-3 py-1.5 font-medium text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none"
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          {res && (
                            <span
                              title={res.msg}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium max-w-[160px] truncate ${
                                res.ok
                                  ? "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : "bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300"
                              }`}
                            >
                              {res.ok ? (
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                              ) : (
                                <AlertCircle className="w-3 h-3 shrink-0" />
                              )}
                              <span className="truncate">{res.ok ? "连接成功" : res.msg}</span>
                            </span>
                          )}
                          <button
                            onClick={() => testProfile(p)}
                            disabled={testingId === p.id}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-blue-600 dark:text-cyan-300 flex items-center gap-1 cursor-pointer"
                          >
                            {testingId === p.id && <Loader2 className="w-3 h-3 animate-spin" />}
                            测试
                          </button>
                          <button
                            title="删除配置"
                            onClick={() => deleteProfile(p.id)}
                            className="p-1.5 rounded-lg hover:bg-red-500/15 text-slate-400 hover:text-red-500 dark:hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Row 2: Provider + Multi-Select Capability Tags */}
                      <div className="grid grid-cols-5 gap-3 text-xs">
                        <div className="col-span-3 space-y-1.5">
                          <label className="block text-slate-500 dark:text-slate-400">接口协议</label>
                          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
                            {[
                              { value: "openai_compatible" as ProviderType, label: "OpenAI 兼容" },
                              { value: "gemini" as ProviderType, label: "Google Gemini" },
                              { value: "anthropic" as ProviderType, label: "Claude" },
                            ].map((item) => {
                              const selected = p.provider === item.value;
                              return (
                                <button
                                  key={item.value}
                                  type="button"
                                  onClick={() => updateProfile(p.id, { provider: item.value }, true)}
                                  className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                                    selected
                                      ? "bg-white dark:bg-slate-800 text-blue-600 dark:text-cyan-300 shadow-xs"
                                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                                  }`}
                                >
                                  {item.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="col-span-2 space-y-1.5">
                          <label className="block text-slate-500 dark:text-slate-400">
                            模型能力（可多选）
                          </label>
                          <div className="flex items-center gap-1.5 h-[36px]">
                            <button
                              type="button"
                              onClick={() => toggleCapabilityTag(p.id, "chat_supported")}
                              className={`flex-1 py-1.5 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1 transition cursor-pointer ${
                                canChat
                                  ? "bg-blue-50 dark:bg-cyan-500/15 border-blue-300 dark:border-cyan-500/40 text-blue-600 dark:text-cyan-300"
                                  : "bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500"
                              }`}
                            >
                              <MessageSquare className="w-3 h-3" />
                              对话
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleCapabilityTag(p.id, "vision_supported")}
                              className={`flex-1 py-1.5 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1 transition cursor-pointer ${
                                p.vision_supported
                                  ? "bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                                  : "bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500"
                              }`}
                            >
                              <Eye className="w-3 h-3" />
                              视觉
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleCapabilityTag(p.id, "image_gen_supported")}
                              className={`flex-1 py-1.5 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1 transition cursor-pointer ${
                                canImage
                                  ? "bg-violet-50 dark:bg-violet-500/15 border-violet-300 dark:border-violet-500/40 text-violet-600 dark:text-violet-300"
                                  : "bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500"
                              }`}
                            >
                              <Wand2 className="w-3 h-3" />
                              生图
                            </button>
                          </div>
                        </div>
                      </div>

                      {canImage && (
                        <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/25 px-3 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>生图能力专用于 AI 像素修图高级功能，Token 消耗较高且生成速度较慢</span>
                        </div>
                      )}

                      {/* Row 3: Full-Width Base URL */}
                      <div className="text-xs">
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-slate-500 dark:text-slate-400">Base URL</label>
                          {p.base_url !== officialBaseUrl && (
                            <button
                              type="button"
                              onClick={() => updateProfile(p.id, { base_url: officialBaseUrl }, true)}
                              className="text-[11px] text-blue-600 dark:text-cyan-400 hover:underline cursor-pointer"
                            >
                              填入官方地址
                            </button>
                          )}
                        </div>
                        <input
                          type="text"
                          value={p.base_url}
                          onChange={(e) => updateProfile(p.id, { base_url: e.target.value })}
                          onBlur={() => persistConfig(config)}
                          placeholder={officialBaseUrl}
                          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 font-mono outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                        />
                      </div>

                      {/* Row 4: API Key + Model (with Fetch Models picker) */}
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <label className="block text-slate-500 dark:text-slate-400 mb-1">API Key</label>
                          <div className="flex items-center bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl focus-within:border-blue-500 dark:focus-within:border-cyan-500 px-3">
                            <input
                              type={showKeyIds[p.id] ? "text" : "password"}
                              value={p.api_key}
                              onChange={(e) => updateProfile(p.id, { api_key: e.target.value })}
                              onBlur={() => persistConfig(config)}
                              placeholder={p.provider === "gemini" ? "AIza..." : "sk-..."}
                              className="flex-1 bg-transparent py-2 text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 font-mono outline-none"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setShowKeyIds((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                              }
                              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                            >
                              {showKeyIds[p.id] ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="relative">
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-slate-500 dark:text-slate-400">模型名称 (Model)</label>
                            <button
                              type="button"
                              onClick={() => handleFetchModels(p)}
                              disabled={fetchingModelsId === p.id}
                              className="flex items-center gap-1 text-[11px] text-blue-600 dark:text-cyan-400 hover:underline disabled:opacity-50 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${fetchingModelsId === p.id ? "animate-spin" : ""}`}
                              />
                              拉取模型
                            </button>
                          </div>
                          <input
                            type="text"
                            value={p.model}
                            onFocus={() => {
                              if (modelsList.length > 0) setModelPickerId(p.id);
                            }}
                            onBlur={() => {
                              setTimeout(() => setModelPickerId(null), 160);
                              persistConfig(config);
                            }}
                            onChange={(e) => updateProfile(p.id, { model: e.target.value })}
                            placeholder={modelPlaceholder}
                            className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 font-mono outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                          />
                          {modelPickerId === p.id && filteredModels.length > 0 && (
                            <div className="absolute left-0 right-0 top-full mt-1 max-h-44 overflow-y-auto rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl z-30 p-1">
                              {filteredModels.slice(0, 60).map((m) => {
                                const looksImage = isImageModelName(m);
                                return (
                                  <button
                                    key={m}
                                    type="button"
                                    onMouseDown={() => {
                                      const patch: Partial<AiProfile> = { model: m };
                                      if (looksImage) {
                                        patch.image_gen_supported = true;
                                      }
                                      updateProfile(p.id, patch, true);
                                      setModelPickerId(null);
                                    }}
                                    className="w-full flex items-center justify-between gap-2 text-left px-2.5 py-1.5 rounded-lg hover:bg-blue-50 dark:hover:bg-cyan-500/15 text-xs font-mono text-slate-800 dark:text-slate-200 cursor-pointer"
                                  >
                                    <span className="truncate">{m}</span>
                                    {looksImage && (
                                      <span className="shrink-0 font-sans text-[10px] px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-500/20 text-violet-700 dark:text-violet-300">
                                        生图
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Row 5: Collapsible Advanced Settings (Temperature / Top-P / Max Tokens / Timeout) */}
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedAdvIds((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                          }
                          className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
                        >
                          {advOpen ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                          <Sliders className="w-3 h-3" />
                          <span>高级设置</span>
                          {(p.temperature != null ||
                            p.top_p != null ||
                            p.max_tokens != null ||
                            p.timeout_secs != null) && (
                            <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-300 text-[10px]">
                              已自定义
                            </span>
                          )}
                        </button>

                        {advOpen && (
                          <div className="mt-3 grid grid-cols-2 gap-3 text-xs bg-slate-50/80 dark:bg-slate-950/60 rounded-xl p-3 border border-slate-200/70 dark:border-slate-800/80">
                            {/* Temperature */}
                            <div className="space-y-1">
                              <div className="flex items-center justify-between">
                                <label className="text-slate-500 dark:text-slate-400">
                                  Temperature（温度）
                                </label>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                    {p.temperature != null ? p.temperature.toFixed(1) : "默认"}
                                  </span>
                                  {p.temperature != null && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateProfile(p.id, { temperature: null }, true)
                                      }
                                      className="text-[10px] text-blue-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                    >
                                      重置
                                    </button>
                                  )}
                                </div>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={2}
                                step={0.1}
                                value={p.temperature ?? 0.3}
                                onChange={(e) =>
                                  updateProfile(p.id, {
                                    temperature: parseFloat(e.target.value),
                                  })
                                }
                                onMouseUp={() => persistConfig(config)}
                                className="w-full accent-blue-600 dark:accent-cyan-500 cursor-pointer"
                              />
                            </div>

                            {/* Top P */}
                            <div className="space-y-1">
                              <div className="flex items-center justify-between">
                                <label className="text-slate-500 dark:text-slate-400">
                                  Top P（核采样）
                                </label>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                    {p.top_p != null ? p.top_p.toFixed(2) : "默认"}
                                  </span>
                                  {p.top_p != null && (
                                    <button
                                      type="button"
                                      onClick={() => updateProfile(p.id, { top_p: null }, true)}
                                      className="text-[10px] text-blue-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                    >
                                      重置
                                    </button>
                                  )}
                                </div>
                              </div>
                              <input
                                type="range"
                                min={0.05}
                                max={1}
                                step={0.05}
                                value={p.top_p ?? 1}
                                onChange={(e) =>
                                  updateProfile(p.id, { top_p: parseFloat(e.target.value) })
                                }
                                onMouseUp={() => persistConfig(config)}
                                className="w-full accent-blue-600 dark:accent-cyan-500 cursor-pointer"
                              />
                            </div>

                            {/* Max Tokens */}
                            <div>
                              <label className="block text-slate-500 dark:text-slate-400 mb-1">
                                最大输出 Token（留空默认）
                              </label>
                              <input
                                type="number"
                                min={64}
                                max={65536}
                                value={p.max_tokens ?? ""}
                                onChange={(e) => {
                                  const v = e.target.value.trim();
                                  updateProfile(p.id, {
                                    max_tokens: v ? Math.max(64, parseInt(v, 10) || 0) : null,
                                  });
                                }}
                                onBlur={() => persistConfig(config)}
                                placeholder="例如 4096"
                                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-xs text-slate-800 dark:text-slate-200 outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                              />
                            </div>

                            {/* Timeout */}
                            <div>
                              <label className="block text-slate-500 dark:text-slate-400 mb-1">
                                请求超时（秒）
                              </label>
                              <input
                                type="number"
                                min={10}
                                max={300}
                                value={p.timeout_secs ?? ""}
                                onChange={(e) => {
                                  const v = e.target.value.trim();
                                  updateProfile(p.id, {
                                    timeout_secs: v ? Math.max(10, parseInt(v, 10) || 60) : null,
                                  });
                                }}
                                onBlur={() => persistConfig(config)}
                                placeholder={canImage ? "默认 90" : "默认 60"}
                                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-xs text-slate-800 dark:text-slate-200 outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: THEME, SHORTCUTS & GAME MODE */}
          {tab === "shortcuts" && (
            <div className="space-y-5 max-w-2xl">
              {/* Theme Selector */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs shadow-xs">
                <h2 className="text-xs font-semibold text-blue-600 dark:text-cyan-400 uppercase tracking-wider">
                  外观主题
                </h2>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { value: "system" as ThemeMode, title: "跟随系统", icon: Laptop },
                    { value: "light" as ThemeMode, title: "亮色", icon: Sun },
                    { value: "dark" as ThemeMode, title: "暗色", icon: Moon },
                  ].map((opt) => {
                    const Icon = opt.icon;
                    return (
                      <button
                        key={opt.value}
                        onClick={() => handleThemeSwitch(opt.value)}
                        className={`text-left px-3 py-2.5 rounded-xl border transition cursor-pointer ${
                          currentTheme === opt.value
                            ? "bg-blue-50 dark:bg-cyan-500/15 border-blue-400 dark:border-cyan-500/50 text-slate-900 dark:text-white"
                            : "bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700"
                        }`}
                      >
                        <div className="font-medium flex items-center gap-1.5">
                          <Icon className="w-3.5 h-3.5 text-blue-600 dark:text-cyan-400" />
                          {opt.title}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-2xl bg-white dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-blue-600 dark:text-cyan-400 uppercase tracking-wider">
                    全局快捷键
                  </h2>
                  <button
                    onClick={resetDefaultShortcuts}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    恢复默认
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  {[
                    { key: "region_capture" as const, label: "自定义区域截图", show: true },
                    { key: "fullscreen_capture" as const, label: "全屏截图", show: true },
                    { key: "quick_chat" as const, label: "快速呼出 AI 对话", show: aiEnabled },
                    { key: "quick_translate" as const, label: "呼出临时文本翻译框", show: aiEnabled },
                  ]
                    .filter((item) => item.show)
                    .map((item) => {
                    const isRecording = recordingKey === item.key;
                    const value = config.shortcuts[item.key];
                    return (
                      <div key={item.key}>
                        <label className="block text-slate-500 dark:text-slate-400 mb-1">
                          {item.label}
                        </label>
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => setRecordingKey(isRecording ? null : item.key)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setRecordingKey(isRecording ? null : item.key);
                            }
                          }}
                          className={`group w-full text-left rounded-lg px-3 py-2 font-mono text-xs border transition cursor-pointer flex items-center justify-between gap-2 ${
                            isRecording
                              ? "bg-blue-50 dark:bg-cyan-500/15 border-blue-500 dark:border-cyan-400 text-blue-600 dark:text-cyan-300 ring-2 ring-blue-500/20"
                              : "bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700"
                          }`}
                        >
                          <span
                            className={`truncate ${!isRecording && !value ? "font-sans text-slate-400 dark:text-slate-500" : ""}`}
                          >
                            {isRecording
                              ? "请按下快捷键组合..."
                              : value
                                ? formatShortcut(value, os)
                                : "未绑定"}
                          </span>

                          {isRecording ? (
                            <span className="text-[10px] font-sans text-blue-500 dark:text-cyan-400 shrink-0">
                              Esc 取消
                            </span>
                          ) : value ? (
                            <button
                              type="button"
                              title="清空此快捷键"
                              onClick={(e) => {
                                e.stopPropagation();
                                persistConfig({
                                  ...config,
                                  shortcuts: { ...config.shortcuts, [item.key]: "" },
                                });
                              }}
                              className="w-4 h-4 rounded-full bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 flex items-center justify-center opacity-55 group-hover:opacity-100 transition cursor-pointer shrink-0"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          ) : (
                            <span className="text-[10px] font-sans text-slate-400 shrink-0">
                              点击录制
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: PRESETS & GLOSSARY */}
          {tab === "presets" && (
            <div className="space-y-3.5 max-w-3xl">
              <div className="flex items-center justify-end">
                <button
                  onClick={addCustomPreset}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-xs text-slate-800 dark:text-slate-200 cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新增场景
                </button>
              </div>

              {config.presets.length === 0 && (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700/80 bg-white/70 dark:bg-slate-900/40 p-8 text-center space-y-2">
                  <BookOpen className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto" />
                  <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    暂无自定义场景
                  </div>
                </div>
              )}

              {config.presets.map((preset) => {
                const isActive = config.active_preset_id === preset.id;
                return (
                  <div
                    key={preset.id}
                    className={`rounded-2xl p-4 border space-y-3 text-xs ${
                      isActive
                        ? "bg-white dark:bg-slate-900/90 border-blue-400 dark:border-cyan-500/50 shadow-sm"
                        : "bg-white/70 dark:bg-slate-900/50 border-slate-200 dark:border-slate-800"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={preset.name}
                        onChange={(e) => {
                          const presets = config.presets.map((p) =>
                            p.id === preset.id ? { ...p, name: e.target.value } : p
                          );
                          setConfig({ ...config, presets });
                        }}
                        placeholder="场景名称（如：某款 RPG 游戏）"
                        className="bg-transparent font-semibold text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none border-b border-transparent focus:border-blue-500 dark:focus:border-cyan-500 pb-0.5 flex-1"
                      />
                      <div className="flex items-center gap-1.5">
                        {isActive ? (
                          <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-cyan-500/20 text-blue-600 dark:text-cyan-300 text-[10px]">
                            默认场景
                          </span>
                        ) : (
                          <button
                            onClick={() => setConfig({ ...config, active_preset_id: preset.id })}
                            className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            设为默认
                          </button>
                        )}
                        <button
                          onClick={() => deletePreset(preset.id)}
                          className="p-1.5 rounded-lg hover:bg-red-500/15 text-slate-400 hover:text-red-500 dark:hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-500 dark:text-slate-400 mb-1">
                        System Prompt（翻译风格指令）
                      </label>
                      <textarea
                        rows={2}
                        value={preset.system_prompt}
                        onChange={(e) => {
                          const presets = config.presets.map((p) =>
                            p.id === preset.id ? { ...p, system_prompt: e.target.value } : p
                          );
                          setConfig({ ...config, presets });
                        }}
                        placeholder="例如：请保留游戏角色名与台词口吻，翻译为自然流畅的中文。"
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                      />
                    </div>

                    <div>
                      <label className="block text-slate-500 dark:text-slate-400 mb-1">
                        游戏术语表 / 专有名词对照（每行一条，如 `HP -&gt; 生命值`）
                      </label>
                      <textarea
                        rows={2}
                        value={preset.glossary_terms}
                        onChange={(e) => {
                          const presets = config.presets.map((p) =>
                            p.id === preset.id ? { ...p, glossary_terms: e.target.value } : p
                          );
                          setConfig({ ...config, presets });
                        }}
                        placeholder="例：Malenia -> 玛莲妮亚"
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2 font-mono text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
