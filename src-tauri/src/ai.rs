use crate::config::{AiProfile, GlossaryPreset, ProviderType};
use crate::ocr::OcrBlock;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

const GEMINI_DEFAULT_BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta";
const ANTHROPIC_DEFAULT_BASE_URL: &str = "https://api.anthropic.com/v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiStreamRequest {
    pub request_id: String,
    pub window_label: String,
    pub profile_id: Option<String>,
    pub preset_id: Option<String>,
    pub image_id: Option<String>,
    pub text: Option<String>,
    pub target_language: String,
    pub mode: String, // "ocr_translate" | "text_translate" | "qa"
    pub history: Vec<ChatMessage>,
}

#[derive(Debug, Clone, Serialize)]
struct StreamChunkEvent {
    request_id: String,
    delta: String,
}

#[derive(Debug, Clone, Serialize)]
struct StreamDoneEvent {
    request_id: String,
}

#[derive(Debug, Clone, Serialize)]
struct StreamErrorEvent {
    request_id: String,
    error: String,
}

/// Drain complete `\n`-delimited lines from a raw byte buffer so multi-byte UTF-8 characters
/// (CJK / Emoji) split across TCP chunks are NEVER corrupted into U+FFFD replacement chars.
fn drain_sse_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
        let raw: Vec<u8> = buf.drain(..=pos).collect();
        let line = String::from_utf8_lossy(&raw).trim().to_string();
        lines.push(line);
    }
    lines
}

fn flush_remaining_sse_line(buf: &mut Vec<u8>) -> Option<String> {
    if buf.is_empty() {
        return None;
    }
    let raw = std::mem::take(buf);
    let line = String::from_utf8_lossy(&raw).trim().to_string();
    if line.is_empty() {
        None
    } else {
        Some(line)
    }
}

