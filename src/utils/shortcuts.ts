export type OsKind = "macos" | "windows" | "linux";

export function detectOs(): OsKind {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("mac")) return "macos";
  if (ua.includes("win")) return "windows";
  return "linux";
}

/**
 * Format a stored shortcut string for native OS presentation:
 * - macOS:   "Cmd+Option+A" -> "⌘ + ⌥ + A"
 * - Windows: "Win+Shift+A"  -> "Win + Shift + A", "Alt+Shift+A" -> "Alt + Shift + A"
 * - Linux:   "Super+Shift+A" -> "Super + Shift + A"
 */
export function formatShortcut(raw: string, os: OsKind = detectOs()): string {
  if (!raw || !raw.trim()) return "未设置";
  return raw
    .split("+")
    .map((token) => {
      const t = token.trim();
      const lower = t.toLowerCase();
      if (["cmd", "command", "super", "meta", "win", "windows", "⌘"].includes(lower)) {
        if (os === "macos") return "⌘";
        if (os === "windows") return "Win";
        return "Super";
      }
      if (["alt", "option", "opt", "⌥"].includes(lower)) {
        return os === "macos" ? "⌥" : "Alt";
      }
      if (["ctrl", "control", "⌃"].includes(lower)) {
        return os === "macos" ? "⌃" : "Ctrl";
      }
      if (["shift", "⇧"].includes(lower)) {
        return os === "macos" ? "⇧" : "Shift";
      }
      return t.length === 1 ? t.toUpperCase() : t;
    })
    .filter(Boolean)
    .join(" + ");
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "OS"]);

/**
 * Convert a live KeyboardEvent into an OS-appropriate shortcut string.
 * Returns null if only modifier keys are pressed (waiting for main key).
 */
export function keyboardEventToShortcut(e: KeyboardEvent, os: OsKind = detectOs()): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;

  const mods: string[] = [];
  if (e.metaKey) {
    mods.push(os === "macos" ? "Cmd" : os === "windows" ? "Win" : "Super");
  }
  if (e.ctrlKey) {
    mods.push("Ctrl");
  }
  if (e.altKey) {
    mods.push(os === "macos" ? "Option" : "Alt");
  }
  if (e.shiftKey) {
    mods.push("Shift");
  }

  // Require at least one modifier key for global shortcuts (except F1-F12)
  const isFunctionKey = /^F([1-9]|1[0-2])$/i.test(e.key);
  if (mods.length === 0 && !isFunctionKey) return null;

  // Use physical `e.code` for letter/digit keys so macOS Option+A ("å") still records "A"!
  let mainKey = "";
  if (e.code.startsWith("Key") && e.code.length === 4) {
    mainKey = e.code.slice(3).toUpperCase();
  } else if (e.code.startsWith("Digit") && e.code.length === 6) {
    mainKey = e.code.slice(5);
  } else if (e.code === "Space") {
    mainKey = "Space";
  } else if (isFunctionKey) {
    mainKey = e.key.toUpperCase();
  } else if (e.key.length === 1) {
    mainKey = e.key.toUpperCase();
  } else {
    mainKey = e.key;
  }

  return [...mods, mainKey].join("+");
}

/**
 * Matches standard OS close-window shortcut: Cmd+W on macOS, Ctrl+W on Windows/Linux.
 */
export function isCloseWindowShortcut(e: KeyboardEvent): boolean {
  const isMac = detectOs() === "macos";
  const key = e.key.toLowerCase();
  if (key !== "w" && e.code !== "KeyW") return false;
  if (e.altKey || e.shiftKey) return false;
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
