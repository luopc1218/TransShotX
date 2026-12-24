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
 * Normalize a shortcut string into a canonical key for reliable cross-alias duplicate & conflict checks.
 * E.g. "Cmd+Option+a" and "Super+Alt+A" both normalize to "Super+Alt+A".
 */
export function normalizeShortcutKey(raw: string): string {
  if (!raw || !raw.trim()) return "";
  let hasSuper = false;
  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;
  let mainKey = "";

  for (const part of raw.split("+")) {
    const t = part.trim();
    if (!t) continue;
    const lower = t.toLowerCase();
    if (["cmd", "command", "super", "meta", "win", "windows", "⌘"].includes(lower)) {
      hasSuper = true;
    } else if (["ctrl", "control", "⌃"].includes(lower)) {
      hasCtrl = true;
    } else if (["alt", "option", "opt", "⌥"].includes(lower)) {
      hasAlt = true;
    } else if (["shift", "⇧"].includes(lower)) {
      hasShift = true;
    } else {
      mainKey = t.length === 1 ? t.toUpperCase() : t.toUpperCase();
    }
  }

  if (!mainKey) return "";
  const parts: string[] = [];
  if (hasSuper) parts.push("Super");
  if (hasCtrl) parts.push("Control");
  if (hasAlt) parts.push("Alt");
  if (hasShift) parts.push("Shift");
  parts.push(mainKey);
  return parts.join("+");
}

const RESERVED_MAC_SHORTCUTS = new Set([
  "Super+C",
  "Super+V",
  "Super+X",
  "Super+Z",
  "Super+A",
  "Super+S",
  "Super+Q",
  "Super+W",
  "Super+H",
  "Super+M",
  "Super+TAB",
  "Super+SPACE",
]);

const RESERVED_WIN_LINUX_SHORTCUTS = new Set([
  "Control+C",
  "Control+V",
  "Control+X",
  "Control+Z",
  "Control+A",
  "Control+S",
  "Alt+F4",
  "Alt+TAB",
  "Super+L",
  "Super+D",
]);

/**
 * Returns true if the shortcut is a critical OS-reserved combo (copy/paste/quit/switch)
 * that should not be hijacked as a global hotkey.
 */
export function isReservedSystemShortcut(raw: string, os: OsKind = detectOs()): boolean {
  const key = normalizeShortcutKey(raw);
  if (!key) return false;
  return os === "macos"
    ? RESERVED_MAC_SHORTCUTS.has(key)
    : RESERVED_WIN_LINUX_SHORTCUTS.has(key);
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