fn normalize_gemini_base(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        GEMINI_DEFAULT_BASE_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

fn normalize_gemini_model(model: &str) -> String {
    model.trim().trim_start_matches("models/").to_string()
}

fn build_system_prompt(
    mode: &str,
    target_language: &str,
    preset: Option<&GlossaryPreset>,
) -> String {
    let base_prompt = preset
        .map(|p| p.system_prompt.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("你是一个精准、高效的 AI 识别与翻译助手。");

    let glossary_block = preset
        .filter(|p| !p.glossary_terms.trim().is_empty())
        .map(|p| format!("\n\n【专有名词 / 术语表（请优先遵循）】\n{}", p.glossary_terms.trim()))
        .unwrap_or_default();

    match mode {
        "ocr_translate" => format!(
            "{base_prompt}{glossary_block}\n\n请完成以下任务：\n1. 准确识别图片中的主要文字内容。\n2. 将其自然、准确地翻译为【{target_language}】。\n\n输出格式要求（简洁清晰，使用 Markdown）：\n### 译文\n<直接给出高质量译文>\n\n### 原文\n<识别出的原始文字>\n\n如果图片中没有可识别文字，请简要描述画面内容并说明未检测到文字。"
        ),
        "text_translate" => format!(
            "{base_prompt}{glossary_block}\n\n请将用户提供的文本精准、地道地翻译为【{target_language}】。直接输出译文，不要添加多余的开场白；若原文已经是目标语言，请自动翻译为英文。"
        ),
        "chat" => format!(
            "{base_prompt}{glossary_block}\n\n请作为用户的桌面 AI 助手，给出清晰、准确、简洁的回答。"
        ),
        _ => format!(
            "{base_prompt}{glossary_block}\n\n你正在基于当前的截图/翻译结果回答用户的临时追问。请结合上下文给出准确、精炼、有帮助的中文回答（除非用户要求其他语言）。"
        ),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiImageEditRequest {
    pub profile_id: Option<String>,
    pub image_id: String,
    pub source_image_base64: Option<String>,
    pub prompt: String,
    pub target_language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiImageEditResult {
    pub image_data_url: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InplaceTranslateRequest {
    pub profile_id: Option<String>,
    pub preset_id: Option<String>,
    pub image_id: String,
    pub target_language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslatedOcrBlock {
    pub id: usize,
    pub original: String,
    pub translated: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub line_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InplaceTranslateResult {
    pub engine: String,
    pub blocks: Vec<TranslatedOcrBlock>,
    pub full_ocr_text: String,
    pub full_translated_text: String,
}

fn build_ocr_translate_user_prompt(target_language: &str, ocr_text: Option<&str>) -> String {
    if let Some(ocr) = ocr_text.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        format!(
            "以下是从截图中通过高精度本地 OCR 提取的原文，请将其精准、自然地翻译为【{target_language}】（自动整理合理的段落换行与标点）：\n\n---\n{ocr}\n---"
        )
    } else {
        format!("请识别这张截图中的文字并翻译为{target_language}。")
    }
}

pub async fn run_ai_image_edit(
    profile: &AiProfile,
    png_base64: &str,
    prompt: &str,
    ocr_text: Option<&str>,
) -> Result<AiImageEditResult, String> {
    if profile.model.trim().is_empty() {
        return Err("尚未配置模型名称，请在设置中填写支持图像编辑的模型（如 gemini-2.5-flash-image 或 gpt-image-1）。".into());
    }
    if profile.api_key.trim().is_empty()
        && !profile.base_url.contains("127.0.0.1")
        && !profile.base_url.contains("localhost")
    {
        return Err("尚未配置 API Key，请前往「设置 → AI 模型 & Key」填写。".into());
    }

    let final_prompt = if let Some(ocr) = ocr_text.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        format!(
            "{prompt}\n\n[OCR Reference Text extracted from this image — use this exact wording to avoid misreading small text]:\n{ocr}"
        )
    } else {
        prompt.to_string()
    };

    let timeout_secs = profile.timeout_secs.unwrap_or(90).clamp(10, 300);
    let client = crate::config::build_http_client(timeout_secs)?;

    match profile.provider {
        ProviderType::Gemini => {
            let base = normalize_gemini_base(&profile.base_url);
            let model = normalize_gemini_model(&profile.model);
            let key = profile.api_key.trim();
            let url = format!("{base}/models/{model}:generateContent?key={key}");
            let body = json!({
                "contents": [{
                    "role": "user",
                    "parts": [
                        { "text": final_prompt },
                        { "inlineData": { "mimeType": "image/png", "data": png_base64 } }
                    ]
                }],
                "generationConfig": {
                    "responseModalities": ["TEXT", "IMAGE"]
                }
            });

            let resp = client
                .post(&url)
                .header("x-goog-api-key", key)
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Gemini 修图请求失败: {e}"))?;

            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Gemini API 错误 ({status}): {}", truncate_err(&text)));
            }

            let v: Value = serde_json::from_str(&text)
                .map_err(|e| format!("解析 Gemini 响应失败: {e}"))?;

            let mut note_parts: Vec<String> = Vec::new();
            let mut image_data_url: Option<String> = None;

            if let Some(parts) = v["candidates"][0]["content"]["parts"].as_array() {
                for p in parts {
                    if p["thought"].as_bool() == Some(true) {
                        continue;
                    }
                    if let Some(t) = p["text"].as_str() {
                        if !t.trim().is_empty() {
                            note_parts.push(t.trim().to_string());
                        }
                    }
                    let inline = if p["inlineData"].is_object() {
                        &p["inlineData"]
                    } else {
                        &p["inline_data"]
                    };
                    if let Some(data) = inline["data"].as_str() {
                        let mime = inline["mimeType"]
                            .as_str()
                            .or_else(|| inline["mime_type"].as_str())
                            .unwrap_or("image/png");
                        image_data_url = Some(format!("data:{mime};base64,{data}"));
                    }
                }
            }

            match image_data_url {
                Some(url) => Ok(AiImageEditResult {
                    image_data_url: url,
                    note: note_parts.join("\n"),
                }),
                None => Err(format!(
                    "当前模型 ({model}) 仅返回了文本而未输出图片。请在设置中切换为支持图像生成/编辑的模型（例如 gemini-2.5-flash-image）。{}",
                    if note_parts.is_empty() {
                        String::new()
                    } else {
                        format!("\n模型回复：{}", note_parts.join(" "))
                    }
                )),
            }
        }
        ProviderType::OpenaiCompatible => {
            // Try OpenAI chat/completions with image_url or /images/edits
            let base = profile.base_url.trim().trim_end_matches('/');
            if base.is_empty() {
                return Err("尚未配置 Base URL".into());
            }
            let url = format!("{base}/images/edits");
            let img_bytes = base64::engine::general_purpose::STANDARD
                .decode(png_base64)
                .map_err(|e| format!("图像编码失败: {e}"))?;

            let part = reqwest::multipart::Part::bytes(img_bytes)
                .file_name("screenshot.png")
                .mime_str("image/png")
                .map_err(|e| format!("Multipart error: {e}"))?;

            let form = reqwest::multipart::Form::new()
                .text("model", profile.model.trim().to_string())
                .text("prompt", final_prompt)
                .text("response_format", "b64_json")
                .part("image", part);

            let mut req = client.post(&url).multipart(form);
            if !profile.api_key.trim().is_empty() {
                req = req.bearer_auth(profile.api_key.trim());
            }

            let resp = req.send().await.map_err(|e| format!("修图请求失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("图像编辑接口返回错误 ({status}): {}", truncate_err(&text)));
            }

            let v: Value = serde_json::from_str(&text)
                .map_err(|e| format!("解析响应失败: {e}"))?;

            if let Some(b64) = v["data"][0]["b64_json"].as_str() {
                return Ok(AiImageEditResult {
                    image_data_url: format!("data:image/png;base64,{b64}"),
                    note: String::new(),
                });
            }
            if let Some(img_url) = v["data"][0]["url"].as_str() {
                return Ok(AiImageEditResult {
                    image_data_url: img_url.to_string(),
                    note: String::new(),
                });
            }
            Err("模型未返回图片数据，请确认所选模型支持图像编辑（如 gpt-image-1）。".into())
        }
        ProviderType::Anthropic => {
            Err("Anthropic Claude 暂不支持直接输出编辑后的图片，请切换至 Google Gemini（如 gemini-2.5-flash-image）或 OpenAI 图像编辑模型。".into())
        }
    }
}

pub async fn fetch_models(profile: &AiProfile) -> Result<Vec<String>, String> {
    if profile.api_key.trim().is_empty()
        && !profile.base_url.contains("127.0.0.1")
        && !profile.base_url.contains("localhost")
    {
        return Err("请先填写 API Key".into());
    }

    let client = crate::config::build_http_client(15)?;

    match profile.provider {
        ProviderType::OpenaiCompatible => {
            let base = profile.base_url.trim().trim_end_matches('/');
            if base.is_empty() {
                return Err("请先填写 Base URL".into());
            }
            let url = format!("{base}/models");
            let mut req = client.get(&url);
            if !profile.api_key.trim().is_empty() {
                req = req.bearer_auth(profile.api_key.trim());
            }
            let resp = req.send().await.map_err(|e| format!("拉取失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", truncate_err(&text)));
            }
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| format!("解析模型列表失败: {e}"))?;
            let mut models: Vec<String> = v["data"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| item["id"].as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            models.sort();
            Ok(models)
        }
        ProviderType::Gemini => {
            let base = normalize_gemini_base(&profile.base_url);
            let key = profile.api_key.trim();
            let url = format!("{base}/models?pageSize=100&key={key}");
            let resp = client
                .get(&url)
                .header("x-goog-api-key", key)
                .send()
                .await
                .map_err(|e| format!("拉取失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", truncate_err(&text)));
            }
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| format!("解析模型列表失败: {e}"))?;
            let mut models: Vec<String> = v["models"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| {
                            item["name"]
                                .as_str()
                                .map(|s| s.trim_start_matches("models/").to_string())
                        })
                        .filter(|name| name.contains("gemini") || name.contains("imagen"))
                        .collect()
                })
                .unwrap_or_default();
            models.sort();
            Ok(models)
        }
        ProviderType::Anthropic => {
            let base = if profile.base_url.trim().is_empty() {
                ANTHROPIC_DEFAULT_BASE_URL
            } else {
                profile.base_url.trim().trim_end_matches('/')
            };
            let url = format!("{base}/models");
            let resp = client
                .get(&url)
                .header("x-api-key", profile.api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| format!("拉取失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", truncate_err(&text)));
            }
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| format!("解析模型列表失败: {e}"))?;
            let mut models: Vec<String> = v["data"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| item["id"].as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            models.sort();
            Ok(models)
        }
    }
}

