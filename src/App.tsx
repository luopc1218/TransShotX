import React, { Suspense, lazy } from "react";
import { useThemeSync } from "./hooks/useTheme";
import { I18nProvider } from "./i18n";

const OverlayWindow = lazy(() =>
  import("./windows/OverlayWindow").then((m) => ({ default: m.OverlayWindow }))
);
const PinWindow = lazy(() =>
  import("./windows/PinWindow").then((m) => ({ default: m.PinWindow }))
);
const StickyPinWindow = lazy(() =>
  import("./windows/StickyPinWindow").then((m) => ({ default: m.StickyPinWindow }))
);
const QuickTranslateWindow = lazy(() =>
  import("./windows/QuickTranslateWindow").then((m) => ({ default: m.QuickTranslateWindow }))
);
const QuickChatWindow = lazy(() =>
  import("./windows/QuickChatWindow").then((m) => ({ default: m.QuickChatWindow }))
);
const ToastWindow = lazy(() =>
  import("./windows/ToastWindow").then((m) => ({ default: m.ToastWindow }))
);
const OcrResultWindow = lazy(() =>
  import("./windows/OcrResultWindow").then((m) => ({ default: m.OcrResultWindow }))
);
const ScrollHudWindow = lazy(() =>
  import("./windows/ScrollHudWindow").then((m) => ({ default: m.ScrollHudWindow }))
);
const SettingsWindow = lazy(() =>
  import("./windows/SettingsWindow").then((m) => ({ default: m.SettingsWindow }))
);
const PermissionGate = lazy(() =>
  import("./components/PermissionGate").then((m) => ({ default: m.PermissionGate }))
);

export const App: React.FC = () => {
  useThemeSync();
  const params = new URLSearchParams(window.location.search);
  const winType = params.get("window") || "settings";

  const content = (() => {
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
      case "scroll-hud":
        return <ScrollHudWindow />;
      default:
        return (
          <PermissionGate>
            <SettingsWindow />
          </PermissionGate>
        );
    }
  })();

  return (
    <I18nProvider>
      <Suspense fallback={null}>{content}</Suspense>
    </I18nProvider>
  );
};

export default App;
