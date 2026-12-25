import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Languages,
  KeyRound,
  Keyboard,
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
  Globe,
  ScanText,
  Snowflake,
  FileText,
} from "lucide-react";
import {
  AUTO_TARGET_LANGUAGE,
  TARGET_LANGUAGES,
  hasChatCapability,
  hasImageCapability,
  isImageModelName,
  type AiProfile,
  type AppConfig,
  type OcrEngineOption,
  type ProviderType,
  type ProxyMode,
  type ShortcutsConfig,
  type ThemeMode,
  type UiLanguage,
} from "../types";
import { useI18n, UI_LANGUAGE_OPTIONS, resolveTargetLanguage } from "../i18n";
import { applyDomTheme } from "../hooks/useTheme";
import {
  detectOs,
  formatShortcut,
  isCloseWindowShortcut,
  isReservedSystemShortcut,
  keyboardEventToShortcut,
  normalizeShortcutKey,
} from "../utils/shortcuts";

import type { PermissionStatus } from "../components/PermissionGate";
import { CustomSelect } from "../components/CustomSelect";

type TabKey = "general" | "models" | "shortcuts" | "presets";

interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_url: string | null;
  download_url: string | null;
  asset_name: string | null;
  message: string;
}

interface UpdateDownloadProgress {
  stage: string;
  percent: number;
  downloaded_mb: number;
  total_mb: number;
  message: string;
}

