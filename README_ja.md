<div align="center">

<img src="public/app-icon.png" width="108" height="108" alt="TransShotX Logo" />

# TransShotX

**超高速クロスプラットフォーム OSS スクリーンショット · 高精度オフライン OCR · 画像トークン 0 の AI 画像内翻訳＆画像編集**

[![Release](https://img.shields.io/github/v/release/luopc1218/TransShotX?style=flat-square&color=2563eb&label=Release)](https://github.com/luopc1218/TransShotX/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/luopc1218/TransShotX/total?style=flat-square&color=0891b2&label=Downloads)](https://github.com/luopc1218/TransShotX/releases)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square)](#ダウンロードとインストール)
[![Tauri v2](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-f97316?style=flat-square)](#技術スタック)
[![License](https://img.shields.io/github/license/luopc1218/TransShotX?style=flat-square&color=10b981)](./LICENSE)

[English](./README.md) · [简体中文](./README_zh.md) · **日本語**

[✨ 主な機能](#主な機能) · [🖼️ プレビュー](#プレビュー) · [📦 ダウンロード](#ダウンロードとインストール) · [⌨️ ショートカット](#ショートカット一覧) · [🤖 AI と OCR](#ocr-エンジンと-ai-設定) · [🛠️ 開発とビルド](#ローカル開発とビルド)

</div>

---

**TransShotX** は **Tauri v2 (Rust) + React 19 + TypeScript** で構築された軽量オープンソースのスクリーンショット・オフライン OCR・AI 翻訳デスクトップアプリです。macOS インストーラーはわずか **約 5.9 MB**、Windows 版には**完全オフライン動作の RapidOCR エンジンを標準内蔵**。プロセスインジェクションを行わずアンチチートにも干渉しないため、普段の作業からゲーム中まで快適に使えます。

> 💡 **純粋なスクリーンショットツールとしても利用可能**：「一般設定」から AI モードをワンクリックでオフにすると AI 関連の UI がすべて非表示になり、超軽量なスクリーンショット・スクロール撮影・付箋ピン留め・オフライン OCR ツールとして使えます。

---

## プレビュー

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/region-capture.jpg" alt="範囲キャプチャと注釈ツールバー" />
      <br />
      <sub><b>120fps マルチモニター範囲キャプチャ＆注釈ツールバー</b>（矩形 / 矢印 / ブラシ / テキスト / 背景自動抜きモザイク）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/scroll-capture.jpg" alt="リアルタイムスクロールキャプチャ" />
      <br />
      <sub><b>リアルタイム・スクロール長キャプチャ</b>（暗色マスクと外枠を維持したまま自動結合、ダブルクリックで即コピー）</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/ai-workspace.jpg" alt="AI 画像内翻訳と画像編集" />
      <br />
      <sub><b>AI 翻訳 / ピクセル画像編集ワークスペース</b>（25%〜500% ズーム＆パン、追加質問、元位置への翻訳上書き）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/color-magnifier.jpg" alt="ピクセル拡大鏡とカラーピッカー" />
      <br />
      <sub><b>120fps ピクセル拡大鏡＆HEX カラーピッカー</b>（ドラッグ前に <code>C</code> キーで HEX 色コードを即コピー）</sub>
    </td>
  </tr>
</table>

---

## ダウンロードとインストール

[**GitHub Releases 最新版ページ**](https://github.com/luopc1218/TransShotX/releases/latest) からお使いの OS 向けパッケージをダウンロードしてください（インストール後は「設定 → 一般」から**ワンクリック自動アップデート**に対応）：

| OS | 推奨パッケージ | サイズ | 内蔵オフライン OCR | 備考 |
| :--- | :--- | :---: | :--- | :--- |
| **macOS** (Apple Silicon) | [`TransShotX_*_aarch64.dmg`](https://github.com/luopc1218/TransShotX/releases/latest) | 約 5.9 MB | **Apple Vision OCR**（OS 標準） | 初回起動時は下記コマンドを参照 |
| **Windows x64**（推奨） | [`TransShotX_*_x64-setup.exe`](https://github.com/luopc1218/TransShotX/releases/latest) | 約 22.6 MB | **RapidOCR (PaddleOCR)** + WinRT | **完全オフライン・Python 不要ですぐ利用可能** |
| **Windows x64** (MSI) | [`TransShotX_*_x64_en-US.msi`](https://github.com/luopc1218/TransShotX/releases/latest) | 約 25.9 MB | **RapidOCR (PaddleOCR)** + WinRT | 企業・サイレント展開向け |
| **Linux** (Debian / Ubuntu) | [`TransShotX_*_amd64.deb`](https://github.com/luopc1218/TransShotX/releases/latest) | 約 4.9 MB | RapidOCR / Tesseract | Wayland PipeWire & X11 対応 |
| **Linux** (Fedora / RHEL) | [`TransShotX-*.x86_64.rpm`](https://github.com/luopc1218/TransShotX/releases/latest) | 約 4.9 MB | RapidOCR / Tesseract | RPM パッケージ |
| **Linux**（ポータブル） | [`TransShotX_*_amd64.AppImage`](https://github.com/luopc1218/TransShotX/releases/latest) | 約 79.8 MB | RapidOCR / Tesseract | 実行権限を付与してそのまま起動 |

### macOS で初回起動時に「壊れているため開けません」と表示される場合
無料のオープンソース版は有料の Apple 公証証明書（年額 $99）を使用していないため、Gatekeeper の検疫属性が付与されます。`Applications` フォルダへ移動後、ターミナルで以下を実行してください：

```bash
xattr -cr /Applications/TransShotX.app
```

> **macOS アップデート時のヒント**：アップデート後、システム設定で「画面収録」がオンになっているのに撮影できない場合は、「設定 → 一般」の **「権限をリセット」** をクリックして古い未署名エントリを消去し、再度オンにしてください。

---

## 主な機能

### 1. 遅延ゼロのマルチモニター撮影＆注釈
- **アニメーションなしの即時応答**：オーバーレイの事前ウォームアップ、OS 標準のウィンドウ表示アニメーション無効化（`DWMWA_TRANSITIONS_FORCEDISABLED` / `NSWindowAnimationBehaviorNone`）、ゼロコピー共有により、ショートカット押下と同時に全画面へ即展開。
- **混在 DPI マルチモニター完全対応**：異なるスケーリングや縦横混在レイアウトでも継ぎ目なく範囲選択可能。カーソル追従フォーカス、モニター着脱時の自動クリーンアップ、アクティブモニターへの通知・ウィンドウ配置に対応。
- **選択式の画面フリーズモード**：通常は高速な透過モードで動作し、動画やホバーメニューを撮りたい場合は設定から「キャプチャ時に画面をフリーズ」を有効化できます。
- **CleanShot X 風ウィンドウ自動選択**：ドラッグ前に `Space` キーを押すと Z オーダー順にウィンドウをハイライトし、クリックで即ロック。
- **リアルタイム・スクロール撮影**：自然なスクロールに合わせて O(1) でリアルタイム結合。**ダブルクリック**で完了＆クリップボードへ即コピー。
- **120fps ピクセル拡大鏡＆スポイト**：クロスヘア位置の `#HEX` カラーコードを `C` キー一発でコピー。
- **豊富な注釈＆背景自動抜きモザイク**：矩形、矢印、フリーハンド、**その場での複数行テキスト入力**、ガウスぼかし／ピクセルモザイク（均一な背景を自動で抜いて文字本体だけを隠蔽）、`⌘+Z` / `Ctrl+Z` の Undo・Redo に完全対応。
- **Snipaste 風ピン留め＆サイレント保存**：枠なし最前面表示・比率維持リサイズ対応の付箋ピン留め、ダイアログなしのワンクリック PNG 保存。

### 2. 画像トークン 0 の「ローカル OCR + AI テキスト画像内翻訳」
- **圧倒的な速度と低コスト**：ローカルのオフライン OCR で文字と座標を抽出 → テキストのみを LLM へ送信して翻訳（コスト数百分の 1、約 1 秒で完了、DeepSeek / Qwen などのテキスト専用モデルにも対応）→ 元の背景色をサンプリングして高解像度な翻訳テキストを元位置に美しく描画。
- **オフライン OCR 専用スプリット画面**：左側に 25%〜500% ズーム可能な元画像、右側に自由選択・改行結合・全コピー可能な抽出テキストを表示。
- **AI ピクセル画像編集（オプション）**：**Google Gemini 画像編集**および **OpenAI 画像編集 API** に対応し、透かし除去・高精細化・文字の自然な再描画が可能。
- **クイック AI チャット＆クイック翻訳**：グローバルショートカットからいつでも呼び出せ、60fps の滑らかなストリーミング表示に対応。

### 3. プライバシー重視（BYOK）と洗練されたネイティブ体験
- **完全 BYOK（自分の API Key を利用）**：**OpenAI 互換**（DeepSeek / Qwen / Ollama など）、**Google Gemini ネイティブ**、**Anthropic Claude ネイティブ**に対応。モデル一覧の自動取得、能力タグ、各種パラメータ調整が可能。
- **スマートなショートカット設定**：設定中は既存のグローバルショートカットを自動停止して誤作動を防止。アプリ内重複の検知とワンクリック上書き、OS 予約キーの保護、他アプリとの登録競合表示に対応。
- **プロキシ・エラーログ・高信頼性**：システム／ダイレクト／カスタム（HTTP・HTTPS・SOCKS5）プロキシ、多重起動防止（シングルインスタンス）、設定ファイルのアトミック書き込み、2MB 自動ローテーション付きエラーログ（設定からフォルダを直接開ける）、ワンクリック初期化、システム標準を含むネイティブ効果音に対応。
- **多言語＆低干渉 UI**：**システムに従う / English / 简体中文 / 日本語**の即時切替、ライト／ダーク／システムテーマ、ログイン時サイレント自動起動、macOS 動的メニューバー制御に対応。

---

## OCR エンジンと AI 設定

「初回ガイド」または「設定 → 一般 → OCR 高速化モード」からいつでも切り替え可能です：
- **OCR 高速化オン（推奨）**：ローカル OCR ＋ テキスト翻訳モデルで高速・超低コスト。
- **OCR 高速化オフ**：スクリーンショット画像をそのままビジョンモデルへ送信（手書き文字や特殊な装飾文字に最適）。

| OCR エンジン | 対応 OS | 長所 | 短所 |
| :--- | :--- | :--- | :--- |
| **Apple Vision OCR** | macOS（標準内蔵） | 超高速（約 80ms）、追加容量ゼロ、日中英混在に高精度 | macOS 専用 |
| **RapidOCR (PaddleOCR)** | Windows（**内蔵済み**）/ macOS / Linux | 最高峰のオフライン精度。日中英混在・ダーク UI・ゲームフォントに非常に強い | CPU 推論 1 回あたり約 0.2〜0.5 秒 |
| **Windows WinRT OCR** | Windows（OS 標準） | 追加容量ゼロ（2 倍拡大＆ダーク反転補正を内蔵） | 小さい文字や複雑な背景は RapidOCR に劣る |
| **Tesseract OCR** | 全 OS（任意） | 定番のオープンソース OCR。白背景の英文に安定 | 言語データの手動導入が必要、日本語精度は低め |

---

## ショートカット一覧

### グローバルショートカット（設定画面でクリック録音・個別クリア可能）

| 機能 | macOS デフォルト | Windows / Linux デフォルト |
| :--- | :---: | :---: |
| 範囲キャプチャ | `⌘ + ⌥ + A` | `Alt + Shift + A` |
| 全画面キャプチャ | `⌘ + ⌥ + F` | `Alt + Shift + F` |
| クイック AI チャット | `⌘ + ⌥ + C` | `Alt + Shift + C` |
| クイックテキスト翻訳 | `⌘ + ⌥ + T` | `Alt + Shift + T` |

### キャプチャ画面の操作

| キー / 操作 | 動作 |
| :--- | :--- |
| `C` | クロスヘア位置の `#HEX` カラーコードをコピーして終了 |
| `Space` | ウィンドウ捕捉モード切替（ホバーで強調表示、クリックで確定） |
| 四隅・四辺ドラッグ | 選択範囲のサイズ調整（モニター跨ぎ対応） |
| 矢印キー / `Shift + 矢印` | 選択範囲を 1px / 10px 単位で微調整 |
| ダブルクリック / `Enter` | クリップボードへコピーして終了（スクロール撮影中も有効） |
| `⌘ + Z` / `Ctrl + Z` | 注釈を元に戻す（Undo） |
| `⌘ + ⇧ + Z` / `Ctrl + Y` | 注釈をやり直す（Redo） |
| `Esc` | キャプチャ終了（テキスト入力中は入力キャンセルを優先） |
| 右クリック | 即時キャンセル |

---

## 技術スタック

- **デスクトップコア＆ネイティブ連携**：[Tauri v2](https://v2.tauri.app/) + Rust（`xcap`、`arboard`、`reqwest`、`image`、macOS Objective-C Vision / CoreGraphics / AppKit ブリッジ、Win32 / DWM / WinMM API）
- **フロントエンド**：React 19 + TypeScript + Tailwind CSS v4 + Vite 6 + Lucide Icons
- **オフライン OCR**：macOS Apple Vision / Windows 内蔵 `RapidOCR-json` (ONNX Runtime) & WinRT OCR / Linux RapidOCR & Tesseract

---

## ローカル開発とビルド

```bash
# 1. リポジトリをクローン
git clone https://github.com/luopc1218/TransShotX.git
cd TransShotX

# 2. フロントエンド依存関係をインストール（pnpm 推奨）
pnpm install

# 3. 開発サーバーを起動
pnpm tauri dev

# 4. 本番パッケージをビルド
pnpm tauri build
```

> **Linux ビルド依存パッケージ（Ubuntu 24.04+）**：
> ```bash
> sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libxcb1-dev libxcb-render0-dev libxcb-shape0-dev libxcb-xfixes0-dev libpipewire-0.3-dev libclang-dev libdbus-1-dev libgbm-dev libdrm-dev
> ```

---

## License

[MIT](./LICENSE) © TransShotX Contributors
