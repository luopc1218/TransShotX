import React, { useEffect, useRef, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Sparkles,
  Pin,
  Copy,
  Download,
  X,
  Square,
  ArrowUpRight,
  Pencil,
  Undo2,
  MousePointer2,
  ScanText,
  ScrollText,
  Type,
} from "lucide-react";
import type { AppConfig, GlobalRect, OverlayMonitorInfo, WindowRectInfo } from "../types";
import { useI18n } from "../i18n";

type ToolType = "select" | "rect" | "arrow" | "brush" | "text" | "mosaic";
type ResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e";
type BlurStyle = "gaussian" | "pixelate";

interface Annotation {
  tool: Exclude<ToolType, "select">;
  color: string;
  size: number;
  text?: string;
  fontSize?: number;
  blurStyle?: BlurStyle;
  blurPad?: number;
  blurDataUrl?: string;
  /** Stored in global logical desktop coordinates */
  points: { x: number; y: number }[];
}

const strokeSizeToFontSize = (size: number) => (size <= 2 ? 16 : size <= 4 ? 22 : 30);

const BLUR_OUTWARD_PAD = 0;

const BLUR_STYLES: { value: BlurStyle; label: string }[] = [
  { value: "gaussian", label: "高斯模糊" },
  { value: "pixelate", label: "像素马赛克" },
];

const STROKE_SIZES = [
  { label: "细", value: 2, dot: "w-1.5 h-1.5" },
  { label: "中", value: 4, dot: "w-2.5 h-2.5" },
  { label: "粗", value: 7, dot: "w-3.5 h-3.5" },
];

const STROKE_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#3b82f6",
  "#ffffff",
  "#0f172a",
];

interface OverlayCursorEvent {
  session_id: number;
  lx: number;
  ly: number;
  left_down?: boolean | null;
}

interface OverlaySyncPayload {
  sessionId: number;
  sourceIdx: number;
  selection: GlobalRect | null;
  dragging: boolean;
  windowMode?: boolean;
  badgeLabel?: string;
  annotations?: Annotation[];
  activeTool?: ToolType;
}

/**
 * Industry-standard GPU-composited screenshot selection overlay:
 * - Zero React re-renders during mouse drag / crosshair movement
 * - 4 GPU-accelerated CSS mask layers updated directly via DOM refs in a single rAF loop
 * - Canvas 2D is ONLY used when drawing annotations
 * - Cross-monitor sync is coalesced to 1 IPC emit per animation frame
 */
