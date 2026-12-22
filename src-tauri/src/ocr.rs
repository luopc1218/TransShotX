use image::RgbaImage;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrBlock {
    pub id: usize,
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub line_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrResult {
    pub engine: String,
    pub full_text: String,
    pub blocks: Vec<OcrBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrEngineOption {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub recommended: bool,
    pub note: String,
}

fn command_exists(bin: &str) -> bool {
    use std::process::{Command, Stdio};
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new("where")
            .creation_flags(CREATE_NO_WINDOW)
            .arg(bin)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new("which")
            .arg(bin)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

fn has_python_rapidocr() -> bool {
    use std::process::{Command, Stdio};
    let py = if command_exists("python3") {
        "python3"
    } else if command_exists("python") {
        "python"
    } else {
        return false;
    };
    let mut cmd = Command::new(py);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-c", "import rapidocr_onnxruntime"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn has_rapidocr() -> bool {
    command_exists("rapidocr-json") || command_exists("RapidOCR-json") || has_python_rapidocr()
}

/// Return the list of industry-standard OCR engines supported on the current OS, with live availability.
pub fn list_available_engines() -> Vec<OcrEngineOption> {
    let tesseract_ok = command_exists("tesseract");
    let rapidocr_ok = has_rapidocr();

    #[cfg(target_os = "macos")]
    {
        vec![
            OcrEngineOption {
                id: "auto".into(),
                name: "Auto (Apple Vision)".into(),
                available: true,
                recommended: true,
                note: "系统内置高精度引擎".into(),
            },
            OcrEngineOption {
                id: "apple_vision".into(),
                name: "Apple Vision OCR".into(),
                available: true,
                recommended: true,
                note: "macOS 原生神经引擎，中英日混排高精度".into(),
            },
            OcrEngineOption {
                id: "rapidocr".into(),
                name: "RapidOCR (PaddleOCR v4)".into(),
                available: rapidocr_ok,
                recommended: false,
                note: if rapidocr_ok {
                    "已检测到 RapidOCR".into()
                } else {
                    "需安装 pip install rapidocr-onnxruntime".into()
                },
            },
            OcrEngineOption {
                id: "tesseract".into(),
                name: "Tesseract OCR".into(),
                available: tesseract_ok,
                recommended: false,
                note: if tesseract_ok {
                    "已检测到 Tesseract".into()
                } else {
                    "需 brew install tesseract".into()
                },
            },
        ]
    }

    #[cfg(target_os = "windows")]
    {
        vec![
            OcrEngineOption {
                id: "auto".into(),
                name: if rapidocr_ok {
                    "Auto (RapidOCR)".into()
                } else {
                    "Auto (Windows OCR)".into()
                },
                available: true,
                recommended: true,
                note: if rapidocr_ok {
                    "优先使用 RapidOCR (PaddleOCR)".into()
                } else {
                    "使用系统内置 Windows WinRT OCR".into()
                },
            },
            OcrEngineOption {
                id: "windows_winrt".into(),
                name: "Windows WinRT OCR".into(),
                available: true,
                recommended: !rapidocr_ok,
                note: "系统内置免安装（已含 2× 放大与暗色反色增强）".into(),
            },
            OcrEngineOption {
                id: "rapidocr".into(),
                name: "RapidOCR (PaddleOCR v4)".into(),
                available: rapidocr_ok,
                recommended: rapidocr_ok,
                note: if rapidocr_ok {
                    "已就绪，中英日混排与游戏文字高精度".into()
                } else {
                    "推荐：pip install rapidocr-onnxruntime 或安装 rapidocr-json".into()
                },
            },
            OcrEngineOption {
                id: "tesseract".into(),
                name: "Tesseract OCR".into(),
                available: tesseract_ok,
                recommended: false,
                note: if tesseract_ok {
                    "已检测到 Tesseract".into()
                } else {
                    "需安装 Tesseract 并加入 PATH".into()
                },
            },
        ]
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        vec![
            OcrEngineOption {
                id: "auto".into(),
                name: if rapidocr_ok {
                    "Auto (RapidOCR)".into()
                } else {
                    "Auto (Tesseract)".into()
                },
                available: rapidocr_ok || tesseract_ok,
                recommended: true,
                note: "自动选择当前系统最佳本地 OCR".into(),
            },
            OcrEngineOption {
                id: "rapidocr".into(),
                name: "RapidOCR (PaddleOCR v4)".into(),
                available: rapidocr_ok,
                recommended: rapidocr_ok,
                note: if rapidocr_ok {
                    "已检测到 RapidOCR".into()
                } else {
                    "需 pip install rapidocr-onnxruntime".into()
                },
            },
            OcrEngineOption {
                id: "tesseract".into(),
                name: "Tesseract OCR".into(),
                available: tesseract_ok,
                recommended: !rapidocr_ok,
                note: if tesseract_ok {
                    "已检测到 Tesseract".into()
                } else {
                    "需安装 tesseract-ocr".into()
                },
            },
        ]
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn transshotx_macos_vision_ocr(
        rgba: *const u8,
        width: u32,
        height: u32,
    ) -> *mut std::os::raw::c_char;
    fn transshotx_free_cstring(ptr: *mut std::os::raw::c_char);
}

pub fn recognize_rgba_with_engine(rgba: &RgbaImage, engine_pref: &str) -> OcrResult {
    match engine_pref {
        "rapidocr" => {
            let lines = recognize_rapidocr(rgba);
            if !lines.is_empty() {
                return build_ocr_result("RapidOCR (PaddleOCR)", lines);
            }
        }
        "tesseract" => {
            let lines = recognize_tesseract(rgba);
            if !lines.is_empty() {
                return build_ocr_result("Tesseract OCR", lines);
            }
        }
        #[cfg(target_os = "macos")]
        "apple_vision" => {
            let lines = recognize_macos_vision(rgba);
            return build_ocr_result("Apple Vision OCR", lines);
        }
        #[cfg(target_os = "windows")]
        "windows_winrt" => {
            let lines = recognize_windows_winrt(rgba);
            return build_ocr_result("Windows OCR", lines);
        }
        _ => {}
    }

    // Auto / fallback to platform best available engine
    #[cfg(target_os = "macos")]
    {
        let lines = recognize_macos_vision(rgba);
        build_ocr_result("Apple Vision OCR", lines)
    }

    #[cfg(target_os = "windows")]
    {
        if engine_pref == "auto" && has_rapidocr() {
            let lines = recognize_rapidocr(rgba);
            if !lines.is_empty() {
                return build_ocr_result("RapidOCR (PaddleOCR)", lines);
            }
        }
        let lines = recognize_windows_winrt(rgba);
        build_ocr_result("Windows OCR", lines)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if engine_pref == "auto" && has_rapidocr() {
            let lines = recognize_rapidocr(rgba);
            if !lines.is_empty() {
                return build_ocr_result("RapidOCR (PaddleOCR)", lines);
            }
        }
        let lines = recognize_tesseract(rgba);
        build_ocr_result("Tesseract OCR", lines)
    }
}

/// Cross-platform RapidOCR (PaddleOCR v4 ONNX) runner via local Python `rapidocr_onnxruntime`
fn recognize_rapidocr(rgba: &RgbaImage) -> Vec<OcrLine> {
    use std::process::Command;

    let py = if command_exists("python3") {
        "python3"
    } else if command_exists("python") {
        "python"
    } else {
        return Vec::new();
    };

    let tmp_path = std::env::temp_dir().join(format!("transshotx_rocr_{}.png", uuid::Uuid::new_v4()));
    let Ok(png_bytes) = crate::capture::encode_fast_png(rgba) else {
        return Vec::new();
    };
    if std::fs::write(&tmp_path, &png_bytes).is_err() {
        return Vec::new();
    }
    let w = rgba.width().max(1) as f64;
    let h = rgba.height().max(1) as f64;
    let path_str = tmp_path.to_string_lossy().replace('\\', "\\\\").replace('\'', "\\'");

    let py_code = format!(
        "import json, sys; from rapidocr_onnxruntime import RapidOCR; \
         ocr = RapidOCR(); res, _ = ocr('{path_str}'); \
         out = []; \
         [out.append({{'text': str(item[1]), \
           'x': min(p[0] for p in item[0])/{w}, 'y': min(p[1] for p in item[0])/{h}, \
           'w': (max(p[0] for p in item[0])-min(p[0] for p in item[0]))/{w}, \
           'h': (max(p[1] for p in item[0])-min(p[1] for p in item[0]))/{h}, \
           'confidence': float(item[2])}}) for item in (res or [])]; \
         print(json.dumps(out, ensure_ascii=False))"
    );

    let mut cmd = Command::new(py);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd.env("PYTHONIOENCODING", "utf-8").args(["-c", &py_code]).output();
    let _ = std::fs::remove_file(&tmp_path);

    let Ok(out) = output else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    serde_json::from_str::<Vec<OcrLine>>(&stdout).unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn recognize_macos_vision(rgba: &RgbaImage) -> Vec<OcrLine> {
    let raw = rgba.as_raw();
    let ptr = unsafe { transshotx_macos_vision_ocr(raw.as_ptr(), rgba.width(), rgba.height()) };
    if ptr.is_null() {
        return Vec::new();
    }
    let json_str = unsafe {
        let s = std::ffi::CStr::from_ptr(ptr)
            .to_string_lossy()
            .into_owned();
        transshotx_free_cstring(ptr);
        s
    };
    serde_json::from_str::<Vec<OcrLine>>(&json_str).unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn is_cjk_or_punct(ch: char) -> bool {
    let cp = ch as u32;
    (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0x3000..=0x303F).contains(&cp)
        || (0x3040..=0x30FF).contains(&cp)
        || (0xFF00..=0xFFEF).contains(&cp)
        || (0xAC00..=0xD7AF).contains(&cp)
}

/// Remove bogus spaces inserted between every CJK character by Windows WinRT OcrEngine
/// while preserving normal spaces between ASCII/Latin words.
#[cfg(target_os = "windows")]
fn clean_winrt_cjk_spaces(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    for i in 0..chars.len() {
        if chars[i] == ' ' {
            let prev = if i > 0 { Some(chars[i - 1]) } else { None };
            let next = if i + 1 < chars.len() { Some(chars[i + 1]) } else { None };
            if matches!((prev, next), (Some(p), Some(n)) if is_cjk_or_punct(p) || is_cjk_or_punct(n))
            {
                continue;
            }
        }
        out.push(chars[i]);
    }
    out
}

/// PowerToys-grade image preprocessing for Windows WinRT OcrEngine:
/// 1) Auto-invert dark-mode screenshots (WinRT is much more accurate on dark-on-light text)
/// 2) 2x high-quality upscale for small crops/text (< 1600px)
/// 3) 24px solid border padding so characters near edges are never dropped
#[cfg(target_os = "windows")]
fn preprocess_for_windows_ocr(rgba: &RgbaImage) -> (RgbaImage, f64, f64, f64) {
    let orig_w = rgba.width().max(1);
    let orig_h = rgba.height().max(1);

    // Estimate average luminance on a fast 16x16 grid
    let step_x = (orig_w / 16).max(1);
    let step_y = (orig_h / 16).max(1);
    let mut sum_luma = 0.0f64;
    let mut count = 0u32;
    let mut y = 0;
    while y < orig_h {
        let mut x = 0;
        while x < orig_w {
            let p = rgba.get_pixel(x, y);
            sum_luma += 0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64;
            count += 1;
            x += step_x;
        }
        y += step_y;
    }
    let dark_bg = count > 0 && (sum_luma / count as f64) < 105.0;

    let max_dim = orig_w.max(orig_h);
    let scale: f64 = if max_dim < 1300 {
        2.0
    } else if max_dim < 1800 {
        1.5
    } else {
        1.0
    };
    let scaled_w = ((orig_w as f64 * scale).round() as u32).min(2600).max(1);
    let scaled_h = ((orig_h as f64 * scale).round() as u32).min(2600).max(1);

    let mut work = if scaled_w != orig_w || scaled_h != orig_h {
        image::imageops::resize(rgba, scaled_w, scaled_h, image::imageops::FilterType::CatmullRom)
    } else {
        rgba.clone()
    };

    if dark_bg {
        for p in work.pixels_mut() {
            p[0] = 255 - p[0];
            p[1] = 255 - p[1];
            p[2] = 255 - p[2];
        }
    }

    let pad: u32 = 24;
    let mut padded = RgbaImage::from_pixel(
        scaled_w + pad * 2,
        scaled_h + pad * 2,
        image::Rgba([255, 255, 255, 255]),
    );
    image::imageops::overlay(&mut padded, &work, pad as i64, pad as i64);
    (padded, pad as f64, scaled_w as f64, scaled_h as f64)
}

#[cfg(target_os = "windows")]
fn recognize_windows_winrt(rgba: &RgbaImage) -> Vec<OcrLine> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let (prepared, pad, scaled_w, scaled_h) = preprocess_for_windows_ocr(rgba);
    let tmp_path = std::env::temp_dir().join(format!("transshotx_ocr_{}.png", uuid::Uuid::new_v4()));
    let Ok(png_bytes) = crate::capture::encode_fast_png(&prepared) else {
        return Vec::new();
    };
    if std::fs::write(&tmp_path, &png_bytes).is_err() {
        return Vec::new();
    }
    let path_str = tmp_path.to_string_lossy().replace('\'', "''");

    let script = format!(
        r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]
function Await($op, $type) {{
  $m = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' }})[0]
  $task = $m.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait()
  return $task.Result
}}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('{path_str}')) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) {{
  $langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  if ($langs.Count -gt 0) {{
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langs[0])
  }}
}}
if (-not $engine) {{ exit 0 }}
$res = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
$out = @()
foreach ($line in $res.Lines) {{
  $minX = 1e9; $minY = 1e9; $maxX = 0; $maxY = 0
  foreach ($word in $line.Words) {{
    $r = $word.BoundingRect
    if ($r.X -lt $minX) {{ $minX = $r.X }}
    if ($r.Y -lt $minY) {{ $minY = $r.Y }}
    if (($r.X + $r.Width) -gt $maxX) {{ $maxX = $r.X + $r.Width }}
    if (($r.Y + $r.Height) -gt $maxY) {{ $maxY = $r.Y + $r.Height }}
  }}
  $nx = [Math]::Max(0.0, ($minX - {pad}) / {scaled_w})
  $ny = [Math]::Max(0.0, ($minY - {pad}) / {scaled_h})
  $nw = [Math]::Min(1.0 - $nx, ($maxX - $minX) / {scaled_w})
  $nh = [Math]::Min(1.0 - $ny, ($maxY - $minY) / {scaled_h})
  $out += [PSCustomObject]@{{
    text = $line.Text
    x = $nx
    y = $ny
    w = $nw
    h = $nh
    confidence = 1.0
  }}
}}
$out | ConvertTo-Json -Compress
"#
    );

    let output = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output();
    let _ = std::fs::remove_file(&tmp_path);

    let Ok(out) = output else {
        return Vec::new();
    };
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if stdout.is_empty() {
        return Vec::new();
    }
    let mut lines: Vec<OcrLine> = if stdout.starts_with('{') {
        serde_json::from_str::<OcrLine>(&stdout)
            .map(|l| vec![l])
            .unwrap_or_default()
    } else {
        serde_json::from_str::<Vec<OcrLine>>(&stdout).unwrap_or_default()
    };
    for line in &mut lines {
        line.text = clean_winrt_cjk_spaces(&line.text);
    }
    lines
}

fn recognize_tesseract(rgba: &RgbaImage) -> Vec<OcrLine> {
    use std::collections::BTreeMap;
    use std::process::Command;

    let tmp_path = std::env::temp_dir().join(format!("transshotx_ocr_{}.png", uuid::Uuid::new_v4()));
    let Ok(png_bytes) = crate::capture::encode_fast_png(rgba) else {
        return Vec::new();
    };
    if std::fs::write(&tmp_path, &png_bytes).is_err() {
        return Vec::new();
    }
    let img_w = rgba.width().max(1) as f64;
    let img_h = rgba.height().max(1) as f64;

    let mut cmd = Command::new("tesseract");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .arg(&tmp_path)
        .arg("stdout")
        .args(["--psm", "3", "tsv"])
        .output();
    let _ = std::fs::remove_file(&tmp_path);

    let Ok(out) = output else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }

    let tsv = String::from_utf8_lossy(&out.stdout);
    let mut grouped: BTreeMap<(i32, i32, i32), Vec<(f64, f64, f64, f64, String)>> = BTreeMap::new();
    for line in tsv.lines().skip(1) {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        let text = cols[11].trim();
        if text.is_empty() {
            continue;
        }
        let block = cols[2].parse::<i32>().unwrap_or(0);
        let par = cols[3].parse::<i32>().unwrap_or(0);
        let ln = cols[4].parse::<i32>().unwrap_or(0);
        let left = cols[6].parse::<f64>().unwrap_or(0.0);
        let top = cols[7].parse::<f64>().unwrap_or(0.0);
        let w = cols[8].parse::<f64>().unwrap_or(0.0);
        let h = cols[9].parse::<f64>().unwrap_or(0.0);
        grouped
            .entry((block, par, ln))
            .or_default()
            .push((left, top, w, h, text.to_string()));
    }

    grouped
        .into_values()
        .map(|words| {
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = 0.0_f64;
            let mut max_y = 0.0_f64;
            let mut texts = Vec::with_capacity(words.len());
            for (x, y, w, h, t) in words {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x + w);
                max_y = max_y.max(y + h);
                texts.push(t);
            }
            OcrLine {
                text: texts.join(" "),
                x: (min_x / img_w).clamp(0.0, 1.0),
                y: (min_y / img_h).clamp(0.0, 1.0),
                w: ((max_x - min_x) / img_w).clamp(0.0, 1.0),
                h: ((max_y - min_y) / img_h).clamp(0.0, 1.0),
                confidence: 1.0,
            }
        })
        .collect()
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

