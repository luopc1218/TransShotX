import React, { useEffect, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ShieldCheck,
  Monitor,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import type { AppConfig } from "../types";
import { OnboardingWizard } from "./OnboardingWizard";
import { useI18n } from "../i18n";

export interface PermissionStatus {
  platform: string;
  screen_recording: boolean;
  all_granted: boolean;
  auto_reset_performed?: boolean;
}

interface Props {
  children: React.ReactNode;
}

export const PermissionGate: React.FC<Props> = ({ children }) => {
  const { t } = useI18n();
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [checking, setChecking] = useState(false);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const res = await invoke<PermissionStatus>("check_system_permissions");
      setStatus(res);
    } catch (err) {
      console.error(err);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    invoke<AppConfig>("get_config")
      .then(setConfig)
      .catch(() => {});

    let disposed = false;
    let unlistenReset: (() => void) | null = null;
    listen<AppConfig>("app-reset", (ev) => {
      try {
        localStorage.clear();
      } catch {
        // ignore storage errors
      }
      setConfig(ev.payload);
      void refresh();
    }).then((fn) => {
      if (disposed) fn();
      else unlistenReset = fn;
    });
    return () => {
      disposed = true;
      unlistenReset?.();
    };
  }, [refresh]);

  // Poll every 1.5s while waiting for user to toggle permission in System Settings
  useEffect(() => {
    if (!status || status.all_granted) return;
    const timer = setInterval(() => {
      invoke<PermissionStatus>("check_system_permissions")
        .then(setStatus)
        .catch(() => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [status]);

  const handleRequest = async (kind: string) => {
    try {
      const res = await invoke<PermissionStatus>("request_system_permission", { kind });
      setStatus(res);
    } catch (err) {
      console.error(err);
    }
  };

  if (!status || !config) {
    return (
      <div className="w-screen h-screen bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 flex items-center justify-center text-sm">
        {t("loading")}
      </div>
    );
  }

  // First launch: show full 3-step Onboarding Wizard (Overview -> Preferences -> Permissions)
  if (!config.onboarding_completed) {
    return (
      <OnboardingWizard
        initialConfig={config}
        permStatus={status}
        checkingPerm={checking}
        onRefreshPerm={refresh}
        onRequestPerm={handleRequest}
        onComplete={(saved) => setConfig(saved)}
      />
    );
  }

  if (status.all_granted) {
    return <>{children}</>;
  }

  return (
    <div className="w-screen h-screen bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col select-none overflow-hidden">
      <div className="flex-1 flex items-center justify-center px-10 py-6">
        <div className="w-full max-w-xl space-y-6">
          <div className="flex items-center gap-3.5">
            <img src="/app-icon.png" alt="TransShotX" className="w-11 h-11 object-contain shrink-0" />
            <div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                {t("obWelcomeTitle")}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t("obPermSubtitleMac")}
              </p>
            </div>
          </div>

          <div
            className={`rounded-2xl p-4 border flex items-center justify-between gap-4 transition ${
              status.screen_recording
                ? "bg-emerald-50/70 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30"
                : "bg-slate-50 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800"
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-xl mt-0.5 ${
                  status.screen_recording
                    ? "bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                    : "bg-blue-100 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400"
                }`}
              >
                <Monitor className="w-4 h-4" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  {t("permMacDesc")}
                  {status.screen_recording ? (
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
                  {t("obPermNeedTip")}
                </div>
              </div>
            </div>

            {!status.screen_recording && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => handleRequest("screen_recording")}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow-sm cursor-pointer"
                >
                  {t("obPermGrantBtn")}
                  <ExternalLink className="w-3 h-3" />
                </button>
                {status.platform === "macos" && (
                  <button
                    onClick={() => handleRequest("reset_screen_recording")}
                    title={t("permResetBtn")}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {t("permResetBtn")}
                  </button>
                )}
              </div>
            )}
          </div>

          {!status.screen_recording && status.platform === "macos" && (
            <div
              className={`rounded-xl px-3.5 py-2.5 border text-xs leading-relaxed ${
                status.auto_reset_performed
                  ? "bg-blue-50/80 dark:bg-cyan-500/10 border-blue-200/80 dark:border-cyan-500/25 text-blue-800 dark:text-cyan-200/90"
                  : "bg-amber-50/80 dark:bg-amber-500/10 border-amber-200/80 dark:border-amber-500/25 text-amber-800 dark:text-amber-200/90"
              }`}
            >
              {status.auto_reset_performed ? t("permAutoResetHint") : t("permStaleHint")}
            </div>
          )}
        </div>
      </div>

      <div className="h-16 px-8 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/40 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-cyan-400 shrink-0" />
          <span>{t("obPermNeedTip")}</span>
        </div>
        <button
          onClick={refresh}
          disabled={checking}
          className="shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
          {t("obPermRecheckBtn")}
        </button>
      </div>
    </div>
  );
};
