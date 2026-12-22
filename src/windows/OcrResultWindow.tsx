import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ScanText, Copy, Check, X, WrapText, Loader2 } from "lucide-react";
import { detectOs, isCloseWindowShortcut } from "../utils/shortcuts";
import { useI18n } from "../i18n";

interface OcrPopupPayload {
  engine: string;
  text: string;
  loading?: boolean;
}

export const OcrResultWindow: React.FC = () => {
  const { t } = useI18n();
  const [engine, setEngine] = useState("OCR");
  const [loading, setLoading] = useState(true);
  const [rawText, setRawText] = useState("");
  const [text, setText] = useState("");
  const [unwrapLines, setUnwrapLines] = useState(false);
  const [copiedMode, setCopiedMode] = useState<"" | "all" | "sel">("");
  const [selectedText, setSelectedText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isMac = detectOs() === "macos";

  const loadData = () => {
    invoke<OcrPopupPayload | null>("get_ocr_result")
      .then((res) => {
        if (!res) return;
        setEngine(res.engine || "OCR");
        setLoading(!!res.loading);
        setRawText(res.text || "");
        setText(res.text || "");
        setUnwrapLines(false);
        setSelectedText("");
        if (!res.loading) {
          setTimeout(() => textareaRef.current?.focus(), 40);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadData();

    let disposed = false;
    let unsub: (() => void) | null = null;
    getCurrentWindow()
      .listen("ocr-result-refresh", () => loadData())
      .then((u) => {
        if (disposed) u();
        else unsub = u;
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isCloseWindowShortcut(e)) {
        e.preventDefault();
        getCurrentWindow().hide();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      disposed = true;
      unsub?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleToggleUnwrap = () => {
    const next = !unwrapLines;
    setUnwrapLines(next);
    if (next) {
      setText(
        rawText
          .split(/\n{2,}/)
          .map((p) => p.replace(/\n+/g, " ").replace(/\s{2,}/g, " ").trim())
          .join("\n\n")
      );
    } else {
      setText(rawText);
    }
  };

  const handleSelectionChange = () => {
    const el = textareaRef.current;
    if (!el) return;
    const sel = el.value.slice(el.selectionStart, el.selectionEnd);
    setSelectedText(sel);
  };

  const handleCopy = async (mode: "all" | "sel") => {
    const content = mode === "sel" ? selectedText : text;
    if (!content.trim()) return;
    await invoke("copy_text_to_clipboard", { text: content });
    setCopiedMode(mode);
    setTimeout(() => setCopiedMode(""), 1500);
  };

  return (
    <div
      className={`w-screen h-screen flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 ${
        isMac
          ? "bg-white dark:bg-slate-950"
          : "rounded-2xl glass-panel shadow-2xl border border-slate-200/80 dark:border-slate-700/70"
      }`}
    >
      {/* Top Bar (macOS uses native TitleBarStyle::Overlay traffic lights) */}
      <div
        data-tauri-drag-region
        className={`flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white/85 dark:bg-slate-950/75 shrink-0 cursor-grab active:cursor-grabbing ${
          isMac ? "h-10 pl-[78px] pr-3" : "h-11 px-3.5"
        }`}
      >
        <div data-tauri-drag-region className="flex items-center gap-2">
          <ScanText className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <span className="text-xs font-semibold">{t("ocrResultTitle")}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium">
            {engine}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
            {text.length} 字
          </span>
          {!isMac && (
            <button
              title="关闭 (Esc)"
              onClick={() => getCurrentWindow().hide()}
              className="p-1.5 rounded-lg hover:bg-red-500 hover:text-white text-slate-500 dark:text-slate-400 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Editable / Selectable OCR Text Body */}
      <div className="flex-1 p-3.5 min-h-0 flex flex-col">
        {loading ? (
          <div className="flex-1 rounded-xl bg-slate-50/80 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-800/80 flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-400">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600 dark:text-cyan-400" />
            <div className="text-xs font-medium">{t("ocrRecognizing")}</div>
            <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
              {engine}
            </div>
          </div>
        ) : rawText.trim() ? (
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onSelect={handleSelectionChange}
            onKeyUp={handleSelectionChange}
            onMouseUp={handleSelectionChange}
            className="flex-1 w-full resize-none rounded-xl bg-white dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 focus:border-blue-500 dark:focus:border-cyan-500 p-3 text-sm leading-relaxed text-slate-900 dark:text-slate-100 outline-none select-text"
          />
        ) : (
          <div className="flex-1 rounded-xl bg-white/70 dark:bg-slate-950/50 border border-dashed border-slate-300 dark:border-slate-700 flex flex-col items-center justify-center gap-2 text-slate-400 dark:text-slate-500">
            <ScanText className="w-7 h-7 opacity-60" />
            <div className="text-xs">{t("noOcrTextFound")}</div>
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="px-3.5 py-2.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/60 flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          disabled={!rawText.trim()}
          onClick={handleToggleUnwrap}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border transition cursor-pointer disabled:opacity-40 ${
            unwrapLines
              ? "bg-blue-50 dark:bg-cyan-500/15 border-blue-300 dark:border-cyan-500/40 text-blue-600 dark:text-cyan-300 font-medium"
              : "bg-slate-100 dark:bg-slate-800 border-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
          }`}
        >
          <WrapText className="w-3.5 h-3.5" />
          {t("unwrapLines")}
        </button>

        <div className="flex items-center gap-2">
          {selectedText.trim() && (
            <button
              type="button"
              onClick={() => handleCopy("sel")}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition cursor-pointer"
            >
              {copiedMode === "sel" ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedMode === "sel" ? t("copiedSelected") : t("copySelected")}
            </button>
          )}
          <button
            type="button"
            disabled={!text.trim()}
            onClick={() => handleCopy("all")}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-40 text-white text-xs font-medium shadow-sm transition cursor-pointer"
          >
            {copiedMode === "all" ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copiedMode === "all" ? t("copiedAll") : t("copyAll")}
          </button>
        </div>
      </div>
    </div>
  );
};
