import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ScanText,
  Copy,
  Check,
  X,
  WrapText,
  Loader2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Download,
  Image as ImageIcon,
} from "lucide-react";
import { detectOs, isCloseWindowShortcut } from "../utils/shortcuts";
import { useI18n } from "../i18n";

interface OcrPopupPayload {
  engine: string;
  text: string;
  loading?: boolean;
  image_data_url?: string;
  img_width?: number;
  img_height?: number;
}

export const OcrResultWindow: React.FC = () => {
  const { t } = useI18n();
  const [engine, setEngine] = useState("OCR");
  const [loading, setLoading] = useState(true);
  const [imageUrl, setImageUrl] = useState("");
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [rawText, setRawText] = useState("");
  const [text, setText] = useState("");
  const [unwrapLines, setUnwrapLines] = useState(false);
  const [copiedMode, setCopiedMode] = useState<"" | "all" | "sel" | "img">("");
  const [selectedText, setSelectedText] = useState("");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef({ x: 0, y: 0, px: 0, py: 0 });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isMac = detectOs() === "macos";

  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const loadData = () => {
    invoke<OcrPopupPayload | null>("get_ocr_result")
      .then((res) => {
        if (!res) return;
        setEngine(res.engine || "OCR");
        setLoading(!!res.loading);
        if (res.image_data_url) {
          setImageUrl((prev) => {
            if (prev !== res.image_data_url) {
              resetZoom();
            }
            return res.image_data_url || "";
          });
        }
        if (res.img_width && res.img_height) {
          setImgSize({ w: res.img_width, h: res.img_height });
        }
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
        void invoke("hide_feature_window", { label: getCurrentWindow().label });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      disposed = true;
      unsub?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: MouseEvent) => {
      setPan({
        x: panStartRef.current.px + (e.clientX - panStartRef.current.x),
        y: panStartRef.current.py + (e.clientY - panStartRef.current.y),
      });
    };
    const onUp = () => setIsPanning(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isPanning]);

  const handleStageWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => {
      const next = Math.min(5, Math.max(0.25, Number((z * factor).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || zoom <= 1) return;
    e.preventDefault();
    panStartRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    setIsPanning(true);
  };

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

  const handleCopyImage = async () => {
    if (!imageUrl) return;
    await invoke("copy_base64_image", { base64Data: imageUrl });
    setCopiedMode("img");
    setTimeout(() => setCopiedMode(""), 1500);
  };

  const handleSaveImage = async () => {
    if (!imageUrl) return;
    await invoke("save_base64_image", { base64Data: imageUrl }).catch(() => {});
  };

  return (
    <div
      className={`w-screen h-screen flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 ${
        isMac
          ? "bg-white dark:bg-slate-950"
          : "rounded-2xl glass-panel shadow-2xl border border-slate-200/80 dark:border-slate-700/70"
      }`}
    >
      {/* Unified Header (macOS uses native TitleBarStyle::Overlay traffic lights) */}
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
          {imgSize && (
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-500 dark:text-slate-400 font-mono">
              {imgSize.w}×{imgSize.h}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!loading && (
            <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
              {text.length} chars
            </span>
          )}
          {!isMac && (
            <button
              title={t("close")}
              onClick={() => void invoke("hide_feature_window", { label: getCurrentWindow().label })}
              className="p-1.5 rounded-lg hover:bg-red-500 hover:text-white text-slate-500 dark:text-slate-400 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Split Workspace (Left: Original Screenshot Stage, Right: OCR Text Workspace) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left: Auto-Fit Screenshot Preview with Wheel Zoom & Drag Pan */}
        <div className="relative flex-1 min-w-0 flex flex-col bg-slate-100/80 dark:bg-slate-950/70 border-r border-slate-200/80 dark:border-slate-800/80">
          <div
            onWheel={handleStageWheel}
            onMouseDown={handleStageMouseDown}
            onDoubleClick={resetZoom}
            className={`flex-1 flex items-center justify-center p-5 min-h-0 overflow-hidden select-none ${
              zoom > 1 ? (isPanning ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
            }`}
          >
            {imageUrl ? (
              <div
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transition: isPanning ? "none" : "transform 100ms ease-out",
                }}
                className="w-full h-full flex items-center justify-center will-change-transform"
              >
                <img
                  src={imageUrl}
                  alt="OCR Source"
                  draggable={false}
                  className="w-full h-full object-contain rounded-xl drop-shadow-md"
                />
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 text-slate-400">
                <ImageIcon className="w-7 h-7 opacity-50" />
                <span className="text-xs">{t("loading")}</span>
              </div>
            )}
          </div>

          {/* Bottom Image Controls Bar */}
          <div className="px-4 py-2 border-t border-slate-200/70 dark:border-slate-800/70 bg-white/75 dark:bg-slate-900/60 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 transition cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 w-10 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(5, Number((z + 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 transition cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              {zoom !== 1 && (
                <button
                  type="button"
                  onClick={resetZoom}
                  title={t("reset")}
                  className="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 transition cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!imageUrl}
                onClick={handleCopyImage}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                {copiedMode === "img" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedMode === "img" ? t("copied") : t("copyImage")}
              </button>
              <button
                type="button"
                disabled={!imageUrl}
                onClick={handleSaveImage}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {t("save")}
              </button>
            </div>
          </div>
        </div>

        {/* Right: OCR Text Result Workspace */}
        <div className="w-[420px] shrink-0 flex flex-col min-h-0 bg-white dark:bg-slate-950/90">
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
                className="flex-1 w-full resize-none rounded-xl bg-slate-50/60 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 focus:border-blue-500 dark:focus:border-cyan-500 p-3.5 text-sm leading-relaxed text-slate-900 dark:text-slate-100 outline-none select-text"
              />
            ) : (
              <div className="flex-1 rounded-xl bg-slate-50/70 dark:bg-slate-900/40 border border-dashed border-slate-300 dark:border-slate-700 flex flex-col items-center justify-center gap-2 text-slate-400 dark:text-slate-500">
                <ScanText className="w-7 h-7 opacity-60" />
                <div className="text-xs">{t("noOcrTextFound")}</div>
              </div>
            )}
          </div>

          {/* Bottom Text Action Bar */}
          <div className="px-3.5 py-2.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/60 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              disabled={loading || !rawText.trim()}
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
                disabled={loading || !text.trim()}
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
      </div>
    </div>
  );
};
