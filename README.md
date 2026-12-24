<div align="center">

<img src="public/app-icon.png" width="108" height="108" alt="TransShotX Logo" />

# TransShotX

**Ultra-Fast Cross-Platform Open-Source Screenshot · Offline High-Accuracy OCR · Zero-Image-Token AI In-Place Translation & Image Editing**

[![Release](https://img.shields.io/github/v/release/luopc1218/TransShotX?style=flat-square&color=2563eb&label=Release)](https://github.com/luopc1218/TransShotX/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/luopc1218/TransShotX/total?style=flat-square&color=0891b2&label=Downloads)](https://github.com/luopc1218/TransShotX/releases)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square)](#download--installation)
[![Tauri v2](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-f97316?style=flat-square)](#tech-stack)
[![License](https://img.shields.io/github/license/luopc1218/TransShotX?style=flat-square&color=10b981)](./LICENSE)

**English** · [简体中文](./README_zh.md) · [日本語](./README_ja.md)

[✨ Features](#key-features) · [🖼️ Previews](#previews) · [📦 Download](#download--installation) · [⌨️ Shortcuts](#shortcuts) · [🤖 AI & OCR](#ocr-engines--ai-configuration) · [🛠️ Development](#local-development--build)

</div>

---

**TransShotX** is a lightweight, open-source cross-platform screenshot, offline OCR, and AI translation desktop app built with **Tauri v2 (Rust) + React 19 + TypeScript**. The macOS installer is only **~5.9 MB**, and the Windows installer **bundles a 100% offline RapidOCR engine out of the box** — zero process injection, anti-cheat friendly, designed for both daily productivity and uninterrupted gaming.

> 💡 **Pure Screenshot Mode**: Toggle off **AI Mode** with one click in *General Settings* to hide all AI entries and use TransShotX as an ultra-lightweight modern screenshot, scrolling capture, floating pin, and offline OCR tool.

---

## Previews

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/region-capture.jpg" alt="Region Capture & Annotation Toolbar" />
      <br />
      <sub><b>120fps Cross-Monitor Region Capture & Annotations</b> (Rect / Arrow / Brush / Text / Smart Redaction)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/scroll-capture.jpg" alt="Live Scrolling Capture" />
      <br />
      <sub><b>Live Scrolling Capture</b> (Dim mask & outer border preserved, auto-stitch on natural scroll, double-click to copy)</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/ai-workspace.jpg" alt="AI In-Place Translation & Image Editing" />
      <br />
      <sub><b>AI Translation / Image Editing Split Workspace</b> (25%–500% zoom & pan, multi-turn Q&A, in-place overlay)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/color-magnifier.jpg" alt="Pixel Magnifier & Color Picker" />
      <br />
      <sub><b>120fps Pixel Magnifier & HEX Color Picker</b> (Press <code>C</code> before dragging to copy HEX color)</sub>
    </td>
  </tr>
</table>

---

## Download & Installation

Download the installer for your platform from [**GitHub Releases (Latest)**](https://github.com/luopc1218/TransShotX/releases/latest) (supports **1-click in-app auto-updates** under *Settings → General*):

| OS | Recommended Installer | Size | Built-in Offline OCR | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **macOS** (Apple Silicon) | [`TransShotX_*_aarch64.dmg`](https://github.com/luopc1218/TransShotX/releases/latest) | ~5.9 MB | **Apple Vision OCR** (Native) | See Gatekeeper command below |
| **Windows x64** (Recommended) | [`TransShotX_*_x64-setup.exe`](https://github.com/luopc1218/TransShotX/releases/latest) | ~22.6 MB | **RapidOCR (PaddleOCR)** + WinRT | **100% offline out of the box, no Python required** |
| **Windows x64** (MSI) | [`TransShotX_*_x64_en-US.msi`](https://github.com/luopc1218/TransShotX/releases/latest) | ~25.9 MB | **RapidOCR (PaddleOCR)** + WinRT | Ideal for enterprise / silent deployment |
| **Linux** (Debian / Ubuntu) | [`TransShotX_*_amd64.deb`](https://github.com/luopc1218/TransShotX/releases/latest) | ~4.9 MB | RapidOCR / Tesseract | Supports Wayland PipeWire & X11 |
| **Linux** (Fedora / RHEL) | [`TransShotX-*.x86_64.rpm`](https://github.com/luopc1218/TransShotX/releases/latest) | ~4.9 MB | RapidOCR / Tesseract | RPM package |
| **Linux** (Portable) | [`TransShotX_*_amd64.AppImage`](https://github.com/luopc1218/TransShotX/releases/latest) | ~79.8 MB | RapidOCR / Tesseract | Mark executable and run directly |

### macOS "App is damaged" on first launch?
Because this open-source build is not notarized with a paid Apple Developer certificate ($99/yr), macOS Gatekeeper quarantines downloaded apps. After dragging **TransShotX** into `Applications`, run:

```bash
xattr -cr /Applications/TransShotX.app
```

> **Tip for macOS updates**: If macOS shows Screen Recording as checked after updating yet capture fails, click **"Reset Permission"** in *Settings → General* to clear the stale unsigned TCC entry and re-enable it cleanly.

---

## Key Features

### 1. Instant Cross-Monitor Capture & Annotations
- **Zero-Latency Hotkey Response**: Pre-warmed per-monitor overlays with OS transition animations disabled (`DWMWA_TRANSITIONS_FORCEDISABLED` / `NSWindowAnimationBehaviorNone`) and zero-copy pixel sharing for instant fullscreen response.
- **Mixed-DPI Multi-Monitor Support**: Unified global desktop coordinates across heterogeneous & mixed-DPI displays, automatic cursor-following focus, hot-plug monitor cleanup, and active-monitor placement for auxiliary windows & toasts.
- **Optional Freeze-Screen Mode**: Keep overlays transparent for maximum speed by default, or enable *Freeze screen while capturing* in Settings for videos, animations, and hover menus.
- **CleanShot X-Style Window Capture**: Press `Space` before dragging to highlight any visible window in Z-order and click to lock.
- **Live Scrolling Capture**: Keep the dim mask & outer border around your region, scroll naturally while O(1) background stitching runs in real time, and **double-click** to finish and copy directly to clipboard.
- **120fps Pixel Magnifier & Color Picker**: Press `C` to copy the exact `#HEX` color under the crosshair.
- **Rich Annotations & Smart Background-Knockout Redaction**: Rectangles, arrows, freehand brush, **inline multi-line text**, Gaussian blur & pixel mosaic (automatically knocks out uniform backgrounds to redact foreground text only), with full `⌘+Z` / `Ctrl+Z` undo & redo.
- **Snipaste-Style Floating Pins & Silent Save**: Pin frameless always-on-top images in place with proportional resizing, or save timestamped PNGs directly to your folder with one click.

### 2. Zero-Image-Token Local OCR + In-Place AI Translation
- **Fast & Cost-Effective**: Extracts text and exact bounding boxes locally via offline OCR → sends plain text only to your LLM (hundreds of times cheaper, ~1s latency, works with text-only models like DeepSeek / Qwen) → samples local background colors and renders crisp translated text back onto the original resolution image.
- **Dedicated Offline OCR Split View**: Inspect the original image (25%–500% zoom) alongside selectable extracted text with one-click line merging and copy.
- **AI Pixel Image Editing (Optional)**: Connect **Google Gemini Image Editing** or **OpenAI Image Editing** models for watermark removal, upscaling, stylized text redrawing, and multi-turn edits.
- **Global Quick AI Chat & Quick Text Translate**: Summon anywhere via global hotkeys with 60fps smooth streaming output.

### 3. Privacy-First (BYOK) & Polished Native UX
- **Bring Your Own Key**: Supports **OpenAI-compatible** (DeepSeek / Qwen / Ollama / etc.), **Google Gemini native**, and **Anthropic Claude native** APIs with model fetching, capability tags (Chat / Vision / Image Gen), and custom parameters.
- **Smart Shortcut Recording**: Automatically pauses existing global hotkeys while recording, detects internal duplicates with 1-click override, blocks reserved system combos, and highlights OS-level registration conflicts.
- **Global Proxy, Error Logs & Reliability**: System / Direct / Custom (HTTP / HTTPS / SOCKS5) proxy, single-instance guard, atomic config writes, auto-rotated error logs (openable from Settings), 1-click factory reset, and distinct cross-platform notification sounds (including System Default).
- **Multilingual & Low-Distraction**: Real-time **Follow System / English / 简体中文 / 日本語** switching, Light / Dark / System themes, silent launch at login, and dynamic macOS menu-bar activation policy.

---

## OCR Engines & AI Configuration

Switch freely in the **Onboarding Wizard** or *Settings → General → OCR Acceleration*:
- **OCR Acceleration ON (Recommended)**: Local OCR + plain-text AI translation — fast and ultra-low cost.
- **OCR Acceleration OFF**: Sends the screenshot directly to a Vision LLM — ideal for handwriting or heavy stylized typography.

| OCR Engine | Platforms | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **Apple Vision OCR** | macOS (Built-in) | Blazing fast (~80ms), zero bundle overhead, high CJK/Latin accuracy | macOS only |
| **RapidOCR (PaddleOCR)** | Windows (**Bundled**) / macOS / Linux | Top-tier offline accuracy for CJK/English, dark UIs, and game fonts | ~0.2–0.5s per CPU inference |
| **Windows WinRT OCR** | Windows (Built-in) | Zero install size (enhanced with 2× upscale & dark-mode inversion) | Weaker than RapidOCR on small/complex text |
| **Tesseract OCR** | Cross-platform (Optional) | Classic open-source engine, solid on clean black-on-white English | Manual language packs, weaker CJK accuracy |

---

## Shortcuts

### Global Shortcuts (Click to Record / Clear in Settings)

| Action | macOS Default | Windows / Linux Default |
| :--- | :---: | :---: |
| Region Capture | `⌘ + ⌥ + A` | `Alt + Shift + A` |
| Fullscreen Capture | `⌘ + ⌥ + F` | `Alt + Shift + F` |
| Quick AI Chat | `⌘ + ⌥ + C` | `Alt + Shift + C` |
| Quick Text Translate | `⌘ + ⌥ + T` | `Alt + Shift + T` |

### Selection Overlay Controls

| Key / Action | Behavior |
| :--- | :--- |
| `C` | Copy `#HEX` color under crosshair and exit |
| `Space` | Toggle Window Capture mode (hover to highlight, click to lock) |
| Drag corners / edges | Resize selection freely (including across monitors) |
| Arrow keys / `Shift + Arrows` | Nudge selection by 1px / 10px |
| Double-click / `Enter` | Copy selection to clipboard and exit (works in scrolling capture too) |
| `⌘ + Z` / `Ctrl + Z` | Undo annotation |
| `⌘ + ⇧ + Z` / `Ctrl + Y` | Redo annotation |
| `Esc` | Exit capture (cancels active text input first if typing) |
| Right-click | Cancel capture immediately |

---

## Tech Stack

- **Desktop Core & Native Bridges**: [Tauri v2](https://v2.tauri.app/) + Rust (`xcap`, `arboard`, `reqwest`, `image`, macOS Objective-C Vision / CoreGraphics / AppKit bridges, Win32 / DWM / WinMM APIs)
- **Frontend UI**: React 19 + TypeScript + Tailwind CSS v4 + Vite 6 + Lucide Icons
- **Offline OCR**: macOS Apple Vision / Windows bundled `RapidOCR-json` (ONNX Runtime) & WinRT OCR / Linux RapidOCR & Tesseract

---

## Local Development & Build

```bash
# 1. Clone the repository
git clone https://github.com/luopc1218/TransShotX.git
cd TransShotX

# 2. Install frontend dependencies (pnpm recommended)
pnpm install

# 3. Start development server
pnpm tauri dev

# 4. Build production bundles
pnpm tauri build
```

> **Linux build dependencies (Ubuntu 24.04+)**:
> ```bash
> sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libxcb1-dev libxcb-render0-dev libxcb-shape0-dev libxcb-xfixes0-dev libpipewire-0.3-dev libclang-dev libdbus-1-dev libgbm-dev libdrm-dev
> ```

---

## License

[MIT](./LICENSE) © TransShotX Contributors
