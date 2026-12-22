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

#[cfg(target_os = "macos")]
extern "C" {
    fn transshotx_macos_vision_ocr(
        rgba: *const u8,
        width: u32,
        height: u32,
    ) -> *mut std::os::raw::c_char;
    fn transshotx_free_cstring(ptr: *mut std::os::raw::c_char);
}

pub fn recognize_rgba(rgba: &RgbaImage) -> OcrResult {
    #[cfg(target_os = "macos")]
    {
        let lines = recognize_macos_vision(rgba);
        return build_ocr_result("Apple Vision OCR", lines);
    }

    #[cfg(target_os = "windows")]
    {
        let lines = recognize_windows_winrt(rgba);
        return build_ocr_result("Windows OCR", lines);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let lines = recognize_linux_tesseract(rgba);
        return build_ocr_result("Tesseract OCR", lines);
    }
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
fn recognize_windows_winrt(rgba: &RgbaImage) -> Vec<OcrLine> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let tmp_path = std::env::temp_dir().join(format!("transshotx_ocr_{}.png", uuid::Uuid::new_v4()));
    if rgba.save(&tmp_path).is_err() {
        return Vec::new();
    }
    let w = rgba.width() as f64;
    let h = rgba.height() as f64;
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
  $out += [PSCustomObject]@{{
    text = $line.Text
    x = $minX / {w}
    y = $minY / {h}
    w = ($maxX - $minX) / {w}
    h = ($maxY - $minY) / {h}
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
    if stdout.starts_with('{') {
        serde_json::from_str::<OcrLine>(&stdout)
            .map(|l| vec![l])
            .unwrap_or_default()
    } else {
        serde_json::from_str::<Vec<OcrLine>>(&stdout).unwrap_or_default()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn recognize_linux_tesseract(rgba: &RgbaImage) -> Vec<OcrLine> {
    use std::collections::BTreeMap;
    use std::process::Command;

    let tmp_path = std::env::temp_dir().join(format!("transshotx_ocr_{}.png", uuid::Uuid::new_v4()));
    if rgba.save(&tmp_path).is_err() {
        return Vec::new();
    }
    let img_w = rgba.width() as f64;
    let img_h = rgba.height() as f64;

    let output = Command::new("tesseract")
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
