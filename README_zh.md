<div align="center">

<img src="public/app-icon.png" width="108" height="108" alt="TransShotX Logo" />

# TransShotX

**极速跨平台开源截图 · 离线高精度 OCR · 0 图片 Token AI 原位译图与修图**

[![Release](https://img.shields.io/github/v/release/luopc1218/TransShotX?style=flat-square&color=2563eb&label=Release)](https://github.com/luopc1218/TransShotX/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/luopc1218/TransShotX/total?style=flat-square&color=0891b2&label=Downloads)](https://github.com/luopc1218/TransShotX/releases)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square)](#下载与安装)
[![Tauri v2](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-f97316?style=flat-square)](#技术栈)
[![License](https://img.shields.io/github/license/luopc1218/TransShotX?style=flat-square&color=10b981)](./LICENSE)

[English](./README.md) · **简体中文** · [日本語](./README_ja.md)

[✨ 功能亮点](#核心特性) · [🖼️ 界面预览](#界面预览) · [📦 下载安装](#下载与安装) · [⌨️ 快捷键](#快捷键一览) · [🤖 AI 与 OCR](#ocr-引擎与-ai-配置) · [🛠️ 本地开发](#本地开发与构建)

</div>

---

**TransShotX** 是一款基于 **Tauri v2 (Rust) + React 19 + TypeScript** 构建的轻量级开源桌面截图与 AI 识图翻译工具。macOS 安装包仅 **~5.9 MB**，Windows 安装包**内置纯离线 RapidOCR 引擎**，零进程注入、不触发反作弊，兼顾日常办公与游戏无打扰体验。

> 💡 **可纯截图使用**：支持在「通用设置」中一键关闭 AI 模式，隐藏所有 AI 入口，作为极致轻量的现代跨平台截图、长截图、贴图与离线 OCR 工具使用。

---

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/region-capture.jpg" alt="区域截图与涂鸦工具栏" />
      <br />
      <sub><b>120fps 跨屏区域截图与标注工具栏</b>（矩形 / 箭头 / 画笔 / 文字 / 智能去底打码）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/scroll-capture.jpg" alt="实时滚动长截图" />
      <br />
      <sub><b>实时滚动长截图</b>（保留暗色遮罩与外描边，自然滚动自动拼接，双击完成复制）</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/ai-workspace.jpg" alt="AI 原位译图与像素修图" />
      <br />
      <sub><b>AI 译图 / 像素修图分栏工作台</b>（支持 25%~500% 缩放平移、多轮追问与原位替换）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/color-magnifier.jpg" alt="像素放大镜与取色" />
      <br />
      <sub><b>120fps 像素级放大镜与 HEX 取色</b>（框选前按 <code>C</code> 一键复制色值）</sub>
    </td>
  </tr>
</table>

---

## 下载与安装

前往 [**GitHub Releases 最新版本页面**](https://github.com/luopc1218/TransShotX/releases/latest) 下载对应平台安装包（安装后支持在「设置 → 通用」内**一键自动更新**）：

| 操作系统 | 推荐安装包 | 体积 | 内置离线 OCR | 备注 |
| :--- | :--- | :---: | :--- | :--- |
| **macOS** (Apple Silicon) | [`TransShotX_*_aarch64.dmg`](https://github.com/luopc1218/TransShotX/releases/latest) | ~5.9 MB | **Apple Vision OCR**（系统原生） | 首次打开见下方解除拦截命令 |
| **Windows x64** (推荐) | [`TransShotX_*_x64-setup.exe`](https://github.com/luopc1218/TransShotX/releases/latest) | ~22.6 MB | **RapidOCR (PaddleOCR)** + WinRT | **纯离线开箱即用，免装 Python** |
| **Windows x64** (MSI) | [`TransShotX_*_x64_en-US.msi`](https://github.com/luopc1218/TransShotX/releases/latest) | ~25.9 MB | **RapidOCR (PaddleOCR)** + WinRT | 适合企业 / 静默部署 |
| **Linux** (Debian / Ubuntu) | [`TransShotX_*_amd64.deb`](https://github.com/luopc1218/TransShotX/releases/latest) | ~4.9 MB | RapidOCR / Tesseract | 支持 Wayland PipeWire & X11 |
| **Linux** (Fedora / RHEL) | [`TransShotX-*.x86_64.rpm`](https://github.com/luopc1218/TransShotX/releases/latest) | ~4.9 MB | RapidOCR / Tesseract | RPM 安装包 |
| **Linux** (通用便携版) | [`TransShotX_*_amd64.AppImage`](https://github.com/luopc1218/TransShotX/releases/latest) | ~79.8 MB | RapidOCR / Tesseract | 赋予执行权限后双击即用 |

### macOS 首次安装提示「已损坏」？
由于开源免费版未购买苹果 $99/年 公证证书，macOS Gatekeeper 会对下载的应用添加隔离属性。拖入「应用程序（Applications）」后在终端执行一行命令即可正常打开：

```bash
xattr -cr /Applications/TransShotX.app
```

> **macOS 更新提示**：更新版本后如果系统设置里显示已勾选录屏权限但仍无法截屏，可在「设置 → 通用 → 系统授权状态」中点击 **「重置权限记录」** 一键清理旧签名记录后重新勾选即可。

---

## 核心特性

### 1. 极致跟手的跨屏截图与标注
- **零动画瞬时响应**：窗口预热 + 禁用系统过渡动画（Windows `DWMWA_TRANSITIONS_FORCEDISABLED` / macOS `NSWindowAnimationBehaviorNone`）+ 零拷贝共享帧，按下快捷键瞬时全屏铺满。
- **混合 DPI 多显示器原生支持**：统一全局坐标无缝兼容不同缩放比与异形排列显示器，支持光标自动切屏聚焦、热插拔自动清理、以及辅助窗口与 Toast 跟随当前活跃屏幕。
- **可选「真冻屏」模式**：默认透明直透追求极速响应，可在通用设置中按需开启「截图时冻结当前画面」，方便截取视频、动画或悬浮菜单。
- **CleanShot X 风格窗口捕捉**：框选前按 `Space` 即可按前后 Z-Order 智能高亮任意应用窗口，单击锁定。
- **实时滚动长截图**：框选后点击「长截图」，保留暗色遮罩与外描边，自然滚动页面即可后台 O(1) 实时拼接；默认拦截点击、滚轮自动穿透，**双击区域直接复制到剪贴板**。
- **像素放大镜 & 取色**：120fps 微图块实时放大，按 `C` 直接复制准星处 `#HEX` 色值。
- **丰富涂鸦与智能去底打码**：矩形、箭头、自由画笔、**原地多行文字标注**、高斯模糊 / 像素马赛克（自动抠除纯色背景，只打码文字主体），完整支持 **`⌘+Z` / `Ctrl+Z` 撤销**与重做。
- **Snipaste 风格悬浮贴图 & 静默一键保存**：原位无边框置顶贴图支持等比例缩放；保存直接以时间戳 PNG 写入指定目录（默认桌面）。

### 2. 0 图片 Token「本地 OCR + AI 纯文本原位译图」
- **速度与成本双重碾压**：先通过本地离线 OCR 提取文本与精确坐标 → 仅发送纯文本给对话模型翻译（成本降低数百倍、约 1 秒完成、兼容 DeepSeek / Qwen 等纯文本模型）→ 本地 1:1 原分辨率采样背景色并渲染高清译文回填，0 乱码不失真。
- **独立离线 OCR 分栏窗**：非 AI 场景直接提取文字，左侧原图支持 25%~500% 缩放对照，右侧支持自由划选部分复制、一键合并换行、一键复制全部。
- **AI 像素修图（高级可选）**：独立配置生图模型，对接 **Google Gemini 图像编辑**与 **OpenAI 图像编辑接口**，支持去水印、清晰度提升、艺术字重绘与多轮迭代修图。
- **全局快速 AI 对话 & 临时文本翻译**：独立快捷键随时呼出，60fps 平滑流式输出。

### 3. 隐私优先（BYOK）与现代原生体验
- **零预置账号与密钥**：自主配置 **OpenAI 兼容协议**（DeepSeek / Qwen / Ollama 等）、**Google Gemini 原生协议** 或 **Anthropic Claude 原生协议**；支持多选能力标签（对话 / 视觉 / 生图）、自动拉取模型与高级参数配置。
- **智能快捷键录制与冲突保护**：录制期间自动屏蔽所有现有全局快捷键防误触，自动检测应用内重复快捷键并支持一键覆盖，拦截系统保留键并高亮提示系统级占用冲突。
- **全局网络代理与高可靠设计**：支持系统 / 直连 / 自定义（HTTP / HTTPS / SOCKS5）代理、单实例防多开、配置原子写入、自动轮转的错误日志记录（支持设置页一键打开目录）、一键清空初始化与多款跨平台提示音（含系统默认提示音）。
- **多语言 & 低干扰设计**：内置 **跟随系统 / 简体中文 / English / 日本語** 实时切换；亮色 / 暗色 / 跟随系统主题；开机静默自启；macOS 动态菜单栏策略（无窗口时不占 Dock，有窗口时兼容调度中心与 `⌘+Tab`）。

---

## OCR 引擎与 AI 配置

可在「首次引导页」或「设置 → 通用 → OCR 加速模式」中自由切换：
- **开启 OCR 加速模式（推荐）**：本地 OCR 提字 + AI 纯文本翻译，速度快、成本极低；
- **关闭 OCR 加速模式**：直接将截图发送给视觉大模型识图翻译，适合手写体或极端艺术字。

| OCR 引擎 | 适用平台 | 优点 | 缺点 |
| :--- | :--- | :--- | :--- |
| **Apple Vision OCR** | macOS（内置） | 极速（~80ms）、零体积、中英日混排高精度 | 仅限 macOS |
| **RapidOCR (PaddleOCR)** | Windows（**已内置**）/ macOS / Linux | 离线精度天花板，中英日混排、暗色界面、游戏字体极强，100% 离线 | 单次 CPU 推理约 0.2~0.5 秒 |
| **Windows WinRT OCR** | Windows（系统内置） | 零体积免安装（已内置 2× 放大与暗色反色增强） | 小字与复杂背景弱于 RapidOCR |
| **Tesseract OCR** | 全平台（可选） | 开源经典，纯白底英文文档稳定 | 需手动安装字库，中文效果较弱 |

---

## 快捷键一览

### 全局快捷键（支持在设置中点击录制或单项清空）

| 功能 | macOS 默认 | Windows / Linux 默认 |
| :--- | :---: | :---: |
| 自定义区域截图 | `⌘ + ⌥ + A` | `Alt + Shift + A` |
| 全屏截图 | `⌘ + ⌥ + F` | `Alt + Shift + F` |
| 快速 AI 对话 | `⌘ + ⌥ + C` | `Alt + Shift + C` |
| 临时文本翻译框 | `⌘ + ⌥ + T` | `Alt + Shift + T` |

### 框选界面快捷操作

| 操作 | 说明 |
| :--- | :--- |
| `C` | 复制准星像素的 `#HEX` 色值并退出 |
| `Space`（空格） | 切换窗口捕捉模式（悬停高亮任意窗口，点击锁定） |
| 拖拽四角 / 四边 | 实时调整选区大小（支持跨屏） |
| 方向键 / `Shift + 方向键` | 1px / 10px 微调选区位置 |
| 双击选区 / `Enter` | 直接复制到剪贴板并退出（长截图模式下同样生效） |
| `⌘ + Z` / `Ctrl + Z` | 撤销涂鸦 / 文字标注 |
| `⌘ + ⇧ + Z` / `Ctrl + Y` | 重做涂鸦 / 文字标注 |
| `Esc` | 立即退出截屏（编辑文字标注时优先取消当前文字输入） |
| 右键 | 快速取消截屏 |

---

## 技术栈

- **桌面壳与系统底层**：[Tauri v2](https://v2.tauri.app/) + Rust（`xcap`、`arboard`、`reqwest`、`image`、macOS Objective-C Vision / CoreGraphics / AppKit 桥接、Win32 / DWM / WinMM API）
- **前端界面**：React 19 + TypeScript + Tailwind CSS v4 + Vite 6 + Lucide Icons
- **离线 OCR**：macOS Apple Vision / Windows 内置 `RapidOCR-json` (ONNX Runtime) & WinRT OCR / Linux RapidOCR & Tesseract

---

## 本地开发与构建

```bash
# 1. 克隆仓库
git clone https://github.com/luopc1218/TransShotX.git
cd TransShotX

# 2. 安装前端依赖（推荐 pnpm）
pnpm install

# 3. 启动开发环境
pnpm tauri dev

# 4. 构建本地安装包
pnpm tauri build
```

> **Linux 编译依赖（Ubuntu 24.04+）**：
> ```bash
> sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libxcb1-dev libxcb-render0-dev libxcb-shape0-dev libxcb-xfixes0-dev libpipewire-0.3-dev libclang-dev libdbus-1-dev libgbm-dev libdrm-dev
> ```

---

## License

[MIT](./LICENSE) © TransShotX Contributors