export const SettingsWindow: React.FC = () => {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabKey>("general");
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveToast, setSaveToast] = useState("");
  const [showKeyIds, setShowKeyIds] = useState<Record<string, boolean>>({});
  const [expandedProfileId, setExpandedProfileId] = useState<string | null>(null);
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
  const [ocrEngines, setOcrEngines] = useState<OcrEngineOption[]>([]);
  const [installingRapidOcr, setInstallingRapidOcr] = useState(false);
  const [rapidOcrStatus, setRapidOcrStatus] = useState<{ msg: string; ok: boolean } | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [confirmResetApp, setConfirmResetApp] = useState(false);
  const [resettingApp, setResettingApp] = useState(false);
  const [permStatus, setPermStatus] = useState<PermissionStatus | null>(null);
  const [checkingPerm, setCheckingPerm] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
  const [updateError, setUpdateError] = useState("");
  const [shortcutConflicts, setShortcutConflicts] = useState<Record<string, string>>({});
  const [shortcutNotice, setShortcutNotice] = useState<{
    message: string;
    overrideAction?: { targetKey: keyof ShortcutsConfig; conflictKey: keyof ShortcutsConfig; combo: string };
  } | null>(null);
  const os = detectOs();

  const shortcutLabelOf = (k: keyof ShortcutsConfig): string => {
    switch (k) {
      case "region_capture":
        return t("scRegion");
      case "fullscreen_capture":
        return t("scFullscreen");
      case "quick_chat":
        return t("scQuickChat");
      case "quick_translate":
        return t("scQuickTranslate");
    }
  };

  useEffect(() => {
    invoke<Record<string, string>>("get_shortcut_conflicts")
      .then(setShortcutConflicts)
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    listen<Record<string, string>>("shortcut-conflicts-updated", (e) => {
      setShortcutConflicts(e.payload || {});
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!recordingKey) return;
    setShortcutNotice(null);
    // Pause all existing OS global shortcuts while recording so pressing an existing hotkey
    // never triggers capture/windows instead of being recorded.
    invoke("set_shortcuts_paused", { paused: true }).catch(() => {});

    const onBlur = () => {
      setRecordingKey(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingKey(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        const target = recordingKey;
        setConfig((prev) => {
          if (!prev) return prev;
          const next = { ...prev, shortcuts: { ...prev.shortcuts, [target]: "" } };
          void persistConfig(next).finally(() => setRecordingKey(null));
          return next;
        });
        return;
      }
      const combo = keyboardEventToShortcut(e, os);
      if (combo) {
        if (isReservedSystemShortcut(combo, os)) {
          setShortcutNotice({
            message: t("scReservedWarn").replace("{combo}", formatShortcut(combo, os)),
          });
          setRecordingKey(null);
          return;
        }
        const normCombo = normalizeShortcutKey(combo);
        const target = recordingKey;
        setConfig((prev) => {
          if (!prev) return prev;
          const allKeys: (keyof ShortcutsConfig)[] = [
            "region_capture",
            "fullscreen_capture",
            "quick_chat",
            "quick_translate",
          ];
          const conflictKey = allKeys.find(
            (k) => k !== target && normalizeShortcutKey(prev.shortcuts[k] || "") === normCombo
          );
          if (conflictKey) {
            setShortcutNotice({
              message: t("scDuplicateWarn")
                .replace("{combo}", formatShortcut(combo, os))
                .replace("{target}", shortcutLabelOf(conflictKey)),
              overrideAction: { targetKey: target, conflictKey, combo },
            });
            setRecordingKey(null);
            return prev;
          }
          const next = { ...prev, shortcuts: { ...prev.shortcuts, [target]: combo } };
          void persistConfig(next).finally(() => setRecordingKey(null));
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      invoke("set_shortcuts_paused", { paused: false }).catch(() => {});
    };
  }, [recordingKey, os]);

  useEffect(() => {
    if (recordingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCloseWindowShortcut(e)) {
        e.preventDefault();
        void invoke("hide_feature_window", { label: getCurrentWindow().label });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recordingKey]);

  const resetDefaultShortcuts = async () => {
    if (!config) return;
    setShortcutNotice(null);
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
    invoke<OcrEngineOption[]>("get_available_ocr_engines").then(setOcrEngines).catch(() => {});
    invoke<boolean>("get_autostart_enabled").then(setAutostart).catch(() => {});
    invoke<PermissionStatus>("check_system_permissions").then(setPermStatus).catch(() => {});

    let disposed = false;
    let unsubProgress: (() => void) | null = null;
    let unsubUpd: (() => void) | null = null;
    let unsubNav: (() => void) | null = null;

    listen<{ stage: string; message: string; done: boolean; ok: boolean }>(
      "rapidocr-install-progress",
      (ev) => {
        setRapidOcrStatus({ msg: ev.payload.message, ok: ev.payload.ok });
      }
    ).then((u) => {
      if (disposed) u();
      else unsubProgress = u;
    });
    listen<UpdateDownloadProgress>("update-download-progress", (ev) => {
      setUpdateProgress(ev.payload);
    }).then((u) => {
      if (disposed) u();
      else unsubUpd = u;
    });
    getCurrentWindow()
      .listen<string>("settings-navigate", (ev) => {
        const target = ev.payload as TabKey;
        if (target === "general" || target === "models" || target === "shortcuts" || target === "presets") {
          setTab(target);
        }
      })
      .then((u) => {
        if (disposed) u();
        else unsubNav = u;
      });

    const onWindowFocus = () => {
      invoke<boolean>("get_autostart_enabled").then(setAutostart).catch(() => {});
      invoke<PermissionStatus>("check_system_permissions").then(setPermStatus).catch(() => {});
    };
    window.addEventListener("focus", onWindowFocus);

    return () => {
      disposed = true;
      unsubProgress?.();
      unsubUpd?.();
      unsubNav?.();
      window.removeEventListener("focus", onWindowFocus);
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
      setSaveToast(t("savedToast"));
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
    setExpandedProfileId(id);
    persistConfig({
      ...config,
      active_profile_id,
      profiles: [newProfile, ...config.profiles],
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

  const addCustomPreset = (template?: {
    name: string;
    system_prompt: string;
    glossary_terms?: string;
  }) => {
    if (!config) return;
    const id = `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const nextPreset = {
      id,
      name: template?.name ?? "",
      system_prompt: template?.system_prompt ?? "",
      glossary_terms: template?.glossary_terms ?? "",
    };
    const active_preset_id = config.active_preset_id || id;
    const nextCfg = {
      ...config,
      active_preset_id,
      presets: [nextPreset, ...config.presets],
    };
    if (template) {
      persistConfig(nextCfg);
    } else {
      setConfig(nextCfg);
    }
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
        {t("loading")}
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
            { key: "general" as TabKey, label: t("tabGeneral"), icon: SlidersHorizontal, show: true },
            { key: "models" as TabKey, label: t("tabModels"), icon: KeyRound, show: aiEnabled },
            { key: "shortcuts" as TabKey, label: t("tabShortcuts"), icon: Keyboard, show: true },
            { key: "presets" as TabKey, label: t("tabPresets"), icon: Sparkles, show: aiEnabled },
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
              { value: "light" as ThemeMode, label: t("themeLight"), icon: Sun },
              { value: "dark" as ThemeMode, label: t("themeDark"), icon: Moon },
              { value: "system" as ThemeMode, label: t("themeAuto"), icon: Laptop },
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
                  <span className="shrink-0">{t("chatModelLabel")}</span>
                  <span
                    title={activeProfile?.name || activeProfile?.model || t("unconfigured")}
                    className="min-w-0 flex-1 text-right text-blue-600 dark:text-cyan-400 truncate"
                  >
                    {activeProfile?.name || activeProfile?.model || t("unconfigured")}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0">{t("imageModelLabel")}</span>
                  <span
                    title={activeImageProfile?.name || activeImageProfile?.model || t("unconfigured")}
                    className="min-w-0 flex-1 text-right text-violet-600 dark:text-violet-400 truncate"
                  >
                    {activeImageProfile?.name || activeImageProfile?.model || t("unconfigured")}
                  </span>
                </div>
              </>
            )}
            <div className="text-[10px] text-slate-400 dark:text-slate-500">
              {t("trayHint")}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Bar */}
        <header className="h-14 px-6 border-b border-slate-200/90 dark:border-slate-800/80 flex items-center justify-between shrink-0 bg-white/70 dark:bg-slate-950/80 backdrop-blur">
          <h1 className="text-sm font-semibold text-slate-900 dark:text-white">
            {tab === "general" && t("headerGeneral")}
            {tab === "models" && t("headerModels")}
            {tab === "shortcuts" && t("headerShortcuts")}
            {tab === "presets" && t("headerPresets")}
          </h1>
          <div className="flex items-center gap-3">
            {saveToast && (
              <span className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t("savedToast")}
              </span>
            )}
            {tab !== "general" && (
              <button
                onClick={() => persistConfig(config)}
                disabled={saving}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? t("saving") : t("saveConfig")}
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
              {/* UI Language Switcher */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-sky-50 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400">
                    <Globe className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {t("uiLanguageTitle")}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t("uiLanguageDesc")}
                    </div>
                  </div>
                </div>
                <CustomSelect
                  className="w-[168px] shrink-0"
                  menuAlign="right"
                  value={config.ui_language || "system"}
                  options={UI_LANGUAGE_OPTIONS}
                  onChange={(val) =>
                    persistConfig({ ...config, ui_language: val as UiLanguage })
                  }
                />
              </div>

              {/* Theme Selector */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs shadow-xs">
                <h2 className="text-xs font-semibold text-blue-600 dark:text-cyan-400 uppercase tracking-wider">
                  {t("themeSection")}
                </h2>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { value: "system" as ThemeMode, title: t("themeSystem"), icon: Laptop },
                    { value: "light" as ThemeMode, title: t("themeLight"), icon: Sun },
                    { value: "dark" as ThemeMode, title: t("themeDark"), icon: Moon },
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

              {/* AI Mode Switch */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-gradient-to-br from-blue-500/15 to-cyan-500/15 text-blue-600 dark:text-cyan-400">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {t("aiModeTitle")}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t("aiModeDesc")}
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

              {/* OCR Mode & Engine Selector (visible when AI Mode is ON) */}
              {aiEnabled && (
                <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                        <ScanText className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          {t("ocrModeTitle")}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {t("ocrModeDesc")}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={config.ocr_mode_enabled ?? true}
                      onClick={() =>
                        persistConfig({
                          ...config,
                          ocr_mode_enabled: !(config.ocr_mode_enabled ?? true),
                        })
                      }
                      className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                        (config.ocr_mode_enabled ?? true)
                          ? "bg-blue-600 dark:bg-cyan-500"
                          : "bg-slate-300 dark:bg-slate-700"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                          (config.ocr_mode_enabled ?? true) ? "translate-x-5" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {(config.ocr_mode_enabled ?? true) && ocrEngines.length > 0 && (() => {
                    const selectedEng =
                      ocrEngines.find((e) => e.id === (config.ocr_engine || "auto")) || ocrEngines[0];
                    const rapidEng = ocrEngines.find((e) => e.id === "rapidocr");

                    const handleInstallRapidOcr = async () => {
                      if (installingRapidOcr) return;
                      setInstallingRapidOcr(true);
                      setRapidOcrStatus({ msg: t("ocrInstallingBtn"), ok: true });
                      try {
                        const updated = await invoke<OcrEngineOption[]>("install_rapidocr");
                        setOcrEngines(updated);
                        await persistConfig({ ...config, ocr_engine: "rapidocr" });
                      } catch (err) {
                        setRapidOcrStatus({ msg: String(err), ok: false });
                      } finally {
                        setInstallingRapidOcr(false);
                      }
                    };

                    const handleUninstallRapidOcr = async () => {
                      if (installingRapidOcr) return;
                      setInstallingRapidOcr(true);
                      try {
                        const updated = await invoke<OcrEngineOption[]>("uninstall_rapidocr");
                        setOcrEngines(updated);
                        if (config.ocr_engine === "rapidocr") {
                          await persistConfig({ ...config, ocr_engine: "auto" });
                        }
                        setRapidOcrStatus(null);
                      } catch (err) {
                        setRapidOcrStatus({ msg: String(err), ok: false });
                      } finally {
                        setInstallingRapidOcr(false);
                      }
                    };

                    return (
                      <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800/70 space-y-2.5">
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
                              {t("ocrEngineLabel")}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              {selectedEng?.note}
                            </div>
                          </div>
                          <CustomSelect
                            className="w-[245px] shrink-0"
                            menuAlign="right"
                            value={config.ocr_engine || "auto"}
                            options={ocrEngines.map((eng) => ({
                              value: eng.id,
                              label: eng.available
                                ? eng.name
                                : `${eng.name} (${t("ocrEngineNotInstalled")})`,
                              sublabel: eng.pros,
                            }))}
                            onChange={(val) => persistConfig({ ...config, ocr_engine: val })}
                          />
                        </div>

                        {/* Pros & Cons Comparison Box for Selected Engine */}
                        {selectedEng && (
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 px-3 py-2.5 space-y-1 text-[11px]">
                            <div className="flex items-start gap-2">
                              <span className="shrink-0 px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-medium text-[10px]">
                                {t("ocrProsLabel")}
                              </span>
                              <span className="text-slate-600 dark:text-slate-300 leading-relaxed">
                                {selectedEng.pros}
                              </span>
                            </div>
                            <div className="flex items-start gap-2">
                              <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-300 font-medium text-[10px]">
                                {t("ocrConsLabel")}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400 leading-relaxed">
                                {selectedEng.cons}
                              </span>
                            </div>
                          </div>
                        )}

                        {/* 1-Click RapidOCR Install / Uninstall Row */}
                        {rapidEng && (!rapidEng.available || rapidEng.managed_installed || rapidOcrStatus) && (
                          <div className="flex items-center justify-between gap-3 pt-0.5">
                            <div className="min-w-0 flex-1 text-[11px] truncate">
                              {rapidOcrStatus ? (
                                <span
                                  title={rapidOcrStatus.msg}
                                  className={
                                    rapidOcrStatus.ok
                                      ? "text-blue-600 dark:text-cyan-400"
                                      : "text-red-500 dark:text-red-400"
                                  }
                                >
                                  {rapidOcrStatus.msg}
                                </span>
                              ) : (
                                <span className="text-slate-500 dark:text-slate-400">
                                  {rapidEng.note}
                                </span>
                              )}
                            </div>

                            {!rapidEng.available ? (
                              <button
                                type="button"
                                disabled={installingRapidOcr}
                                onClick={handleInstallRapidOcr}
                                className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-cyan-500/15 hover:bg-blue-100 dark:hover:bg-cyan-500/25 border border-blue-200 dark:border-cyan-500/30 text-blue-700 dark:text-cyan-300 text-[11px] font-medium transition cursor-pointer disabled:opacity-50"
                              >
                                {installingRapidOcr && (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                )}
                                {installingRapidOcr ? t("ocrInstallingBtn") : t("ocrInstallBtn")}
                              </button>
                            ) : rapidEng.managed_installed ? (
                              <button
                                type="button"
                                disabled={installingRapidOcr}
                                onClick={handleUninstallRapidOcr}
                                className="shrink-0 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-500/15 text-slate-500 hover:text-red-600 dark:hover:text-red-400 text-[11px] transition cursor-pointer"
                              >
                                {t("ocrUninstallBtn")}
                              </button>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Launch at Login */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400">
                    <Power className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {t("autostartTitle")}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t("autostartDesc")}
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

              {/* Menu Bar (macOS) / System Tray (Windows & Linux) Visibility */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-violet-50 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400">
                    <AppWindow className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {os === "macos" ? t("trayMacTitle") : t("trayWinTitle")}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t("trayDesc")}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.show_in_tray ?? true}
                  onClick={() =>
                    persistConfig({
                      ...config,
                      show_in_tray: !(config.show_in_tray ?? true),
                    })
                  }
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

              {/* Clipboard Feedback (HUD Toast + Sound) */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-4 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      <Bell className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {t("clipNotifyTitle")}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {t("clipNotifyDesc")}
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

                <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-sky-50 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400">
                      <Snowflake className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {t("freezeScreenTitle")}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {t("freezeScreenDesc")}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.freeze_screen_on_capture ?? false}
                    onClick={() =>
                      persistConfig({
                        ...config,
                        freeze_screen_on_capture: !(config.freeze_screen_on_capture ?? false),
                      })
                    }
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                      (config.freeze_screen_on_capture ?? false)
                        ? "bg-blue-600 dark:bg-cyan-500"
                        : "bg-slate-300 dark:bg-slate-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        (config.freeze_screen_on_capture ?? false) ? "translate-x-5" : "translate-x-0"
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
                          {t("clipSoundTitle")}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {t("clipSoundDesc")}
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
                      {["System", "Pop", "Glass", "Tink", "Ping", "Hero", "Submarine"].map((sound) => {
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
                            {sound === "System" ? t("soundSystemDefault") : sound}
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
                        {t("permTitle")}
                        {permStatus?.all_granted ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium">
                            <CheckCircle2 className="w-3 h-3" />
                            {t("permGranted")}
                          </span>
                        ) : permStatus ? (
                          <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-medium">
                            {t("permDenied")}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {os === "macos" ? t("permMacDesc") : t("permOtherDesc")}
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
                      {t("check")}
                    </button>
                    {os === "macos" && (
                      <>
                        <button
                          onClick={() =>
                            invoke("request_system_permission", {
                              kind: "reset_screen_recording",
                            }).then(() => handleRefreshPermissions())
                          }
                          title={t("permResetBtn")}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/15 hover:bg-amber-100 dark:hover:bg-amber-500/25 text-xs text-amber-700 dark:text-amber-300 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          {t("permResetBtn")}
                        </button>
                        <button
                          onClick={() =>
                            invoke("request_system_permission", {
                              kind: "screen_recording_settings",
                            })
                          }
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          {t("sysSettings")}
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {os === "macos" && permStatus !== null && !permStatus.all_granted && (
                  <div className="mt-3 rounded-xl px-3 py-2 bg-amber-50/80 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-200/90 leading-relaxed">
                    {t("permStaleHint")}
                  </div>
                )}
              </div>

              {/* Network Proxy Configuration */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-cyan-50 dark:bg-cyan-500/15 text-cyan-600 dark:text-cyan-400">
                      <Globe className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {t("proxyTitle")}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {t("proxyDesc")}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 shrink-0">
                    {[
                      { value: "system" as ProxyMode, label: t("proxySystem") },
                      { value: "direct" as ProxyMode, label: t("proxyDirect") },
                      { value: "custom" as ProxyMode, label: t("proxyCustom") },
                    ].map((opt) => {
                      const active = (config.proxy_mode || "system") === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => persistConfig({ ...config, proxy_mode: opt.value })}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                            active
                              ? "bg-white dark:bg-slate-800 text-blue-600 dark:text-cyan-300 shadow-xs"
                              : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {(config.proxy_mode || "system") === "custom" && (
                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/70">
                    <input
                      type="text"
                      value={config.proxy_url || ""}
                      onChange={(e) =>
                        setConfig({ ...config, proxy_url: e.target.value })
                      }
                      onBlur={() => persistConfig(config)}
                      placeholder={t("proxyPlaceholder")}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:border-blue-500 dark:focus:border-cyan-500 rounded-xl px-3 py-1.5 font-mono text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 outline-none"
                    />
                  </div>
                )}
              </div>

              {/* Check for Updates (1-Click Auto Update) */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                      <DownloadCloud className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                        {t("updateTitle")}
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          v{appVersion}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {updateInfo ? updateInfo.message : t("updateDesc")}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setUpdateError("");
                      setUpdateProgress(null);
                      handleCheckUpdates();
                    }}
                    disabled={checkingUpdate || updatingApp}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer shrink-0"
                  >
                    {checkingUpdate ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    {t("checkUpdate")}
                  </button>
                </div>

                {updateInfo?.has_update && (
                  <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-blue-600 dark:text-cyan-400 font-medium">
                        {t("newVersionFound")} v{updateInfo.latest_version}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {updateInfo.release_url && (
                          <a
                            href={updateInfo.release_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                          >
                            {t("goDownload")}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {updateInfo.download_url && updateInfo.asset_name && (
                          <button
                            type="button"
                            disabled={updatingApp}
                            onClick={async () => {
                              if (updatingApp || !updateInfo.download_url || !updateInfo.asset_name) return;
                              setUpdatingApp(true);
                              setUpdateError("");
                              try {
                                await invoke("download_and_install_update", {
                                  url: updateInfo.download_url,
                                  assetName: updateInfo.asset_name,
                                });
                              } catch (err) {
                                setUpdateError(String(err));
                                setUpdatingApp(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-50 text-white font-medium shadow-xs cursor-pointer"
                          >
                            {updatingApp && <Loader2 className="w-3 h-3 animate-spin" />}
                            {updatingApp ? t("updatingBtn") : t("oneClickUpdate")}
                          </button>
                        )}
                      </div>
                    </div>

                    {updateProgress && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                          <span>{updateProgress.message}</span>
                          {updateProgress.total_mb > 0 && (
                            <span className="font-mono">
                              {updateProgress.downloaded_mb.toFixed(1)} / {updateProgress.total_mb.toFixed(1)} MB
                            </span>
                          )}
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-blue-600 to-cyan-400 transition-all duration-150"
                            style={{ width: `${Math.max(5, updateProgress.percent)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {updateError && (
                      <div className="text-[11px] text-red-500 dark:text-red-400">
                        {updateError}
                      </div>
                    )}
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
                      {t("saveDirTitle")}
                    </div>
                    <div
                      title={config.save_dir || t("saveDirDefault")}
                      className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate font-mono"
                    >
                      {config.save_dir?.trim() ? config.save_dir : t("saveDirDefault")}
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
                    {t("changeDir")}
                  </button>
                  <button
                    onClick={() => invoke("open_save_dir")}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    {t("open")}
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
                      {t("configDirTitle")}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t("configDirDesc")}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => invoke("open_config_dir")}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                >
                  {t("openDir")}
                </button>
              </div>

              {/* Error Logs Directory */}
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {t("logDirTitle")}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t("logDirDesc")}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => invoke("open_log_dir")}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                >
                  {t("openLogDirBtn")}
                </button>
              </div>

              {/* Reset & Initialize App */}
              <div className="rounded-2xl bg-rose-50/50 dark:bg-rose-500/5 border border-rose-200/80 dark:border-rose-500/25 p-4 flex items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-rose-100/80 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-rose-700 dark:text-rose-300">
                      {t("resetAppTitle")}
                    </div>
                    <div className="text-xs text-rose-600/80 dark:text-rose-300/75 mt-0.5 leading-relaxed">
                      {t("resetAppDesc")}
                    </div>
                  </div>
                </div>
                {!confirmResetApp ? (
                  <button
                    type="button"
                    onClick={() => setConfirmResetApp(true)}
                    className="px-3 py-1.5 rounded-xl bg-rose-100 dark:bg-rose-500/15 hover:bg-rose-200/80 dark:hover:bg-rose-500/25 text-xs font-medium text-rose-700 dark:text-rose-300 cursor-pointer shrink-0 transition"
                  >
                    {t("resetAppBtn")}
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={resettingApp}
                      onClick={() => setConfirmResetApp(false)}
                      className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      {t("resetAppCancelBtn")}
                    </button>
                    <button
                      type="button"
                      disabled={resettingApp}
                      onClick={async () => {
                        setResettingApp(true);
                        try {
                          localStorage.clear();
                        } catch {
                          // ignore storage errors
                        }
                        try {
                          applyDomTheme("system");
                          await invoke("reset_all_data");
                        } catch (err) {
                          setActionError(String(err));
                          setResettingApp(false);
                          setConfirmResetApp(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-xs font-medium text-white cursor-pointer transition"
                    >
                      {t("resetAppConfirmBtn")}
                    </button>
                  </div>
                )}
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
                      {t("targetLangTitle")}
                    </span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-300 text-xs font-medium">
                    {!config.target_language || config.target_language === AUTO_TARGET_LANGUAGE
                      ? `${t("targetLangAutoShort")} · ${resolveTargetLanguage(AUTO_TARGET_LANGUAGE, config.ui_language)}`
                      : config.target_language}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() =>
                      persistConfig({ ...config, target_language: AUTO_TARGET_LANGUAGE })
                    }
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                      !config.target_language || config.target_language === AUTO_TARGET_LANGUAGE
                        ? "bg-gradient-to-r from-blue-600 to-cyan-500 border-transparent text-white shadow-sm shadow-cyan-500/20"
                        : "bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-blue-300 dark:hover:border-cyan-500/40"
                    }`}
                  >
                    {t("targetLangAuto")}
                  </button>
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
                    {t("defaultAssignTitle")}
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1.5">
                      <label className="block text-slate-500 dark:text-slate-400">
                        {t("defaultChatModel")}
                      </label>
                      <CustomSelect
                        value={activeProfile?.id || ""}
                        placeholder={t("noChatModelOption")}
                        accent="blue"
                        options={chatProfiles.map((p) => ({
                          value: p.id,
                          label: p.name || p.model || t("unnamedModel"),
                          sublabel: p.name && p.model ? p.model : undefined,
                        }))}
                        onChange={(val) =>
                          persistConfig({ ...config, active_profile_id: val })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-slate-500 dark:text-slate-400">
                        {t("defaultImageModel")}
                      </label>
                      <CustomSelect
                        value={config.active_image_profile_id || ""}
                        placeholder={t("notSpecified")}
                        accent="violet"
                        options={[
                          { value: "", label: t("notSpecified") },
                          ...imageProfiles.map((p) => ({
                            value: p.id,
                            label: p.name || p.model || t("unnamedModel"),
                            sublabel: p.name && p.model ? p.model : undefined,
                          })),
                        ]}
                        onChange={(val) =>
                          persistConfig({ ...config, active_image_profile_id: val })
                        }
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* AI Services Section Header */}
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  {t("aiServicesTitle")} ({config.profiles.length})
                </h2>
                <button
                  onClick={addCustomProfile}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-50 dark:bg-cyan-500/15 hover:bg-blue-100 dark:hover:bg-cyan-500/25 border border-blue-200 dark:border-cyan-500/30 text-xs font-medium text-blue-700 dark:text-cyan-300 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("addModel")}
                </button>
              </div>

              <div className="space-y-3">
                {config.profiles.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700/80 bg-white/70 dark:bg-slate-900/40 p-8 text-center space-y-3">
                    <KeyRound className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto" />
                    <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      {t("noModelsEmpty")}
                    </div>
                    <button
                      onClick={addCustomProfile}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      {t("addModel")}
                    </button>
                  </div>
                )}

                {config.profiles.map((p) => {
                  const canChat = hasChatCapability(p);
                  const canImage = hasImageCapability(p);
                  const isDefaultChat = activeProfile?.id === p.id;
                  const isDefaultImage = activeImageProfile?.id === p.id;
                  const isExpanded = expandedProfileId === p.id;
                  const advOpen = !!expandedAdvIds[p.id];
                  const providerShort =
                    p.provider === "gemini"
                      ? "Gemini"
                      : p.provider === "anthropic"
                        ? "Claude"
                        : "OpenAI";
                  const displayTitle = p.name.trim() || p.model.trim() || t("unnamedModel");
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
                      className={`rounded-2xl border transition ${
                        isExpanded
                          ? "bg-white dark:bg-slate-900/95 border-blue-400/90 dark:border-cyan-500/50 shadow-sm relative z-20"
                          : isDefaultChat || isDefaultImage
                            ? "bg-white dark:bg-slate-900/80 border-blue-200/90 dark:border-cyan-500/30 hover:border-blue-300 dark:hover:border-cyan-500/50"
                            : "bg-white/80 dark:bg-slate-900/50 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                      }`}
                    >
                      {/* Compact Summary Row (click anywhere to expand/collapse details) */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setExpandedProfileId(isExpanded ? null : p.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setExpandedProfileId(isExpanded ? null : p.id);
                          }
                        }}
                        className="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer select-none"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className="text-slate-400 dark:text-slate-500 shrink-0">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-slate-900 dark:text-white truncate max-w-[200px]">
                                {displayTitle}
                              </span>
                              <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                                {providerShort}
                              </span>
                              {canChat && (
                                <span className="px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-cyan-500/15 text-[10px] font-medium text-blue-600 dark:text-cyan-300 shrink-0">
                                  {t("capChat")}
                                </span>
                              )}
                              {p.vision_supported && (
                                <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-[10px] font-medium text-emerald-600 dark:text-emerald-300 shrink-0">
                                  {t("capVision")}
                                </span>
                              )}
                              {canImage && (
                                <span className="px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-500/15 text-[10px] font-medium text-violet-600 dark:text-violet-300 shrink-0">
                                  {t("capImage")}
                                </span>
                              )}
                              {isDefaultChat && (
                                <span className="px-1.5 py-0.5 rounded-full bg-blue-600/10 dark:bg-cyan-500/20 border border-blue-500/20 text-[10px] font-medium text-blue-700 dark:text-cyan-200 shrink-0">
                                  {t("chatModelLabel")}
                                </span>
                              )}
                              {isDefaultImage && (
                                <span className="px-1.5 py-0.5 rounded-full bg-violet-600/10 dark:bg-violet-500/20 border border-violet-500/20 text-[10px] font-medium text-violet-700 dark:text-violet-200 shrink-0">
                                  {t("imageModelLabel")}
                                </span>
                              )}
                            </div>
                            {p.name.trim() && p.model.trim() && (
                              <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                {p.model}
                              </div>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex items-center gap-1.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {res && (
                            <span
                              title={res.msg}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium max-w-[140px] truncate ${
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
                              <span className="truncate">{res.ok ? t("testSuccess") : res.msg}</span>
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => testProfile(p)}
                            disabled={testingId === p.id}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-blue-600 dark:text-cyan-300 flex items-center gap-1 cursor-pointer"
                          >
                            {testingId === p.id && <Loader2 className="w-3 h-3 animate-spin" />}
                            {t("testBtn")}
                          </button>
                          <button
                            type="button"
                            title={t("deleteProfile")}
                            onClick={() => {
                              if (expandedProfileId === p.id) setExpandedProfileId(null);
                              deleteProfile(p.id);
                            }}
                            className="p-1.5 rounded-lg hover:bg-red-500/15 text-slate-400 hover:text-red-500 dark:hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Expanded Configuration Form */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-3.5 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3.5">
                          {/* Row 1: Display Name */}
                          <div className="space-y-1.5 text-xs">
                            <input
                              type="text"
                              value={p.name}
                              onChange={(e) => updateProfile(p.id, { name: e.target.value })}
                              onBlur={() => persistConfig(config)}
                              placeholder={t("profileNamePlaceholder")}
                              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:border-blue-500 dark:focus:border-cyan-500 rounded-xl px-3 py-1.5 font-medium text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none"
                            />
                          </div>

                      {/* Row 2: Provider + Multi-Select Capability Tags */}
                      <div className="grid grid-cols-5 gap-3 text-xs">
                        <div className="col-span-3 space-y-1.5">
                          <label className="block text-slate-500 dark:text-slate-400">
                            {t("providerLabel")}
                          </label>
                          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
                            {[
                              { value: "openai_compatible" as ProviderType, label: t("providerOpenAI") },
                              { value: "gemini" as ProviderType, label: t("providerGemini") },
                              { value: "anthropic" as ProviderType, label: t("providerClaude") },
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
                            {t("capabilitiesLabel")}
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
                              {t("capChat")}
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
                              {t("capVision")}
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
                              {t("capImage")}
                            </button>
                          </div>
                        </div>
                      </div>

                      {canImage && (
                        <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/25 px-3 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{t("imageCostWarn")}</span>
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
                              {t("fillOfficialUrl")}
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
                            <label className="text-slate-500 dark:text-slate-400">
                              {t("modelNameLabel")}
                            </label>
                            <button
                              type="button"
                              onClick={() => handleFetchModels(p)}
                              disabled={fetchingModelsId === p.id}
                              className="flex items-center gap-1 text-[11px] text-blue-600 dark:text-cyan-400 hover:underline disabled:opacity-50 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${fetchingModelsId === p.id ? "animate-spin" : ""}`}
                              />
                              {t("fetchModels")}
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
                                        {t("imageTag")}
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
                          <span>{t("advancedSettings")}</span>
                          {(p.temperature != null ||
                            p.top_p != null ||
                            p.max_tokens != null ||
                            p.timeout_secs != null) && (
                            <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-300 text-[10px]">
                              {t("customized")}
                            </span>
                          )}
                        </button>

                        {advOpen && (
                          <div className="mt-3 grid grid-cols-2 gap-3 text-xs bg-slate-50/80 dark:bg-slate-950/60 rounded-xl p-3 border border-slate-200/70 dark:border-slate-800/80">
                            {/* Temperature */}
                            <div className="space-y-1">
                              <div className="flex items-center justify-between">
                                <label className="text-slate-500 dark:text-slate-400">
                                  {t("temperatureLabel")}
                                </label>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                    {p.temperature != null ? p.temperature.toFixed(1) : t("defaultVal")}
                                  </span>
                                  {p.temperature != null && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateProfile(p.id, { temperature: null }, true)
                                      }
                                      className="text-[10px] text-blue-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                    >
                                      {t("reset")}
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
                                  {t("topPLabel")}
                                </label>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                    {p.top_p != null ? p.top_p.toFixed(2) : t("defaultVal")}
                                  </span>
                                  {p.top_p != null && (
                                    <button
                                      type="button"
                                      onClick={() => updateProfile(p.id, { top_p: null }, true)}
                                      className="text-[10px] text-blue-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                    >
                                      {t("reset")}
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
                                {t("maxTokensLabel")}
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
                                {t("timeoutLabel")}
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
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: GLOBAL SHORTCUTS */}
          {tab === "shortcuts" && (
            <div className="space-y-5 max-w-2xl">
              <div className="rounded-2xl bg-white dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-blue-600 dark:text-cyan-400 uppercase tracking-wider">
                    {t("shortcutsSection")}
                  </h2>
                  <button
                    onClick={resetDefaultShortcuts}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {t("resetDefault")}
                  </button>
                </div>
                {recordingKey && (
                  <div className="rounded-lg px-3 py-1.5 bg-blue-50/80 dark:bg-cyan-500/10 border border-blue-200/80 dark:border-cyan-500/25 text-[11px] text-blue-700 dark:text-cyan-300">
                    {t("scRecordingPausedHint")}
                  </div>
                )}
                {shortcutNotice && (
                  <div className="rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span className="truncate">{shortcutNotice.message}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {shortcutNotice.overrideAction && (
                        <button
                          type="button"
                          onClick={() => {
                            const { targetKey, conflictKey, combo } = shortcutNotice.overrideAction!;
                            persistConfig({
                              ...config,
                              shortcuts: {
                                ...config.shortcuts,
                                [conflictKey]: "",
                                [targetKey]: combo,
                              },
                            });
                            setShortcutNotice(null);
                          }}
                          className="px-2 py-0.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          {t("scOverrideBtn")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShortcutNotice(null)}
                        className="p-0.5 rounded text-amber-700/70 dark:text-amber-300/70 hover:text-amber-900 dark:hover:text-amber-100 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 text-xs">
                  {[
                    { key: "region_capture" as const, label: t("scRegion"), show: true },
                    { key: "fullscreen_capture" as const, label: t("scFullscreen"), show: true },
                    { key: "quick_chat" as const, label: t("scQuickChat"), show: aiEnabled },
                    { key: "quick_translate" as const, label: t("scQuickTranslate"), show: aiEnabled },
                  ]
                    .filter((item) => item.show)
                    .map((item) => {
                    const isRecording = recordingKey === item.key;
                    const value = config.shortcuts[item.key];
                    const conflictMsg = shortcutConflicts[item.key];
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
                              : conflictMsg
                                ? "bg-rose-50/70 dark:bg-rose-500/10 border-rose-400 dark:border-rose-500/60 text-rose-700 dark:text-rose-300"
                                : "bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700"
                          }`}
                        >
                          <span
                            className={`truncate ${!isRecording && !value ? "font-sans text-slate-400 dark:text-slate-500" : ""}`}
                          >
                            {isRecording
                              ? t("scPressKeys")
                              : value
                                ? formatShortcut(value, os)
                                : t("scUnbound")}
                          </span>

                          {isRecording ? (
                            <span className="text-[10px] font-sans text-blue-500 dark:text-cyan-400 shrink-0">
                              {t("scEscCancel")}
                            </span>
                          ) : value ? (
                            <button
                              type="button"
                              title={t("scClear")}
                              onClick={(e) => {
                                e.stopPropagation();
                                setShortcutNotice(null);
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
                              {t("scClickRecord")}
                            </span>
                          )}
                        </div>
                        {conflictMsg && !isRecording && (
                          <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1">
                            <AlertCircle className="w-3 h-3 shrink-0" />
                            <span>{t("scSystemConflict")}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: AI PERSONALIZATION & PROMPT PRESETS */}
          {tab === "presets" && (
            <div className="space-y-4 max-w-3xl">
              <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      {t("presetsQuickTemplates")}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t("presetsIntro")}
                    </p>
                  </div>
                  <button
                    onClick={() => addCustomPreset()}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-cyan-500/15 hover:bg-blue-100 dark:hover:bg-cyan-500/25 border border-blue-200 dark:border-cyan-500/30 text-xs font-medium text-blue-700 dark:text-cyan-300 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t("addPreset")}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[
                    {
                      name: "技术文档与开发",
                      system_prompt:
                        "请采用清晰、准确的现代技术文档风格进行翻译或回答；保留代码标识符、函数名、命令行参数与行业标准缩写不翻译。",
                      glossary_terms: "Latency -> 延迟\nThroughput -> 吞吐量\nMiddleware -> 中间件",
                    },
                    {
                      name: "学术论文精译",
                      system_prompt:
                        "请使用严谨、客观的学术书面语风格，准确还原逻辑衔接与专业术语，保留公式符号与文献引用格式。",
                      glossary_terms: "",
                    },
                    {
                      name: "商务与地道润色",
                      system_prompt:
                        "请译为自然地道、礼貌得体的现代商务表达，避免生硬直译，突出核心重点。",
                      glossary_terms: "",
                    },
                    {
                      name: "极简直译",
                      system_prompt:
                        "请直接输出最简洁精准的译文，不添加任何额外解释、寒暄或冗余修饰。",
                      glossary_terms: "",
                    },
                  ].map((tpl) => (
                    <button
                      key={tpl.name}
                      type="button"
                      onClick={() => addCustomPreset(tpl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-950/70 hover:bg-blue-50 dark:hover:bg-cyan-500/15 border border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-cyan-500/40 text-[11px] text-slate-700 dark:text-slate-300 transition cursor-pointer"
                    >
                      <Plus className="w-3 h-3 text-blue-500 dark:text-cyan-400" />
                      {tpl.name}
                    </button>
                  ))}
                </div>
              </div>

              {config.presets.length === 0 && (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700/80 bg-white/70 dark:bg-slate-900/40 p-8 text-center space-y-2">
                  <Sparkles className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto" />
                  <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    {t("noPresetsEmpty")}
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
                        placeholder={t("presetNamePlaceholder")}
                        className="bg-transparent font-semibold text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none border-b border-transparent focus:border-blue-500 dark:focus:border-cyan-500 pb-0.5 flex-1"
                      />
                      <div className="flex items-center gap-1.5">
                        {isActive ? (
                          <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-cyan-500/20 text-blue-600 dark:text-cyan-300 text-[10px]">
                            {t("defaultPreset")}
                          </span>
                        ) : (
                          <button
                            onClick={() =>
                              persistConfig({ ...config, active_preset_id: preset.id })
                            }
                            className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            {t("setDefault")}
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
                        {t("systemPromptLabel")}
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
                        placeholder={t("systemPromptPlaceholder")}
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                      />
                    </div>

                    <div>
                      <label className="block text-slate-500 dark:text-slate-400 mb-1">
                        {t("glossaryLabel")}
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
                        placeholder={t("glossaryPlaceholder")}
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
