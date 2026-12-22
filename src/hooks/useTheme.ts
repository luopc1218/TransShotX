import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppConfig, ThemeMode } from "../types";

export function applyDomTheme(mode: ThemeMode) {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = mode === "dark" || (mode === "system" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
}

export function useThemeSync() {
  useEffect(() => {
    let currentMode: ThemeMode = "system";

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      if (currentMode === "system") {
        applyDomTheme("system");
      }
    };
    mq.addEventListener("change", onSystemChange);

    invoke<AppConfig>("get_config")
      .then((cfg) => {
        currentMode = cfg.theme || "system";
        applyDomTheme(currentMode);
      })
      .catch(() => applyDomTheme("system"));

    let unlisten: (() => void) | null = null;
    listen<AppConfig>("config-updated", (event) => {
      currentMode = event.payload.theme || "system";
      applyDomTheme(currentMode);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      mq.removeEventListener("change", onSystemChange);
      if (unlisten) unlisten();
    };
  }, []);
}
