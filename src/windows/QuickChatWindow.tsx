import React, { useEffect, useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  MessageSquare,
  Send,
  Trash2,
  X,
  Copy,
  Check,
  Settings,
  Sparkles,
} from "lucide-react";
import {
  hasChatCapability,
  type AppConfig,
  type ChatMessage,
  type StreamChunkEvent,
  type StreamDoneEvent,
  type StreamErrorEvent,
} from "../types";
import { SimpleMarkdown } from "../components/SimpleMarkdown";
import { CustomSelect } from "../components/CustomSelect";
import { useI18n, resolveTargetLanguage } from "../i18n";
import { detectOs, isCloseWindowShortcut } from "../utils/shortcuts";
import { SmoothTextBuffer } from "../utils/smoothStream";

export const QuickChatWindow: React.FC = () => {
  const { t } = useI18n();
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [profileId, setProfileId] = useState("");
  const [presetId, setPresetId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const activeReqIdRef = useRef("");
  const smoothBufferRef = useRef<SmoothTextBuffer | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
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
      setPresetId(cfg.active_preset_id);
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
        void invoke("hide_feature_window", { label: getCurrentWindow().label });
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
        setIsStreaming(false);
        setMessages((prev) => {
          const copy = [...prev];
          if (copy.length > 0 && copy[copy.length - 1].role === "assistant") {
            copy[copy.length - 1] = {
              ...copy[copy.length - 1],
              content: `⚠️ ${e.payload.error}`,
            };
          }
          return copy;
        });
      })
    );

    return () => {
      disposed = true;
      smoothBufferRef.current?.cancel();
      unsubs.forEach((u) => u());
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSend = async () => {
    const q = input.trim();
    if (!q || isStreaming) return;

    const history: ChatMessage[] = [...messages, { role: "user", content: q }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setIsStreaming(true);

    const win = getCurrentWindow();
    const reqId = `chat-${crypto.randomUUID()}`;
    activeReqIdRef.current = reqId;
    smoothBufferRef.current?.cancel();
    smoothBufferRef.current = new SmoothTextBuffer(
      (delta) => {
        setMessages((prev) => {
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
      () => setIsStreaming(false)
    );

    try {
      await invoke("start_ai_stream", {
        request: {
          request_id: reqId,
          window_label: win.label,
          profile_id: profileId || null,
          preset_id: presetId || null,
          image_id: null,
          text: null,
          target_language: resolveTargetLanguage(
            config?.target_language,
            config?.ui_language
          ),
          mode: "chat",
          history,
        },
      });
    } catch (err) {
      setIsStreaming(false);
      setMessages((prev) => {
        const copy = [...prev];
        if (copy.length > 0) copy[copy.length - 1].content = `⚠️ ${String(err)}`;
        return copy;
      });
    }
  };

  const handleCopy = async (text: string, idx: number) => {
    await invoke("copy_text_to_clipboard", { text });
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  return (
    <div
      className={`w-screen h-screen flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 ${
        isMac ? "bg-white dark:bg-slate-950" : "rounded-2xl glass-panel shadow-2xl"
      }`}
    >
      {/* Top Drag Bar (h-10 on macOS aligns with native traffic lights) */}
      <div
        data-tauri-drag-region
        className={`flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white/85 dark:bg-slate-950/75 shrink-0 cursor-grab ${
          isMac ? "h-10 pl-[78px] pr-3" : "h-11 px-3.5"
        }`}
      >
        <div data-tauri-drag-region className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
          <span className="text-xs font-semibold">{t("quickChatTitle")}</span>
          <span className="text-[10px] text-slate-400 dark:text-slate-500">{t("escHide")}</span>
        </div>

        <div className="flex items-center gap-1.5">
          {chatProfiles.length > 0 && (
            <CustomSelect
              size="sm"
              menuAlign="right"
              className="w-[140px]"
              value={profileId}
              options={chatProfiles.map((p) => ({
                value: p.id,
                label: p.name || p.model || t("unnamedModel"),
              }))}
              onChange={setProfileId}
            />
          )}
          {config && config.presets.length > 0 && (
            <CustomSelect
              size="sm"
              menuAlign="right"
              className="w-[110px]"
              value={presetId}
              options={[
                { value: "", label: t("defaultAssistant") },
                ...config.presets.map((p) => ({
                  value: p.id,
                  label: p.name || t("unnamedPreset"),
                })),
              ]}
              onChange={setPresetId}
            />
          )}
          <button
            title="清空对话"
            onClick={() => setMessages([])}
            disabled={messages.length === 0 || isStreaming}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 disabled:opacity-35 transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            title={t("openSettings")}
            onClick={() => invoke("open_settings")}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
          {!isMac && (
            <button
              title={t("escHide")}
              onClick={() => void invoke("hide_feature_window", { label: getCurrentWindow().label })}
              className="p-1.5 rounded-lg hover:bg-red-500 hover:text-white text-slate-500 dark:text-slate-400 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Chat Thread */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 dark:text-slate-500 space-y-2">
            <Sparkles className="w-6 h-6 text-blue-500/70 dark:text-cyan-400/70" />
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t("startChat")}
            </div>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div
            key={idx}
            className={`group rounded-2xl px-3.5 py-2.5 text-xs ${
              msg.role === "user"
                ? "bg-blue-50 dark:bg-blue-600/25 border border-blue-200/90 dark:border-blue-500/30 text-blue-950 dark:text-blue-100 ml-12"
                : "bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100 mr-6 shadow-xs"
            }`}
          >
            {msg.role === "user" ? (
              <div className="select-text whitespace-pre-wrap leading-relaxed">{msg.content}</div>
            ) : (
              <div className="space-y-1.5">
                <SimpleMarkdown content={msg.content || "..."} />
                {msg.content && (
                  <div className="flex justify-end opacity-0 group-hover:opacity-100 transition">
                    <button
                      onClick={() => handleCopy(msg.content, idx)}
                      className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[10px] text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      {copiedIdx === idx ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      {copiedIdx === idx ? t("copied") : t("copy")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {/* Input Area */}
      <div className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/75 dark:bg-slate-950/60 shrink-0">
        <div className="flex items-end gap-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700/80 focus-within:border-blue-500 dark:focus-within:border-cyan-500/70 px-3 py-2">
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={t("quickChatPlaceholder")}
            className="flex-1 resize-none bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 outline-none select-text"
          />
          <button
            onClick={handleSend}
            disabled={isStreaming || !input.trim()}
            className="p-2 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-40 text-white transition cursor-pointer shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
