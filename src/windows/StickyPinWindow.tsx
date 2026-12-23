import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Check, Download, X } from "lucide-react";
import { isCloseWindowShortcut } from "../utils/shortcuts";
import type { PinnedImagePayload } from "../types";
import { useI18n } from "../i18n";

interface Props {
  imageId: string;
}

type Corner = "nw" | "ne" | "sw" | "se";

export const StickyPinWindow: React.FC<Props> = ({ imageId }) => {
  const { t } = useI18n();
  const [image, setImage] = useState<PinnedImagePayload | null>(null);
  const [copied, setCopied] = useState(false);
  const aspectRef = useRef<number>(1);
  const origLogicalWRef = useRef<number>(300);
  const currentWRef = useRef<number>(300);
  const resizeRafRef = useRef<number | null>(null);
  const pendingBoundsRef = useRef<{ x?: number; y?: number; w: number; h: number } | null>(null);

  const flushBounds = () => {
    const b = pendingBoundsRef.current;
    if (!b) return;
    pendingBoundsRef.current = null;
    invoke("set_sticky_window_bounds", {
      label: getCurrentWindow().label,
      x: b.x ?? null,
      y: b.y ?? null,
      w: b.w,
      h: b.h,
    }).catch(() => {});
  };

  const scheduleBounds = (b: { x?: number; y?: number; w: number; h: number }) => {
    pendingBoundsRef.current = b;
    if (resizeRafRef.current !== null) return;
    resizeRafRef.current = requestAnimationFrame(() => {
      resizeRafRef.current = null;
      flushBounds();
    });
  };

  useEffect(() => {
    const win = getCurrentWindow();
    Promise.all([
      invoke<PinnedImagePayload>("get_pinned_image", { id: imageId }),
      win.innerSize(),
      win.scaleFactor(),
    ])
      .then(([img, physSize, sf]) => {
        setImage(img);
        const safeSf = Math.max(1, sf || 1);
        const aspect = img.width > 0 && img.height > 0 ? img.width / img.height : 1;
        aspectRef.current = aspect;
        const logW = Math.max(48, physSize.width / safeSf);
        origLogicalWRef.current = logW;
        currentWRef.current = logW;
        // Snap window height strictly to image aspect ratio on load so zero empty border can ever appear
        const exactH = Math.max(32, Math.round(logW / aspect));
        if (Math.abs(physSize.height / safeSf - exactH) > 1.5) {
          scheduleBounds({ w: Math.round(logW), h: exactH });
        }
      })
      .catch((err) => console.error(err));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isCloseWindowShortcut(e)) {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [imageId]);

  const handleClose = () => {
    const win = getCurrentWindow();
    invoke("close_pin_window", { id: imageId, label: win.label });
  };

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await invoke("copy_pinned_image", { id: imageId });
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleSave = (e: React.MouseEvent) => {
    e.stopPropagation();
    invoke("save_pinned_image", { id: imageId });
  };

  const handleWheel = async (e: React.WheelEvent) => {
    e.preventDefault();
    const aspect = aspectRef.current;
    const minW = Math.max(64, Math.round(origLogicalWRef.current * 0.2));
    const maxW = Math.min(2400, Math.round(origLogicalWRef.current * 3.0));
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    const nextW = Math.max(minW, Math.min(maxW, Math.round(currentWRef.current * factor)));
    const nextH = Math.max(32, Math.round(nextW / aspect));
    currentWRef.current = nextW;
    scheduleBounds({ w: nextW, h: nextH });
  };

  const startCornerResize = async (corner: Corner, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const win = getCurrentWindow();
    const [pos, size, sf] = await Promise.all([
      win.outerPosition(),
      win.innerSize(),
      win.scaleFactor(),
    ]);
    const safeSf = Math.max(1, sf || 1);
    const startX = pos.x / safeSf;
    const startY = pos.y / safeSf;
    const startW = size.width / safeSf;
    const startH = size.height / safeSf;
    const startScreenX = e.screenX;
    const startScreenY = e.screenY;
    const aspect = aspectRef.current;
    const minW = Math.max(64, Math.round(32 * aspect));
    const maxW = 2400;

    const onMove = (ev: MouseEvent) => {
      const dx = ev.screenX - startScreenX;
      const dy = ev.screenY - startScreenY;

      // Project drag delta along the corner's outward diagonal for natural proportional scaling
      const signedDx = corner.includes("e") ? dx : -dx;
      const signedDy = corner.includes("s") ? dy : -dy;
      const deltaFromW = signedDx;
      const deltaFromH = signedDy * aspect;
      const delta = Math.abs(deltaFromW) >= Math.abs(deltaFromH) ? deltaFromW : deltaFromH;

      const nextW = Math.max(minW, Math.min(maxW, Math.round(startW + delta)));
      const nextH = Math.max(32, Math.round(nextW / aspect));

      const nextX = corner.includes("w") ? Math.round(startX + (startW - nextW)) : Math.round(startX);
      const nextY = corner.includes("n") ? Math.round(startY + (startH - nextH)) : Math.round(startY);

      currentWRef.current = nextW;
      scheduleBounds({ x: nextX, y: nextY, w: nextW, h: nextH });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      flushBounds();
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div
      data-tauri-drag-region
      onWheel={handleWheel}
      className="group relative w-screen h-screen overflow-hidden rounded-md bg-transparent select-none cursor-grab active:cursor-grabbing ring-1 ring-black/20 dark:ring-white/20"
    >
      {image && (
        <img
          data-tauri-drag-region
          src={image.image_data_url}
          alt=""
          draggable={false}
          className="w-full h-full object-fill block"
        />
      )}

      {/* 4 Proportional Corner Resize Handles (invisible until hover) */}
      <div
        onMouseDown={(e) => startCornerResize("nw", e)}
        className="absolute top-0 left-0 w-3.5 h-3.5 cursor-nwse-resize z-20"
      />
      <div
        onMouseDown={(e) => startCornerResize("ne", e)}
        className="absolute top-0 right-0 w-3.5 h-3.5 cursor-nesw-resize z-20"
      />
      <div
        onMouseDown={(e) => startCornerResize("sw", e)}
        className="absolute bottom-0 left-0 w-3.5 h-3.5 cursor-nesw-resize z-20"
      />
      <div
        onMouseDown={(e) => startCornerResize("se", e)}
        className="absolute bottom-0 right-0 w-3.5 h-3.5 cursor-nwse-resize z-20"
      />

      {/* Hover-only minimal controls: Copy, Save & Close */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute top-1.5 right-3.5 flex items-center gap-1 p-1 rounded-lg bg-slate-950/70 backdrop-blur-md border border-white/15 shadow-lg z-30"
      >
        <button
          type="button"
          title={t("copyImage")}
          onClick={handleCopy}
          className="p-1 rounded-md text-white/90 hover:bg-white/20 transition cursor-pointer"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
        </button>
        <button
          type="button"
          title={t("save")}
          onClick={handleSave}
          className="p-1 rounded-md text-white/90 hover:bg-white/20 transition cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={`${t("close")} (Esc)`}
          onClick={(e) => {
            e.stopPropagation();
            handleClose();
          }}
          className="p-1 rounded-md text-white/90 hover:bg-red-500/90 transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
