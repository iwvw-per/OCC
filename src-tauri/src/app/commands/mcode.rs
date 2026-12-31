// ============================================
// MiniMax Code (mcode) Bridge Lifecycle (desktop only)
// ============================================
//
// mcode app-server 走 stdio JSON-RPC，浏览器/Tauri webview 不能直接访问；
// 这里托管 scripts/mcode-bridge.mjs 子进程，把 mcode DesktopService 暴露为
// 本机 HTTP/SSE（默认 127.0.0.1:4097），供前端以 backend=mcode 连接。

use serde::Serialize;
use std::{
    collections::HashMap,
    env,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::State;

use super::opencode::kill_process_by_pid;

#[derive(Default)]
pub struct McodeBridgeState {
    child: Mutex<Option<Child>>,
    port: Mutex<Option<u16>>,
    /// 串行化 start/stop，避免并发启动时同时看到 None 而漏掉一个子进程。
    lifecycle: tokio::sync::Mutex<()>,
}

impl Drop for McodeBridgeState {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(child) = guard.take() {
                terminate_bridge_child(child);
            }
        }
    }
}

fn terminate_bridge_child(mut child: Child) {
    let pid = child.id();
    // Windows 需要连同 node 派生的 mcode app-server 一起清理。
    kill_process_by_pid(pid);
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McodeBridgeStatus {
    pub running: bool,
    pub healthy: bool,
    pub url: Option<String>,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct StartMcodeBridgeInput {
    pub port: Option<u16>,
    pub data_dir: Option<String>,
    pub workspace: Option<String>,
    pub profile: Option<String>,
    pub mcode_bin: Option<String>,
    pub bridge_script: Option<String>,
    pub env_vars: Option<HashMap<String, String>>,
}

async fn bridge_healthy(url: &str) -> bool {
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .build()
    {
        Ok(client) => client,
        Err(_) => return false,
    };
    client
        .get(format!("{}/api/info", url.trim_end_matches('/')))
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

fn resolve_bridge_script(explicit: Option<&str>) -> Result<PathBuf, String> {
    if let Some(path) = explicit.filter(|v| !v.trim().is_empty()) {
        let p = PathBuf::from(path);
        if p.is_file() {
            return p
                .canonicalize()
                .map_err(|e| format!("mcode bridge script not found: {} ({e})", p.display()));
        }
        return Err(format!("mcode bridge script not found: {}", p.display()));
    }
    if let Ok(path) = env::var("MCODE_BRIDGE_SCRIPT") {
        let p = PathBuf::from(&path);
        if p.is_file() {
            return p
                .canonicalize()
                .map_err(|e| format!("mcode bridge script not found: {} ({e})", p.display()));
        }
    }
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    let candidates = [
        cwd.join("scripts").join("mcode-bridge.mjs"),
        cwd.join("..").join("scripts").join("mcode-bridge.mjs"),
    ];
    for candidate in candidates {
        if candidate.is_file() {
            return candidate
                .canonicalize()
                .map_err(|e| format!("mcode bridge script not found: {} ({e})", candidate.display()));
        }
    }
    Err("mcode bridge script not found; set MCODE_BRIDGE_SCRIPT or pass bridgeScript".to_string())
}

fn spawn_bridge(input: &StartMcodeBridgeInput, script: &Path, port: u16) -> Result<Child, String> {
    let node = env::var("MCODE_NODE_BIN").unwrap_or_else(|_| "node".to_string());
    let mcode_bin = input
        .mcode_bin
        .clone()
        .or_else(|| env::var("MCODE_BIN").ok())
        .unwrap_or_else(|| "mcode".to_string());
    let workspace = input
        .workspace
        .clone()
        .or_else(|| env::var("MCODE_WORKSPACE").ok())
        .unwrap_or_else(|| env::current_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_default());

    let mut cmd = Command::new(node);
    cmd.arg(script).arg("--port").arg(port.to_string());
    if let Some(dir) = input.data_dir.as_ref().filter(|v| !v.trim().is_empty()) {
        cmd.arg("--data-dir").arg(dir);
    }
    if !workspace.is_empty() {
        cmd.arg("--workspace").arg(&workspace);
        cmd.current_dir(&workspace);
    }
    if let Some(profile) = input.profile.as_ref().filter(|v| !v.trim().is_empty()) {
        cmd.arg("--profile").arg(profile);
    }
    cmd.env("MCODE_BIN", mcode_bin);
    if let Some(env_vars) = &input.env_vars {
        for (key, value) in env_vars {
            cmd.env(key, value);
        }
    }
    cmd.stdout(Stdio::null()).stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn().map_err(|e| format!("failed to start mcode bridge: {e}"))
}

#[tauri::command]
pub async fn start_mcode_bridge(
    state: State<'_, McodeBridgeState>,
    port: Option<u16>,
    data_dir: Option<String>,
    workspace: Option<String>,
    profile: Option<String>,
    mcode_bin: Option<String>,
    bridge_script: Option<String>,
    env_vars: Option<HashMap<String, String>>,
) -> Result<McodeBridgeStatus, String> {
    let _lifecycle = state.lifecycle.lock().await;
    let stored_port = *state.port.lock().map_err(|e| e.to_string())?;
    let port = port.or(stored_port).unwrap_or(4097);
    let url = format!("http://127.0.0.1:{port}");
    let existing_pid = {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        let mut stale = false;
        let pid = match guard.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(None) => Some(child.id()),
                _ => {
                    stale = true;
                    None
                }
            },
            None => None,
        };
        if stale {
            *guard = None;
        }
        pid
    };
    if let Some(pid) = existing_pid {
        if bridge_healthy(&url).await {
            *state.port.lock().map_err(|e| e.to_string())? = Some(port);
            return Ok(McodeBridgeStatus {
                running: true,
                healthy: true,
                url: Some(url),
                pid: Some(pid),
            });
        }
        let stale = state.child.lock().map_err(|e| e.to_string())?.take();
        if let Some(child) = stale {
            terminate_bridge_child(child);
        }
    }

    if bridge_healthy(&url).await {
        *state.port.lock().map_err(|e| e.to_string())? = Some(port);
        return Ok(McodeBridgeStatus {
            running: true,
            healthy: true,
            url: Some(url),
            pid: None,
        });
    }

    let script = resolve_bridge_script(bridge_script.as_deref())?;
    let input = StartMcodeBridgeInput {
        port: Some(port),
        data_dir,
        workspace,
        profile,
        mcode_bin,
        bridge_script,
        env_vars,
    };
    let child = spawn_bridge(&input, &script, port)?;
    let pid = child.id();
    *state.child.lock().map_err(|e| e.to_string())? = Some(child);
    *state.port.lock().map_err(|e| e.to_string())? = Some(port);

    let mut healthy = false;
    for _ in 0..30 {
        if bridge_healthy(&url).await {
            healthy = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    Ok(McodeBridgeStatus {
        running: true,
        healthy,
        url: Some(url),
        pid: Some(pid),
    })
}

#[tauri::command]
pub async fn stop_mcode_bridge(state: State<'_, McodeBridgeState>) -> Result<(), String> {
    let _lifecycle = state.lifecycle.lock().await;
    let child = state.child.lock().map_err(|e| e.to_string())?.take();
    if let Some(child) = child {
        terminate_bridge_child(child);
    }
    *state.port.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
pub async fn check_mcode_bridge(
    state: State<'_, McodeBridgeState>,
    port: Option<u16>,
) -> Result<McodeBridgeStatus, String> {
    let stored_port = *state.port.lock().map_err(|e| e.to_string())?;
    let port = port.or(stored_port).unwrap_or(4097);
    let url = format!("http://127.0.0.1:{port}");
    let healthy = bridge_healthy(&url).await;
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    let mut pid = None;
    let mut running = false;
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(None) => {
                running = true;
                pid = Some(child.id());
            }
            _ => {
                *guard = None;
            }
        }
    }
    Ok(McodeBridgeStatus {
        running: running || healthy,
        healthy,
        url: Some(url),
        pid,
    })
}
