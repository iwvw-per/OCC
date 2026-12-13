// ============================================
// Windows WebView2 内存自动降档治理
// ============================================
//
// 窗口失焦或最小化持续超过 DELAY 后，通过微软官方 COM 接口
// `ICoreWebView2_19::SetMemoryUsageTargetLevel(LOW)` 通知 WebView2
// 主动回收闲置 V8 堆、Blink 缓存与 GPU 瓦片；重新聚焦瞬间恢复 NORMAL。
// 与 TrySuspend 不同，此方式不会挂起页面，SSE 推送与后台任务不受影响。

#[cfg(windows)]
mod imp {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;

    /// 失焦后延迟降档时间：避免短时间 Alt-Tab 反复触发重绘。
    const LOW_MEMORY_DELAY: Duration = Duration::from_secs(15);

    fn window_generations() -> &'static Mutex<HashMap<String, u64>> {
        static STATE: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
        STATE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn bump_generation(label: &str) -> u64 {
        let mut guard = window_generations()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let next = guard.get(label).copied().unwrap_or(0).wrapping_add(1);
        guard.insert(label.to_string(), next);
        next
    }

    fn is_current_generation(label: &str, expected: u64) -> bool {
        let guard = window_generations()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.get(label).copied() == Some(expected)
    }

    fn apply_memory_level(webview_window: &tauri::WebviewWindow, low: bool) {
        let label = webview_window.label().to_string();
        let _ = webview_window.with_webview(move |webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            let Ok(core19) = core.cast::<ICoreWebView2_19>() else {
                return;
            };
            let level = if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            if let Err(err) = core19.SetMemoryUsageTargetLevel(level) {
                log::debug!(
                    "WebView2 SetMemoryUsageTargetLevel(low={}) failed for '{}': {}",
                    low,
                    label,
                    err
                );
            }
        });
    }

    pub fn on_window_focus(window: &tauri::Window, focused: bool) {
        let label = window.label().to_string();
        let generation = bump_generation(&label);
        let app = window.app_handle().clone();

        if focused {
            if let Some(wv) = app.get_webview_window(&label) {
                apply_memory_level(&wv, false);
            }
            return;
        }

        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(LOW_MEMORY_DELAY).await;
            if !is_current_generation(&label, generation) {
                return;
            }
            let Some(wv) = app.get_webview_window(&label) else {
                return;
            };
            // 二次确认仍处于失焦状态再降档
            if wv.is_focused().unwrap_or(false) {
                return;
            }
            apply_memory_level(&wv, true);
        });
    }

    pub fn on_window_destroyed(label: &str) {
        let mut guard = window_generations()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.remove(label);
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn on_window_focus(_window: &tauri::Window, _focused: bool) {}
    pub fn on_window_destroyed(_label: &str) {}
}

pub use imp::{on_window_destroyed, on_window_focus};
