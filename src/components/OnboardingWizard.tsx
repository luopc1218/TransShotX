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
  ShieldCheck,
  ChevronRight,
  ChevronLeft,
  Keyboard,
} from "lucide-react";
import type { AppConfig, ThemeMode, UiLanguage } from "../types";
import type { PermissionStatus } from "./PermissionGate";
import { useI18n, UI_LANGUAGE_OPTIONS } from "../i18n";
import { CustomSelect } from "./CustomSelect";
import { applyDomTheme } from "../hooks/useTheme";
import { detectOs, formatShortcut } from "../utils/shortcuts";

interface Props {
  initialConfig: AppConfig;
  permStatus: PermissionStatus;
  checkingPerm: boolean;
  onRefreshPerm: () => void;
  onRequestPerm: (kind: string) => void;
  onComplete: (saved: AppConfig) => void;
}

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

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [aiEnabled, setAiEnabled] = useState<boolean>(initialConfig.ai_enabled ?? true);
  const [autostart, setAutostart] = useState<boolean>(false);
  const [theme, setTheme] = useState<ThemeMode>(initialConfig.theme || "system");
  const [clipFeedback, setClipFeedback] = useState<boolean>(
    initialConfig.clipboard_notify ?? true
  );
  const [uiLang, setUiLang] = useState<UiLanguage>(initialConfig.ui_language || "system");
  const [finishing, setFinishing] = useState(false);

  useEffect(() => {
    invoke<boolean>("get_autostart_enabled")
      .then(setAutostart)
      .catch(() => {});
  }, []);

  const handleLanguageChange = (val: string) => {
    const nextLang = val as UiLanguage;
    setUiLang(nextLang);
    // Live-apply language immediately so the wizard itself switches in real time
    invoke("update_config", {
      config: { ...initialConfig, ui_language: nextLang },
    }).catch(() => {});
  };

  const handleThemeChange = (nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    applyDomTheme(nextTheme);
  };

  const handleFinish = async () => {
    if (!permStatus.all_granted || finishing) return;
    setFinishing(true);
    try {
      const nextConfig: AppConfig = {
        ...initialConfig,
        ui_language: uiLang,
        ai_enabled: aiEnabled,
        theme,
        clipboard_notify: clipFeedback,
        clipboard_sound_enabled: clipFeedback,
        onboarding_completed: true,
      };
      await invoke("update_config", { config: nextConfig });
      await invoke("set_autostart_enabled", { enabled: autostart }).catch(() => {});
      onComplete(nextConfig);
    } catch (err) {
      console.error(err);
      setFinishing(false);
    }
  };

  const steps = [t("obStepOverview"), t("obStepPrefs"), t("obStepPerm")];

  return (
    <div className="w-screen h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6 select-none overflow-hidden">
      <div className="w-full max-w-2xl rounded-3xl bg-white dark:bg-slate-900/92 border border-slate-200/90 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        {/* Top Bar: Stepper + Language Picker */}
        <div className="px-7 pt-5 pb-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            {steps.map((label, idx) => {
              const active = step === idx;
              const done = step > idx;
              return (
                <React.Fragment key={label}>
                  <button
                    type="button"
                    onClick={() => setStep(idx as 0 | 1 | 2)}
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

          <CustomSelect
            className="w-[148px] shrink-0"
            size="sm"
            menuAlign="right"
            value={uiLang}
            options={UI_LANGUAGE_OPTIONS}
            onChange={handleLanguageChange}
          />
        </div>

        {/* Body */}
        <div className="p-7 min-h-[360px] flex flex-col justify-center">
          {/* STEP 0: WELCOME & FEATURE OVERVIEW */}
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

          {/* STEP 1: PREFERENCES SETUP */}
          {step === 1 && (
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

          {/* STEP 2: SYSTEM PERMISSIONS & READY */}
          {step === 2 && (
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
                      onClick={() => onRequestPerm("screen_recording")}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow-sm cursor-pointer"
                    >
                      {t("obPermGrantBtn")}
                      <ExternalLink className="w-3 h-3" />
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

              {/* Quick Shortcut Preview */}
              <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 p-3.5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                  <Keyboard className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
                  <span>{t("obShortcutTip")}</span>
                </div>
                <kbd className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-xs font-semibold text-slate-800 dark:text-slate-100 shadow-2xs">
                  {formatShortcut(initialConfig.shortcuts.region_capture, os)}
                </kbd>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Footer Actions */}
        <div className="px-7 py-4 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/60 dark:bg-slate-950/40 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-cyan-400" />
            <span>TransShotX</span>
          </div>

          <div className="flex items-center gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2)}
                className="flex items-center gap-1 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                {t("obPrevBtn")}
              </button>
            )}

            {step < 2 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2)}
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
    </div>
  );
};
