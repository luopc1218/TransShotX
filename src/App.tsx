import React from "react";
import { OverlayWindow } from "./windows/OverlayWindow";
import { PinWindow } from "./windows/PinWindow";
import { StickyPinWindow } from "./windows/StickyPinWindow";
import { QuickTranslateWindow } from "./windows/QuickTranslateWindow";
import { QuickChatWindow } from "./windows/QuickChatWindow";
import { ToastWindow } from "./windows/ToastWindow";
import { OcrResultWindow } from "./windows/OcrResultWindow";
import { SettingsWindow } from "./windows/SettingsWindow";
import { PermissionGate } from "./components/PermissionGate";
import { useThemeSync } from "./hooks/useTheme";

export const App: React.FC = () => {
  useThemeSync();
  const params = new URLSearchParams(window.location.search);
  const winType = params.get("window") || "settings";

  switch (winType) {
    case "overlay":
      return <OverlayWindow />;
    case "pin":
      return (
        <PinWindow
          imageId={params.get("id") || ""}
          autoTranslate={params.get("auto") === "1"}
        />
      );
    case "sticky":
      return <StickyPinWindow imageId={params.get("id") || ""} />;
    case "quick-translate":
      return <QuickTranslateWindow />;
    case "quick-chat":
      return <QuickChatWindow />;
    case "toast":
      return <ToastWindow />;
    case "ocr-result":
      return <OcrResultWindow />;
    default:
      return (
        <PermissionGate>
          <SettingsWindow />
        </PermissionGate>
      );
  }
};

export default App;
