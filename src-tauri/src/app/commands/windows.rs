use crate::app::windows_native::{
    self, WindowsBackdropKind, WindowsBackdropResult, WindowsCapabilities,
};
use tauri::WebviewWindow;

/// 探测当前 Windows 系统能力（Build 版本、支持的材质、系统强调色、托盘与热键状态）
#[tauri::command]
pub fn windows_get_capabilities() -> WindowsCapabilities {
    windows_native::get_capabilities()
}

/// 应用 Windows DWM 窗口材质与深浅色模式（支持自动降级，返回实际生效结果）
#[tauri::command]
pub fn windows_set_backdrop(
    window: WebviewWindow,
    material: String,
    is_dark: bool,
) -> WindowsBackdropResult {
    let kind = WindowsBackdropKind::parse(&material);
    windows_native::apply_window_backdrop(&window, kind, is_dark)
}

/// 更新当前窗口在 Windows 任务栏上的进度条/状态指示
/// status: "none" | "normal" | "indeterminate" | "paused" | "error"
#[tauri::command]
pub fn windows_set_taskbar_progress(
    window: WebviewWindow,
    status: String,
    progress: Option<u64>,
) -> Result<(), String> {
    windows_native::set_taskbar_progress(&window, &status, progress)
}

/// 更新 Windows 任务栏右键 Jump List（最近项目目录 + 新建窗口）
#[tauri::command]
pub fn windows_update_jump_list(directories: Vec<String>) -> Result<(), String> {
    windows_native::update_jump_list(&directories)
}

/// 设置关闭窗口时是否最小化到系统托盘
#[tauri::command]
pub fn windows_set_close_to_tray(enabled: bool) {
    windows_native::set_close_to_tray_enabled(enabled);
}

/// 动态启用/禁用 Windows 全局唤起快捷键（Alt+Shift+C）
#[tauri::command]
pub fn windows_configure_global_hotkey(shortcut: String) -> Result<(), String> {
    windows_native::configure_global_hotkey(&shortcut)
}