pub async fn test_connection(profile: &AiProfile) -> Result<String, String> {
    if profile.model.trim().is_empty() {
        return Err("请先填写模型名称 (Model)".into());
    }
    if profile.api_key.trim().is_empty()
        && !profile.base_url.contains("127.0.0.1")
        && !profile.base_url.contains("localhost")
    {
        return Err("请先填写 API Key".into());
    }

    let client = crate::config::build_http_client(20)?;

    match profile.provider {
        ProviderType::OpenaiCompatible => {
            let base = profile.base_url.trim().trim_end_matches('/');
            if base.is_empty() {
                return Err("请填写 Base URL".into());
            }
            let url = format!("{base}/chat/completions");
            let body = json!({
                "model": profile.model.trim(),
                "messages": [{"role": "user", "content": "Reply with OK"}],
                "max_tokens": 10
            });
            let mut req = client.post(&url).json(&body);
            if !profile.api_key.trim().is_empty() {
                req = req.bearer_auth(profile.api_key.trim());
            }
            let resp = req.send().await.map_err(|e| format!("连接失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", truncate_err(&text)));
            }
            Ok(format!("连接成功 ({})", profile.model.trim()))
        }
        ProviderType::Gemini => {
            let base = normalize_gemini_base(&profile.base_url);
            let model = normalize_gemini_model(&profile.model);
            let key = profile.api_key.trim();
            let url = format!("{base}/models/{model}:generateContent?key={key}");
            let body = json!({
                "contents": [{"role": "user", "parts": [{"text": "Reply with OK"}]}],
                "generationConfig": {"maxOutputTokens": 10}
            });
            let resp = client
                .post(&url)
                .header("x-goog-api-key", key)
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("连接失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", truncate_err(&text)));
            }
            Ok(format!("Gemini 连接成功 ({model})"))
        }
        ProviderType::Anthropic => {
            let base = if profile.base_url.trim().is_empty() {
                ANTHROPIC_DEFAULT_BASE_URL
            } else {
                profile.base_url.trim().trim_end_matches('/')
            };
            let url = format!("{base}/messages");
            let body = json!({
                "model": profile.model.trim(),
                "max_tokens": 16,
                "messages": [{"role": "user", "content": "Reply with OK"}]
            });
            let resp = client
                .post(&url)
                .header("x-api-key", profile.api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("连接失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", truncate_err(&text)));
            }
            Ok(format!("Claude 连接成功 ({})", profile.model.trim()))
        }
    }
}