fn join_lines_smart(a: &str, b: &str) -> String {
    let a_trim = a.trim_end();
    let b_trim = b.trim_start();
    if a_trim.is_empty() {
        return b_trim.to_string();
    }
    if b_trim.is_empty() {
        return a_trim.to_string();
    }
    let last_cjk = a_trim.chars().last().map(is_cjk).unwrap_or(false);
    let first_cjk = b_trim.chars().next().map(is_cjk).unwrap_or(false);
    if last_cjk && first_cjk {
        format!("{a_trim}{b_trim}")
    } else if a_trim.ends_with('-') && !a_trim.ends_with("--") {
        format!("{}{}", &a_trim[..a_trim.len() - 1], b_trim)
    } else {
        format!("{a_trim} {b_trim}")
    }
}

fn build_ocr_result(engine: &str, mut lines: Vec<OcrLine>) -> OcrResult {
    lines.retain(|l| !l.text.trim().is_empty() && l.w > 0.0 && l.h > 0.0);

    // Sort top-to-bottom, then left-to-right for lines on the same visual row
    lines.sort_by(|a, b| {
        let same_row = (a.y - b.y).abs() < a.h.min(b.h) * 0.45;
        if same_row {
            a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal)
        } else {
            a.y.partial_cmp(&b.y).unwrap_or(std::cmp::Ordering::Equal)
        }
    });

    // Merge consecutive lines belonging to the same logical paragraph/block
    let mut blocks: Vec<OcrBlock> = Vec::new();
    for line in lines {
        let mut merged = false;
        if let Some(last) = blocks.last_mut() {
            let avg_line_h = (last.h / last.line_count.max(1) as f64 + line.h) * 0.5;
            let last_bottom = last.y + last.h;
            let v_gap = line.y - last_bottom;

            let overlap_left = last.x.max(line.x);
            let overlap_right = (last.x + last.w).min(line.x + line.w);
            let h_overlap = (overlap_right - overlap_left).max(0.0);
            let min_w = last.w.min(line.w).max(1e-6);

            let height_ratio = (last.h / last.line_count.max(1) as f64) / line.h.max(1e-6);
            let similar_font_size = (0.62..=1.60).contains(&height_ratio);
            let close_vertically = v_gap >= -avg_line_h * 0.35 && v_gap <= avg_line_h * 0.85;
            let aligned_horizontally =
                h_overlap / min_w >= 0.35 || (last.x - line.x).abs() <= avg_line_h * 1.8;

            if similar_font_size && close_vertically && aligned_horizontally {
                let new_x = last.x.min(line.x);
                let new_y = last.y.min(line.y);
                let new_r = (last.x + last.w).max(line.x + line.w);
                let new_b = last_bottom.max(line.y + line.h);
                last.x = new_x;
                last.y = new_y;
                last.w = new_r - new_x;
                last.h = new_b - new_y;
                last.text = join_lines_smart(&last.text, &line.text);
                last.line_count += 1;
                merged = true;
            }
        }

        if !merged {
            blocks.push(OcrBlock {
                id: blocks.len(),
                text: line.text.trim().to_string(),
                x: line.x.clamp(0.0, 1.0),
                y: line.y.clamp(0.0, 1.0),
                w: line.w.clamp(0.0, 1.0),
                h: line.h.clamp(0.0, 1.0),
                line_count: 1,
            });
        }
    }

    let full_text = blocks
        .iter()
        .map(|b| b.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");

    OcrResult {
        engine: engine.to_string(),
        full_text,
        blocks,
    }
}
