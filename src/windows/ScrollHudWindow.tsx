import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Download, Sparkles, X, ScrollText } from "lucide-react";
import type { AppConfig } from "../types";
import { useI18n } from "../i18n";

interface ScrollProgressEvent {
  width: number;
  height: number;
  frames: number;
}

export const ScrollHudWindow: React.FC = () => {
  const { t } = useI18n();
  const [progress, setProgress] = useState<ScrollProgressEvent>({
    width: 0,
    height: 0,
    frames: 0,
  });
  const [aiEnabled, setAiEnabled] = useState(true);
  const [finishing, setFinishing] = useState(false);
  const finishingRef = useRef(false);

  const handleFinish = useCallback(async (action: "copy_only" | "save_only" | "pin_translate") => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setFinishing(true);
    try {
      await invoke("finish_scroll_capture", { action });
    } catch {
      finishingRef.current = false;
      setFinishing(false);
    }
  }, []);

  useEffect(() => {
    invoke<AppConfig>("get_config")
      .then((cfg) => setAiEnabled(cfg.ai_enabled ?? true))
      .catch(() => {});

    const win = getCurrentWindow();
    let disposed = false;
    const unsubs: (() => void)[] = [];
    const register = (p: Promise<() => void>) => {
      p.then((u) => {
        if (disposed) u();
        else unsubs.push(u);
      });
    };

    register(
      listen<AppConfig>("config-updated", (ev) => {
        setAiEnabled(ev.payload.ai_enabled ?? true);
      })
    );
    register(
      win.listen<ScrollProgressEvent>("scroll-capture-progress", (ev) => {
        setProgress(ev.payload);
      })
    );
    register(
      win.listen("scroll-hud-reset", () => {
        finishingRef.current = false;
        setProgress({ width: 0, height: 0, frames: 0 });
        setFinishing(false);
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        invoke("cancel_scroll_capture");
      } else if (e.key === "Enter") {
        void handleFinish("copy_only");
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [handleFinish]);

  return (
    <div className="w-screen h-screen flex items-center justify-center p-1 select-none">
      <div
        data-tauri-drag-region
        className="w-full h-full rounded-2xl bg-slate-950/88 dark:bg-slate-900/92 backdrop-blur-md border border-white/15 shadow-2xl px-3 flex items-center justify-between gap-2 text-white cursor-grab active:cursor-grabbing"
      >
        {/* Left: Live Status */}
        <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-cyan-500" />
          </span>
          <ScrollText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <div className="min-w-0 leading-tight">
            <div className="text-[11px] font-semibold whitespace-nowrap">
              {progress.height > 0
                ? `${progress.width} × ${progress.height} px`
                : t("scrollCapturing")}
            </div>
            <div className="text-[10px] text-slate-300/90 whitespace-nowrap">
              {t("scrollHint")}
            </div>
          </div>
        </div>

        {/* Right: Finish Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {aiEnabled && (
            <button
              type="button"
              disabled={finishing || progress.frames === 0}
              onClick={() => handleFinish("pin_translate")}
              title={t("overlayAiTranslate")}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-40 text-white text-[11px] font-medium transition cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              {t("pinTabTranslate")}
            </button>
          )}
          <button
            type="button"
            disabled={finishing || progress.frames === 0}
            onClick={() => handleFinish("copy_only")}
            title={t("copy")}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 disabled:opacity-40 text-white text-[11px] font-medium transition cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            {t("copy")}
          </button>
          <button
            type="button"
            disabled={finishing || progress.frames === 0}
            onClick={() => handleFinish("save_only")}
            title={t("save")}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => invoke("cancel_scroll_capture")}
            title={t("cancel")}
            className="p-1.5 rounded-lg hover:bg-red-500/80 text-slate-300 hover:text-white transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