fn truncate_err(s: &str) -> String {
    if s.len() > 240 {
        format!("{}...", &s[..240])
    } else {
        s.to_string()
    }
}

pub async fn translate_ocr_blocks(
    profile: &AiProfile,
    preset: Option<&GlossaryPreset>,
    target_language: &str,
    blocks: &[OcrBlock],
) -> Result<Vec<TranslatedOcrBlock>, String> {
    if profile.model.trim().is_empty() {
        return Err("尚未配置对话 / 翻译模型名称，请在设置中填写。".into());
    }
    if profile.api_key.trim().is_empty()
        && !profile.base_url.contains("127.0.0.1")
        && !profile.base_url.contains("localhost")
    {
        return Err("尚未配置 API Key，请前往「设置 → AI 模型 & Key」填写。".into());
    }

    let glossary = preset
        .filter(|p| !p.glossary_terms.trim().is_empty())
        .map(|p| format!("\n\n【专有名词 / 术语表】\n{}", p.glossary_terms.trim()))
        .unwrap_or_default();

    let style_hint = preset
        .map(|p| p.system_prompt.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("翻译应自然、准确、简洁，贴合原图排版长度。");

    let input_items: Vec<Value> = blocks
        .iter()
        .map(|b| json!({ "id": b.id, "text": b.text }))
        .collect();
    let input_json = serde_json::to_string_pretty(&input_items).unwrap_or_else(|_| "[]".into());

    let system_prompt = format!(
        "你是专业的高精度截屏原位纯文本翻译引擎。{style_hint}{glossary}\n\n严格要求：\n1. 将每个 OCR 文本块的 text 精准、地道地翻译为【{target_language}】，结合相邻块保持上下文通顺一致。\n2. 仅输出合法的 JSON 数组，不要包含任何解释文字或 Markdown 代码块标记，格式必须严格为：[{{\"id\": 0, \"translated\": \"...\"}}]。\n3. 保持每个 id 一一对应且数量完全一致；如果某块已是目标语言或仅为纯数字/符号/品牌代码，可保留原样。"
    );

    let user_prompt = format!(
        "请将以下 OCR 识别出的文本块翻译为【{target_language}】，严格按 JSON 数组返回：\n{input_json}"
    );

    let timeout_secs = profile.timeout_secs.unwrap_or(60).clamp(10, 300);
    let client = crate::config::build_http_client(timeout_secs)?;

    let raw_reply = match profile.provider {
        ProviderType::OpenaiCompatible => {
            let base = profile.base_url.trim().trim_end_matches('/');
            if base.is_empty() {
                return Err("尚未配置 Base URL".into());
            }
            let url = format!("{base}/chat/completions");
            let body = json!({
                "model": profile.model.trim(),
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ],
                "temperature": 0.1
            });
            let mut req = client.post(&url).json(&body);
            if !profile.api_key.trim().is_empty() {
                req = req.bearer_auth(profile.api_key.trim());
            }
            let resp = req.send().await.map_err(|e| format!("翻译请求失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("API 错误 ({status}): {}", truncate_err(&text)));
            }
            let v: Value = serde_json::from_str(&text).map_err(|e| format!("解析响应失败: {e}"))?;
            v["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
        ProviderType::Gemini => {
            let base = normalize_gemini_base(&profile.base_url);
            let model = normalize_gemini_model(&profile.model);
            let key = profile.api_key.trim();
            let url = format!("{base}/models/{model}:generateContent?key={key}");
            let body = json!({
                "systemInstruction": { "parts": [{ "text": system_prompt }] },
                "contents": [{
                    "role": "user",
                    "parts": [{ "text": user_prompt }]
                }],
                "generationConfig": {
                    "temperature": 0.1,
                    "responseMimeType": "application/json"
                }
            });
            let resp = client
                .post(&url)
                .header("x-goog-api-key", key)
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Gemini 翻译请求失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Gemini API 错误 ({status}): {}", truncate_err(&text)));
            }
            let v: Value = serde_json::from_str(&text).map_err(|e| format!("解析 Gemini 响应失败: {e}"))?;
            let mut out = String::new();
            if let Some(parts) = v["candidates"][0]["content"]["parts"].as_array() {
                for p in parts {
                    if p["thought"].as_bool() == Some(true) {
                        continue;
                    }
                    if let Some(t) = p["text"].as_str() {
                        out.push_str(t);
                    }
                }
            }
            out
        }
        ProviderType::Anthropic => {
            let base = if profile.base_url.trim().is_empty() {
                ANTHROPIC_DEFAULT_BASE_URL
            } else {
                profile.base_url.trim().trim_end_matches('/')
            };
            let url = format!("{base}/messages");
            let body = json!({
                "model": profile.model.trim(),
                "max_tokens": 2048,
                "system": system_prompt,
                "messages": [{
                    "role": "user",
                    "content": user_prompt
                }]
            });
            let resp = client
                .post(&url)
                .header("x-api-key", profile.api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Claude 翻译请求失败: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Claude API 错误 ({status}): {}", truncate_err(&text)));
            }
            let v: Value = serde_json::from_str(&text).map_err(|e| format!("解析 Claude 响应失败: {e}"))?;
            v["content"][0]["text"].as_str().unwrap_or("").to_string()
        }
    };

    let parsed = parse_translated_blocks_json(&raw_reply)?;
    let mut map = std::collections::HashMap::new();
    for item in parsed {
        map.insert(item.0, item.1);
    }

    Ok(blocks
        .iter()
        .map(|b| TranslatedOcrBlock {
            id: b.id,
            original: b.text.clone(),
            translated: map.get(&b.id).cloned().unwrap_or_else(|| b.text.clone()),
            x: b.x,
            y: b.y,
            w: b.w,
            h: b.h,
            line_count: b.line_count,
        })
        .collect())
}

fn parse_translated_blocks_json(raw: &str) -> Result<Vec<(usize, String)>, String> {
    let trimmed = raw.trim();
    let start = trimmed.find('[').ok_or("模型未返回有效的结构化 JSON 翻译结果")?;
    let end = trimmed.rfind(']').ok_or("模型返回的 JSON 翻译结果不完整")?;
    let slice = &trimmed[start..=end];
    let arr: Vec<Value> = serde_json::from_str(slice)
        .map_err(|e| format!("解析结构化翻译 JSON 失败: {e}"))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        if let (Some(id), Some(tr)) = (
            item["id"].as_u64().map(|v| v as usize),
            item["translated"].as_str(),
        ) {
            out.push((id, tr.trim().to_string()));
        }
    }
    if out.is_empty() {
        return Err("未能从模型回复中提取到译文块".into());
    }
    Ok(out)
}

pub async fn run_ai_stream(
    app: AppHandle,
    profile: AiProfile,
    preset: Option<GlossaryPreset>,
    jpeg_base64: Option<String>,
    ocr_text: Option<String>,
    req: AiStreamRequest,
) {
    let target = req.window_label.clone();
    let req_id = req.request_id.clone();

    let result = match profile.provider {
        ProviderType::OpenaiCompatible => {
            stream_openai(
                &app,
                &profile,
                preset.as_ref(),
                jpeg_base64.as_deref(),
                ocr_text.as_deref(),
                &req,
            )
            .await
        }
        ProviderType::Gemini => {
            stream_gemini(
                &app,
                &profile,
                preset.as_ref(),
                jpeg_base64.as_deref(),
                ocr_text.as_deref(),
                &req,
            )
            .await
        }
        ProviderType::Anthropic => {
            stream_anthropic(
                &app,
                &profile,
                preset.as_ref(),
                jpeg_base64.as_deref(),
                ocr_text.as_deref(),
                &req,
            )
            .await
        }
    };

    match result {
        Ok(()) => {
            let _ = app.emit_to(&target, "ai-stream-done", StreamDoneEvent { request_id: req_id });
        }
        Err(err) => {
            let _ = app.emit_to(
                &target,
                "ai-stream-error",
                StreamErrorEvent {
                    request_id: req_id,
                    error: err,
                },
            );
        }
    }
}

fn emit_delta(app: &AppHandle, target: &str, request_id: &str, delta: String) {
    if !delta.is_empty() {
        let _ = app.emit_to(
            target,
            "ai-stream-chunk",
            StreamChunkEvent {
                request_id: request_id.to_string(),
                delta,
            },
        );
    }
}

async fn stream_openai(
    app: &AppHandle,
    profile: &AiProfile,
    preset: Option<&GlossaryPreset>,
    jpeg_base64: Option<&str>,
    ocr_text: Option<&str>,
    req: &AiStreamRequest,
) -> Result<(), String> {
    let base = profile.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("尚未配置 Base URL，请在设置中填写。".into());
    }
    if profile.model.trim().is_empty() {
        return Err("尚未配置模型名称，请在设置中填写。".into());
    }
    if profile.api_key.trim().is_empty()
        && !base.contains("127.0.0.1")
        && !base.contains("localhost")
    {
        return Err("尚未配置 API Key，请前往设置中填写。".into());
    }

    let system_prompt = build_system_prompt(&req.mode, &req.target_language, preset);
    let mut messages: Vec<Value> = vec![json!({
        "role": "system",
        "content": system_prompt
    })];

    if req.mode == "ocr_translate" {
        if ocr_text.map(|s| !s.trim().is_empty()).unwrap_or(false) {
            // Pure-text fast path (0 image tokens!)
            messages.push(json!({
                "role": "user",
                "content": build_ocr_translate_user_prompt(&req.target_language, ocr_text)
            }));
        } else {
            let img_b64 = jpeg_base64.ok_or("缺少截图数据")?;
            messages.push(json!({
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": build_ocr_translate_user_prompt(&req.target_language, None)
                    },
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": format!("data:image/jpeg;base64,{img_b64}")
                        }
                    }
                ]
            }));
        }
    } else if req.mode == "text_translate" {
        let text = req.text.as_deref().unwrap_or("").trim();
        if text.is_empty() {
            return Err("请输入需要翻译的文本".into());
        }
        messages.push(json!({
            "role": "user",
            "content": text
        }));
    } else {
        if let Some(img_b64) = jpeg_base64 {
            messages.push(json!({
                "role": "user",
                "content": [
                    { "type": "text", "text": "以下是当前讨论的截图上下文：" },
                    { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{img_b64}") } }
                ]
            }));
        }
        for msg in &req.history {
            messages.push(json!({
                "role": msg.role,
                "content": msg.content
            }));
        }
    }

    let timeout_secs = profile.timeout_secs.unwrap_or(60).clamp(10, 300);
    let client = crate::config::build_http_client(timeout_secs)?;
    let url = format!("{base}/chat/completions");
    let mut body = json!({
        "model": profile.model.trim(),
        "messages": messages,
        "stream": true
    });
    if let Some(temp) = profile.temperature {
        body["temperature"] = json!(temp);
    }
    if let Some(tp) = profile.top_p {
        body["top_p"] = json!(tp);
    }
    if let Some(mt) = profile.max_tokens {
        if mt > 0 {
            body["max_tokens"] = json!(mt);
        }
    }

    let mut http_req = client.post(&url).json(&body);
    if !profile.api_key.trim().is_empty() {
        http_req = http_req.bearer_auth(profile.api_key.trim());
    }

    let resp = http_req.send().await.map_err(|e| format!("请求失败: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("API 返回错误 ({status}): {}", truncate_err(&text)));
    }

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::with_capacity(4096);

    let handle_line = |line: &str| -> bool {
        if !line.starts_with("data:") {
            return false;
        }
        let data = line.trim_start_matches("data:").trim();
        if data == "[DONE]" {
            return true;
        }
        if let Ok(v) = serde_json::from_str::<Value>(data) {
            if let Some(delta) = v["choices"][0]["delta"]["content"].as_str() {
                emit_delta(app, &req.window_label, &req.request_id, delta.to_string());
            }
        }
        false
    };

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("流式读取中断: {e}"))?;
        buf.extend_from_slice(&bytes);
        for line in drain_sse_lines(&mut buf) {
            if handle_line(&line) {
                return Ok(());
            }
        }
    }
    if let Some(line) = flush_remaining_sse_line(&mut buf) {
        let _ = handle_line(&line);
    }

    Ok(())
}

