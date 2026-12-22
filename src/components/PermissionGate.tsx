import React, { useEffect, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ShieldCheck,
  Monitor,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Camera,
} from "lucide-react";

export interface PermissionStatus {
  platform: string;
  screen_recording: boolean;
  all_granted: boolean;
}

interface Props {
  children: React.ReactNode;
}

export const PermissionGate: React.FC<Props> = ({ children }) => {
  const [status, setStatus] = useState<PermissionStatus | null>(null);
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

  if (!status) {
    return (
      <div className="w-screen h-screen bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 flex items-center justify-center text-sm">
        正在检查系统权限...
      </div>
    );
  }

  if (status.all_granted) {
    return <>{children}</>;
  }

  return (
    <div className="w-screen h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6 select-none">
      <div className="w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 shadow-2xl p-7 space-y-6">
        {/* Header */}
        <div className="flex items-center gap-3.5">
          <img src="/app-icon.png" alt="TransShotX" className="w-11 h-11 object-contain shrink-0" />
          <div>
            <h1 className="text-base font-bold text-slate-900 dark:text-white">
              欢迎使用 TransShotX
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              进入主程序前，请先授予屏幕录制权限以保证截屏与 AI 识图正常工作
            </p>
          </div>
        </div>

        {/* Screen Recording Permission Card */}
        <div
          className={`rounded-2xl p-4 border flex items-center justify-between gap-4 transition ${
            status.screen_recording
              ? "bg-emerald-50/70 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30"
              : "bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800"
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
                录屏与系统录音权限
                {status.screen_recording ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium">
                    <CheckCircle2 className="w-3 h-3" />
                    已允许
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-medium">
                    未授权
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                用于截取任意桌面窗口或游戏画面内容进行贴图与 AI 识图翻译
              </div>
            </div>
          </div>

          {!status.screen_recording && (
            <button
              onClick={() => handleRequest("screen_recording")}
              className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium shadow-sm cursor-pointer"
            >
              去授权
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Footer Info & Refresh */}
        <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-cyan-400 shrink-0" />
            <span>
              在系统设置中开启开关后会自动检测进入主程序（若 macOS 提示重启，重启应用即可生效）。
            </span>
          </div>
          <button
            onClick={refresh}
            disabled={checking}
            className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
            重新检测
          </button>
        </div>
      </div>
    </div>
  );
};
