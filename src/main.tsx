import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import "./index.css";

// Forward uncaught frontend runtime errors & promise rejections to the persistent backend error log
window.addEventListener("error", (event) => {
  const loc = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : "";
  const detail = event.error?.stack || event.message || "Unknown window error";
  void invoke("write_frontend_error_log", {
    scope: "window.error",
    message: loc ? `${loc} | ${detail}` : String(detail),
  }).catch(() => {});
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  const detail =
    reason instanceof Error
      ? reason.stack || reason.message
      : typeof reason === "string"
        ? reason
        : JSON.stringify(reason);
  void invoke("write_frontend_error_log", {
    scope: "unhandledrejection",
    message: detail || "Unknown promise rejection",
  }).catch(() => {});
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