/// Official Google Gemini REST API:
/// - Endpoint: POST {base_url}/models/{model}:streamGenerateContent?alt=sse
/// - Auth Header: `x-goog-api-key: <API_KEY>` (avoids leaking key in URL query logs)
/// - Payload: `systemInstruction` + strictly alternating `user`/`model` `contents` with camelCase `inlineData`
/// - Stream filter: skips internal thinking parts (`thought: true`) so only final text is rendered
async fn stream_gemini(
    app: &AppHandle,
    profile: &AiProfile,
    preset: Option<&GlossaryPreset>,
    jpeg_base64: Option<&str>,
    ocr_text: Option<&str>,
    req: &AiStreamRequest,
) -> Result<(), String> {
    if profile.api_key.trim().is_empty() {
        return Err("尚未配置 Gemini API Key，请在设置中填写。".into());
    }
    let model = normalize_gemini_model(&profile.model);
    if model.is_empty() {
        return Err("尚未配置 Gemini 模型名称（例如 gemini-2.5-flash）。".into());
    }

    let system_prompt = build_system_prompt(&req.mode, &req.target_language, preset);
    let mut contents: Vec<Value> = Vec::new();

    if req.mode == "ocr_translate" {
        if ocr_text.map(|s| !s.trim().is_empty()).unwrap_or(false) {
            contents.push(json!({
                "role": "user",
                "parts": [{ "text": build_ocr_translate_user_prompt(&req.target_language, ocr_text) }]
            }));
        } else {
            let img_b64 = jpeg_base64.ok_or("缺少截图数据")?;
            contents.push(json!({
                "role": "user",
                "parts": [
                    { "text": build_ocr_translate_user_prompt(&req.target_language, None) },
                    { "inlineData": { "mimeType": "image/jpeg", "data": img_b64 } }
                ]
            }));
        }
    } else if req.mode == "text_translate" {
        let text = req.text.as_deref().unwrap_or("").trim();
        if text.is_empty() {
            return Err("请输入需要翻译的文本".into());
        }
        contents.push(json!({
            "role": "user",
            "parts": [{ "text": text }]
        }));
    } else {
        // Attach screenshot inlineData onto the first `user` turn to keep strict user/model alternation
        let mut image_attached = false;
        for msg in &req.history {
            let role = if msg.role == "assistant" { "model" } else { "user" };
            let mut parts: Vec<Value> = Vec::new();
            if !image_attached && role == "user" {
                if let Some(img_b64) = jpeg_base64 {
                    image_attached = true;
                    parts.push(json!({
                        "inlineData": { "mimeType": "image/jpeg", "data": img_b64 }
                    }));
                }
            }
            parts.push(json!({ "text": msg.content }));

            // Merge consecutive turns of the same role if any
            if let Some(last) = contents.last_mut() {
                if last["role"].as_str() == Some(role) {
                    if let Some(arr) = last["parts"].as_array_mut() {
                        arr.extend(parts);
                        continue;
                    }
                }
            }
            contents.push(json!({
                "role": role,
                "parts": parts
            }));
        }
    }

    let base = normalize_gemini_base(&profile.base_url);
    let key = profile.api_key.trim();
    let url = format!("{base}/models/{model}:streamGenerateContent?alt=sse&key={key}");

    let mut gen_cfg = serde_json::Map::new();
    if let Some(temp) = profile.temperature {
        gen_cfg.insert("temperature".into(), json!(temp));
    }
    if let Some(tp) = profile.top_p {
        gen_cfg.insert("topP".into(), json!(tp));
    }
    if let Some(mt) = profile.max_tokens {
        if mt > 0 {
            gen_cfg.insert("maxOutputTokens".into(), json!(mt));
        }
    }

    let mut body = json!({
        "systemInstruction": {
            "parts": [{ "text": system_prompt }]
        },
        "contents": contents
    });
    if !gen_cfg.is_empty() {
        body["generationConfig"] = Value::Object(gen_cfg);
    }

    let timeout_secs = profile.timeout_secs.unwrap_or(60).clamp(10, 300);
    let client = crate::config::build_http_client(timeout_secs)?;
    let resp = client
        .post(&url)
        .header("x-goog-api-key", key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Gemini 请求失败: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Gemini API 错误 ({status}): {}", truncate_err(&text)));
    }

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::with_capacity(4096);

    let handle_line = |line: &str| {
        if !line.starts_with("data:") {
            return;
        }
        let data = line.trim_start_matches("data:").trim();
        if let Ok(v) = serde_json::from_str::<Value>(data) {
            if let Some(parts) = v["candidates"][0]["content"]["parts"].as_array() {
                for p in parts {
                    if p["thought"].as_bool() == Some(true) {
                        continue;
                    }
                    if let Some(t) = p["text"].as_str() {
                        emit_delta(app, &req.window_label, &req.request_id, t.to_string());
                    }
                }
            }
        }
    };

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("流式读取中断: {e}"))?;
        buf.extend_from_slice(&bytes);
        for line in drain_sse_lines(&mut buf) {
            handle_line(&line);
        }
    }
    if let Some(line) = flush_remaining_sse_line(&mut buf) {
        handle_line(&line);
    }

    Ok(())
}

