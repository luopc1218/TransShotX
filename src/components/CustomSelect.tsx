import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Check } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface CustomSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  accent?: "blue" | "violet";
  className?: string;
  menuAlign?: "left" | "right";
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  value,
  options,
  onChange,
  placeholder = "请选择",
  disabled = false,
  size = "md",
  accent = "blue",
  className = "",
  menuAlign = "left",
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const activeRing =
    accent === "violet"
      ? "border-violet-400 dark:border-violet-500 ring-2 ring-violet-500/15"
      : "border-blue-400 dark:border-cyan-500 ring-2 ring-blue-500/15";

  const selectedItemClass =
    accent === "violet"
      ? "bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 font-medium"
      : "bg-blue-50 dark:bg-cyan-500/15 text-blue-700 dark:text-cyan-300 font-medium";

  const checkColor =
    accent === "violet"
      ? "text-violet-600 dark:text-violet-400"
      : "text-blue-600 dark:text-cyan-400";

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 bg-slate-50/90 dark:bg-slate-950/80 hover:bg-white dark:hover:bg-slate-900 border transition outline-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          size === "sm"
            ? "px-2.5 py-1 rounded-lg text-[11px]"
            : "px-3 py-2 rounded-xl text-xs"
        } ${
          open
            ? activeRing
            : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
        }`}
      >
        <span
          className={`truncate ${
            selected
              ? "text-slate-800 dark:text-slate-100"
              : "text-slate-400 dark:text-slate-500"
          }`}
        >
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          className={`shrink-0 text-slate-400 transition-transform duration-150 ${
            size === "sm" ? "w-3 h-3" : "w-3.5 h-3.5"
          } ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          className={`absolute top-full mt-1.5 min-w-full w-max max-w-[280px] max-h-60 overflow-y-auto rounded-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200/90 dark:border-slate-700/80 shadow-xl shadow-slate-900/10 dark:shadow-black/40 p-1 z-50 ${
            menuAlign === "right" ? "right-0" : "left-0"
          }`}
        >
          {options.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-slate-400 dark:text-slate-500 text-center">
              暂无可选项
            </div>
          ) : (
            options.map((opt) => {
              const isSel = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition cursor-pointer ${
                    size === "sm" ? "text-[11px]" : "text-xs"
                  } ${
                    isSel
                      ? selectedItemClass
                      : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/80"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{opt.label}</div>
                    {opt.sublabel && (
                      <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 truncate">
                        {opt.sublabel}
                      </div>
                    )}
                  </div>
                  {isSel && <Check className={`w-3.5 h-3.5 shrink-0 ${checkColor}`} />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
