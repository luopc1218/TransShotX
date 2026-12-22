import React, { useEffect, useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Languages,
  Copy,
  Check,
  X,
  Send,
  ClipboardPaste,
  Sparkles,
  MessageSquare,
} from "lucide-react";
import {
  TARGET_LANGUAGES,
  hasChatCapability,
  type AppConfig,
  type ChatMessage,
  type StreamChunkEvent,
  type StreamDoneEvent,
  type StreamErrorEvent,
} from "../types";
import { SimpleMarkdown } from "../components/SimpleMarkdown";
import { detectOs, isCloseWindowShortcut } from "../utils/shortcuts";
import { SmoothTextBuffer } from "../utils/smoothStream";

export const QuickTranslateWindow: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [profileId, setProfileId] = useState("");
  const [targetLang, setTargetLang] = useState("简体中文");

  const [sourceText, setSourceText] = useState("");
  const [translation, setTranslation] = useState("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const [showQa, setShowQa] = useState(false);
  const [qaMessages, setQaMessages] = useState<ChatMessage[]>([]);
  const [qaInput, setQaInput] = useState("");
  const [isAsking, setIsAsking] = useState(false);

  const activeReqIdRef = useRef("");
  const activeModeRef = useRef<"translate" | "qa">("translate");
  const smoothBufferRef = useRef<SmoothTextBuffer | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const isMac = detectOs() === "macos";

  const chatProfiles = (config?.profiles ?? []).filter((p) => hasChatCapability(p));

  useEffect(() => {
    const syncChatProfile = (cfg: AppConfig) => {
      const chats = cfg.profiles.filter((p) => hasChatCapability(p));
      setProfileId((prev) => {
        if (prev && chats.some((p) => p.id === prev)) return prev;
        if (cfg.active_profile_id && chats.some((p) => p.id === cfg.active_profile_id)) {
          return cfg.active_profile_id;
        }
        return chats[0]?.id || "";
      });
    };

    invoke<AppConfig>("get_config").then((cfg) => {
      setConfig(cfg);
      syncChatProfile(cfg);
      setTargetLang(cfg.target_language);
      if (cfg.auto_read_clipboard_in_quick_translate) {
        invoke<string>("read_text_from_clipboard")
          .then((txt) => {
            if (txt && txt.trim()) setSourceText(txt.trim());
          })
          .catch(() => {});
      }
    });
    inputRef.current?.focus();

    let unlistenCfg: (() => void) | null = null;
    listen<AppConfig>("config-updated", (e) => {
      setConfig(e.payload);
      syncChatProfile(e.payload);
    }).then((u) => {
      unlistenCfg = u;
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isCloseWindowShortcut(e)) {
        e.preventDefault();
        getCurrentWindow().hide();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unlistenCfg?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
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
      win.listen<StreamChunkEvent>("ai-stream-chunk", (e) => {
        if (e.payload.request_id !== activeReqIdRef.current) return;
        smoothBufferRef.current?.push(e.payload.delta);
      })
    );

    register(
      win.listen<StreamDoneEvent>("ai-stream-done", (e) => {
        if (e.payload.request_id !== activeReqIdRef.current) return;
        smoothBufferRef.current?.finish();
      })
    );

    register(
      win.listen<StreamErrorEvent>("ai-stream-error", (e) => {
        if (e.payload.request_id !== activeReqIdRef.current) return;
        smoothBufferRef.current?.cancel();
        if (activeModeRef.current === "translate") {
          setIsTranslating(false);
          setError(e.payload.error);
        } else {
          setIsAsking(false);
          setQaMessages((prev) => {
            const copy = [...prev];
            if (copy.length > 0) copy[copy.length - 1].content = `⚠️ ${e.payload.error}`;
            return copy;
          });
        }
      })
    );

    return () => {
      disposed = true;
      smoothBufferRef.current?.cancel();
      unsubs.forEach((u) => u());
    };
  }, []);

  const handleTranslate = async () => {
    if (!sourceText.trim() || isTranslating) return;
    const win = getCurrentWindow();
    const reqId = `qt-${crypto.randomUUID()}`;
    activeReqIdRef.current = reqId;
    activeModeRef.current = "translate";
    smoothBufferRef.current?.cancel();
    smoothBufferRef.current = new SmoothTextBuffer(
      (delta) => setTranslation((p) => p + delta),
      () => setIsTranslating(false)
    );
    setTranslation("");
    setError("");
    setQaMessages([]);
    setIsTranslating(true);

    try {
      await invoke("start_ai_stream", {
        request: {
          request_id: reqId,
          window_label: win.label,
          profile_id: profileId || null,
          preset_id: config?.active_preset_id || null,
          image_id: null,
          text: sourceText.trim(),
          target_language: targetLang,
          mode: "text_translate",
          history: [],
        },
      });
    } catch (err) {
      setIsTranslating(false);
      setError(String(err));
    }
  };

  const handleAsk = async () => {
    const q = qaInput.trim();
    if (!q || isAsking) return;
    const win = getCurrentWindow();
    const reqId = `qtqa-${crypto.randomUUID()}`;
    activeReqIdRef.current = reqId;
    activeModeRef.current = "qa";
    smoothBufferRef.current?.cancel();
    smoothBufferRef.current = new SmoothTextBuffer(
      (delta) => {
        setQaMessages((prev) => {
          const copy = [...prev];
          if (copy.length > 0 && copy[copy.length - 1].role === "assistant") {
            copy[copy.length - 1] = {
              ...copy[copy.length - 1],
              content: copy[copy.length - 1].content + delta,
            };
          }
          return copy;
        });
      },
      () => setIsAsking(false)
    );

    const history: ChatMessage[] = [
      { role: "user", content: `原文：\n${sourceText}` },
      { role: "assistant", content: `译文：\n${translation}` },
      ...qaMessages,
      { role: "user", content: q },
    ];

    setQaMessages((prev) => [
      ...prev,
      { role: "user", content: q },
      { role: "assistant", content: "" },
    ]);
    setQaInput("");
    setIsAsking(true);

    try {
      await invoke("start_ai_stream", {
        request: {
          request_id: reqId,
          window_label: win.label,
          profile_id: profileId || null,
          preset_id: config?.active_preset_id || null,
          image_id: null,
          text: null,
          target_language: targetLang,
          mode: "qa",
          history,
        },
      });
    } catch (err) {
      setIsAsking(false);
      setQaMessages((prev) => {
        const copy = [...prev];
        if (copy.length > 0) copy[copy.length - 1].content = `⚠️ ${String(err)}`;
        return copy;
      });
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const txt = await invoke<string>("read_text_from_clipboard");
      if (txt) setSourceText(txt);
    } catch {
      // ignore empty clipboard
    }
  };

  const handleCopy = async () => {
    if (!translation) return;
    await invoke("copy_text_to_clipboard", { text: translation });
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="w-screen h-screen flex flex-col overflow-hidden rounded-2xl glass-panel shadow-2xl border border-slate-200/80 dark:border-slate-700/70 text-slate-900 dark:text-slate-100">
      {/* Frameless Top Drag Bar (macOS traffic lights on left, Windows controls on right) */}
      <div
        data-tauri-drag-region
        className="h-11 px-3.5 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white/85 dark:bg-slate-950/75 shrink-0 cursor-grab active:cursor-grabbing"
      >
        <div data-tauri-drag-region className="flex items-center gap-2.5">
          {isMac && (
            <div className="flex items-center gap-1.5 mr-1">
              <button
                title="隐藏 (Esc)"
                onClick={() => getCurrentWindow().hide()}
                className="w-3 h-3 rounded-full bg-[#FF5F57] hover:brightness-90 border border-black/10 transition cursor-pointer"
              />
              <button
                title="最小化"
                onClick={() => getCurrentWindow().minimize()}
                className="w-3 h-3 rounded-full bg-[#FEBC2E] hover:brightness-90 border border-black/10 transition cursor-pointer"
              />
              <button
                title="最大化 / 还原"
                onClick={() => getCurrentWindow().toggleMaximize()}
                className="w-3 h-3 rounded-full bg-[#28C840] hover:brightness-90 border border-black/10 transition cursor-pointer"
              />
            </div>
          )}
          <Languages className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
          <span className="text-xs font-semibold">临时文本翻译</span>
          <span className="text-[10px] text-slate-400 dark:text-slate-500">Esc 隐藏</span>
        </div>

        <div className="flex items-center gap-1.5">
          {chatProfiles.length > 0 && (
            <select
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
              className="bg-white dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700/80 rounded-lg px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200 max-w-[140px] truncate outline-none"
            >
              {chatProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.model || "未命名模型"}
                </option>
              ))}
            </select>
          )}
          <select
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
            className="bg-white dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700/80 rounded-lg px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200 outline-none"
          >
            {TARGET_LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <button
            title="读取剪贴板"
            onClick={handlePasteClipboard}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition cursor-pointer"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
          </button>
          {!isMac && (
            <button
              title="隐藏 (Esc)"
              onClick={() => getCurrentWindow().hide()}
              className="p-1.5 rounded-lg hover:bg-red-500 hover:text-white text-slate-500 dark:text-slate-400 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 flex flex-col p-3.5 gap-3 overflow-y-auto">
        <div className="relative rounded-xl bg-white dark:bg-slate-950/65 border border-slate-200 dark:border-slate-800/90 focus-within:border-blue-500 dark:focus-within:border-cyan-500/70 p-3 shadow-xs">
          <textarea
            ref={inputRef}
            rows={6}
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                e.preventDefault();
                handleTranslate();
              }
            }}
            placeholder="输入或粘贴要翻译的文本（按 Enter 立即翻译，Shift+Enter 换行）..."
            className="w-full min-h-[150px] resize-y bg-transparent text-sm leading-relaxed text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 outline-none select-text"
          />
          <div className="flex justify-end mt-2">
            <button
              onClick={handleTranslate}
              disabled={isTranslating || !sourceText.trim()}
              className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-40 text-white text-xs font-medium transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isTranslating ? "翻译中..." : "翻译"}
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 p-2.5 text-xs text-red-700 dark:text-red-200">
            {error}
          </div>
        )}

        {(translation || isTranslating) && (
          <div className="rounded-xl bg-white/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800/90 p-3 space-y-2 shadow-xs">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span className="text-blue-600 dark:text-cyan-400 font-medium">翻译结果</span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setShowQa((v) => !v)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  <MessageSquare className="w-3 h-3 text-blue-600 dark:text-cyan-400" />
                  临时追问
                </button>
                <button
                  onClick={handleCopy}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-500 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copied ? "已复制" : "复制"}
                </button>
              </div>
            </div>
            <SimpleMarkdown content={translation || "..."} />
          </div>
        )}

        {/* Contextual Follow-up Q&A */}
        {showQa && translation && (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800/80 p-3 space-y-2.5">
            {qaMessages.map((m, i) => (
              <div
                key={i}
                className={`rounded-lg px-2.5 py-2 text-xs ${
                  m.role === "user"
                    ? "bg-blue-50 dark:bg-blue-600/25 text-blue-900 dark:text-blue-100 ml-8 border border-blue-200/80 dark:border-transparent"
                    : "bg-white dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 mr-2 border border-slate-200/80 dark:border-transparent"
                }`}
              >
                {m.role === "user" ? m.content : <SimpleMarkdown content={m.content || "..."} />}
              </div>
            ))}
            <div className="flex items-center gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700/80 px-2.5 py-1.5">
              <input
                type="text"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAsk();
                  }
                }}
                placeholder="针对以上译文继续提问..."
                className="flex-1 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 outline-none"
              />
              <button
                onClick={handleAsk}
                disabled={isAsking || !qaInput.trim()}
                className="p-1 rounded bg-blue-600 dark:bg-cyan-500 hover:brightness-110 disabled:opacity-40 text-white dark:text-slate-950 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