async fn stream_anthropic(
    app: &AppHandle,
    profile: &AiProfile,
    preset: Option<&GlossaryPreset>,
    jpeg_base64: Option<&str>,
    ocr_text: Option<&str>,
    req: &AiStreamRequest,
) -> Result<(), String> {
    if profile.api_key.trim().is_empty() {
        return Err("尚未配置 Anthropic API Key，请在设置中填写。".into());
    }
    if profile.model.trim().is_empty() {
        return Err("尚未配置 Claude 模型名称。".into());
    }

    let system_prompt = build_system_prompt(&req.mode, &req.target_language, preset);
    let mut messages: Vec<Value> = Vec::new();

    if req.mode == "ocr_translate" {
        if ocr_text.map(|s| !s.trim().is_empty()).unwrap_or(false) {
            messages.push(json!({
                "role": "user",
                "content": build_ocr_translate_user_prompt(&req.target_language, ocr_text)
            }));
        } else {
            let img_b64 = jpeg_base64.ok_or("缺少截图数据")?;
            messages.push(json!({
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/jpeg",
                            "data": img_b64
                        }
                    },
                    {
                        "type": "text",
                        "text": build_ocr_translate_user_prompt(&req.target_language, None)
                    }
                ]
            }));
        }
    } else if req.mode == "text_translate" {
        let text = req.text.as_deref().unwrap_or("").trim();
        if text.is_empty() {
            return Err("请输入需要翻译的文本".into());
        }
        messages.push(json!({
            "role": "user",
            "content": text
        }));
    } else {
        let mut first_user_attached = false;
        for msg in &req.history {
            if !first_user_attached && msg.role == "user" {
                if let Some(img_b64) = jpeg_base64 {
                    first_user_attached = true;
                    messages.push(json!({
                        "role": "user",
                        "content": [
                            {
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": "image/jpeg",
                                    "data": img_b64
                                }
                            },
                            { "type": "text", "text": msg.content }
                        ]
                    }));
                    continue;
                }
            }
            messages.push(json!({
                "role": msg.role,
                "content": msg.content
            }));
        }
    }

    let base = if profile.base_url.trim().is_empty() {
        ANTHROPIC_DEFAULT_BASE_URL
    } else {
        profile.base_url.trim().trim_end_matches('/')
    };
    let timeout_secs = profile.timeout_secs.unwrap_or(60).clamp(10, 300);
    let client = crate::config::build_http_client(timeout_secs)?;
    let url = format!("{base}/messages");
    let mut body = json!({
        "model": profile.model.trim(),
        "max_tokens": profile.max_tokens.filter(|&m| m > 0).unwrap_or(2048),
        "system": system_prompt,
        "messages": messages,
        "stream": true
    });
    if let Some(temp) = profile.temperature {
        body["temperature"] = json!(temp);
    }
    if let Some(tp) = profile.top_p {
        body["top_p"] = json!(tp);
    }

    let resp = client
        .post(&url)
        .header("x-api-key", profile.api_key.trim())
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Claude 请求失败: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Claude API 错误 ({status}): {}", truncate_err(&text)));
    }

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::with_capacity(4096);

    let handle_line = |line: &str| {
        if !line.starts_with("data:") {
            return;
        }
        let data = line.trim_start_matches("data:").trim();
        if let Ok(v) = serde_json::from_str::<Value>(data) {
            if v["type"].as_str() == Some("content_block_delta") {
                if let Some(t) = v["delta"]["text"].as_str() {
                    emit_delta(app, &req.window_label, &req.request_id, t.to_string());
                }
            }
        }
    };

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("流式读取中断: {e}"))?;
        buf.extend_from_slice(&bytes);
        for line in drain_sse_lines(&mut buf) {
            handle_line(&line);
        }
    }
    if let Some(line) = flush_remaining_sse_line(&mut buf) {
        handle_line(&line);
    }

    Ok(())
}
