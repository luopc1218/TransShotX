import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Camera,
  ScanText,
  Sparkles,
  AppWindow,
  Power,
  Sun,
  Moon,
  Laptop,
  Bell,
  Monitor,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ChevronRight,
  ChevronLeft,
  Keyboard,
  Globe,
  X,
} from "lucide-react";
import type { AppConfig, OcrEngineOption, ThemeMode, UiLanguage } from "../types";
import type { PermissionStatus } from "./PermissionGate";
import { useI18n, UI_LANGUAGE_OPTIONS } from "../i18n";
import { CustomSelect } from "./CustomSelect";
import { applyDomTheme } from "../hooks/useTheme";
import {
  detectOs,
  formatShortcut,
  isReservedSystemShortcut,
  keyboardEventToShortcut,
} from "../utils/shortcuts";

interface Props {
  initialConfig: AppConfig;
  permStatus: PermissionStatus;
  checkingPerm: boolean;
  onRefreshPerm: () => void;
  onRequestPerm: (kind: string) => void;
  onComplete: (saved: AppConfig) => void;
}

const ONBOARDING_STEP_KEY = "transshotx_onboarding_step";

export const OnboardingWizard: React.FC<Props> = ({
  initialConfig,
  permStatus,
  checkingPerm,
  onRefreshPerm,
  onRequestPerm,
  onComplete,
}) => {
  const { t } = useI18n();
  const os = detectOs();

  // Restore last onboarding step (critical on macOS where granting Screen Recording restarts the app on the final step)
  const [step, setStep] = useState<0 | 1 | 2 | 3>(() => {
    try {
      const saved = Number(localStorage.getItem(ONBOARDING_STEP_KEY));
      if (saved === 1 || saved === 2 || saved === 3) return saved;
    } catch {
      // ignore storage errors
    }
    return 0;
  });
  const [aiEnabled, setAiEnabled] = useState<boolean>(initialConfig.ai_enabled ?? true);
  const [ocrModeEnabled, setOcrModeEnabled] = useState<boolean>(
    initialConfig.ocr_mode_enabled ?? true
  );
  const [ocrEngine, setOcrEngine] = useState<string>(initialConfig.ocr_engine || "auto");
  const [ocrEngines, setOcrEngines] = useState<OcrEngineOption[]>([]);
  const [autostart, setAutostart] = useState<boolean>(false);
  const [theme, setTheme] = useState<ThemeMode>(initialConfig.theme || "system");
  const [clipFeedback, setClipFeedback] = useState<boolean>(
    initialConfig.clipboard_notify ?? true
  );
  const [uiLang, setUiLang] = useState<UiLanguage>(initialConfig.ui_language || "system");
  const [regionShortcut, setRegionShortcut] = useState<string>(
    initialConfig.shortcuts.region_capture || ""
  );
  const [recordingShortcut, setRecordingShortcut] = useState(false);
  const [finishing, setFinishing] = useState(false);

  useEffect(() => {
    invoke<boolean>("get_autostart_enabled")
      .then(setAutostart)
      .catch(() => {});
    invoke<OcrEngineOption[]>("get_available_ocr_engines")
      .then(setOcrEngines)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!recordingShortcut) return;
    invoke("set_shortcuts_paused", { paused: true }).catch(() => {});
    const onBlur = () => setRecordingShortcut(false);
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingShortcut(false);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        setRegionShortcut("");
        setRecordingShortcut(false);
        return;
      }
      const combo = keyboardEventToShortcut(e, os);
      if (combo) {
        if (isReservedSystemShortcut(combo, os)) {
          setRecordingShortcut(false);
          return;
        }
        setRegionShortcut(combo);
        setRecordingShortcut(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      invoke("set_shortcuts_paused", { paused: false }).catch(() => {});
    };
  }, [recordingShortcut, os]);

  useEffect(() => {
    try {
      localStorage.setItem(ONBOARDING_STEP_KEY, String(step));
    } catch {
      // ignore storage errors
    }
  }, [step]);

  /** Persist draft preferences (while keeping onboarding_completed = false) so a macOS permission restart never loses user choices */
  const persistDraft = async (overrides?: Partial<AppConfig>) => {
    const draft: AppConfig = {
      ...initialConfig,
      ui_language: uiLang,
      ai_enabled: aiEnabled,
      ocr_mode_enabled: ocrModeEnabled,
      ocr_engine: ocrEngine,
      theme,
      clipboard_notify: clipFeedback,
      clipboard_sound_enabled: clipFeedback,
      shortcuts: {
        ...initialConfig.shortcuts,
        region_capture: regionShortcut,
      },
      onboarding_completed: false,
      ...overrides,
    };
    await invoke("update_config", { config: draft }).catch(() => {});
  };

  const handleLanguageChange = (val: string) => {
    const nextLang = val as UiLanguage;
    setUiLang(nextLang);
    // Live-apply language immediately so the wizard itself switches in real time
    void persistDraft({ ui_language: nextLang });
  };

  const handleThemeChange = (nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    applyDomTheme(nextTheme);
    void persistDraft({ theme: nextTheme });
  };

  const handleFinish = async () => {
    if (!permStatus.all_granted || finishing) return;
    setFinishing(true);
    try {
      const nextConfig: AppConfig = {
        ...initialConfig,
        ui_language: uiLang,
        ai_enabled: aiEnabled,
        ocr_mode_enabled: ocrModeEnabled,
        ocr_engine: ocrEngine,
        theme,
        clipboard_notify: clipFeedback,
        clipboard_sound_enabled: clipFeedback,
        shortcuts: {
          ...initialConfig.shortcuts,
          region_capture: regionShortcut,
        },
        onboarding_completed: true,
      };
      await invoke("update_config", { config: nextConfig });
      await invoke("set_autostart_enabled", { enabled: autostart }).catch(() => {});
      try {
        localStorage.removeItem(ONBOARDING_STEP_KEY);
      } catch {
        // ignore
      }
      onComplete(nextConfig);
    } catch (err) {
      console.error(err);
      setFinishing(false);
    }
  };

  const steps = [t("obStepLang"), t("obStepOverview"), t("obStepPrefs"), t("obStepPerm")];

  return (
    <div className="w-screen h-screen bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col select-none overflow-hidden">
      {/* Top Bar: Stepper + Language Picker */}
      <div className="h-14 px-8 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2">
          {steps.map((label, idx) => {
            const active = step === idx;
            const done = step > idx;
            return (
              <React.Fragment key={label}>
                <button
                  type="button"
                  onClick={() => setStep(idx as 0 | 1 | 2 | 3)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition cursor-pointer ${
                    active
                      ? "bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-300"
                      : done
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300"
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full text-[10px] flex items-center justify-center font-bold ${
                      active
                        ? "bg-blue-600 dark:bg-cyan-500 text-white"
                        : done
                          ? "bg-emerald-500 text-white"
                          : "bg-slate-200 dark:bg-slate-800 text-slate-500"
                    }`}
                  >
                    {done ? "✓" : idx + 1}
                  </span>
                  <span>{label}</span>
                </button>
                {idx < steps.length - 1 && (
                  <div className="w-4 h-px bg-slate-200 dark:bg-slate-800" />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {step > 0 && (
          <CustomSelect
            className="w-[152px] shrink-0"
            size="sm"
            menuAlign="right"
            value={uiLang}
            options={UI_LANGUAGE_OPTIONS}
            onChange={handleLanguageChange}
          />
        )}
      </div>

      {/* Main Content Area (Full-bleed, no nested modal card) */}
      <div className="flex-1 overflow-y-auto flex items-center justify-center px-10 py-6">
        <div className="w-full max-w-2xl">
          {/* STEP 0: LANGUAGE SELECTION */}
          {step === 0 && (
            <div className="space-y-6">
              <div className="flex items-center gap-4">
                <img
                  src="/app-icon.png"
                  alt="TransShotX"
                  className="w-12 h-12 object-contain shrink-0"
                />
                <div>
                  <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {t("obLangTitle")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t("obLangSubtitle")}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {UI_LANGUAGE_OPTIONS.map((opt) => {
                  const selected = uiLang === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleLanguageChange(opt.value)}
                      className={`rounded-2xl p-4 border text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                        selected
                          ? "bg-blue-50/90 dark:bg-cyan-500/15 border-blue-500 dark:border-cyan-400 text-slate-900 dark:text-white ring-2 ring-blue-500/20"
                          : "bg-slate-50/90 dark:bg-slate-950/60 border-slate-200/80 dark:border-slate-800/80 text-slate-700 dark:text-slate-200 hover:border-blue-300 dark:hover:border-cyan-500/40"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`p-2 rounded-xl shrink-0 ${
                            selected
                              ? "bg-blue-100 dark:bg-cyan-500/20 text-blue-600 dark:text-cyan-300"
                              : "bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
                          }`}
                        >
                          <Globe className="w-4 h-4" />
                        </div>
                        <span className="text-sm font-semibold truncate">{opt.label}</span>
                      </div>
                      {selected && (
                        <CheckCircle2 className="w-4 h-4 text-blue-600 dark:text-cyan-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 1: WELCOME & FEATURE OVERVIEW */}
          {step === 1 && (
            <div className="space-y-6">
              <div className="flex items-center gap-4">
                <img
                  src="/app-icon.png"
                  alt="TransShotX"
                  className="w-12 h-12 object-contain shrink-0"
                />
                <div>
                  <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {t("obWelcomeTitle")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t("obWelcomeSubtitle")}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {[
                  {
                    icon: Camera,
                    color: "bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400",
                    title: t("obFeat1Title"),
                    desc: t("obFeat1Desc"),
                  },
                  {
                    icon: ScanText,
                    color: "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
                    title: t("obFeat2Title"),
                    desc: t("obFeat2Desc"),
                  },
                  {
                    icon: Sparkles,
                    color: "bg-violet-50 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400",
                    title: t("obFeat3Title"),
                    desc: t("obFeat3Desc"),
                  },
                  {
                    icon: AppWindow,
                    color: "bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400",
                    title: t("obFeat4Title"),
                    desc: t("obFeat4Desc"),
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.title}
                      className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-start gap-3"
                    >
                      <div className={`p-2 rounded-xl shrink-0 ${item.color}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          {item.title}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                          {item.desc}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 2: PREFERENCES SETUP */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {t("obPrefsTitle")}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {t("obPrefsSubtitle")}
                </p>
              </div>

              <div className="space-y-2.5">
                {/* AI Mode */}
                <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-gradient-to-br from-blue-500/15 to-cyan-500/15 text-blue-600 dark:text-cyan-400">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        {t("aiModeTitle")}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {t("aiModeDesc")}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={aiEnabled}
                    onClick={() => setAiEnabled((v) => !v)}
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

                {/* OCR Mode & Engine Selector (when AI Mode is ON) */}
                {aiEnabled && (
                  <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3">
                        <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                          <ScanText className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="text-xs font-semibold text-slate-900 dark:text-white">
                            {t("ocrModeTitle")}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {t("ocrModeDesc")}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={ocrModeEnabled}
                        onClick={() => setOcrModeEnabled((v) => !v)}
                        className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                          ocrModeEnabled
                            ? "bg-blue-600 dark:bg-cyan-500"
                            : "bg-slate-300 dark:bg-slate-700"
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                            ocrModeEnabled ? "translate-x-5" : "translate-x-0"
                          }`}
                        />
                      </button>
                    </div>

                    {ocrModeEnabled && ocrEngines.length > 0 && (() => {
                      const selEng =
                        ocrEngines.find((e) => e.id === ocrEngine) || ocrEngines[0];
                      return (
                        <div className="pt-2.5 border-t border-slate-200/70 dark:border-slate-800/70 space-y-2">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 pl-1">
                              {t("ocrEngineLabel")}
                            </span>
                            <CustomSelect
                              size="sm"
                              menuAlign="right"
                              className="w-[235px] shrink-0"
                              value={ocrEngine}
                              options={ocrEngines.map((eng) => ({
                                value: eng.id,
                                label: eng.available
                                  ? eng.name
                                  : `${eng.name} (${t("ocrEngineNotInstalled")})`,
                                sublabel: eng.pros,
                              }))}
                              onChange={setOcrEngine}
                            />
                          </div>
                          {selEng && (
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 pl-1 flex flex-col gap-0.5">
                              <span>
                                <strong className="text-emerald-600 dark:text-emerald-400">
                                  {t("ocrProsLabel")}：
                                </strong>
                                {selEng.pros}
                              </span>
                              <span>
                                <strong className="text-amber-600 dark:text-amber-400">
                                  {t("ocrConsLabel")}：
                                </strong>
                                {selEng.cons}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Autostart */}
                <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400">
                      <Power className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        {t("autostartTitle")}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {t("autostartDesc")}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autostart}
                    onClick={() => setAutostart((v) => !v)}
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

                {/* Copy Feedback */}
                <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      <Bell className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        {t("clipNotifyTitle")}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {t("clipNotifyDesc")}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={clipFeedback}
                    onClick={() => setClipFeedback((v) => !v)}
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                      clipFeedback
                        ? "bg-blue-600 dark:bg-cyan-500"
                        : "bg-slate-300 dark:bg-slate-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        clipFeedback ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                {/* Theme */}
                <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-center justify-between gap-4">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white pl-1">
                    {t("themeSection")}
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    {[
                      { value: "system" as ThemeMode, label: t("themeSystem"), icon: Laptop },
                      { value: "light" as ThemeMode, label: t("themeLight"), icon: Sun },
                      { value: "dark" as ThemeMode, label: t("themeDark"), icon: Moon },
                    ].map((opt) => {
                      const Icon = opt.icon;
                      const selected = theme === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => handleThemeChange(opt.value)}
                          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                            selected
                              ? "bg-blue-600 dark:bg-cyan-500 text-white shadow-xs"
                              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: SYSTEM PERMISSIONS & READY */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {t("obPermTitle")}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {os === "macos" ? t("obPermSubtitleMac") : t("obPermSubtitleOther")}
                </p>
              </div>

              {/* Permission Card */}
              <div
                className={`rounded-2xl p-4 border flex items-center justify-between gap-4 transition ${
                  permStatus.all_granted
                    ? "bg-emerald-50/70 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30"
                    : "bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800"
                }`}
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`p-2.5 rounded-xl ${
                      permStatus.all_granted
                        ? "bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                        : "bg-blue-100 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400"
                    }`}
                  >
                    <Monitor className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                      {os === "macos" ? t("permMacDesc") : t("permTitle")}
                      {permStatus.all_granted ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium">
                          <CheckCircle2 className="w-3 h-3" />
                          {t("permGranted")}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-medium">
                          {t("permDenied")}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {permStatus.all_granted ? t("obPermReadyTip") : t("obPermNeedTip")}
                    </div>
                  </div>
                </div>

                {!permStatus.all_granted && os === "macos" && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await persistDraft();
                        await invoke("set_autostart_enabled", { enabled: autostart }).catch(() => {});
                        onRequestPerm("screen_recording");
                      }}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow-sm cursor-pointer"
                    >
                      {t("obPermGrantBtn")}
                      <ExternalLink className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await persistDraft();
                        await invoke("set_autostart_enabled", { enabled: autostart }).catch(() => {});
                        onRequestPerm("reset_screen_recording");
                      }}
                      title={t("permResetBtn")}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {t("permResetBtn")}
                    </button>
                    <button
                      type="button"
                      onClick={onRefreshPerm}
                      disabled={checkingPerm}
                      title={t("obPermRecheckBtn")}
                      className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingPerm ? "animate-spin" : ""}`} />
                    </button>
                  </div>
                )}
              </div>

              {!permStatus.all_granted && os === "macos" && (
                <div className="rounded-xl px-3.5 py-2.5 bg-amber-50/80 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/25 text-xs text-amber-800 dark:text-amber-200/90 leading-relaxed">
                  {t("permStaleHint")}
                </div>
              )}

              {/* Interactive Region Capture Shortcut Recorder */}
              <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                  <Keyboard className="w-4 h-4 text-blue-600 dark:text-cyan-400 shrink-0" />
                  <span>{t("obShortcutTip")}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRecordingShortcut((v) => !v)}
                    className={`min-w-[168px] px-3 py-1.5 rounded-xl border text-xs font-mono flex items-center justify-between gap-2 transition cursor-pointer ${
                      recordingShortcut
                        ? "bg-blue-50 dark:bg-cyan-500/15 border-blue-500 dark:border-cyan-400 text-blue-700 dark:text-cyan-200 ring-2 ring-blue-500/20"
                        : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-blue-400 dark:hover:border-cyan-500/60 text-slate-800 dark:text-slate-100"
                    }`}
                  >
                    <span className={regionShortcut || recordingShortcut ? "font-semibold" : "text-slate-400"}>
                      {recordingShortcut
                        ? t("scPressKeys")
                        : regionShortcut
                          ? formatShortcut(regionShortcut, os)
                          : t("scUnbound")}
                    </span>
                    <span className="text-[10px] font-sans text-slate-400">
                      {recordingShortcut ? "Esc" : t("scClickRecord")}
                    </span>
                  </button>
                  {regionShortcut && !recordingShortcut && (
                    <button
                      type="button"
                      onClick={() => setRegionShortcut("")}
                      title={t("scClear")}
                      className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Footer Actions */}
      <div className="h-16 px-8 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/40 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-cyan-400" />
          <span>TransShotX</span>
        </div>

        <div className="flex items-center gap-2">
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2 | 3)}
              className="flex items-center gap-1 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              {t("obPrevBtn")}
            </button>
          )}

          {step < 3 ? (
            <button
              type="button"
              onClick={() => {
                if (step === 2) {
                  void persistDraft();
                  void invoke("set_autostart_enabled", { enabled: autostart }).catch(() => {});
                }
                setStep((s) => (s + 1) as 0 | 1 | 2 | 3);
              }}
              className="flex items-center gap-1 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow-sm transition cursor-pointer"
            >
              {t("obNextBtn")}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!permStatus.all_granted || finishing}
              onClick={handleFinish}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium shadow-sm transition cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {t("obStartBtn")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
