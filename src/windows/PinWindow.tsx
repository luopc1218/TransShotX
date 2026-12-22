import React, { useEffect, useState, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Copy,
  Check,
  Download,
  X,
  Sparkles,
  RefreshCw,
  Send,
  Settings,
  MessageSquarePlus,
  Pin,
  Wand2,
  Loader2,
  Layers,
  Minus,
  Square,
  Languages,
  ScanText,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from "lucide-react";
import { detectOs, isCloseWindowShortcut } from "../utils/shortcuts";
import {
  TARGET_LANGUAGES,
  hasChatCapability,
  hasImageCapability,
  type AppConfig,
  type ChatMessage,
  type PinnedImagePayload,
  type StreamChunkEvent,
  type StreamDoneEvent,
  type StreamErrorEvent,
} from "../types";
import { SimpleMarkdown } from "../components/SimpleMarkdown";
import { SmoothTextBuffer } from "../utils/smoothStream";
import {
  renderInplaceTranslatedImage,
  type TranslatedOcrBlock,
} from "../utils/inplaceRenderer";

interface Props {
  imageId: string;
  autoTranslate: boolean;
}

interface AiImageEditResult {
  image_data_url: string;
  note: string;
}

interface InplaceTranslateResult {
  engine: string;
  blocks: TranslatedOcrBlock[];
  full_ocr_text: string;
  full_translated_text: string;
}

interface EditHistoryItem {
  id: string;
  kind: "ocr_inplace" | "pixel_edit";
  prompt: string;
  image_data_url: string;
  note: string;
  blocks?: TranslatedOcrBlock[];
}

type StudioTab = "translate" | "pixel_edit";

const QUICK_QA_PROMPTS = [
  "解释专有名词 / 梗",
  "逐句语法与词汇拆解",
  "给出游戏选项 / 攻略建议",
  "润色为更地道的表达",
];

const QUICK_EDIT_PROMPTS = [
  {
    label: "去除水印 / 杂物",
    prompt: "请自然去除图片中的水印、多余角标或干扰杂物，完整修复被遮挡的背景纹理。",
  },
  {
    label: "提升清晰度",
    prompt: "请提升这张图片的整体清晰度与文字锐度，去除模糊噪点，保持原有内容与色彩不变。",
  },
  {
    label: "高亮重点文字",
    prompt: "请在保持图片原貌的基础上，用醒目的半透明荧光高亮标出图中的核心关键信息。",
  },
  {
    label: "纯白干净背景",
    prompt: "请将图片背景替换为干净的纯白色，保留并增强主体内容与文字可读性。",
  },
];

export const PinWindow: React.FC<Props> = ({ imageId, autoTranslate }) => {
  const [image, setImage] = useState<PinnedImagePayload | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [activeTab, setActiveTab] = useState<StudioTab>("translate");

  const [textProfileId, setTextProfileId] = useState<string>("");
  const [imageProfileId, setImageProfileId] = useState<string>("");
  const [presetId, setPresetId] = useState<string>("");
  const [targetLang, setTargetLang] = useState<string>("简体中文");

  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(false);

  // Visual result history (shared between OCR In-Place & Pixel Edit)
  const [editHistory, setEditHistory] = useState<EditHistoryItem[]>([]);
  const [selectedEditId, setSelectedEditId] = useState<string | null>(null); // null = original image
  const [editPrompt, setEditPrompt] = useState<string>("");
  const [isEditingImage, setIsEditingImage] = useState<boolean>(false);
  const [editingStatusText, setEditingStatusText] = useState<string>("");
  const [editError, setEditError] = useState<string>("");
  const [chainFromCurrent, setChainFromCurrent] = useState<boolean>(false);

  // Unified translation & Q&A state (fallback vision stream + contextual Q&A)
  const [fallbackTranslation, setFallbackTranslation] = useState<string>("");
  const [isStreamingFallback, setIsStreamingFallback] = useState<boolean>(false);
  const [ocrInfo, setOcrInfo] = useState<{ engine: string; text: string } | null>(null);
  const [copiedOcr, setCopiedOcr] = useState(false);
  const [qaMessages, setQaMessages] = useState<ChatMessage[]>([]);
  const [qaInput, setQaInput] = useState<string>("");
  const [isAsking, setIsAsking] = useState<boolean>(false);

  const [copiedImg, setCopiedImg] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [extractingLocalOcr, setExtractingLocalOcr] = useState(false);
  const [extractedLocalOcr, setExtractedLocalOcr] = useState(false);

  // Interactive image zoom & pan state (1 = auto-fit stage)
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const activeReqIdRef = useRef<string>("");
  const activeReqTypeRef = useRef<"fallback_translate" | "qa">("qa");
  const smoothBufferRef = useRef<SmoothTextBuffer | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const selectedEdit = editHistory.find((e) => e.id === selectedEditId) || null;
  const displayedImageUrl = selectedEdit ? selectedEdit.image_data_url : image?.image_data_url || "";
  const isMac = detectOs() === "macos";
  const aiEnabled = config ? (config.ai_enabled ?? true) : true;
  const imageProfiles = (config?.profiles ?? []).filter((p) => hasImageCapability(p));
  const chatProfiles = (config?.profiles ?? []).filter((p) => hasChatCapability(p));
  const isPixelTab = activeTab === "pixel_edit";
  const currentTabProfiles = isPixelTab ? imageProfiles : chatProfiles;
  const hasValidImageModel = imageProfiles.some((p) => p.model.trim().length > 0);
  const hasValidChatModel = chatProfiles.some((p) => p.model.trim().length > 0);
  const latestInplaceItem = editHistory.find((e) => e.kind === "ocr_inplace") || null;
  const hasAnyTranslation = Boolean(latestInplaceItem || fallbackTranslation);

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const adjustZoom = useCallback((deltaOrFactor: number, isFactor = false) => {
    setZoom((prev) => {
      const next = isFactor
        ? Math.max(0.25, Math.min(5, prev * deltaOrFactor))
        : Math.max(0.25, Math.min(5, +(prev + deltaOrFactor).toFixed(2)));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const handleStageWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      adjustZoom(factor, true);
    },
    [adjustZoom]
  );

  const handleStageMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0 || zoom <= 1) return;
      e.preventDefault();
      setIsPanning(true);
      panStartRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    },
    [zoom, pan]
  );

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: MouseEvent) => {
      const st = panStartRef.current;
      if (!st) return;
      setPan({ x: st.px + (e.clientX - st.x), y: st.py + (e.clientY - st.y) });
    };
    const onUp = () => {
      setIsPanning(false);
      panStartRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isPanning]);

  const startSmoothBuffer = useCallback((type: "fallback_translate" | "qa") => {
    smoothBufferRef.current?.cancel();
    smoothBufferRef.current = new SmoothTextBuffer(
      (delta) => {
        if (type === "fallback_translate") {
          setFallbackTranslation((prev) => prev + delta);
        } else {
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
        }
      },
      () => {
        if (type === "fallback_translate") setIsStreamingFallback(false);
        else setIsAsking(false);
      }
    );
  }, []);

  // Fallback Vision OCR stream (only used if local OS OCR finds 0 text blocks on artistic/blurry images)
  const triggerVisionFallbackTranslate = useCallback(async () => {
    if (!imageId) return;
    const win = getCurrentWindow();
    const reqId = `tr-${crypto.randomUUID()}`;
    activeReqIdRef.current = reqId;
    activeReqTypeRef.current = "fallback_translate";
    startSmoothBuffer("fallback_translate");
    setFallbackTranslation("");
    setEditError("");
    setIsStreamingFallback(true);

    try {
      await invoke("start_ai_stream", {
        request: {
          request_id: reqId,
          window_label: win.label,
          profile_id: textProfileId || null,
          preset_id: presetId || null,
          image_id: imageId,
          text: null,
          target_language: targetLang,
          mode: "ocr_translate",
          history: [],
        },
      });
    } catch (err) {
      smoothBufferRef.current?.cancel();
      setIsStreamingFallback(false);
      setEditError(String(err));
    }
  }, [imageId, textProfileId, presetId, targetLang, startSmoothBuffer]);

  // Unified Primary Flow: Local Native OCR + Pure-Text AI Translation (0 image tokens) + 1:1 Native Crisp Font In-Place Replace
  const triggerUnifiedTranslate = useCallback(async () => {
    if (!imageId || !image?.image_data_url || isEditingImage || isStreamingFallback) return;
    setIsEditingImage(true);
    setEditingStatusText("本地 OCR 识别并纯文本翻译中...");
    setEditError("");
    setFallbackTranslation("");
    try {
      const res = await invoke<InplaceTranslateResult>("ai_translate_image_inplace", {
        request: {
          profile_id: textProfileId || null,
          preset_id: presetId || null,
          image_id: imageId,
          target_language: targetLang,
        },
      });
      setEditingStatusText("正在原位渲染高清字体...");
      const renderedUrl = await renderInplaceTranslatedImage(image.image_data_url, res.blocks);
      const item: EditHistoryItem = {
        id: `ocr-${Date.now()}`,
        kind: "ocr_inplace",
        prompt: `原位译图（${targetLang} · ${res.engine}）`,
        image_data_url: renderedUrl,
        note: res.full_translated_text,
        blocks: res.blocks,
      };
      setEditHistory((prev) => [item, ...prev]);
      setSelectedEditId(item.id);
      if (res.full_ocr_text) {
        setOcrInfo({ engine: res.engine, text: res.full_ocr_text });
      }
    } catch (err) {
      const msg = String(err);
      if (msg.includes("本地 OCR 未检测到文字")) {
        // Seamlessly fall back to Vision model when local OCR cannot detect stylized/blurry text
        setIsEditingImage(false);
        setEditingStatusText("");
        triggerVisionFallbackTranslate();
        return;
      }
      setEditError(msg);
    } finally {
      setIsEditingImage(false);
      setEditingStatusText("");
    }
  }, [
    imageId,
    image,
    isEditingImage,
    isStreamingFallback,
    textProfileId,
    presetId,
    targetLang,
    triggerVisionFallbackTranslate,
  ]);

  // Advanced Mode: Pixel-Level AI Image Editing (Image-Gen Model)
  const runImageEdit = useCallback(
    async (promptText: string, profIdOverride?: string, langOverride?: string) => {
      const p = promptText.trim();
      if (!p || !imageId || isEditingImage) return;

      setIsEditingImage(true);
      setEditingStatusText("AI 生图模型正在像素级重绘中（耗时较长）...");
      setEditError("");
      try {
        const res = await invoke<AiImageEditResult>("ai_edit_image", {
          request: {
            profile_id: profIdOverride || imageProfileId || null,
            image_id: imageId,
            source_image_base64:
              chainFromCurrent && selectedEdit ? selectedEdit.image_data_url : null,
            prompt: p,
            target_language: langOverride || targetLang,
          },
        });
        const item: EditHistoryItem = {
          id: `ed-${Date.now()}`,
          kind: "pixel_edit",
          prompt: p,
          image_data_url: res.image_data_url,
          note: res.note,
        };
        setEditHistory((prev) => [item, ...prev]);
        setSelectedEditId(item.id);
        setEditPrompt("");
      } catch (err) {
        setEditError(String(err));
      } finally {
        setIsEditingImage(false);
        setEditingStatusText("");
      }
    },
    [imageId, isEditingImage, imageProfileId, chainFromCurrent, selectedEdit, targetLang]
  );

  const triggerPixelRedrawTranslate = useCallback(
    (profIdOverride?: string, langOverride?: string) => {
      const lang = langOverride || targetLang;
      const prompt = `请将这张图片中的所有外文文字精准、自然地原位翻译并替换为【${lang}】。保持原始背景、字体风格、颜色、阴影和版面排版完全一致，仅替换文字内容，不要改变画面中的其他元素。`;
      runImageEdit(prompt, profIdOverride, lang);
    },
    [runImageEdit, targetLang]
  );

  const syncProfilesFromConfig = useCallback((cfg: AppConfig) => {
    const imgs = cfg.profiles.filter((p) => hasImageCapability(p));
    const chats = cfg.profiles.filter((p) => hasChatCapability(p));

    setImageProfileId((prev) => {
      if (prev && imgs.some((p) => p.id === prev)) return prev;
      if (cfg.active_image_profile_id && imgs.some((p) => p.id === cfg.active_image_profile_id)) {
        return cfg.active_image_profile_id;
      }
      return imgs[0]?.id || "";
    });

    setTextProfileId((prev) => {
      if (prev && chats.some((p) => p.id === prev)) return prev;
      if (cfg.active_profile_id && chats.some((p) => p.id === cfg.active_profile_id)) {
        return cfg.active_profile_id;
      }
      return chats[0]?.id || "";
    });
  }, []);

  // Default to unified translate mode; never auto-fire AI requests on open (zero accidental token burn)
  useEffect(() => {
    void autoTranslate;
    Promise.all([
      invoke<PinnedImagePayload>("get_pinned_image", { id: imageId }),
      invoke<AppConfig>("get_config"),
    ])
      .then(([img, cfg]) => {
        setImage(img);
        setConfig(cfg);
        syncProfilesFromConfig(cfg);
        setPresetId(cfg.active_preset_id);
        setTargetLang(cfg.target_language);
      })
      .catch((err) => console.error(err));
  }, [imageId, autoTranslate, syncProfilesFromConfig]);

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
      listen<AppConfig>("config-updated", (event) => {
        setConfig(event.payload);
        syncProfilesFromConfig(event.payload);
      })
    );

    register(
      win.listen<StreamChunkEvent>("ai-stream-chunk", (event) => {
        if (event.payload.request_id !== activeReqIdRef.current) return;
        smoothBufferRef.current?.push(event.payload.delta);
      })
    );

    register(
      win.listen<StreamDoneEvent>("ai-stream-done", (event) => {
        if (event.payload.request_id !== activeReqIdRef.current) return;
        smoothBufferRef.current?.finish();
      })
    );

    register(
      win.listen<StreamErrorEvent>("ai-stream-error", (event) => {
        if (event.payload.request_id !== activeReqIdRef.current) return;
        smoothBufferRef.current?.cancel();
        if (activeReqTypeRef.current === "fallback_translate") {
          setIsStreamingFallback(false);
          setEditError(event.payload.error);
        } else {
          setIsAsking(false);
          setQaMessages((prev) => {
            const copy = [...prev];
            if (copy.length > 0 && copy[copy.length - 1].role === "assistant") {
              copy[copy.length - 1] = {
                ...copy[copy.length - 1],
                content: `⚠️ ${event.payload.error}`,
              };
            }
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
  }, [syncProfilesFromConfig]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCloseWindowShortcut(e)) {
        e.preventDefault();
        const win = getCurrentWindow();
        invoke("close_pin_window", { id: imageId, label: win.label });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [imageId]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [qaMessages]);

  const handleAsk = async (questionText?: string) => {
    const q = (questionText ?? qaInput).trim();
    if (!q || isAsking) return;

    const historyToSend: ChatMessage[] = [];
    const contextText = latestInplaceItem?.note || fallbackTranslation;
    if (contextText.trim()) {
      historyToSend.push({ role: "user", content: "请先记住当前截图的识别与翻译结果。" });
      historyToSend.push({ role: "assistant", content: contextText });
    }
    qaMessages.forEach((m) => historyToSend.push(m));
    historyToSend.push({ role: "user", content: q });

    setQaMessages((prev) => [
      ...prev,
      { role: "user", content: q },
      { role: "assistant", content: "" },
    ]);
    setQaInput("");
    setIsAsking(true);

    const win = getCurrentWindow();
    const reqId = `qa-${crypto.randomUUID()}`;
    activeReqIdRef.current = reqId;
    activeReqTypeRef.current = "qa";
    startSmoothBuffer("qa");

    try {
      await invoke("start_ai_stream", {
        request: {
          request_id: reqId,
          window_label: win.label,
          profile_id: textProfileId || null,
          preset_id: presetId || null,
          image_id: imageId,
          text: null,
          target_language: targetLang,
          mode: "qa",
          history: historyToSend,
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

  const handleClose = async () => {
    const win = getCurrentWindow();
    invoke("close_pin_window", { id: imageId, label: win.label });
  };

  const handleLocalOcrCopy = async () => {
    if (!imageId || extractingLocalOcr) return;
    setExtractingLocalOcr(true);
    try {
      const txt = await invoke<string>("extract_pinned_ocr", { id: imageId });
      if (txt) {
        setOcrInfo((prev) => prev || { engine: "本地 OCR", text: txt });
        setExtractedLocalOcr(true);
        setTimeout(() => setExtractedLocalOcr(false), 1600);
      }
    } finally {
      setExtractingLocalOcr(false);
    }
  };

  const handleCopyCurrentImage = async () => {
    if (selectedEdit) {
      await invoke("copy_base64_image", { dataUrl: selectedEdit.image_data_url });
    } else {
      await invoke("copy_pinned_image", { id: imageId });
    }
    setCopiedImg(true);
    setTimeout(() => setCopiedImg(false), 1600);
  };

  const handleSaveCurrentImage = async () => {
    if (selectedEdit) {
      await invoke("save_base64_image", { dataUrl: selectedEdit.image_data_url });
    } else {
      await invoke("save_pinned_image", { id: imageId });
    }
  };

  const handleCopyText = async (txt: string) => {
    if (!txt) return;
    await invoke("copy_text_to_clipboard", { text: txt });
    setCopiedText(true);
    setTimeout(() => setCopiedText(false), 1600);
  };

  return (
    <div className="w-screen h-screen flex flex-col overflow-hidden rounded-xl glass-panel shadow-2xl border border-slate-200/80 dark:border-slate-700/70 text-slate-900 dark:text-slate-100">
      {/* Frameless Unified Header */}
      <div
        data-tauri-drag-region
        className="relative h-11 px-3.5 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white/85 dark:bg-slate-950/75 shrink-0 cursor-grab active:cursor-grabbing"
      >
        {/* Left: OS Controls (macOS) + Brand & Size */}
        <div data-tauri-drag-region className="flex items-center gap-2 text-xs z-10">
          {isMac ? (
            <div className="flex items-center gap-1.5 mr-1.5">
              <button
                title="关闭窗口"
                onClick={handleClose}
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
          ) : (
            <span className="h-2.5 w-2.5 rounded-full bg-gradient-to-tr from-blue-600 to-cyan-400 shadow-sm" />
          )}
          <span className="font-semibold tracking-tight text-slate-900 dark:text-white leading-none">
            TransShotX
          </span>
          {image && (
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-500 dark:text-slate-400 font-mono leading-none">
              {image.width}×{image.height}
            </span>
          )}
        </div>

        {/* Center: Clean 2-Mode Switcher (Unified Translate vs Advanced Pixel Edit) */}
        {aiEnabled && (
          <div className="absolute left-1/2 -translate-x-1/2 flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
            <button
              onClick={() => setActiveTab("translate")}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-medium leading-none transition cursor-pointer ${
                activeTab === "translate"
                  ? "bg-white dark:bg-slate-800 text-blue-600 dark:text-cyan-300 shadow-xs"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              <Languages className="w-3 h-3" />
              识图翻译
            </button>
            <button
              onClick={() => setActiveTab("pixel_edit")}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-medium leading-none transition cursor-pointer ${
                activeTab === "pixel_edit"
                  ? "bg-white dark:bg-slate-800 text-violet-600 dark:text-violet-300 shadow-xs"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              <Wand2 className="w-3 h-3" />
              AI 修图
            </button>
          </div>
        )}

        {/* Right: Pin + Settings + Windows Controls */}
        <div className="flex items-center gap-1 z-10">
          <button
            title={alwaysOnTop ? "取消固定在最上层" : "固定在最上层"}
            onClick={async () => {
              const next = !alwaysOnTop;
              await getCurrentWindow().setAlwaysOnTop(next);
              setAlwaysOnTop(next);
            }}
            className={`p-1.5 rounded-lg transition cursor-pointer ${
              alwaysOnTop
                ? "bg-amber-500/20 text-amber-600 dark:text-amber-400"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
          <button
            title="打开设置"
            onClick={() => invoke("open_settings")}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
          {!isMac && (
            <>
              <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-1" />
              <button
                title="最小化"
                onClick={() => getCurrentWindow().minimize()}
                className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                title="最大化 / 还原"
                onClick={() => getCurrentWindow().toggleMaximize()}
                className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition cursor-pointer"
              >
                <Square className="w-3 h-3" />
              </button>
              <button
                title="关闭窗口"
                onClick={handleClose}
                className="p-1.5 rounded-lg hover:bg-red-500 text-slate-500 dark:text-slate-400 hover:text-white transition cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left: Auto-Fit Responsive Image Stage with Smooth Wheel Zoom & Drag Pan */}
        <div className="relative flex-1 min-w-0 flex flex-col bg-slate-100/80 dark:bg-slate-950/70 border-r border-slate-200/80 dark:border-slate-800/80">
          <div
            onWheel={handleStageWheel}
            onMouseDown={handleStageMouseDown}
            onDoubleClick={resetZoom}
            className={`flex-1 flex items-center justify-center p-5 min-h-0 overflow-hidden select-none ${
              zoom > 1 ? (isPanning ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
            }`}
          >
            {displayedImageUrl ? (
              <div
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transition: isPanning ? "none" : "transform 100ms ease-out",
                }}
                className="w-full h-full flex items-center justify-center will-change-transform"
              >
                <img
                  src={displayedImageUrl}
                  alt="Screenshot preview"
                  draggable={false}
                  className="w-full h-full object-contain rounded-xl drop-shadow-md"
                />
              </div>
            ) : (
              <div className="text-xs text-slate-500">正在加载截图...</div>
            )}

            {isEditingImage && (
              <div className="absolute inset-0 bg-slate-950/45 backdrop-blur-xs flex flex-col items-center justify-center gap-2.5 text-white">
                <Loader2 className="w-7 h-7 animate-spin text-cyan-400" />
                <div className="text-xs font-medium">
                  {editingStatusText || "正在处理..."}
                </div>
              </div>
            )}
          </div>

          {/* Floating Bottom Image Bar */}
          <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-slate-800/70 bg-white/75 dark:bg-slate-900/60 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              {editHistory.length > 0 && (
                <div className="flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80 text-[11px]">
                  <button
                    onClick={() => setSelectedEditId(editHistory[0].id)}
                    className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                      selectedEdit
                        ? "bg-white dark:bg-slate-700 text-blue-600 dark:text-cyan-300 shadow-xs"
                        : "text-slate-500 dark:text-slate-400"
                    }`}
                  >
                    {editHistory[0].kind === "ocr_inplace" ? "译图" : "AI 修图"}
                  </button>
                  <button
                    onClick={() => setSelectedEditId(null)}
                    className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                      !selectedEdit
                        ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs"
                        : "text-slate-500 dark:text-slate-400"
                    }`}
                  >
                    原图
                  </button>
                </div>
              )}

              {/* Compact Zoom Controls */}
              <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80 text-[11px]">
                <button
                  title="缩小"
                  onClick={() => adjustZoom(-0.25)}
                  className="p-1 rounded-md hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  title="重置适配窗口 (双击图片)"
                  onClick={resetZoom}
                  className="px-1.5 py-0.5 rounded-md hover:bg-white dark:hover:bg-slate-700 font-mono text-slate-700 dark:text-slate-200 min-w-[44px] text-center transition cursor-pointer"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  title="放大"
                  onClick={() => adjustZoom(0.25)}
                  className="p-1 rounded-md hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                {zoom !== 1 && (
                  <button
                    title="还原 100%"
                    onClick={resetZoom}
                    className="p-1 rounded-md hover:bg-white dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 transition cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                title="离线本地 OCR 提取文字（不消耗 AI Token）"
                onClick={handleLocalOcrCopy}
                disabled={extractingLocalOcr}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 disabled:opacity-50 transition cursor-pointer"
              >
                {extractingLocalOcr ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-500" />
                ) : extractedLocalOcr ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <ScanText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                )}
                {extractedLocalOcr ? "已提取" : "提取文字"}
              </button>
              <button
                onClick={handleCopyCurrentImage}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                {copiedImg ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedImg ? "已复制" : "复制图片"}
              </button>
              <button
                onClick={handleSaveCurrentImage}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                保存
              </button>
            </div>
          </div>
        </div>

        {/* Right: Structured AI Control & Output Panel */}
        {aiEnabled && (
          <div className="w-[420px] shrink-0 flex flex-col bg-slate-50/80 dark:bg-slate-900/50">
            {/* Compact Model (strictly filtered by mode capability) + Language Bar */}
            <div className="px-3.5 py-2.5 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center gap-2 shrink-0 bg-white/60 dark:bg-slate-950/40">
              {currentTabProfiles.length > 0 ? (
                <select
                  value={isPixelTab ? imageProfileId : textProfileId}
                  onChange={(e) => {
                    if (isPixelTab) setImageProfileId(e.target.value);
                    else setTextProfileId(e.target.value);
                  }}
                  className="flex-1 min-w-0 bg-white dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-800 dark:text-slate-200 truncate outline-none focus:border-blue-500 dark:focus:border-cyan-500"
                >
                  {currentTabProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || p.model || "未命名模型"}
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  onClick={() => invoke("open_settings", { tab: "models" })}
                  className="flex-1 text-left px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 truncate cursor-pointer"
                >
                  {isPixelTab ? "未配置生图模型 → 去添加" : "未配置对话模型 → 去添加"}
                </button>
              )}

              <select
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value)}
                className="bg-white dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-800 dark:text-slate-200 outline-none focus:border-blue-500 dark:focus:border-cyan-500 shrink-0"
              >
                {TARGET_LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>

            {/* TAB 1 (UNIFIED PRIMARY): LOCAL OCR + PURE-TEXT AI IN-PLACE TRANSLATE + TEXT + Q&A */}
            {activeTab === "translate" && (
              <>
                {((config && config.presets.length > 0) || hasAnyTranslation) && (
                  <div className="px-3.5 py-2 border-b border-slate-200/70 dark:border-slate-800/70 flex items-center justify-between gap-2 shrink-0">
                    {config && config.presets.length > 0 ? (
                      <select
                        value={presetId}
                        onChange={(e) => setPresetId(e.target.value)}
                        className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-700 dark:text-slate-200 max-w-[160px] truncate outline-none"
                      >
                        <option value="">默认通用</option>
                        {config.presets.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name || "未命名场景"}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {latestInplaceItem?.blocks
                          ? `译文对照 (${latestInplaceItem.blocks.length} 块)`
                          : "翻译结果"}
                      </span>
                    )}

                    {hasAnyTranslation && (
                      <div className="flex items-center gap-1">
                        {ocrInfo && (
                          <button
                            title={`复制 ${ocrInfo.engine} 原文`}
                            onClick={async () => {
                              await invoke("copy_text_to_clipboard", { text: ocrInfo.text });
                              setCopiedOcr(true);
                              setTimeout(() => setCopiedOcr(false), 1500);
                            }}
                            className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium transition cursor-pointer"
                          >
                            {copiedOcr ? "已复制原文" : "复制原文"}
                          </button>
                        )}
                        <button
                          onClick={triggerUnifiedTranslate}
                          disabled={isEditingImage || isStreamingFallback}
                          className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-medium disabled:opacity-40 transition cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${isEditingImage || isStreamingFallback ? "animate-spin" : ""}`}
                          />
                          重译
                        </button>
                        <button
                          title="复制全部译文"
                          onClick={() =>
                            handleCopyText(latestInplaceItem?.note || fallbackTranslation)
                          }
                          className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                        >
                          {copiedText ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
                  {!hasValidChatModel ? (
                    <div className="rounded-2xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 p-5 text-center space-y-3 shadow-xs">
                      <div className="w-10 h-10 mx-auto rounded-xl bg-blue-50 dark:bg-cyan-500/15 text-blue-600 dark:text-cyan-400 flex items-center justify-center">
                        <Languages className="w-5 h-5" />
                      </div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        尚未配置对话 / 翻译模型
                      </div>
                      <button
                        onClick={() => invoke("open_settings", { tab: "models" })}
                        className="w-full py-2 px-3 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        前往配置对话模型
                      </button>
                    </div>
                  ) : (
                    !hasAnyTranslation &&
                    !isStreamingFallback && (
                      <button
                        onClick={triggerUnifiedTranslate}
                        disabled={isEditingImage}
                        className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 hover:brightness-110 disabled:opacity-50 text-white text-xs font-semibold shadow-md shadow-cyan-500/20 flex items-center justify-center gap-2 transition cursor-pointer"
                      >
                        {isEditingImage ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Sparkles className="w-4 h-4" />
                        )}
                        {isEditingImage
                          ? editingStatusText || "正在识图翻译..."
                          : `一键识图原位翻译（${targetLang}）`}
                      </button>
                    )
                  )}

                  {editError && (
                    <div className="rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 p-3 text-xs text-red-700 dark:text-red-200 space-y-2 leading-relaxed">
                      <div className="whitespace-pre-wrap break-words">{editError}</div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => invoke("open_settings", { tab: "models" })}
                          className="px-2.5 py-1 rounded-lg bg-red-600/90 text-white text-[11px] cursor-pointer"
                        >
                          检查模型配置
                        </button>
                        <button
                          onClick={() => setActiveTab("pixel_edit")}
                          className="px-2.5 py-1 rounded-lg bg-violet-600/90 text-white text-[11px] cursor-pointer"
                        >
                          尝试 AI 修图
                        </button>
                      </div>
                    </div>
                  )}

                  {/* OCR In-Place Translated Blocks (Copyable bilingual reference) */}
                  {latestInplaceItem?.blocks && latestInplaceItem.blocks.length > 0 && (
                    <div className="rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200/90 dark:border-slate-800/90 divide-y divide-slate-100 dark:divide-slate-800/70 shadow-xs">
                      {latestInplaceItem.blocks.map((blk) => (
                        <div key={blk.id} className="p-3 space-y-1 text-xs">
                          <div className="text-slate-900 dark:text-slate-100 select-text leading-relaxed">
                            {blk.translated}
                          </div>
                          <div className="text-[11px] text-slate-400 dark:text-slate-500 select-text leading-snug">
                            {blk.original}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Vision Fallback Streaming Output (when local OCR finds 0 blocks) */}
                  {!fallbackTranslation && isStreamingFallback && (
                    <div className="flex items-center gap-2 text-xs text-blue-600 dark:text-cyan-300 py-3">
                      <Sparkles className="w-4 h-4 animate-pulse" />
                      <span>本地未检测到规整文字，已自动切换视觉模型识别翻译...</span>
                    </div>
                  )}

                  {fallbackTranslation && (
                    <div className="rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200/90 dark:border-slate-800/90 p-3 shadow-xs">
                      <SimpleMarkdown content={fallbackTranslation} />
                      {isStreamingFallback && (
                        <span className="inline-block w-1.5 h-3.5 ml-1 bg-blue-500 dark:bg-cyan-400 animate-pulse align-middle" />
                      )}
                    </div>
                  )}

                  {/* Quick Follow-Up Q&A Prompts */}
                  {hasAnyTranslation && !isStreamingFallback && !isEditingImage && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <MessageSquarePlus className="w-3 h-3 text-blue-500 dark:text-cyan-400" />
                        <span>基于当前结果临时追问：</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_QA_PROMPTS.map((q) => (
                          <button
                            key={q}
                            onClick={() => handleAsk(q)}
                            disabled={isAsking}
                            className="px-2.5 py-1 rounded-full bg-white dark:bg-slate-800/90 hover:bg-blue-50 dark:hover:bg-cyan-500/20 hover:text-blue-600 dark:hover:text-cyan-300 border border-slate-200 dark:border-slate-700/70 text-[11px] text-slate-600 dark:text-slate-300 transition cursor-pointer"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Contextual Multi-Turn Q&A Messages */}
                  {qaMessages.length > 0 && (
                    <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800/70">
                      {qaMessages.map((msg, idx) => (
                        <div
                          key={idx}
                          className={`rounded-xl px-3 py-2 text-xs ${
                            msg.role === "user"
                              ? "bg-blue-50 dark:bg-blue-600/25 border border-blue-200 dark:border-blue-500/30 text-blue-900 dark:text-blue-100 ml-6"
                              : "bg-white dark:bg-slate-950/65 border border-slate-200 dark:border-slate-800/80 text-slate-800 dark:text-slate-100 mr-2"
                          }`}
                        >
                          {msg.role === "user" ? (
                            <div className="select-text whitespace-pre-wrap">{msg.content}</div>
                          ) : (
                            <SimpleMarkdown content={msg.content || "..."} />
                          )}
                        </div>
                      ))}
                      <div ref={scrollEndRef} />
                    </div>
                  )}
                </div>

                {/* Bottom Contextual Q&A Input */}
                <div className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/60 shrink-0">
                  <div className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700/80 focus-within:border-blue-500 dark:focus-within:border-cyan-500/70 px-3 py-2">
                    <input
                      type="text"
                      value={qaInput}
                      disabled={!hasValidChatModel}
                      onChange={(e) => setQaInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleAsk();
                        }
                      }}
                      placeholder={
                        hasValidChatModel
                          ? "继续向 AI 提问（携带截图与译文上下文）..."
                          : "请先配置对话模型..."
                      }
                      className="flex-1 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 outline-none disabled:opacity-50"
                    />
                    <button
                      onClick={() => handleAsk()}
                      disabled={!hasValidChatModel || isAsking || !qaInput.trim()}
                      className="p-1.5 rounded-lg bg-blue-600 dark:bg-cyan-500 hover:brightness-110 disabled:opacity-35 text-white dark:text-slate-950 transition cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* TAB 2 (ADVANCED): PIXEL-LEVEL AI IMAGE EDITING / REDRAW */}
            {activeTab === "pixel_edit" && (
              <>
                <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
                  {!hasValidImageModel ? (
                    <div className="rounded-2xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 p-5 text-center space-y-3.5 shadow-xs">
                      <div className="w-10 h-10 mx-auto rounded-xl bg-violet-50 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                        <Wand2 className="w-5 h-5" />
                      </div>
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          AI 像素修图（高级功能）
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                          需单独配置生图模型，适合去水印、艺术字/海报像素重绘等场景
                        </div>
                      </div>
                      <div className="flex flex-col gap-2 pt-1">
                        <button
                          onClick={() => invoke("open_settings", { tab: "models" })}
                          className="w-full py-2 px-3 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-500 hover:brightness-110 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                        >
                          <Settings className="w-3.5 h-3.5" />
                          前往配置生图模型
                        </button>
                        <button
                          onClick={() => setActiveTab("translate")}
                          className="w-full py-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
                        >
                          <Languages className="w-3.5 h-3.5" />
                          返回识图翻译
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={() => triggerPixelRedrawTranslate()}
                        disabled={isEditingImage}
                        className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-500 hover:brightness-110 disabled:opacity-50 text-white text-xs font-semibold shadow-md shadow-violet-500/20 flex items-center justify-center gap-2 transition cursor-pointer"
                      >
                        {isEditingImage ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Wand2 className="w-4 h-4" />
                        )}
                        {isEditingImage ? "AI 像素重绘中..." : `AI 像素重绘译图（${targetLang}）`}
                      </button>

                      {editError && (
                        <div className="rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 p-3 text-xs text-red-700 dark:text-red-200 space-y-2 leading-relaxed">
                          <div className="whitespace-pre-wrap break-words">{editError}</div>
                          <button
                            onClick={() => invoke("open_settings", { tab: "models" })}
                            className="px-2.5 py-1 rounded-lg bg-red-600/90 text-white text-[11px] cursor-pointer"
                          >
                            检查生图模型配置
                          </button>
                        </div>
                      )}

                      <div className="space-y-2">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          快捷修图指令
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {QUICK_EDIT_PROMPTS.map((item) => (
                            <button
                              key={item.label}
                              disabled={isEditingImage}
                              onClick={() => runImageEdit(item.prompt)}
                              className="text-left px-3 py-2 rounded-xl bg-white dark:bg-slate-800/80 hover:bg-violet-50 dark:hover:bg-violet-500/15 border border-slate-200 dark:border-slate-700/80 hover:border-violet-300 dark:hover:border-violet-500/40 text-xs text-slate-700 dark:text-slate-200 transition cursor-pointer disabled:opacity-40"
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {selectedEdit?.kind === "pixel_edit" && selectedEdit.note && (
                        <div className="rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3 text-xs">
                          <div className="text-[11px] font-medium text-violet-600 dark:text-violet-400 mb-1">
                            AI 说明
                          </div>
                          <SimpleMarkdown content={selectedEdit.note} />
                        </div>
                      )}

                      {editHistory.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="flex items-center gap-1">
                              <Layers className="w-3.5 h-3.5" />
                              历史版本 ({editHistory.length})
                            </span>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={chainFromCurrent}
                                onChange={(e) => setChainFromCurrent(e.target.checked)}
                                className="accent-violet-600 dark:accent-violet-500"
                              />
                              <span>基于当前结果继续修图</span>
                            </label>
                          </div>
                          <div className="space-y-1.5">
                            {editHistory.map((item, idx) => {
                              const isSel = selectedEditId === item.id;
                              return (
                                <button
                                  key={item.id}
                                  onClick={() => setSelectedEditId(item.id)}
                                  className={`w-full flex items-center gap-2.5 p-2 rounded-xl border text-left transition cursor-pointer ${
                                    isSel
                                      ? "bg-violet-50 dark:bg-violet-500/15 border-violet-400 dark:border-violet-500/50"
                                      : "bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 hover:border-slate-300"
                                  }`}
                                >
                                  <img
                                    src={item.image_data_url}
                                    alt=""
                                    className="w-11 h-8 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-[11px] font-medium text-slate-800 dark:text-slate-200 truncate">
                                      版本 #{editHistory.length - idx}
                                    </div>
                                    <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                      {item.prompt}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/60 shrink-0">
                  <div className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700/80 focus-within:border-violet-500 dark:focus-within:border-violet-400 px-3 py-2">
                    <input
                      type="text"
                      value={editPrompt}
                      disabled={!hasValidImageModel}
                      onChange={(e) => setEditPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          runImageEdit(editPrompt);
                        }
                      }}
                      placeholder={
                        hasValidImageModel
                          ? "输入像素修图指令（如：去水印、替换艺术字...）"
                          : "请先配置生图模型..."
                      }
                      className="flex-1 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 outline-none disabled:opacity-50"
                    />
                    <button
                      onClick={() => runImageEdit(editPrompt)}
                      disabled={!hasValidImageModel || isEditingImage || !editPrompt.trim()}
                      className="p-1.5 rounded-lg bg-violet-600 hover:brightness-110 disabled:opacity-35 text-white transition cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