export const OverlayWindow: React.FC = () => {
  const { t } = useI18n();
  const params = new URLSearchParams(window.location.search);
  const myIdx = Number(params.get("idx") || "0");

  // Direct DOM refs for 120fps GPU-composited mask & crosshair (zero React setState on mousemove!)
  const rootRef = useRef<HTMLDivElement | null>(null);
  const frozenImgRef = useRef<HTMLImageElement | null>(null);
  const frozenBlobUrlRef = useRef<string | null>(null);
  const maskGroupRef = useRef<HTMLDivElement | null>(null);
  const maskFullRef = useRef<HTMLDivElement | null>(null);
  const maskTopRef = useRef<HTMLDivElement | null>(null);
  const maskBottomRef = useRef<HTMLDivElement | null>(null);
  const maskLeftRef = useRef<HTMLDivElement | null>(null);
  const maskRightRef = useRef<HTMLDivElement | null>(null);
  const selBoxRef = useRef<HTMLDivElement | null>(null);
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const crossHRef = useRef<HTMLDivElement | null>(null);
  const crossVRef = useRef<HTMLDivElement | null>(null);
  const magBoxRef = useRef<HTMLDivElement | null>(null);
  const magCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const magSwatchRef = useRef<HTMLSpanElement | null>(null);
  const magHexRef = useRef<HTMLSpanElement | null>(null);
  const magCoordRef = useRef<HTMLDivElement | null>(null);
  const currentHexRef = useRef<string>("#000000");
  const magInFlightRef = useRef<boolean>(false);
  const magPendingRef = useRef<{ lx: number; ly: number } | null>(null);
  const annoCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const monitorRef = useRef<OverlayMonitorInfo>({
    session_id: 0,
    index: myIdx,
    log_x: 0,
    log_y: 0,
    log_w: window.innerWidth,
    log_h: window.innerHeight,
    scale_factor: window.devicePixelRatio || 1,
    coord_scale: 1,
    freeze_screen: false,
    initial_cursor: null,
    initial_selection: null,
    windows: [],
    all_monitors: [],
  });

  // Mutable high-frequency drag state (never triggers React render while dragging!)
  const sessionIdRef = useRef<number>(0);
  const prevHwLeftDownRef = useRef<boolean>(false);
  const hwDownOriginRef = useRef<{ x: number; y: number } | null>(null);
  const selRef = useRef<GlobalRect | null>(null);
  const windowModeRef = useRef<boolean>(false);
  const hoveredWinLabelRef = useRef<string>("");
  const lastMouseGlobalRef = useRef<{ x: number; y: number } | null>(null);
  const dragModeRef = useRef<"none" | "create" | "move" | "resize" | "annotate">("none");
  const resizeHandleRef = useRef<ResizeHandle | null>(null);
  const resizeOriginRectRef = useRef<GlobalRect | null>(null);
  const remoteDraggingRef = useRef<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const moveOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const currentAnnoRef = useRef<Annotation | null>(null);
  const annotationsRef = useRef<Annotation[]>([]);
  const redoStackRef = useRef<Annotation[]>([]);
  const activeToolRef = useRef<ToolType>("select");
  const strokeSizeRef = useRef<number>(4);
  const strokeColorRef = useRef<string>("#ef4444");
  const blurStyleRef = useRef<BlurStyle>("gaussian");
  const blurImgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const syncRafRef = useRef<number | null>(null);

  // Low-frequency React state ONLY for toolbar visibility and tool buttons
  const [toolbarSelection, setToolbarSelection] = useState<GlobalRect | null>(null);
  const [textDraft, setTextDraft] = useState<{ gx: number; gy: number; lx: number; ly: number; value: string } | null>(null);
  const textDraftRef = useRef<{ gx: number; gy: number; lx: number; ly: number; value: string } | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [scrollMaskMode, setScrollMaskMode] = useState(false);
  const scrollMaskModeRef = useRef(false);
  const lastWheelPulseRef = useRef(0);
  const [activeTool, setActiveTool] = useState<ToolType>("select");
  const [strokeSize, setStrokeSize] = useState<number>(4);
  const [strokeColor, setStrokeColor] = useState<string>("#ef4444");
  const [blurStyle, setBlurStyle] = useState<BlurStyle>("gaussian");
  const [annoCount, setAnnoCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(true);

  const pickOwnerMonitorIdx = (
    sel: GlobalRect,
    anchorX: number,
    anchorY: number,
    mon: OverlayMonitorInfo
  ): number => {
    const list = mon.all_monitors && mon.all_monitors.length > 0 ? mon.all_monitors : [mon];
    const direct = list.find(
      (m) =>
        anchorX >= m.log_x &&
        anchorX < m.log_x + m.log_w &&
        anchorY >= m.log_y &&
        anchorY < m.log_y + m.log_h
    );
    if (direct) return direct.index;

    // Fallback for L-shaped / mismatched-height multi-monitor dead zones:
    // pick the monitor with the largest intersection area with the selection.
    let bestIdx = mon.index;
    let bestArea = -1;
    for (const m of list) {
      const ix1 = Math.max(sel.x, m.log_x);
      const iy1 = Math.max(sel.y, m.log_y);
      const ix2 = Math.min(sel.x + sel.w, m.log_x + m.log_w);
      const iy2 = Math.min(sel.y + sel.h, m.log_y + m.log_h);
      const area = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
      if (area > bestArea) {
        bestArea = area;
        bestIdx = m.index;
      }
    }
    return bestIdx;
  };

  const drawAnnotation = (
    ctx: CanvasRenderingContext2D,
    anno: Annotation,
    offsetX: number,
    offsetY: number,
    coordScale = 1
  ) => {
    const cs = Math.max(1, coordScale);
    if (anno.tool === "text") {
      if (!anno.text?.trim() || anno.points.length === 0) return;
      const p0 = { x: (anno.points[0].x - offsetX) / cs, y: (anno.points[0].y - offsetY) / cs };
      const fs = anno.fontSize || strokeSizeToFontSize(anno.size);
      ctx.save();
      ctx.font = `600 ${fs}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillStyle = anno.color;
      ctx.shadowColor = anno.color === "#0f172a" ? "rgba(255,255,255,0.65)" : "rgba(0,0,0,0.45)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 1;
      const lines = anno.text.split("\n");
      const lineH = fs * 1.32;
      lines.forEach((line, i) => {
        ctx.fillText(line, p0.x, p0.y + i * lineH);
      });
      ctx.restore();
      return;
    }
    if (anno.points.length < 2) return;
    ctx.save();
    ctx.strokeStyle = anno.color;
    ctx.fillStyle = anno.color;
    ctx.lineWidth = anno.size || 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const p0 = { x: (anno.points[0].x - offsetX) / cs, y: (anno.points[0].y - offsetY) / cs };
    const pLast = {
      x: (anno.points[anno.points.length - 1].x - offsetX) / cs,
      y: (anno.points[anno.points.length - 1].y - offsetY) / cs,
    };

    if (anno.tool === "rect") {
      ctx.strokeRect(p0.x, p0.y, pLast.x - p0.x, pLast.y - p0.y);
    } else if (anno.tool === "arrow") {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(pLast.x, pLast.y);
      ctx.stroke();

      const angle = Math.atan2(pLast.y - p0.y, pLast.x - p0.x);
      const headLen = Math.max(10, (anno.size || 4) * 3.5);
      ctx.beginPath();
      ctx.moveTo(pLast.x, pLast.y);
      ctx.lineTo(
        pLast.x - headLen * Math.cos(angle - Math.PI / 6),
        pLast.y - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.lineTo(
        pLast.x - headLen * Math.cos(angle + Math.PI / 6),
        pLast.y - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.closePath();
      ctx.fill();
    } else if (anno.tool === "brush") {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < anno.points.length; i++) {
        ctx.lineTo((anno.points[i].x - offsetX) / cs, (anno.points[i].y - offsetY) / cs);
      }
      ctx.stroke();
    } else if (anno.tool === "mosaic") {
      const rx = Math.min(p0.x, pLast.x);
      const ry = Math.min(p0.y, pLast.y);
      const rw = Math.max(4, Math.abs(pLast.x - p0.x));
      const rh = Math.max(4, Math.abs(pLast.y - p0.y));
      if (anno.blurDataUrl) {
        const cached = blurImgCacheRef.current.get(anno.blurDataUrl);
        if (cached && cached.complete) {
          const pad = (anno.blurPad ?? 0) / cs;
          ctx.drawImage(cached, rx - pad, ry - pad, rw + pad * 2, rh + pad * 2);
        }
      } else {
        // Lightweight live preview while dragging blur region
        ctx.fillStyle = "rgba(148, 163, 184, 0.28)";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  };

  /** Redraw annotation canvas ONLY when annotations exist or change */
  const renderAnnotationsCanvas = useCallback(() => {
    const canvas = annoCanvasRef.current;
    if (!canvas) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const sel = selRef.current;
    const mon = monitorRef.current;
    const cs = mon.coord_scale || 1;
    const list = annotationsRef.current;
    const cur = currentAnnoRef.current;

    if (sel && (list.length > 0 || cur)) {
      const lx = (sel.x - mon.log_x) / cs;
      const ly = (sel.y - mon.log_y) / cs;
      ctx.beginPath();
      ctx.rect(lx, ly, sel.w / cs, sel.h / cs);
      ctx.clip();
      list.forEach((a) => drawAnnotation(ctx, a, mon.log_x, mon.log_y, cs));
      if (cur) drawAnnotation(ctx, cur, mon.log_x, mon.log_y, cs);
    }
    ctx.restore();
  }, []);

  /** Directly update the 4 GPU-composited mask divs & selection border — <0.1ms per frame! */
  const applySelectionToDom = useCallback((sel: GlobalRect | null) => {
    const mon = monitorRef.current;
    const cs = mon.coord_scale || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;

    const full = maskFullRef.current;
    const top = maskTopRef.current;
    const bottom = maskBottomRef.current;
    const left = maskLeftRef.current;
    const right = maskRightRef.current;
    const box = selBoxRef.current;
    const badge = badgeRef.current;

    if (!full || !top || !bottom || !left || !right || !box || !badge) return;

    if (!sel || sel.w <= 2 || sel.h <= 2) {
      full.style.display = "block";
      top.style.display = "none";
      bottom.style.display = "none";
      left.style.display = "none";
      right.style.display = "none";
      box.style.display = "none";
      badge.style.display = "none";
      return;
    }

    const lx = (sel.x - mon.log_x) / cs;
    const ly = (sel.y - mon.log_y) / cs;
    const lw = sel.w / cs;
    const lh = sel.h / cs;
    const lx2 = lx + lw;
    const ly2 = ly + lh;

    // If selection doesn't intersect this monitor, just dim the whole screen
    if (lx2 <= 0 || ly2 <= 0 || lx >= w || ly >= h) {
      full.style.display = "block";
      top.style.display = "none";
      bottom.style.display = "none";
      left.style.display = "none";
      right.style.display = "none";
      box.style.display = "none";
      badge.style.display = "none";
      return;
    }

    const cx1 = Math.max(0, lx);
    const cy1 = Math.max(0, ly);
    const cx2 = Math.min(w, lx2);
    const cy2 = Math.min(h, ly2);
    const ch = Math.max(0, cy2 - cy1);

    full.style.display = "none";

    // Top strip
    top.style.display = cy1 > 0 ? "block" : "none";
    top.style.height = `${cy1}px`;

    // Bottom strip
    bottom.style.display = cy2 < h ? "block" : "none";
    bottom.style.top = `${cy2}px`;
    bottom.style.height = `${Math.max(0, h - cy2)}px`;

    // Left strip
    left.style.display = cx1 > 0 ? "block" : "none";
    left.style.top = `${cy1}px`;
    left.style.width = `${cx1}px`;
    left.style.height = `${ch}px`;

    // Right strip
    right.style.display = cx2 < w ? "block" : "none";
    right.style.top = `${cy1}px`;
    right.style.left = `${cx2}px`;
    right.style.width = `${Math.max(0, w - cx2)}px`;
    right.style.height = `${ch}px`;

    // Selection border box (GPU-transformed!)
    box.style.display = "block";
    box.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
    box.style.width = `${lw}px`;
    box.style.height = `${lh}px`;

    // Dimension badge (owner of top-left corner, with dead-zone fallback for heterogenous multi-monitor)
    const badgeOwner = pickOwnerMonitorIdx(sel, sel.x, sel.y, mon);
    if (badgeOwner === mon.index) {
      badge.style.display = "block";
      const bx = Math.min(Math.max(8, cx1), Math.max(8, w - 140));
      const by = Math.max(8, cy1 - 26);
      badge.style.transform = `translate3d(${bx}px, ${by}px, 0)`;
      const dimText = `${Math.round(sel.w)} × ${Math.round(sel.h)}`;
      badge.textContent =
        windowModeRef.current && hoveredWinLabelRef.current
          ? `${hoveredWinLabelRef.current} · ${dimText}`
          : dimText;
    } else {
      badge.style.display = "none";
    }
  }, []);

  const hideCrosshair = () => {
    if (crossHRef.current) crossHRef.current.style.display = "none";
    if (crossVRef.current) crossVRef.current.style.display = "none";
  };

  const hideMagnifier = () => {
    if (magBoxRef.current) magBoxRef.current.style.display = "none";
  };

  /** Zero-backlog 1-in-flight binary IPC micro-patch (21x21 RGBA = 1.7KB) for 120fps pixel magnifier */
  const requestMagnifierPatch = useCallback(
    (lx: number, ly: number) => {
      if (magInFlightRef.current) {
        magPendingRef.current = { lx, ly };
        return;
      }
      magInFlightRef.current = true;

      invoke<ArrayBuffer>("sample_magnifier", { idx: myIdx, lx, ly })
        .then((ab) => {
          const bytes = new Uint8ClampedArray(ab);
          if (bytes.length === 21 * 21 * 4) {
            const canvas = magCanvasRef.current;
            if (canvas) {
              const ctx = canvas.getContext("2d");
              if (ctx) {
                ctx.putImageData(new ImageData(bytes, 21, 21), 0, 0);
              }
            }
            // Center pixel (10, 10)
            const cIdx = (10 * 21 + 10) * 4;
            const r = bytes[cIdx];
            const g = bytes[cIdx + 1];
            const b = bytes[cIdx + 2];
            const hex =
              "#" +
              ((1 << 24) | (r << 16) | (g << 8) | b)
                .toString(16)
                .slice(1)
                .toUpperCase();
            currentHexRef.current = hex;
            if (magHexRef.current) magHexRef.current.textContent = hex;
            if (magSwatchRef.current) magSwatchRef.current.style.backgroundColor = hex;
          }
        })
        .catch(() => {})
        .finally(() => {
          magInFlightRef.current = false;
          const next = magPendingRef.current;
          if (next) {
            magInFlightRef.current = false;
    magPendingRef.current = null;
            requestMagnifierPatch(next.lx, next.ly);
          }
        });
    },
    [myIdx]
  );

  const updateMagnifierAt = useCallback(
    (clientX: number, clientY: number) => {
      const box = magBoxRef.current;
      if (!box) return;
      const boxW = 136;
      const boxH = 172;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const mx = clientX + 22 + boxW > w ? Math.max(8, clientX - boxW - 22) : clientX + 22;
      const my = clientY + 22 + boxH > h ? Math.max(8, clientY - boxH - 22) : clientY + 22;

      box.style.display = "block";
      box.style.transform = `translate3d(${mx}px, ${my}px, 0)`;

      const sf = monitorRef.current.scale_factor || 1;
      if (magCoordRef.current) {
        magCoordRef.current.textContent = `${Math.round(clientX * sf)}, ${Math.round(clientY * sf)}`;
      }
      requestMagnifierPatch(clientX, clientY);
    },
    [requestMagnifierPatch]
  );

  /** Coalesce cross-monitor IPC sync to at most once per animation frame */
  const scheduleSyncBroadcast = useCallback(
    (dragging: boolean, includeExtras = false) => {
      if (syncRafRef.current !== null && dragging) return;
      if (syncRafRef.current !== null) {
        cancelAnimationFrame(syncRafRef.current);
      }
      const sid = sessionIdRef.current;
      syncRafRef.current = requestAnimationFrame(() => {
        syncRafRef.current = null;
        if (sid !== sessionIdRef.current) return;
        const payload: OverlaySyncPayload = {
          sessionId: sid,
          sourceIdx: myIdx,
          selection: selRef.current,
          dragging,
          windowMode: windowModeRef.current,
          badgeLabel: hoveredWinLabelRef.current,
        };
        if (includeExtras) {
          payload.annotations = annotationsRef.current;
          payload.activeTool = activeToolRef.current;
        }
        emit("overlay-sync", payload);
      });
    },
    [myIdx]
  );

  const clearFrozenFrame = useCallback(() => {
    if (frozenImgRef.current) {
      frozenImgRef.current.style.display = "none";
      frozenImgRef.current.removeAttribute("src");
    }
    if (frozenBlobUrlRef.current) {
      URL.revokeObjectURL(frozenBlobUrlRef.current);
      frozenBlobUrlRef.current = null;
    }
  }, []);

  /** Synchronously tear down all transient DOM/rAF state before hiding so next open NEVER flashes old selection */
  const clearBeforeHide = useCallback(() => {
    if (syncRafRef.current !== null) {
      cancelAnimationFrame(syncRafRef.current);
      syncRafRef.current = null;
    }
    clearFrozenFrame();
    magInFlightRef.current = false;
    magPendingRef.current = null;
    selRef.current = null;
    windowModeRef.current = false;
    hoveredWinLabelRef.current = "";
    dragModeRef.current = "none";
    resizeHandleRef.current = null;
    resizeOriginRectRef.current = null;
    remoteDraggingRef.current = false;
    annotationsRef.current = [];
    redoStackRef.current = [];
    currentAnnoRef.current = null;
    activeToolRef.current = "select";
    blurImgCacheRef.current.clear();

    hideCrosshair();
    hideMagnifier();
    applySelectionToDom(null);
    renderAnnotationsCanvas();
    setActiveTool("select");
    setAnnoCount(0);
    setSubmitting(false);
    setToolbarSelection(null);
    textDraftRef.current = null;
    setTextDraft(null);
    scrollMaskModeRef.current = false;
    setScrollMaskMode(false);
  }, [applySelectionToDom, renderAnnotationsCanvas]);

  const resetOverlay = useCallback(
    (info: OverlayMonitorInfo) => {
      // Cancel any leftover rAF from previous session immediately
      if (syncRafRef.current !== null) {
        cancelAnimationFrame(syncRafRef.current);
        syncRafRef.current = null;
      }
      magInFlightRef.current = false;
    magPendingRef.current = null;

      prevHwLeftDownRef.current = false;
      hwDownOriginRef.current = null;
      sessionIdRef.current = info.session_id;
      monitorRef.current = info;
      selRef.current = info.initial_selection ?? null;
      windowModeRef.current = false;
      hoveredWinLabelRef.current = "";
      dragModeRef.current = "none";
      resizeHandleRef.current = null;
      resizeOriginRectRef.current = null;
      remoteDraggingRef.current = false;
      annotationsRef.current = [];
      redoStackRef.current = [];
      currentAnnoRef.current = null;
      activeToolRef.current = "select";
      blurImgCacheRef.current.clear();
      if (rootRef.current) rootRef.current.style.cursor = "crosshair";

      setActiveTool("select");
      setAnnoCount(0);
      setSubmitting(false);
      textDraftRef.current = null;
      setTextDraft(null);
      scrollMaskModeRef.current = false;
      setScrollMaskMode(false);
      setToolbarSelection(info.initial_selection ?? null);

      hideCrosshair();
      hideMagnifier();
      applySelectionToDom(selRef.current);
      renderAnnotationsCanvas();

      clearFrozenFrame();
      if (info.freeze_screen) {
        const sid = info.session_id;
        invoke<ArrayBuffer>("get_overlay_frame", { idx: myIdx })
          .then((ab) => {
            if (sid !== sessionIdRef.current || scrollMaskModeRef.current) return;
            const blob = new Blob([ab], { type: "image/jpeg" });
            const url = URL.createObjectURL(blob);
            if (frozenBlobUrlRef.current) {
              URL.revokeObjectURL(frozenBlobUrlRef.current);
            }
            frozenBlobUrlRef.current = url;
            if (frozenImgRef.current) {
              frozenImgRef.current.src = url;
              frozenImgRef.current.style.display = "block";
            }
          })
          .catch(() => {});
      }

      // Immediately render crosshair & magnifier on Frame 0 under the user's cursor (zero click needed!)
      if (!info.initial_selection && info.initial_cursor) {
        window.focus();
        const [cx, cy] = info.initial_cursor;
        const cs = info.coord_scale || 1;
        lastMouseGlobalRef.current = { x: info.log_x + cx * cs, y: info.log_y + cy * cs };
        if (crossHRef.current) {
          crossHRef.current.style.display = "block";
          crossHRef.current.style.transform = `translate3d(0, ${cy}px, 0)`;
        }
        if (crossVRef.current) {
          crossVRef.current.style.display = "block";
          crossVRef.current.style.transform = `translate3d(${cx}px, 0, 0)`;
        }
        updateMagnifierAt(cx, cy);
      }
    },
    [applySelectionToDom, renderAnnotationsCanvas, updateMagnifierAt, clearFrozenFrame, myIdx]
  );

  useEffect(() => {
    invoke<AppConfig>("get_config")
      .then((cfg) => setAiEnabled(cfg.ai_enabled ?? true))
      .catch(() => {});

    invoke<OverlayMonitorInfo>("get_overlay_screen", { idx: myIdx })
      .then(resetOverlay)
      .catch(() => {});

    const win = getCurrentWindow();
    const unsubs: (() => void)[] = [];

    let disposed = false;
    const register = (p: Promise<() => void>) => {
      p.then((fn) => {
        if (disposed) fn();
        else unsubs.push(fn);
      });
    };

    register(
      listen<AppConfig>("config-updated", (event) => {
        setAiEnabled(event.payload.ai_enabled ?? true);
      })
    );

    register(
      win.listen<OverlayMonitorInfo>("overlay-open", (event) => {
        resetOverlay(event.payload);
      })
    );

    register(
      win.listen<OverlayCursorEvent>("overlay-cursor", (event) => {
        if (event.payload.session_id !== sessionIdRef.current) return;
        if (remoteDraggingRef.current) return;
        const { lx, ly, left_down } = event.payload;
        const mon = monitorRef.current;
        const cs = mon.coord_scale || 1;
        const gx = mon.log_x + lx * cs;
        const gy = mon.log_y + ly * cs;
        lastMouseGlobalRef.current = { x: gx, y: gy };

        // Hardware rising-edge fallback: if macOS AppKit/game focus transition swallowed the
        // very first mousedown before any selection exists, start selection drag from OS hardware press!
        const prevDown = prevHwLeftDownRef.current;
        const isDown = Boolean(left_down);
        prevHwLeftDownRef.current = isDown;

        if (!prevDown && isDown && dragModeRef.current === "none" && !selRef.current) {
          hwDownOriginRef.current = { x: gx, y: gy };
        } else if (!isDown) {
          hwDownOriginRef.current = null;
        }

        if (
          isDown &&
          dragModeRef.current === "none" &&
          !selRef.current &&
          !windowModeRef.current &&
          hwDownOriginRef.current
        ) {
          const origin = hwDownOriginRef.current;
          if (Math.hypot(gx - origin.x, gy - origin.y) >= 3) {
            hideCrosshair();
            annotationsRef.current = [];
            redoStackRef.current = [];
            currentAnnoRef.current = null;
            activeToolRef.current = "select";
            setActiveTool("select");
            setAnnoCount(0);
            setToolbarSelection(null);
            renderAnnotationsCanvas();

            dragStartRef.current = origin;
            const next: GlobalRect = {
              x: Math.min(origin.x, gx),
              y: Math.min(origin.y, gy),
              w: Math.abs(gx - origin.x),
              h: Math.abs(gy - origin.y),
            };
            selRef.current = next;
            dragModeRef.current = "create";
            applySelectionToDom(next);
            updateMagnifierAt(lx, ly);
            scheduleSyncBroadcast(true, true);
            return;
          }
        }

        // If DOM missed mousemove/mouseup during first drag on macOS WKWebView,
        // drive drag updates & release directly from OS hardware cursor!
        const mode = dragModeRef.current;
        if (mode !== "none") {
          if (left_down === false) {
            // Hardware button released: immediately finalize stuck drag
            window.dispatchEvent(new MouseEvent("mouseup", { clientX: lx, clientY: ly }));
            return;
          }
          if (mode === "create") {
            const start = dragStartRef.current;
            const next: GlobalRect = {
              x: Math.min(start.x, gx),
              y: Math.min(start.y, gy),
              w: Math.abs(gx - start.x),
              h: Math.abs(gy - start.y),
            };
            selRef.current = next;
            applySelectionToDom(next);
            updateMagnifierAt(lx, ly);
            scheduleSyncBroadcast(true);
          } else if (mode === "resize" && resizeHandleRef.current && resizeOriginRectRef.current) {
            const orig = resizeOriginRectRef.current;
            const h = resizeHandleRef.current;
            let x1 = orig.x;
            let y1 = orig.y;
            let x2 = orig.x + orig.w;
            let y2 = orig.y + orig.h;
            if (h.includes("w")) x1 = gx;
            if (h.includes("e")) x2 = gx;
            if (h.includes("n")) y1 = gy;
            if (h.includes("s")) y2 = gy;
            const next: GlobalRect = {
              x: Math.min(x1, x2),
              y: Math.min(y1, y2),
              w: Math.max(4, Math.abs(x2 - x1)),
              h: Math.max(4, Math.abs(y2 - y1)),
            };
            selRef.current = next;
            applySelectionToDom(next);
            renderAnnotationsCanvas();
            scheduleSyncBroadcast(true);
          } else if (mode === "move" && selRef.current) {
            const next: GlobalRect = {
              ...selRef.current,
              x: gx - moveOffsetRef.current.x,
              y: gy - moveOffsetRef.current.y,
            };
            selRef.current = next;
            applySelectionToDom(next);
            renderAnnotationsCanvas();
            scheduleSyncBroadcast(true);
          }
          return;
        }

        if (windowModeRef.current) {
          hideCrosshair();
          hideMagnifier();
          const hit = hitTestWindow(gx, gy);
          if (hit) {
            hoveredWinLabelRef.current = hit.app_name || hit.title || "窗口";
            const next: GlobalRect = { x: hit.x, y: hit.y, w: hit.w, h: hit.h };
            selRef.current = next;
            applySelectionToDom(next);
            scheduleSyncBroadcast(true);
          }
          return;
        }

        if (!selRef.current) {
          if (crossHRef.current) {
            crossHRef.current.style.display = "block";
            crossHRef.current.style.transform = `translate3d(0, ${ly}px, 0)`;
          }
          if (crossVRef.current) {
            crossVRef.current.style.display = "block";
            crossVRef.current.style.transform = `translate3d(${lx}px, 0, 0)`;
          }
          updateMagnifierAt(lx, ly);
        }
      })
    );

    register(
      win.listen<number>("overlay-cursor-leave", (event) => {
        if (event.payload !== sessionIdRef.current) return;
        if (dragModeRef.current === "none") {
          hideCrosshair();
          hideMagnifier();
        }
      })
    );

    register(
      listen("overlay-close", () => {
        clearBeforeHide();
      })
    );

    register(
      listen<GlobalRect>("overlay-scroll-mode", (event) => {
        const rect = event.payload;
        clearFrozenFrame();
        dragModeRef.current = "none";
        remoteDraggingRef.current = false;
        annotationsRef.current = [];
        currentAnnoRef.current = null;
        selRef.current = rect;
        hideCrosshair();
        hideMagnifier();
        applySelectionToDom(rect);
        renderAnnotationsCanvas();
        if (badgeRef.current) {
          badgeRef.current.style.display = "none";
        }
        setToolbarSelection(null);
        scrollMaskModeRef.current = true;
        setScrollMaskMode(true);
      })
    );

    register(
      listen<WindowRectInfo[]>("overlay-windows", (event) => {
        monitorRef.current = {
          ...monitorRef.current,
          windows: event.payload,
        };
      })
    );

    register(
      listen<OverlaySyncPayload>("overlay-sync", (event) => {
        if (event.payload.sourceIdx === myIdx) return;
        // Drop any stale cross-session sync event so old selections can NEVER reappear or freeze!
        if (event.payload.sessionId !== sessionIdRef.current) return;
        remoteDraggingRef.current = event.payload.dragging;
        if (typeof event.payload.windowMode === "boolean") {
          windowModeRef.current = event.payload.windowMode;
        }
        if (typeof event.payload.badgeLabel === "string") {
          hoveredWinLabelRef.current = event.payload.badgeLabel;
        }
        selRef.current = event.payload.selection;
        if (event.payload.annotations) {
          annotationsRef.current = event.payload.annotations;
          event.payload.annotations.forEach((a) => {
            if (a.blurDataUrl && !blurImgCacheRef.current.has(a.blurDataUrl)) {
              const img = new Image();
              img.onload = () => renderAnnotationsCanvas();
              img.src = a.blurDataUrl;
              blurImgCacheRef.current.set(a.blurDataUrl, img);
            }
          });
          setAnnoCount(event.payload.annotations.length);
          renderAnnotationsCanvas();
        }
        if (event.payload.activeTool) {
          activeToolRef.current = event.payload.activeTool;
          setActiveTool(event.payload.activeTool);
        }
        applySelectionToDom(event.payload.selection);
        hideCrosshair();
        if (event.payload.dragging) {
          setToolbarSelection(null);
        } else {
          setToolbarSelection(event.payload.selection);
        }
      })
    );

    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
  }, [myIdx, resetOverlay, clearBeforeHide, applySelectionToDom, renderAnnotationsCanvas, updateMagnifierAt, scheduleSyncBroadcast]);

  const handleStartScrollCapture = useCallback(async () => {
    const sel = selRef.current;
    if (!sel || submitting) return;
    setSubmitting(true);
    try {
      clearBeforeHide();
      await invoke("start_scroll_capture", {
        gx: sel.x,
        gy: sel.y,
        gw: sel.w,
        gh: sel.h,
      });
    } catch (err) {
      console.error(err);
      setSubmitting(false);
    }
  }, [submitting, clearBeforeHide]);

  const commitTextDraft = useCallback(() => {
    const draft = textDraftRef.current;
    if (!draft) return;
    textDraftRef.current = null;
    setTextDraft(null);
    const trimmed = draft.value.replace(/\s+$/, "");
    if (!trimmed) return;
    const anno: Annotation = {
      tool: "text",
      color: strokeColorRef.current,
      size: strokeSizeRef.current,
      fontSize: strokeSizeToFontSize(strokeSizeRef.current),
      text: trimmed,
      points: [{ x: draft.gx, y: draft.gy }],
    };
    annotationsRef.current = [...annotationsRef.current, anno];
    redoStackRef.current = [];
    setAnnoCount(annotationsRef.current.length);
    renderAnnotationsCanvas();
    scheduleSyncBroadcast(false, true);
  }, [renderAnnotationsCanvas, scheduleSyncBroadcast]);

  const handleAction = useCallback(
    async (action: "pin_translate" | "pin_only" | "copy_only" | "save_only" | "ocr_copy") => {
      commitTextDraft();
      const sel = selRef.current;
      if (!sel || submitting) return;
      setSubmitting(true);

      let annotatedBase64: string | null = null;
      if (annotationsRef.current.length > 0) {
        const mon = monitorRef.current;
        const sf = Math.max(1, mon.scale_factor);
        const cs = Math.max(1, mon.coord_scale || 1);
        const pxScale = sf / cs;
        const exportCanvas = document.createElement("canvas");
        exportCanvas.width = Math.max(2, Math.round(sel.w * pxScale));
        exportCanvas.height = Math.max(2, Math.round(sel.h * pxScale));
        const ectx = exportCanvas.getContext("2d");
        if (ectx) {
          ectx.save();
          ectx.scale(sf, sf);
          annotationsRef.current.forEach((a) => drawAnnotation(ectx, a, sel.x, sel.y, cs));
          ectx.restore();
          annotatedBase64 = exportCanvas.toDataURL("image/png");
        }
      }

      try {
        clearBeforeHide();
        await invoke("complete_region_capture", {
          gx: sel.x,
          gy: sel.y,
          gw: sel.w,
          gh: sel.h,
          annotatedPngBase64: annotatedBase64,
          action,
        });
      } catch (err) {
        console.error(err);
        setSubmitting(false);
      }
    },
    [submitting, clearBeforeHide]
  );

  const undoAnnotation = useCallback(() => {
    if (annotationsRef.current.length === 0) return;
    const popped = annotationsRef.current[annotationsRef.current.length - 1];
    annotationsRef.current = annotationsRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current, popped];
    setAnnoCount(annotationsRef.current.length);
    renderAnnotationsCanvas();
    scheduleSyncBroadcast(false, true);
  }, [renderAnnotationsCanvas, scheduleSyncBroadcast]);

  const redoAnnotation = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    const restored = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    annotationsRef.current = [...annotationsRef.current, restored];
    setAnnoCount(annotationsRef.current.length);
    renderAnnotationsCanvas();
    scheduleSyncBroadcast(false, true);
  }, [renderAnnotationsCanvas, scheduleSyncBroadcast]);

  const hitTestWindow = (gx: number, gy: number): WindowRectInfo | null => {
    const wins = monitorRef.current.windows || [];
    for (const win of wins) {
      if (gx >= win.x && gx <= win.x + win.w && gy >= win.y && gy <= win.y + win.h) {
        return win;
      }
    }
    return null;
  };

  // Keyboard shortcuts (Esc, Space window-pick mode, Enter, Cmd/Ctrl+Z undo, Cmd/Ctrl+Shift+Z / Ctrl+Y redo, Arrow nudge)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // While typing inline text annotation, let the textarea handle normal keys
      if (textDraftRef.current) {
        if (e.key === "Escape") {
          e.preventDefault();
          textDraftRef.current = null;
          setTextDraft(null);
        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          commitTextDraft();
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (scrollMaskModeRef.current) {
          invoke("cancel_scroll_capture");
          return;
        }
        clearBeforeHide();
        invoke("cancel_overlay");
      } else if (
        (e.key === "c" || e.key === "C") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !windowModeRef.current &&
        ((dragModeRef.current === "none" && !selRef.current) || dragModeRef.current === "create")
      ) {
        e.preventDefault();
        const hex = currentHexRef.current;
        clearBeforeHide();
        invoke("copy_text_to_clipboard", { text: hex })
          .catch(() => {})
          .finally(() => invoke("cancel_overlay"));
      } else if (e.code === "Space" && dragModeRef.current === "none") {
        e.preventDefault();
        const nextMode = !windowModeRef.current;
        windowModeRef.current = nextMode;
        if (nextMode) {
          hideCrosshair();
          hideMagnifier();
          setToolbarSelection(null);
          if (rootRef.current) rootRef.current.style.cursor = "pointer";
          const pt = lastMouseGlobalRef.current;
          const hit = pt ? hitTestWindow(pt.x, pt.y) : null;
          if (hit) {
            hoveredWinLabelRef.current = hit.app_name || hit.title || "窗口";
            selRef.current = { x: hit.x, y: hit.y, w: hit.w, h: hit.h };
          } else {
            hoveredWinLabelRef.current = "";
            selRef.current = null;
          }
          applySelectionToDom(selRef.current);
          scheduleSyncBroadcast(true);
        } else {
          hoveredWinLabelRef.current = "";
          selRef.current = null;
          setToolbarSelection(null);
          if (rootRef.current) rootRef.current.style.cursor = "crosshair";
          applySelectionToDom(null);
          scheduleSyncBroadcast(false);
          const pt = lastMouseGlobalRef.current;
          const mon = monitorRef.current;
          const cs = mon.coord_scale || 1;
          if (pt) {
            const lx = (pt.x - mon.log_x) / cs;
            const ly = (pt.y - mon.log_y) / cs;
            if (lx >= 0 && lx < mon.log_w / cs && ly >= 0 && ly < mon.log_h / cs) {
              if (crossHRef.current) {
                crossHRef.current.style.display = "block";
                crossHRef.current.style.transform = `translate3d(0, ${ly}px, 0)`;
              }
              if (crossVRef.current) {
                crossVRef.current.style.display = "block";
                crossVRef.current.style.transform = `translate3d(${lx}px, 0, 0)`;
              }
              updateMagnifierAt(lx, ly);
            }
          }
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          redoAnnotation();
        } else {
          undoAnnotation();
        }
      } else if (e.ctrlKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redoAnnotation();
      } else if (e.key === "Enter" && selRef.current && selRef.current.w > 4 && selRef.current.h > 4) {
        handleAction("copy_only");
      } else if (
        selRef.current &&
        ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        e.preventDefault();
        const cs = monitorRef.current.coord_scale || 1;
        const step = (e.shiftKey ? 10 : 1) * cs;
        const cur = selRef.current;
        const next: GlobalRect = {
          ...cur,
          x:
            e.key === "ArrowLeft"
              ? cur.x - step
              : e.key === "ArrowRight"
                ? cur.x + step
                : cur.x,
          y:
            e.key === "ArrowUp"
              ? cur.y - step
              : e.key === "ArrowDown"
                ? cur.y + step
                : cur.y,
        };
        selRef.current = next;
        applySelectionToDom(next);
        setToolbarSelection(next);
        scheduleSyncBroadcast(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleAction, applySelectionToDom, scheduleSyncBroadcast, undoAnnotation, redoAnnotation]);

  const hitTestResizeHandle = (gx: number, gy: number, r: GlobalRect | null): ResizeHandle | null => {
    if (!r || r.w < 6 || r.h < 6) return null;
    const cs = monitorRef.current.coord_scale || 1;
    const cornerHit = 10 * cs;
    const edgeHit = 6 * cs;
    const x1 = r.x;
    const y1 = r.y;
    const x2 = r.x + r.w;
    const y2 = r.y + r.h;

    if (Math.hypot(gx - x1, gy - y1) <= cornerHit) return "nw";
    if (Math.hypot(gx - x2, gy - y1) <= cornerHit) return "ne";
    if (Math.hypot(gx - x1, gy - y2) <= cornerHit) return "sw";
    if (Math.hypot(gx - x2, gy - y2) <= cornerHit) return "se";

    if (gx >= x1 && gx <= x2 && Math.abs(gy - y1) <= edgeHit) return "n";
    if (gx >= x1 && gx <= x2 && Math.abs(gy - y2) <= edgeHit) return "s";
    if (gy >= y1 && gy <= y2 && Math.abs(gx - x1) <= edgeHit) return "w";
    if (gy >= y1 && gy <= y2 && Math.abs(gx - x2) <= edgeHit) return "e";
    return null;
  };

  const cursorForHandle = (handle: ResizeHandle | null, inside: boolean): string => {
    if (handle === "nw" || handle === "se") return "nwse-resize";
    if (handle === "ne" || handle === "sw") return "nesw-resize";
    if (handle === "n" || handle === "s") return "ns-resize";
    if (handle === "w" || handle === "e") return "ew-resize";
    if (inside && activeToolRef.current === "select") return "move";
    return "crosshair";
  };

  // Global mousemove / mouseup listeners registered ONCE for zero-overhead 120fps dragging across monitors
  useEffect(() => {
    const onWinMove = (e: MouseEvent) => {
      const mode = dragModeRef.current;
      const mon = monitorRef.current;
      const cs = mon.coord_scale || 1;
      const gx = mon.log_x + e.clientX * cs;
      const gy = mon.log_y + e.clientY * cs;
      lastMouseGlobalRef.current = { x: gx, y: gy };

      if (mode === "none") {
        // CleanShot X Window Selection Mode: highlight topmost OS window under cursor at 120fps
        if (windowModeRef.current) {
          hideCrosshair();
          hideMagnifier();
          if (rootRef.current) rootRef.current.style.cursor = "pointer";
          const hit = hitTestWindow(gx, gy);
          if (hit) {
            hoveredWinLabelRef.current = hit.app_name || hit.title || "窗口";
            const next: GlobalRect = { x: hit.x, y: hit.y, w: hit.w, h: hit.h };
            selRef.current = next;
            applySelectionToDom(next);
            scheduleSyncBroadcast(true);
          } else {
            hoveredWinLabelRef.current = "";
            selRef.current = null;
            applySelectionToDom(null);
            scheduleSyncBroadcast(true);
          }
          return;
        }

        // Update lightweight GPU crosshair lines only before selection
        if (!selRef.current) {
          if (crossHRef.current) {
            crossHRef.current.style.display = "block";
            crossHRef.current.style.transform = `translate3d(0, ${e.clientY}px, 0)`;
          }
          if (crossVRef.current) {
            crossVRef.current.style.display = "block";
            crossVRef.current.style.transform = `translate3d(${e.clientX}px, 0, 0)`;
          }
          if (rootRef.current) rootRef.current.style.cursor = "crosshair";
          updateMagnifierAt(e.clientX, e.clientY);
        } else if (rootRef.current) {
          hideMagnifier();
          const handle = hitTestResizeHandle(gx, gy, selRef.current);
          const inside = insideSelection(gx, gy, selRef.current);
          rootRef.current.style.cursor = cursorForHandle(handle, inside);
        }
        return;
      }

      if (mode === "create") {
        const start = dragStartRef.current;
        const next: GlobalRect = {
          x: Math.min(start.x, gx),
          y: Math.min(start.y, gy),
          w: Math.abs(gx - start.x),
          h: Math.abs(gy - start.y),
        };
        selRef.current = next;
        applySelectionToDom(next);
        updateMagnifierAt(e.clientX, e.clientY);
        scheduleSyncBroadcast(true);
      } else if (mode === "resize" && resizeHandleRef.current && resizeOriginRectRef.current) {
        const orig = resizeOriginRectRef.current;
        const h = resizeHandleRef.current;
        let x1 = orig.x;
        let y1 = orig.y;
        let x2 = orig.x + orig.w;
        let y2 = orig.y + orig.h;

        if (h.includes("w")) x1 = gx;
        if (h.includes("e")) x2 = gx;
        if (h.includes("n")) y1 = gy;
        if (h.includes("s")) y2 = gy;

        const next: GlobalRect = {
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          w: Math.max(4, Math.abs(x2 - x1)),
          h: Math.max(4, Math.abs(y2 - y1)),
        };
        selRef.current = next;
        applySelectionToDom(next);
        renderAnnotationsCanvas();
        scheduleSyncBroadcast(true);
      } else if (mode === "move" && selRef.current) {
        const next: GlobalRect = {
          ...selRef.current,
          x: gx - moveOffsetRef.current.x,
          y: gy - moveOffsetRef.current.y,
        };
        selRef.current = next;
        applySelectionToDom(next);
        renderAnnotationsCanvas();
        scheduleSyncBroadcast(true);
      } else if (mode === "annotate" && currentAnnoRef.current) {
        const cur = currentAnnoRef.current;
        if (cur.tool === "brush") {
          cur.points.push({ x: gx, y: gy });
        } else {
          cur.points = [cur.points[0], { x: gx, y: gy }];
        }
        renderAnnotationsCanvas();
      }
    };

    const onWinUp = () => {
      const mode = dragModeRef.current;
      if (mode === "none") return;
      dragModeRef.current = "none";
      resizeHandleRef.current = null;
      resizeOriginRectRef.current = null;

      if (mode === "annotate") {
        const cur = currentAnnoRef.current;
        currentAnnoRef.current = null;
        if (cur && cur.points.length >= 2) {
          if (cur.tool === "mosaic") {
            const p0 = cur.points[0];
            const pLast = cur.points[cur.points.length - 1];
            const rx = Math.min(p0.x, pLast.x);
            const ry = Math.min(p0.y, pLast.y);
            const rw = Math.abs(pLast.x - p0.x);
            const rh = Math.abs(pLast.y - p0.y);
            if (rw >= 4 && rh >= 4) {
              annotationsRef.current = [...annotationsRef.current, cur];
              redoStackRef.current = [];
              setAnnoCount(annotationsRef.current.length);
              renderAnnotationsCanvas();

              // Render real pixel-accurate outward-feathered blur/mosaic patch in Rust (-O3, ~5ms)
              cur.blurPad = BLUR_OUTWARD_PAD;
              invoke<string>("render_blur_patch", {
                gx: rx,
                gy: ry,
                gw: rw,
                gh: rh,
                pad: BLUR_OUTWARD_PAD,
                style: cur.blurStyle || "gaussian",
                strength: cur.size,
              })
                .then((dataUrl) => {
                  cur.blurDataUrl = dataUrl;
                  const img = new Image();
                  img.onload = () => {
                    renderAnnotationsCanvas();
                    scheduleSyncBroadcast(false, true);
                  };
                  img.src = dataUrl;
                  blurImgCacheRef.current.set(dataUrl, img);
                })
                .catch((err) => console.error(err));
            }
          } else {
            annotationsRef.current = [...annotationsRef.current, cur];
            redoStackRef.current = [];
            setAnnoCount(annotationsRef.current.length);
            renderAnnotationsCanvas();
            scheduleSyncBroadcast(false, true);
          }
        }
        return;
      }

      // Clicking outside the selection without dragging (< 4px) cancels selection cleanly
      // and immediately restores crosshair + pixel color magnifier!
      if (mode === "create" && (!selRef.current || selRef.current.w < 4 || selRef.current.h < 4)) {
        selRef.current = null;
        applySelectionToDom(null);
        setToolbarSelection(null);
        scheduleSyncBroadcast(false);
        const pt = lastMouseGlobalRef.current;
        const mon = monitorRef.current;
        const cs = mon.coord_scale || 1;
        if (pt) {
          const lx = (pt.x - mon.log_x) / cs;
          const ly = (pt.y - mon.log_y) / cs;
          if (lx >= 0 && lx < mon.log_w / cs && ly >= 0 && ly < mon.log_h / cs) {
            if (crossHRef.current) {
              crossHRef.current.style.display = "block";
              crossHRef.current.style.transform = `translate3d(0, ${ly}px, 0)`;
            }
            if (crossVRef.current) {
              crossVRef.current.style.display = "block";
              crossVRef.current.style.transform = `translate3d(${lx}px, 0, 0)`;
            }
            updateMagnifierAt(lx, ly);
          }
        }
        return;
      }

      hideMagnifier();
      setToolbarSelection(selRef.current ? { ...selRef.current } : null);
      scheduleSyncBroadcast(false);
    };

    window.addEventListener("mousemove", onWinMove, { passive: true });
    window.addEventListener("mouseup", onWinUp);
    return () => {
      window.removeEventListener("mousemove", onWinMove);
      window.removeEventListener("mouseup", onWinUp);
    };
  }, [applySelectionToDom, renderAnnotationsCanvas, scheduleSyncBroadcast, updateMagnifierAt]);

  const insideSelection = (gx: number, gy: number, r: GlobalRect | null) =>
    r !== null && gx >= r.x && gx <= r.x + r.w && gy >= r.y && gy <= r.y + r.h;

  const onMouseDown = (e: React.MouseEvent) => {
    if (scrollMaskModeRef.current) {
      e.preventDefault();
      if (e.button === 2) {
        invoke("cancel_scroll_capture");
      }
      return;
    }
    if (e.button === 2) {
      invoke("cancel_overlay");
      return;
    }
    if (e.button !== 0) return;
    // Prevent macOS WKWebView from hijacking the very first drag as a native text/drag gesture
    e.preventDefault();
    const mon = monitorRef.current;
    const cs = mon.coord_scale || 1;
    const gx = mon.log_x + e.clientX * cs;
    const gy = mon.log_y + e.clientY * cs;
    const curSel = selRef.current;

    // 0. Window Selection Mode: click locks the highlighted window & opens toolbar
    if (windowModeRef.current) {
      const hit = hitTestWindow(gx, gy);
      windowModeRef.current = false;
      hoveredWinLabelRef.current = "";
      if (rootRef.current) rootRef.current.style.cursor = "crosshair";
      if (hit) {
        const picked: GlobalRect = { x: hit.x, y: hit.y, w: hit.w, h: hit.h };
        selRef.current = picked;
        applySelectionToDom(picked);
        setToolbarSelection(picked);
        scheduleSyncBroadcast(false);
      } else {
        selRef.current = null;
        applySelectionToDom(null);
        setToolbarSelection(null);
        scheduleSyncBroadcast(false);
      }
      return;
    }

    // 1. Check 4 corners & 4 edges for instant selection resizing (works in any tool mode!)
    const handle = hitTestResizeHandle(gx, gy, curSel);
    if (handle && curSel) {
      resizeHandleRef.current = handle;
      resizeOriginRectRef.current = { ...curSel };
      dragModeRef.current = "resize";
      setToolbarSelection(null);
      return;
    }

    // Commit any active inline text draft before starting another click/tool action
    if (textDraftRef.current) {
      commitTextDraft();
    }

    // 2. Annotation drawing inside selection
    if (activeToolRef.current === "text" && curSel && insideSelection(gx, gy, curSel)) {
      const draft = { gx, gy, lx: e.clientX, ly: e.clientY, value: "" };
      textDraftRef.current = draft;
      setTextDraft(draft);
      setTimeout(() => textInputRef.current?.focus(), 0);
      return;
    }

    if (activeToolRef.current !== "select" && curSel && insideSelection(gx, gy, curSel)) {
      currentAnnoRef.current = {
        tool: activeToolRef.current,
        color: strokeColorRef.current,
        size: strokeSizeRef.current,
        blurStyle: activeToolRef.current === "mosaic" ? blurStyleRef.current : undefined,
        points: [{ x: gx, y: gy }],
      };
      dragModeRef.current = "annotate";
      return;
    }

    // 3. Move selection box
    if (curSel && insideSelection(gx, gy, curSel) && activeToolRef.current === "select") {
      moveOffsetRef.current = { x: gx - curSel.x, y: gy - curSel.y };
      dragModeRef.current = "move";
      setToolbarSelection(null);
      return;
    }

    // 4. Start new selection
    hideCrosshair();
    annotationsRef.current = [];
    redoStackRef.current = [];
    currentAnnoRef.current = null;
    activeToolRef.current = "select";
    setActiveTool("select");
    setAnnoCount(0);
    setToolbarSelection(null);
    renderAnnotationsCanvas();

    dragStartRef.current = { x: gx, y: gy };
    selRef.current = { x: gx, y: gy, w: 0, h: 0 };
    dragModeRef.current = "create";
    applySelectionToDom(selRef.current);
    scheduleSyncBroadcast(true, true);
  };

  // Compute toolbar position ONLY after mouseup (zero cost during drag)
  const toolbarPos = (() => {
    const sel = toolbarSelection;
    const mon = monitorRef.current;
    if (!sel || sel.w < 10 || sel.h < 10) return null;

    const anchorX = sel.x + sel.w - 1;
    const anchorY = sel.y + sel.h - 1;
    const ownerIdx = pickOwnerMonitorIdx(sel, anchorX, anchorY, mon);
    if (ownerIdx !== mon.index) return null;

    const cs = mon.coord_scale || 1;
    const lx = (sel.x - mon.log_x) / cs;
    const ly = (sel.y - mon.log_y) / cs;
    const lw = sel.w / cs;
    const lh = sel.h / cs;
    const toolbarW = 660;
    const toolbarH = 44;
    const safeTop = 44;
    const safeBottom = 104;

    let left = Math.min(window.innerWidth - 16, lx + lw) - toolbarW;
    if (left < 16) left = Math.max(16, lx);
    if (left + toolbarW > window.innerWidth - 16) left = window.innerWidth - toolbarW - 16;

    const visBottom = Math.min(window.innerHeight, ly + lh);
    const visTop = Math.max(0, ly);
    let top = visBottom + 10;
    if (top + toolbarH > window.innerHeight - safeBottom) {
      if (visTop < toolbarH + safeTop + 12) {
        top = Math.max(safeTop, window.innerHeight - toolbarH - safeBottom);
      } else {
        top = Math.max(safeTop, visTop - toolbarH - 10);
      }
    }
    return { left, top };
  })();

  const setToolAndSync = (tool: ToolType) => {
    activeToolRef.current = tool;
    setActiveTool(tool);
    scheduleSyncBroadcast(false, true);
  };

  const ensureFocusOnHover = useCallback(() => {
    // Industry-standard multi-screen overlay behavior: follow pointer focus across monitors
    // BEFORE mousedown so the very first click+drag on another screen works immediately,
    // while never stealing focus mid-drag from another screen.
    if (scrollMaskModeRef.current) return;
    if (dragModeRef.current === "none" && !remoteDraggingRef.current && !document.hasFocus()) {
      getCurrentWindow().setFocus().catch(() => {});
    }
  }, []);

  return (
    <div
      ref={rootRef}
      className={`fixed inset-0 w-screen h-screen overflow-hidden select-none ${
        scrollMaskMode ? "cursor-default" : "cursor-crosshair"
      }`}
      onMouseEnter={ensureFocusOnHover}
      onMouseMove={ensureFocusOnHover}
      onMouseDown={onMouseDown}
      onWheel={() => {
        if (!scrollMaskModeRef.current) return;
        const now = performance.now();
        if (now - lastWheelPulseRef.current > 60) {
          lastWheelPulseRef.current = now;
          invoke("scroll_mask_passthrough_pulse").catch(() => {});
        }
      }}
      onMouseLeave={() => {
        if (dragModeRef.current === "none") {
          hideCrosshair();
          hideMagnifier();
        }
      }}
      onDoubleClick={(e) => {
        if (scrollMaskModeRef.current) {
          e.preventDefault();
          invoke("finish_scroll_capture", { action: "copy_only" }).catch(() => {});
          return;
        }
        if (selRef.current && selRef.current.w > 10 && selRef.current.h > 10) {
          handleAction("copy_only");
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (scrollMaskModeRef.current) {
          invoke("cancel_scroll_capture");
        } else {
          invoke("cancel_overlay");
        }
      }}
    >
      {/* Optional frozen-frame background image (enabled via Settings -> Freeze screen on capture) */}
      <img
        ref={frozenImgRef}
        alt=""
        draggable={false}
        className="pointer-events-none fixed inset-0 w-full h-full object-fill hidden"
      />

      {/* 1/255 alpha hit-test layer so macOS transparent NSWindow intercepts 100% of clicks (in scroll-mask mode, overlay is excluded from OS screen capture via NSWindowSharingNone/WDA_EXCLUDEFROMCAPTURE) */}
      <div className="fixed inset-0 bg-black/[0.005]" />

      {/* Instant GPU-composited dim masks (zero fade-in delay) */}
      <div
        ref={maskGroupRef}
        className="pointer-events-none fixed inset-0"
      >
        <div ref={maskFullRef} className="pointer-events-none fixed inset-0 bg-slate-950/42" />
        <div ref={maskTopRef} className="pointer-events-none fixed left-0 right-0 top-0 bg-slate-950/42 hidden" />
        <div ref={maskBottomRef} className="pointer-events-none fixed left-0 right-0 bg-slate-950/42 hidden" />
        <div ref={maskLeftRef} className="pointer-events-none fixed left-0 bg-slate-950/42 hidden" />
        <div ref={maskRightRef} className="pointer-events-none fixed bg-slate-950/42 hidden" />
      </div>

      {/* GPU-composited selection border + 4 corner handles (in scroll-mask mode, outline sits strictly outside capture rect so 0 pixels inside are touched) */}
      <div
        ref={selBoxRef}
        className={`pointer-events-none fixed top-0 left-0 hidden will-change-transform ${
          scrollMaskMode
            ? "border-0 outline-2 outline-offset-[1px] outline-sky-400/95"
            : "border-[1.5px] border-sky-400"
        }`}
      >
        {!scrollMaskMode && (
          <>
            <span className="absolute -top-1 -left-1 w-2 h-2 rounded-full bg-white border border-sky-600" />
            <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-white border border-sky-600" />
            <span className="absolute -bottom-1 -left-1 w-2 h-2 rounded-full bg-white border border-sky-600" />
            <span className="absolute -bottom-1 -right-1 w-2 h-2 rounded-full bg-white border border-sky-600" />
          </>
        )}
      </div>

      {/* GPU-composited crosshair lines before selection */}
      <div
        ref={crossHRef}
        className="pointer-events-none fixed left-0 right-0 top-0 h-px border-t border-dashed border-sky-400/75 hidden will-change-transform"
      />
      <div
        ref={crossVRef}
        className="pointer-events-none fixed top-0 bottom-0 left-0 w-px border-l border-dashed border-sky-400/75 hidden will-change-transform"
      />

      {/* Annotation-only Canvas (untouched during normal drag!) */}
      <canvas
        ref={annoCanvasRef}
        className="pointer-events-none fixed inset-0 w-full h-full block"
      />

      {/* Inline Live Text Annotation Input */}
      {textDraft && (
        <textarea
          ref={textInputRef}
          value={textDraft.value}
          rows={1}
          placeholder="输入文字..."
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            const next = { ...textDraft, value: e.target.value };
            textDraftRef.current = next;
            setTextDraft(next);
            const el = e.currentTarget;
            el.style.height = "auto";
            el.style.height = `${el.scrollHeight}px`;
            el.style.width = "auto";
            el.style.width = `${Math.max(120, el.scrollWidth + 12)}px`;
          }}
          style={{
            left: textDraft.lx,
            top: textDraft.ly,
            color: strokeColor,
            fontSize: `${strokeSizeToFontSize(strokeSize)}px`,
            lineHeight: 1.32,
            textShadow:
              strokeColor === "#0f172a"
                ? "0 1px 4px rgba(255,255,255,0.65)"
                : "0 1px 4px rgba(0,0,0,0.45)",
          }}
          className="fixed z-50 min-w-[120px] max-w-[480px] px-1.5 py-0.5 rounded-md bg-transparent border border-dashed border-sky-400/90 font-semibold outline-none resize-none overflow-hidden placeholder-sky-300/70 select-text"
        />
      )}

      {/* Live Selection Dimensions Badge (direct DOM updated) */}
      <div
        ref={badgeRef}
        className="pointer-events-none fixed top-0 left-0 px-2 py-0.5 rounded bg-slate-950/90 border border-cyan-500/40 text-[11px] font-mono text-cyan-300 shadow hidden will-change-transform"
      />

      {/* 120fps Micro-Patch Pixel Magnifier + HEX Color Picker (zero React re-renders) */}
      <div
        ref={magBoxRef}
        className="pointer-events-none fixed top-0 left-0 w-[136px] rounded-xl bg-slate-950/92 border border-sky-400/50 shadow-2xl overflow-hidden hidden will-change-transform z-40"
      >
        <div className="relative w-[136px] h-[126px] bg-black overflow-hidden">
          <canvas
            ref={magCanvasRef}
            width={21}
            height={21}
            style={{ imageRendering: "pixelated" }}
            className="w-full h-full block"
          />
          {/* Crosshair grid lines + exact center pixel box */}
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-px bg-sky-400/45" />
          <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-px bg-sky-400/45" />
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[7px] h-[7px] border border-sky-400 shadow-[0_0_0_1px_rgba(0,0,0,0.8)]" />
        </div>
        <div className="px-2 py-1.5 space-y-0.5 text-[10px] font-mono text-slate-200 border-t border-slate-800">
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1.5">
              <span
                ref={magSwatchRef}
                className="w-2.5 h-2.5 rounded-xs border border-white/40 inline-block shrink-0"
              />
              <span ref={magHexRef} className="text-sky-300 font-semibold">
                #000000
              </span>
            </div>
            <span className="text-[9px] text-slate-400 font-sans">{t("hexCopyHint")}</span>
          </div>
          <div ref={magCoordRef} className="text-[9px] text-slate-400">
            0, 0
          </div>
        </div>
      </div>

      {/* Floating Action & Annotation Toolbar (+ Size/Color Sub-bar when drawing) */}
      {toolbarPos && (
        <div
          className="fixed flex flex-col items-start gap-1.5 z-50"
          style={{ left: toolbarPos.left, top: toolbarPos.top }}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="glass-toolbar rounded-xl px-2 py-1.5 flex items-center gap-1 text-slate-700 dark:text-slate-200">
          <button
            title="移动选区"
            onClick={() => setToolAndSync("select")}
            className={`p-1.5 rounded-lg transition ${
              activeTool === "select"
                ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
            }`}
          >
            <MousePointer2 className="w-4 h-4" />
          </button>
          <button
            title="矩形标注"
            onClick={() => setToolAndSync("rect")}
            className={`p-1.5 rounded-lg transition ${
              activeTool === "rect"
                ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
            }`}
          >
            <Square className="w-4 h-4" />
          </button>
          <button
            title="箭头标注"
            onClick={() => setToolAndSync("arrow")}
            className={`p-1.5 rounded-lg transition ${
              activeTool === "arrow"
                ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
            }`}
          >
            <ArrowUpRight className="w-4 h-4" />
          </button>
          <button
            title="自由画笔"
            onClick={() => setToolAndSync("brush")}
            className={`p-1.5 rounded-lg transition ${
              activeTool === "brush"
                ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
            }`}
          >
            <Pencil className="w-4 h-4" />
          </button>
          <button
            title="文字标注"
            onClick={() => setToolAndSync("text")}
            className={`p-1.5 rounded-lg transition ${
              activeTool === "text"
                ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
            }`}
          >
            <Type className="w-4 h-4" />
          </button>
          <button
            title="模糊 / 马赛克"
            onClick={() => setToolAndSync("mosaic")}
            className={`p-1.5 rounded-lg transition ${
              activeTool === "mosaic"
                ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
            }`}
          >
            <svg
              viewBox="0 0 16 16"
              fill="currentColor"
              className="w-4 h-4"
              aria-hidden="true"
            >
              <rect x="2" y="2" width="3.5" height="3.5" rx="0.7" />
              <rect x="10.5" y="2" width="3.5" height="3.5" rx="0.7" opacity="0.45" />
              <rect x="6.25" y="6.25" width="3.5" height="3.5" rx="0.7" />
              <rect x="2" y="10.5" width="3.5" height="3.5" rx="0.7" opacity="0.45" />
              <rect x="10.5" y="10.5" width="3.5" height="3.5" rx="0.7" />
              <rect x="6.25" y="2" width="3.5" height="3.5" rx="0.7" opacity="0.25" />
              <rect x="2" y="6.25" width="3.5" height="3.5" rx="0.7" opacity="0.25" />
              <rect x="10.5" y="6.25" width="3.5" height="3.5" rx="0.7" opacity="0.25" />
              <rect x="6.25" y="10.5" width="3.5" height="3.5" rx="0.7" opacity="0.25" />
            </svg>
          </button>
          <button
            title="撤销标注 (⌘Z / Ctrl+Z)"
            disabled={annoCount === 0}
            onClick={undoAnnotation}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 transition"
          >
            <Undo2 className="w-4 h-4" />
          </button>

          <div className="w-px h-5 bg-slate-300 dark:bg-slate-700/80 mx-1" />

          {aiEnabled && (
            <button
              onClick={() => handleAction("pin_translate")}
              disabled={submitting}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400 text-white text-xs font-medium shadow-md shadow-cyan-500/20 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {t("overlayAiTranslate")}
            </button>
          )}

          <button
            title={t("overlayOcr")}
            onClick={() => handleAction("ocr_copy")}
            disabled={submitting}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-xs transition cursor-pointer"
          >
            <ScanText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            {t("overlayOcr")}
          </button>

          <button
            title={t("overlayScroll")}
            onClick={handleStartScrollCapture}
            disabled={submitting}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-xs transition cursor-pointer"
          >
            <ScrollText className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            {t("overlayScroll")}
          </button>

          <button
            title={t("overlayPin")}
            onClick={() => handleAction("pin_only")}
            disabled={submitting}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 text-xs transition cursor-pointer"
          >
            <Pin className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
            {t("overlayPin")}
          </button>

          <button
            title={t("copyImage")}
            onClick={() => handleAction("copy_only")}
            disabled={submitting}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <Copy className="w-4 h-4" />
          </button>

          <button
            title={t("save")}
            onClick={() => handleAction("save_only")}
            disabled={submitting}
            className="p-1.5 rounded-lg hover:bg-slate-200/80 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <Download className="w-4 h-4" />
          </button>

            <button
              title={`${t("cancel")} (Esc)`}
              onClick={() => invoke("cancel_overlay")}
              className="p-1.5 rounded-lg hover:bg-red-500/15 hover:text-red-500 dark:hover:text-red-400 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Drawing Tool Size & Color Sub-bar */}
          {activeTool !== "select" && (
            <div className="glass-toolbar rounded-xl px-2.5 py-1.5 flex items-center gap-2 text-slate-700 dark:text-slate-200">
              {/* 3 Stroke / Mosaic Sizes */}
              <div className="flex items-center gap-1">
                {STROKE_SIZES.map((s) => {
                  const selected = strokeSize === s.value;
                  return (
                    <button
                      key={s.value}
                      title={`${s.label} (${s.value}px)`}
                      onClick={() => {
                        strokeSizeRef.current = s.value;
                        setStrokeSize(s.value);
                      }}
                      className={`w-6 h-6 rounded-lg flex items-center justify-center transition cursor-pointer ${
                        selected
                          ? "bg-blue-500/15 dark:bg-cyan-500/25 ring-1 ring-blue-500/50 dark:ring-cyan-400/50"
                          : "hover:bg-slate-200/80 dark:hover:bg-slate-800"
                      }`}
                    >
                      <span
                        className={`${s.dot} rounded-full ${
                          selected
                            ? "bg-blue-600 dark:bg-cyan-300"
                            : "bg-slate-600 dark:bg-slate-300"
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              {/* Blur Style Selector (for mosaic/blur tool) OR Color Swatches (for rect/arrow/brush) */}
              {activeTool === "mosaic" ? (
                <>
                  <div className="w-px h-4 bg-slate-300 dark:bg-slate-700/80" />
                  <div className="flex items-center gap-1">
                    {BLUR_STYLES.map((st) => {
                      const selected = blurStyle === st.value;
                      return (
                        <button
                          key={st.value}
                          onClick={() => {
                            blurStyleRef.current = st.value;
                            setBlurStyle(st.value);
                          }}
                          className={`px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                            selected
                              ? "bg-blue-500/15 dark:bg-cyan-500/25 text-blue-600 dark:text-cyan-300"
                              : "hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                          }`}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <>
                  <div className="w-px h-4 bg-slate-300 dark:bg-slate-700/80" />
                  <div className="flex items-center gap-1.5">
                    {STROKE_COLORS.map((c) => {
                      const selected = strokeColor === c;
                      return (
                        <button
                          key={c}
                          title={c}
                          onClick={() => {
                            strokeColorRef.current = c;
                            setStrokeColor(c);
                          }}
                          style={{ backgroundColor: c }}
                          className={`w-4 h-4 rounded-full border transition cursor-pointer ${
                            selected
                              ? "ring-2 ring-blue-500 dark:ring-cyan-400 ring-offset-1 ring-offset-white dark:ring-offset-slate-900 scale-110 border-transparent"
                              : "border-slate-400/60 hover:scale-110"
                          }`}
                        />
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
