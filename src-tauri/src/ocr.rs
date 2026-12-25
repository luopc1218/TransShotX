use image::RgbaImage;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use tauri::{AppHandle, Emitter};

struct RapidOcrDaemon {
    exe_path: PathBuf,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static RAPIDOCR_DAEMON: Lazy<Mutex<Option<RapidOcrDaemon>>> = Lazy::new(|| Mutex::new(None));

/// Cleanly terminate the persistent RapidOCR-json worker on app exit so no child process lingers.
pub fn shutdown_rapidocr_daemon() {
    if let Some(mut daemon) = RAPIDOCR_DAEMON.lock().take() {
        let _ = daemon.child.kill();
        let _ = daemon.child.wait();
    }
}

fn configure_rapidocr_cmd(cmd: &mut Command, exe_path: &std::path::Path) {
    if let Some(dir) = exe_path.parent() {
        cmd.current_dir(dir);
        let models_dir = dir.join("models");
        if models_dir.join("ch_PP-OCRv4_det_infer.onnx").exists() {
            cmd.arg("--det=ch_PP-OCRv4_det_infer.onnx");
        }
        if models_dir.join("ch_PP-OCRv4_rec_infer.onnx").exists() {
            cmd.arg("--rec=ch_PP-OCRv4_rec_infer.onnx");
        }
        if models_dir.join("dict_chinese.txt").exists() {
            cmd.arg("--keys=dict_chinese.txt");
        } else if models_dir.join("rec_chinese_common_keys_v1.txt").exists() {
            cmd.arg("--keys=rec_chinese_common_keys_v1.txt");
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.arg("--ensureAscii=0").arg("--padding=50");
}

fn spawn_rapidocr_daemon(exe_path: &std::path::Path) -> Option<RapidOcrDaemon> {
    let mut cmd = Command::new(exe_path);
    configure_rapidocr_cmd(&mut cmd, exe_path);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().ok()?;
    let stdin = child.stdin.take()?;
    let stdout_raw = child.stdout.take()?;
    let mut stdout = BufReader::new(stdout_raw);

    // Wait for RapidOCR-json readiness banner ("OCR init completed.")
    let mut line = String::new();
    for _ in 0..32 {
        line.clear();
        match stdout.read_line(&mut line) {
            Ok(0) | Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(_) => {
                if line.contains("OCR init completed") {
                    return Some(RapidOcrDaemon {
                        exe_path: exe_path.to_path_buf(),
                        child,
                        stdin,
                        stdout,
                    });
                }
            }
        }
    }

    let _ = child.kill();
    let _ = child.wait();
    None
}

fn query_rapidocr_daemon(exe_path: &std::path::Path, image_path: &std::path::Path) -> Option<String> {
    let mut guard = RAPIDOCR_DAEMON.lock();
    let need_spawn = match guard.as_mut() {
        Some(d) => d.exe_path != exe_path || d.child.try_wait().ok().flatten().is_some(),
        None => true,
    };
    if need_spawn {
        if let Some(mut old) = guard.take() {
            let _ = old.child.kill();
            let _ = old.child.wait();
        }
        *guard = spawn_rapidocr_daemon(exe_path);
    }

    let daemon = guard.as_mut()?;
    let req = serde_json::json!({
        "image_path": image_path.to_string_lossy()
    });
    let payload = format!("{req}\n");
    if daemon.stdin.write_all(payload.as_bytes()).is_err() || daemon.stdin.flush().is_err() {
        if let Some(mut dead) = guard.take() {
            let _ = dead.child.kill();
            let _ = dead.child.wait();
        }
        return None;
    }

    let mut resp_line = String::new();
    for _ in 0..16 {
        resp_line.clear();
        match daemon.stdout.read_line(&mut resp_line) {
            Ok(0) | Err(_) => {
                if let Some(mut dead) = guard.take() {
                    let _ = dead.child.kill();
                    let _ = dead.child.wait();
                }
                return None;
            }
            Ok(_) => {
                let trimmed = resp_line.trim();
                if trimmed.starts_with('{') {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    None
}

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
    pub installable: bool,
    pub managed_installed: bool,
    pub note: String,
    pub pros: String,
    pub cons: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RapidOcrInstallProgress {
    pub stage: String,
    pub message: String,
    pub done: bool,
    pub ok: bool,
}

fn bundled_rapidocr_exe() -> Option<PathBuf> {
    let exe_names: &[&str] = if cfg!(target_os = "windows") {
        &["RapidOCR-json.exe", "RapidOCR_json.exe"]
    } else {
        &["RapidOCR-json", "rapidocr-json"]
    };

    if let Ok(cur_exe) = std::env::current_exe() {
        if let Some(exe_dir) = cur_exe.parent() {
            for sub in ["resources/rapidocr", "rapidocr", "../Resources/resources/rapidocr"] {
                for name in exe_names {
                    let cand = exe_dir.join(sub).join(name);
                    if cand.exists() {
                        return Some(cand);
                    }
                }
            }
        }
    }

    let managed = managed_rapidocr_dir();
    for name in exe_names {
        let cand = managed.join(name);
        if cand.exists() {
            return Some(cand);
        }
    }
    None
}

fn is_real_python(bin: &str) -> bool {
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    // Checking --version filters out the fake Windows 11 Microsoft Store python.exe shim!
    cmd.arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn managed_rapidocr_dir() -> PathBuf {
    crate::config::config_path()
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(std::env::temp_dir)
        .join("ocr_engines")
        .join("rapidocr")
}

fn managed_rapidocr_python() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        managed_rapidocr_dir().join("venv").join("Scripts").join("python.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        managed_rapidocr_dir().join("venv").join("bin").join("python")
    }
}

fn managed_uv_bin() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        managed_rapidocr_dir().join("bin").join("uv.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        managed_rapidocr_dir().join("bin").join("uv")
    }
}

fn test_python_has_rapidocr(py_path: &str) -> bool {
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(py_path);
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

fn resolve_rapidocr_python() -> Option<String> {
    let managed = managed_rapidocr_python();
    if managed.exists() {
        let s = managed.to_string_lossy().into_owned();
        if test_python_has_rapidocr(&s) {
            return Some(s);
        }
    }
    for bin in ["python3", "python"] {
        if command_exists(bin) && test_python_has_rapidocr(bin) {
            return Some(bin.to_string());
        }
    }
    None
}

fn emit_install_progress(app: &AppHandle, stage: &str, message: &str, done: bool, ok: bool) {
    let _ = app.emit(
        "rapidocr-install-progress",
        RapidOcrInstallProgress {
            stage: stage.into(),
            message: message.into(),
            done,
            ok,
        },
    );
}

fn run_hidden_cmd(program: &str, args: &[&str]) -> Result<std::process::Output, String> {
    use std::process::Command;
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(args)
        .output()
        .map_err(|e| format!("Failed to launch {program}: {e}"))
}

fn ensure_uv_available(app: &AppHandle) -> Result<String, String> {
    if command_exists("uv") {
        return Ok("uv".into());
    }
    let local_uv = managed_uv_bin();
    if local_uv.exists() {
        return Ok(local_uv.to_string_lossy().into_owned());
    }

    emit_install_progress(
        app,
        "download_uv",
        "未检测到 Python，正在自动下载轻量环境管理器 (uv)...",
        false,
        true,
    );

    let bin_dir = managed_rapidocr_dir().join("bin");
    std::fs::create_dir_all(&bin_dir).map_err(|e| format!("创建目录失败: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        let zip_path = bin_dir.join("uv.zip");
        let url = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
        let ps = format!(
            "Invoke-WebRequest -Uri '{}' -OutFile '{}'; Expand-Archive -Path '{}' -DestinationPath '{}' -Force; Remove-Item '{}' -Force",
            url,
            zip_path.to_string_lossy(),
            zip_path.to_string_lossy(),
            bin_dir.to_string_lossy(),
            zip_path.to_string_lossy(),
        );
        let out = run_hidden_cmd(
            "powershell",
            &["-NoProfile", "-NonInteractive", "-Command", &ps],
        )?;
        if !out.status.success() {
            return Err(format!(
                "下载 uv 失败：{}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    }

    #[cfg(target_os = "macos")]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "aarch64-apple-darwin"
        } else {
            "x86_64-apple-darwin"
        };
        let url = format!(
            "https://github.com/astral-sh/uv/releases/latest/download/uv-{arch}.tar.gz"
        );
        let tgz = bin_dir.join("uv.tar.gz");
        let out = run_hidden_cmd("curl", &["-fL", "-o", &tgz.to_string_lossy(), &url])?;
        if !out.status.success() {
            return Err("下载 uv 失败，请检查网络连接".into());
        }
        let out2 = run_hidden_cmd(
            "tar",
            &[
                "-xzf",
                &tgz.to_string_lossy(),
                "--strip-components=1",
                "-C",
                &bin_dir.to_string_lossy(),
            ],
        )?;
        let _ = std::fs::remove_file(&tgz);
        if !out2.status.success() {
            return Err("解压 uv 失败".into());
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "aarch64-unknown-linux-gnu"
        } else {
            "x86_64-unknown-linux-gnu"
        };
        let url = format!(
            "https://github.com/astral-sh/uv/releases/latest/download/uv-{arch}.tar.gz"
        );
        let tgz = bin_dir.join("uv.tar.gz");
        let out = run_hidden_cmd("curl", &["-fL", "-o", &tgz.to_string_lossy(), &url])?;
        if !out.status.success() {
            return Err("下载 uv 失败，请检查网络连接".into());
        }
        let out2 = run_hidden_cmd(
            "tar",
            &[
                "-xzf",
                &tgz.to_string_lossy(),
                "--strip-components=1",
                "-C",
                &bin_dir.to_string_lossy(),
            ],
        )?;
        let _ = std::fs::remove_file(&tgz);
        if !out2.status.success() {
            return Err("解压 uv 失败".into());
        }
    }

    if !local_uv.exists() {
        return Err("未能找到下载后的 uv 可执行文件".into());
    }
    Ok(local_uv.to_string_lossy().into_owned())
}

/// Cross-platform 1-click isolated installer for RapidOCR (PaddleOCR v4 ONNX).
/// Works on macOS, Windows (even without Python installed!), and Linux without touching global packages.
pub fn install_rapidocr(app: &AppHandle) -> Result<(), String> {
    let base_dir = managed_rapidocr_dir();
    let venv_dir = base_dir.join("venv");
    std::fs::create_dir_all(&base_dir).map_err(|e| format!("创建目录失败: {e}"))?;

    let venv_str = venv_dir.to_string_lossy().into_owned();
    let venv_py = managed_rapidocr_python();
    let venv_py_str = venv_py.to_string_lossy().into_owned();

    // Prefer uv if available (fast & can bootstrap Python on clean Windows PCs),
    // otherwise use system python3 / python -m venv.
    let sys_py = if is_real_python("python3") {
        Some("python3")
    } else if is_real_python("python") {
        Some("python")
    } else {
        None
    };

    if command_exists("uv") || sys_py.is_none() {
        let uv_bin = ensure_uv_available(app)?;
        emit_install_progress(
            app,
            "create_venv",
            "正在创建独立隔离环境（不影响系统环境）...",
            false,
            true,
        );
        let out = run_hidden_cmd(&uv_bin, &["venv", "--python", "3.12", &venv_str])?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            emit_install_progress(app, "error", &format!("创建环境失败: {err}"), true, false);
            return Err(format!("创建环境失败: {err}"));
        }

        emit_install_progress(
            app,
            "pip_install",
            "正在下载并安装 RapidOCR (PaddleOCR v4) 离线模型，请稍候...",
            false,
            true,
        );
        let mut install_out = run_hidden_cmd(
            &uv_bin,
            &[
                "pip",
                "install",
                "--python",
                &venv_py_str,
                "rapidocr-onnxruntime",
            ],
        )?;
        if !install_out.status.success() {
            // Automatic Tsinghua PyPI mirror fallback for users in China
            emit_install_progress(
                app,
                "pip_install_mirror",
                "官方源较慢，正在切换国内镜像源安装 RapidOCR...",
                false,
                true,
            );
            install_out = run_hidden_cmd(
                &uv_bin,
                &[
                    "pip",
                    "install",
                    "--python",
                    &venv_py_str,
                    "-i",
                    "https://pypi.tuna.tsinghua.edu.cn/simple",
                    "rapidocr-onnxruntime",
                ],
            )?;
        }
        if !install_out.status.success() {
            let err = String::from_utf8_lossy(&install_out.stderr).trim().to_string();
            emit_install_progress(app, "error", &format!("安装失败: {err}"), true, false);
            return Err(format!("安装 RapidOCR 失败: {err}"));
        }
    } else if let Some(py) = sys_py {
        emit_install_progress(
            app,
            "create_venv",
            "正在创建独立隔离环境（不影响系统 Python）...",
            false,
            true,
        );
        if !venv_py.exists() {
            let out = run_hidden_cmd(py, &["-m", "venv", &venv_str])?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                emit_install_progress(app, "error", &format!("创建虚拟环境失败: {err}"), true, false);
                return Err(format!("创建虚拟环境失败: {err}"));
            }
        }

        emit_install_progress(
            app,
            "pip_install",
            "正在下载并安装 RapidOCR (PaddleOCR v4) 离线模型，请稍候...",
            false,
            true,
        );
        let mut install_out = run_hidden_cmd(
            &venv_py_str,
            &["-m", "pip", "install", "--quiet", "rapidocr-onnxruntime"],
        )?;
        if !install_out.status.success() {
            emit_install_progress(
                app,
                "pip_install_mirror",
                "官方源较慢，正在切换国内镜像源安装 RapidOCR...",
                false,
                true,
            );
            install_out = run_hidden_cmd(
                &venv_py_str,
                &[
                    "-m",
                    "pip",
                    "install",
                    "--quiet",
                    "-i",
                    "https://pypi.tuna.tsinghua.edu.cn/simple",
                    "rapidocr-onnxruntime",
                ],
            )?;
        }
        if !install_out.status.success() {
            let err = String::from_utf8_lossy(&install_out.stderr).trim().to_string();
            emit_install_progress(app, "error", &format!("安装失败: {err}"), true, false);
            return Err(format!("安装 RapidOCR 失败: {err}"));
        }
    }

    if !test_python_has_rapidocr(&venv_py_str) {
        emit_install_progress(app, "error", "安装校验失败，请重试", true, false);
        return Err("RapidOCR 安装校验失败".into());
    }

    emit_install_progress(
        app,
        "done",
        "RapidOCR (PaddleOCR v4) 安装完成，已自动启用！",
        true,
        true,
    );
    Ok(())
}

pub fn uninstall_rapidocr() -> Result<(), String> {
    let dir = managed_rapidocr_dir();
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("卸载 RapidOCR 失败: {e}"))?;
    }
    Ok(())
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

#[allow(dead_code)]
fn has_rapidocr() -> bool {
    bundled_rapidocr_exe().is_some() || resolve_rapidocr_python().is_some()
}

/// Return the list of industry-standard OCR engines supported on the current OS, with live availability and pros/cons.
pub fn list_available_engines() -> Vec<OcrEngineOption> {
    let tesseract_ok = command_exists("tesseract");
    let rapidocr_bundled = bundled_rapidocr_exe().is_some();
    let rapidocr_ok = rapidocr_bundled || resolve_rapidocr_python().is_some();
    let rapidocr_managed = !rapidocr_bundled && managed_rapidocr_python().exists() && rapidocr_ok;

    #[cfg(target_os = "macos")]
    {
        vec![
            OcrEngineOption {
                id: "auto".into(),
                name: "Auto (Apple Vision)".into(),
                available: true,
                recommended: true,
                installable: false,
                managed_installed: false,
                note: "自动优先使用 macOS 原生 Apple Vision".into(),
                pros: "免配置、零体积、自动选择当前系统最优引擎".into(),
                cons: "无明显缺点，适合绝大多数用户".into(),
            },
            OcrEngineOption {
                id: "apple_vision".into(),
                name: "Apple Vision OCR".into(),
                available: true,
                recommended: true,
                installable: false,
                managed_installed: false,
                note: "macOS 系统内置神经引擎".into(),
                pros: "速度极快（~80ms）、零磁盘占用、中英日混排与清晰界面高精度".into(),
                cons: "仅限 macOS；极少数花哨游戏艺术字偶有漏字".into(),
            },
            OcrEngineOption {
                id: "rapidocr".into(),
                name: "RapidOCR (PaddleOCR v4)".into(),
                available: rapidocr_ok,
                recommended: false,
                installable: true,
                managed_installed: rapidocr_managed,
                note: if rapidocr_ok {
                    "已安装，支持一键卸载释放空间".into()
                } else {
                    "未安装，支持下方一键隔离安装".into()
                },
                pros: "开源离线精度之王，复杂背景、暗色界面、游戏/海报字体表现极佳".into(),
                cons: "首次需下载离线运行包（约 60~90 MB），单次耗时约 0.3~0.8 秒".into(),
            },
            OcrEngineOption {
                id: "tesseract".into(),
                name: "Tesseract OCR".into(),
                available: tesseract_ok,
                recommended: false,
                installable: false,
                managed_installed: false,
                note: if tesseract_ok {
                    "已检测到本机 Tesseract".into()
                } else {
                    "需手动执行 brew install tesseract".into()
                },
                pros: "老牌开源引擎，白底黑字英文文档识别稳定".into(),
                cons: "需手动装字库，中文混排与复杂背景效果明显弱于 Vision / RapidOCR".into(),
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
                installable: false,
                managed_installed: false,
                note: if rapidocr_ok {
                    "已自动优先启用 RapidOCR (PaddleOCR v4)".into()
                } else {
                    "当前使用内置 Windows OCR；推荐一键安装 RapidOCR 获得最佳精度".into()
                },
                pros: "安装 RapidOCR 后自动优先使用，否则无缝兜底系统内置引擎".into(),
                cons: "未安装 RapidOCR 时依赖 Windows 自带 OCR，复杂场景精度有限".into(),
            },
            OcrEngineOption {
                id: "rapidocr".into(),
                name: "RapidOCR (PaddleOCR)".into(),
                available: rapidocr_ok,
                recommended: true,
                installable: !rapidocr_bundled,
                managed_installed: rapidocr_managed,
                note: if rapidocr_bundled {
                    "已内置离线高精度引擎（无需联网、无需 Python）".into()
                } else if rapidocr_ok {
                    "已就绪（独立隔离环境，不影响系统）".into()
                } else {
                    "Windows 强烈推荐：点击下方一键自动安装（免装 Python）".into()
                },
                pros: "Windows 离线 OCR 精度天花板，中英日混排、小字、暗色/游戏界面媲美 macOS".into(),
                cons: if rapidocr_bundled {
                    "单次识别耗时约 0.2~0.5 秒（纯离线 CPU 推理）".into()
                } else {
                    "首次需一键下载离线引擎包（约 60~90 MB），识别耗时约 0.3~0.8 秒".into()
                },
            },
            OcrEngineOption {
                id: "windows_winrt".into(),
                name: "Windows WinRT OCR".into(),
                available: true,
                recommended: false,
                installable: false,
                managed_installed: false,
                note: "Windows 10/11 系统内置（已含 2× 放大与暗色反色增强）".into(),
                pros: "零体积、免下载、开箱即用，普通白底清晰文档可用".into(),
                cons: "小字、复杂彩色背景、游戏花字与中英混排识别率明显偏低".into(),
            },
            OcrEngineOption {
                id: "tesseract".into(),
                name: "Tesseract OCR".into(),
                available: tesseract_ok,
                recommended: false,
                installable: false,
                managed_installed: false,
                note: if tesseract_ok {
                    "已检测到本机 Tesseract".into()
                } else {
                    "需手动安装 Tesseract 并加入 PATH".into()
                },
                pros: "经典开源，纯英文白底文档识别较稳".into(),
                cons: "需手动配置语言包，中文与复杂截图远不如 RapidOCR".into(),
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
                installable: false,
                managed_installed: false,
                note: "自动优先 RapidOCR，其次 Tesseract".into(),
                pros: "自动选择当前 Linux 环境最佳本地 OCR".into(),
                cons: "若均未安装，建议一键安装 RapidOCR".into(),
            },
            OcrEngineOption {
                id: "rapidocr".into(),
                name: "RapidOCR (PaddleOCR v4)".into(),
                available: rapidocr_ok,
                recommended: true,
                installable: true,
                managed_installed: rapidocr_managed,
                note: if rapidocr_ok {
                    "已就绪（独立隔离环境）".into()
                } else {
                    "Linux 强烈推荐：支持一键自动安装".into()
                },
                pros: "中英日混排、暗色终端与复杂界面高精度识别".into(),
                cons: "首次需下载离线引擎包（约 60~90 MB）".into(),
            },
            OcrEngineOption {
                id: "tesseract".into(),
                name: "Tesseract OCR".into(),
                available: tesseract_ok,
                recommended: false,
                installable: false,
                managed_installed: false,
                note: if tesseract_ok {
                    "已检测到本机 Tesseract".into()
                } else {
                    "需通过包管理器安装 tesseract-ocr".into()
                },
                pros: "包管理器安装方便，纯英文文档表现尚可".into(),
                cons: "中文与复杂背景识别率弱于 RapidOCR".into(),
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

/// Native C++ RapidOCR-json runner (<100ms init, 100% offline, zero Python!)
fn recognize_rapidocr_json_exe(exe_path: &std::path::Path, rgba: &RgbaImage) -> Vec<OcrLine> {
    use std::process::Command;

    #[derive(Deserialize)]
    struct RapidJsonItem {
        text: String,
        #[serde(rename = "box")]
        poly: [[f64; 2]; 4],
        #[serde(default)]
        score: f64,
    }
    #[derive(Deserialize)]
    struct RapidJsonResp {
        code: i32,
        #[serde(default)]
        data: serde_json::Value,
    }

    let tmp_path = std::env::temp_dir().join(format!("transshotx_rjson_{}.png", uuid::Uuid::new_v4()));
    let Ok(png_bytes) = crate::capture::encode_fast_png(rgba) else {
        return Vec::new();
    };
    if std::fs::write(&tmp_path, &png_bytes).is_err() {
        return Vec::new();
    }
    let w = rgba.width().max(1) as f64;
    let h = rgba.height().max(1) as f64;

    // Fast path: reuse persistent RapidOCR-json stdin/stdout daemon (~60ms vs ~400ms cold start)
    let json_line = if let Some(line) = query_rapidocr_daemon(exe_path, &tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        line
    } else {
        // Fallback: one-shot CLI invocation
        let mut cmd = Command::new(exe_path);
        configure_rapidocr_cmd(&mut cmd, exe_path);
        let output = cmd
            .arg(format!("--image_path={}", tmp_path.to_string_lossy()))
            .output();
        let _ = std::fs::remove_file(&tmp_path);

        let Ok(out) = output else {
            return Vec::new();
        };
        let stdout = String::from_utf8_lossy(&out.stdout);
        let Some(found) = stdout.lines().rev().find(|l| l.trim_start().starts_with('{')) else {
            return Vec::new();
        };
        found.trim().to_string()
    };

    let Ok(resp) = serde_json::from_str::<RapidJsonResp>(&json_line) else {
        return Vec::new();
    };
    if resp.code != 100 {
        return Vec::new();
    }
    let Ok(items) = serde_json::from_value::<Vec<RapidJsonItem>>(resp.data) else {
        return Vec::new();
    };

    items
        .into_iter()
        .filter_map(|item| {
            let text = item.text.trim().to_string();
            if text.is_empty() {
                return None;
            }
            let min_x = item.poly.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
            let min_y = item.poly.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
            let max_x = item.poly.iter().map(|p| p[0]).fold(0.0f64, f64::max);
            let max_y = item.poly.iter().map(|p| p[1]).fold(0.0f64, f64::max);
            Some(OcrLine {
                text,
                x: (min_x / w).clamp(0.0, 1.0),
                y: (min_y / h).clamp(0.0, 1.0),
                w: ((max_x - min_x) / w).clamp(0.0, 1.0),
                h: ((max_y - min_y) / h).clamp(0.0, 1.0),
                confidence: item.score,
            })
        })
        .collect()
}

/// Cross-platform RapidOCR (PaddleOCR ONNX) runner:
/// Priority 1: Bundled native C++ RapidOCR-json.exe (Windows offline out-of-the-box!)
/// Priority 2: Managed isolated venv or system Python `rapidocr_onnxruntime`
fn recognize_rapidocr(rgba: &RgbaImage) -> Vec<OcrLine> {
    if let Some(exe) = bundled_rapidocr_exe() {
        let lines = recognize_rapidocr_json_exe(&exe, rgba);
        if !lines.is_empty() {
            return lines;
        }
    }

    use std::process::Command;

    let Some(py) = resolve_rapidocr_python() else {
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
    type LineKey = (i32, i32, i32);
    type WordBox = (f64, f64, f64, f64, String);
    let mut grouped: BTreeMap<LineKey, Vec<WordBox>> = BTreeMap::new();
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
