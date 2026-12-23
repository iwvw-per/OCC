//! Windows 桌面端原生系统特性适配模块
//!
//! 涵盖：
//! 1. DWM 窗口外观：Mica / Mica Alt (Tabbed) / Acrylic 材质、Win11 原生圆角与阴影、深浅色同步
//! 2. Windows 系统强调色（Accent Color）读取与 HSL 转换
//! 3. 任务栏进度条与状态指示（normal / indeterminate / paused / error / none）
//! 4. 任务栏 Jump List（新建窗口 + 最近项目目录）
//! 5. 系统托盘（System Tray）与可选「关闭时最小化到托盘」
//! 6. 全局唤起快捷键（Win32 RegisterHotKey，默认 Alt+Shift+C）

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};

/// Windows 窗口材质类型
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WindowsBackdropKind {
    None,
    Mica,
    MicaAlt,
    Acrylic,
}

impl WindowsBackdropKind {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "mica" => Self::Mica,
            "mica-alt" | "tabbed" => Self::MicaAlt,
            "acrylic" => Self::Acrylic,
            _ => Self::None,
        }
    }
}

/// Windows 原生能力探测与当前材质状态
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsCapabilities {
    pub supported: bool,
    pub build_number: u32,
    pub is_windows_11: bool,
    pub supports_mica: bool,
    pub supports_mica_alt: bool,
    pub supports_acrylic: bool,
    pub accent_hex: Option<String>,
    pub accent_hsl: Option<String>,
    pub close_to_tray: bool,
    pub global_hotkey_enabled: bool,
    pub global_hotkey_label: String,
}

/// 应用材质后的实际结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsBackdropResult {
    pub requested: WindowsBackdropKind,
    pub applied: WindowsBackdropKind,
    pub build_number: u32,
}

/// 窗口关闭时是否最小化到系统托盘（默认 false，不改变原有退出习惯）
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);
/// 全局快捷键是否启用
static GLOBAL_HOTKEY_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn is_close_to_tray_enabled() -> bool {
    CLOSE_TO_TRAY.load(Ordering::Relaxed)
}

pub fn set_close_to_tray_enabled(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
}

pub fn is_global_hotkey_enabled() -> bool {
    GLOBAL_HOTKEY_ENABLED.load(Ordering::Relaxed)
}

pub const DEFAULT_HOTKEY_LABEL: &str = "Alt+Shift+C";

/// RGB (0..255) 转换为 OCC 主题使用的 HSL token 字符串：`H S% L%`
pub fn rgb_to_hsl_token(r: u8, g: u8, b: u8) -> String {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;

    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let delta = max - min;
    let l = (max + min) / 2.0;

    let s = if delta.abs() < f64::EPSILON {
        0.0
    } else {
        delta / (1.0 - (2.0 * l - 1.0).abs())
    };

    let mut h = if delta.abs() < f64::EPSILON {
        0.0
    } else if (max - rf).abs() < f64::EPSILON {
        60.0 * (((gf - bf) / delta) % 6.0)
    } else if (max - gf).abs() < f64::EPSILON {
        60.0 * (((bf - rf) / delta) + 2.0)
    } else {
        60.0 * (((rf - gf) / delta) + 4.0)
    };

    if h < 0.0 {
        h += 360.0;
    }

    format!(
        "{} {}% {}%",
        h.round() as u32 % 360,
        (s * 100.0).round() as u32,
        (l * 100.0).round() as u32
    )
}

// ============================================================================
// Windows 平台具体实现
// ============================================================================

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::atomic::AtomicU32;
    use std::sync::OnceLock;
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::window::{Effect, EffectsBuilder, ProgressBarState, ProgressBarStatus};
    use tauri::{AppHandle, Manager, WebviewWindow};
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, PROPERTYKEY, WPARAM};
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows_core::{BOOL, GUID};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE,
        DWMWCP_ROUND, DWM_WINDOW_CORNER_PREFERENCE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_NOREPEAT, MOD_SHIFT,
    };
    use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{
        DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
        ShellLink,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PostThreadMessageW, SetForegroundWindow, ShowWindow, MSG, SW_RESTORE,
        WM_HOTKEY, WM_USER,
    };

    const WM_APP_TOGGLE_HOTKEY: u32 = WM_USER + 42;
    const HOTKEY_ID: i32 = 1;
    /// 'C' 键虚拟键码
    const VK_C: u32 = 0x43;
    /// System.Title 属性键：{F29F85E0-4FF9-1068-AB91-08002B27B3D9}, pid=2
    const PKEY_TITLE: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xF29F85E0_4FF9_1068_AB91_08002B27B3D9),
        pid: 2,
    };

    static HOTKEY_THREAD_ID: AtomicU32 = AtomicU32::new(0);
    static BUILD_NUMBER_CACHE: OnceLock<u32> = OnceLock::new();

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// 读取 Windows Build Number（如 Win11 22H2 = 22621, Win11 24H2 = 26100, Win10 = 19045）
    pub fn windows_build_number() -> u32 {
        *BUILD_NUMBER_CACHE.get_or_init(|| {
            let subkey = to_wide_null(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
            let value_name = to_wide_null("CurrentBuildNumber");
            let mut buf = [0u16; 32];
            let mut buf_size = (buf.len() * std::mem::size_of::<u16>()) as u32;
            let status = unsafe {
                RegGetValueW(
                    HKEY_LOCAL_MACHINE,
                    PCWSTR(subkey.as_ptr()),
                    PCWSTR(value_name.as_ptr()),
                    RRF_RT_REG_SZ,
                    None,
                    Some(buf.as_mut_ptr() as *mut _),
                    Some(&mut buf_size),
                )
            };
            if status.is_ok() {
                let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                if let Ok(text) = String::from_utf16(&buf[..len]) {
                    if let Ok(num) = text.trim().parse::<u32>() {
                        return num;
                    }
                }
            }
            0
        })
    }

    /// 读取系统 DWM 强调色（HKCU\Software\Microsoft\Windows\DWM\AccentColor）
    /// 注册表存储为 0xAABBGGRR
    pub fn read_accent_color() -> Option<(String, String)> {
        let subkey = to_wide_null(r"Software\Microsoft\Windows\DWM");
        let value_name = to_wide_null("AccentColor");
        let mut raw: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                PCWSTR(value_name.as_ptr()),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut raw as *mut u32 as *mut _),
                Some(&mut size),
            )
        };
        if status.is_err() || raw == 0 {
            return None;
        }
        let r = (raw & 0xFF) as u8;
        let g = ((raw >> 8) & 0xFF) as u8;
        let b = ((raw >> 16) & 0xFF) as u8;
        let hex = format!("#{:02x}{:02x}{:02x}", r, g, b);
        let hsl = rgb_to_hsl_token(r, g, b);
        Some((hex, hsl))
    }

    pub fn get_capabilities() -> WindowsCapabilities {
        let build = windows_build_number();
        let is_win11 = build >= 22000;
        let supports_mica = build >= 22000;
        let supports_mica_alt = build >= 22621;
        let supports_acrylic = build >= 22621;
        let (accent_hex, accent_hsl) = match read_accent_color() {
            Some((h, hsl)) => (Some(h), Some(hsl)),
            None => (None, None),
        };

        WindowsCapabilities {
            supported: true,
            build_number: build,
            is_windows_11: is_win11,
            supports_mica,
            supports_mica_alt,
            supports_acrylic,
            accent_hex,
            accent_hsl,
            close_to_tray: is_close_to_tray_enabled(),
            global_hotkey_enabled: is_global_hotkey_enabled(),
            global_hotkey_label: DEFAULT_HOTKEY_LABEL.to_string(),
        }
    }

    fn window_hwnd(window: &WebviewWindow) -> Option<HWND> {
        window.hwnd().ok().map(|h| HWND(h.0))
    }

    /// 为无边框 Windows 11 窗口设置原生圆角偏好。
    /// 注意：不要手动修改 GWL_STYLE 或调用 DwmExtendFrameIntoClientArea，
    /// 窗口无边框、阴影、最大化动画与 Mica 均交由 Tauri 2 / tao 原生管线托管，
    /// 避免破坏 WM_NCCALCSIZE 导致原生标题栏/三键重影或丢失最大化动画。
    pub fn apply_window_frame_and_corners(window: &WebviewWindow) {
        let Some(hwnd) = window_hwnd(window) else {
            return;
        };

        let build = windows_build_number();
        if build >= 22000 {
            unsafe {
                let pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &pref as *const _ as *const _,
                    std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
                );
            }
        }
    }

    /// 设置窗口深浅色与系统材质（通过 Tauri 2 官方 set_effects API），
    /// 自动根据 Windows Build Number 降级并返回实际生效的材质。
    pub fn apply_window_backdrop(
        window: &WebviewWindow,
        requested: WindowsBackdropKind,
        is_dark: bool,
    ) -> WindowsBackdropResult {
        let build = windows_build_number();
        let Some(hwnd) = window_hwnd(window) else {
            return WindowsBackdropResult {
                requested,
                applied: WindowsBackdropKind::None,
                build_number: build,
            };
        };

        // 1. 同步深浅色模式到 DWM（影响 Mica / Acrylic 材质明暗与原生边框）
        let dark_flag = BOOL::from(is_dark);
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_flag as *const _ as *const _,
                std::mem::size_of::<BOOL>() as u32,
            );
        }

        // 2. 通过 Tauri 2 内置 set_effects 应用材质（不破坏无边框与最大化动画）
        if requested == WindowsBackdropKind::None {
            let _ = window.set_effects(None);
            return WindowsBackdropResult {
                requested,
                applied: WindowsBackdropKind::None,
                build_number: build,
            };
        }

        if build < 22000 {
            let _ = window.set_effects(None);
            return WindowsBackdropResult {
                requested,
                applied: WindowsBackdropKind::None,
                build_number: build,
            };
        }

        let (effect, effective_kind) = if build >= 22621 {
            match requested {
                WindowsBackdropKind::Mica => (Effect::Mica, WindowsBackdropKind::Mica),
                WindowsBackdropKind::MicaAlt => (Effect::Tabbed, WindowsBackdropKind::MicaAlt),
                WindowsBackdropKind::Acrylic => (Effect::Acrylic, WindowsBackdropKind::Acrylic),
                WindowsBackdropKind::None => unreachable!(),
            }
        } else {
            // Windows 11 21H2 (22000..22620) 仅支持 Mica
            (Effect::Mica, WindowsBackdropKind::Mica)
        };

        let applied = match window.set_effects(EffectsBuilder::new().effect(effect).build()) {
            Ok(()) => effective_kind,
            Err(err) => {
                log::warn!("Failed to apply Windows backdrop {:?}: {}", effect, err);
                WindowsBackdropKind::None
            }
        };

        WindowsBackdropResult {
            requested,
            applied,
            build_number: build,
        }
    }

    /// 设置 Windows 任务栏进度条与状态指示
    pub fn set_taskbar_progress(
        window: &WebviewWindow,
        status: &str,
        progress: Option<u64>,
    ) -> Result<(), String> {
        let pb_status = match status.trim().to_ascii_lowercase().as_str() {
            "normal" => ProgressBarStatus::Normal,
            "indeterminate" => ProgressBarStatus::Indeterminate,
            "paused" => ProgressBarStatus::Paused,
            "error" => ProgressBarStatus::Error,
            _ => ProgressBarStatus::None,
        };

        let clamped = progress.map(|p| p.min(100));
        window
            .set_progress_bar(ProgressBarState {
                status: Some(pb_status),
                progress: clamped,
            })
            .map_err(|e| e.to_string())
    }

    /// 构建一条指向 OCC 自身可执行文件的 IShellLinkW（用于 Jump List）
    unsafe fn create_shell_link(
        exe_path: &str,
        args: &str,
        title: &str,
        description: &str,
    ) -> windows::core::Result<IShellLinkW> {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(exe_path))?;
        if !args.is_empty() {
            link.SetArguments(&HSTRING::from(args))?;
        }
        link.SetDescription(&HSTRING::from(description))?;
        link.SetIconLocation(&HSTRING::from(exe_path), 0)?;

        let prop_store: IPropertyStore = link.cast()?;
        let prop_title = PROPVARIANT::from(title);
        prop_store.SetValue(&PKEY_TITLE, &prop_title)?;
        prop_store.Commit()?;

        Ok(link)
    }

    /// 更新 Windows 任务栏右键 Jump List（包含「新建窗口」和「最近项目目录」）
    pub fn update_jump_list(directories: &[String]) -> Result<(), String> {
        let exe_path = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();

        unsafe {
            let com_hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let should_uninit = com_hr.is_ok();

            let result = (|| -> windows::core::Result<()> {
                let dest_list: ICustomDestinationList =
                    CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;

                let mut min_slots: u32 = 0;
                let _removed: IObjectArray = dest_list.BeginList(&mut min_slots)?;

                // 1. User Tasks：「新建窗口」
                let tasks: IObjectCollection = CoCreateInstance(
                    &EnumerableObjectCollection,
                    None,
                    CLSCTX_INPROC_SERVER,
                )?;
                let new_win_link = create_shell_link(
                    &exe_path,
                    "",
                    "New Window",
                    "Open a new OCC window",
                )?;
                tasks.AddObject(&new_win_link)?;
                let tasks_array: IObjectArray = tasks.cast()?;
                dest_list.AddUserTasks(&tasks_array)?;

                // 2. 自定义分类：「Recent Projects」（最多 8 个本机存在的目录）
                let recent: IObjectCollection = CoCreateInstance(
                    &EnumerableObjectCollection,
                    None,
                    CLSCTX_INPROC_SERVER,
                )?;
                let mut added = 0usize;
                for dir in directories {
                    if added >= 8 {
                        break;
                    }
                    let path = Path::new(dir);
                    if !path.is_dir() {
                        continue;
                    }
                    let name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(dir);
                    let quoted_arg = format!("\"{}\"", dir.replace('"', ""));
                    if let Ok(link) =
                        create_shell_link(&exe_path, &quoted_arg, name, dir)
                    {
                        if recent.AddObject(&link).is_ok() {
                            added += 1;
                        }
                    }
                }
                if added > 0 {
                    let recent_array: IObjectArray = recent.cast()?;
                    dest_list.AppendCategory(&HSTRING::from("Recent Projects"), &recent_array)?;
                }

                dest_list.CommitList()?;
                Ok(())
            })();

            if should_uninit {
                CoUninitialize();
            }

            result.map_err(|e| e.to_string())
        }
    }

    /// 唤起并聚焦 OCC 窗口（供系统托盘与全局快捷键共用）
    pub fn show_or_focus_window(app: &AppHandle) {
        if let Some(win) = app
            .get_webview_window("main")
            .or_else(|| app.webview_windows().values().next().cloned())
        {
            let _ = win.unminimize();
            let _ = win.show();
            if let Some(hwnd) = window_hwnd(&win) {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                    let _ = SetForegroundWindow(hwnd);
                }
            }
            let _ = win.set_focus();
        } else {
            crate::app::create_new_window(app, None);
        }
    }

    /// 初始化 Windows 系统托盘图标与右键菜单
    pub fn init_system_tray(app: &AppHandle) {
        let show_item = match MenuItemBuilder::with_id("tray_show", "Show OCC").build(app) {
            Ok(i) => i,
            Err(e) => {
                log::warn!("Failed to build tray show item: {}", e);
                return;
            }
        };
        let new_win_item =
            match MenuItemBuilder::with_id("tray_new_window", "New Window").build(app) {
                Ok(i) => i,
                Err(e) => {
                    log::warn!("Failed to build tray new window item: {}", e);
                    return;
                }
            };
        let quit_item = match MenuItemBuilder::with_id("tray_quit", "Quit OCC").build(app) {
            Ok(i) => i,
            Err(e) => {
                log::warn!("Failed to build tray quit item: {}", e);
                return;
            }
        };

        let menu = match MenuBuilder::new(app)
            .item(&show_item)
            .item(&new_win_item)
            .separator()
            .item(&quit_item)
            .build()
        {
            Ok(m) => m,
            Err(e) => {
                log::warn!("Failed to build tray menu: {}", e);
                return;
            }
        };

        let mut builder = TrayIconBuilder::with_id("occ-tray")
            .tooltip("OCC")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id().as_ref() {
                "tray_show" => show_or_focus_window(app),
                "tray_new_window" => crate::app::create_new_window(app, None),
                "tray_quit" => {
                    // 从托盘明确退出时临时关闭最小化到托盘，正常走退出流程
                    set_close_to_tray_enabled(false);
                    app.exit(0);
                }
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_or_focus_window(tray.app_handle());
                }
            });

        if let Some(icon) = app.default_window_icon().cloned() {
            builder = builder.icon(icon);
        }

        if let Err(e) = builder.build(app) {
            log::warn!("Failed to initialize Windows system tray: {}", e);
        }
    }

    /// 启动后台 Win32 热键消息循环线程，用于接收 Alt+Shift+C 全局唤起事件
    pub fn start_global_hotkey_listener(app: AppHandle) {
        if HOTKEY_THREAD_ID.load(Ordering::Relaxed) != 0 {
            return;
        }
        std::thread::Builder::new()
            .name("occ-win-hotkey".to_string())
            .spawn(move || unsafe {
                let mut registered = false;
                let mut msg = MSG::default();

                // 先强制创建线程消息队列，再公布线程 ID，避免启用命令在队列建立前
                // 调 PostThreadMessageW 被丢弃，导致热键一直未注册。
                let _ = windows::Win32::UI::WindowsAndMessaging::PeekMessageW(
                    &mut msg,
                    None,
                    0,
                    0,
                    windows::Win32::UI::WindowsAndMessaging::PM_NOREMOVE,
                );
                HOTKEY_THREAD_ID.store(
                    windows::Win32::System::Threading::GetCurrentThreadId(),
                    Ordering::SeqCst,
                );

                if is_global_hotkey_enabled() {
                    let mods: HOT_KEY_MODIFIERS = MOD_ALT | MOD_SHIFT | MOD_NOREPEAT;
                    match RegisterHotKey(None, HOTKEY_ID, mods, VK_C) {
                        Ok(()) => registered = true,
                        Err(err) => log::warn!("Failed to register global hotkey Alt+Shift+C: {err}"),
                    }
                }

                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    if msg.message == WM_HOTKEY && msg.wParam.0 as i32 == HOTKEY_ID {
                        show_or_focus_window(&app);
                    } else if msg.message == WM_APP_TOGGLE_HOTKEY {
                        let enable = msg.wParam.0 != 0;
                        if enable && !registered {
                            let mods: HOT_KEY_MODIFIERS = MOD_ALT | MOD_SHIFT | MOD_NOREPEAT;
                            match RegisterHotKey(None, HOTKEY_ID, mods, VK_C) {
                                Ok(()) => registered = true,
                                Err(err) => log::warn!(
                                    "Failed to register global hotkey Alt+Shift+C: {err}"
                                ),
                            }
                        } else if !enable && registered {
                            let _ = UnregisterHotKey(None, HOTKEY_ID);
                            registered = false;
                        }
                    }
                }

                if registered {
                    let _ = UnregisterHotKey(None, HOTKEY_ID);
                }
            })
            .ok();
    }

    /// 动态启用或禁用全局唤起快捷键（Alt+Shift+C）
    pub fn set_global_hotkey_enabled(enabled: bool) {
        GLOBAL_HOTKEY_ENABLED.store(enabled, Ordering::Relaxed);
        let tid = HOTKEY_THREAD_ID.load(Ordering::SeqCst);
        if tid != 0 {
            unsafe {
                if let Err(err) = PostThreadMessageW(
                    tid,
                    WM_APP_TOGGLE_HOTKEY,
                    WPARAM(usize::from(enabled)),
                    LPARAM(0),
                ) {
                    log::warn!("Failed to post global hotkey toggle message: {err}");
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::{
    apply_window_backdrop, apply_window_frame_and_corners, get_capabilities, init_system_tray,
    set_global_hotkey_enabled, set_taskbar_progress, start_global_hotkey_listener,
    update_jump_list,
};

// ============================================================================
// 非 Windows 平台占位实现（确保 macOS / Linux 编译无警告）
// ============================================================================

#[cfg(not(target_os = "windows"))]
pub fn get_capabilities() -> WindowsCapabilities {
    WindowsCapabilities {
        supported: false,
        build_number: 0,
        is_windows_11: false,
        supports_mica: false,
        supports_mica_alt: false,
        supports_acrylic: false,
        accent_hex: None,
        accent_hsl: None,
        close_to_tray: false,
        global_hotkey_enabled: false,
        global_hotkey_label: DEFAULT_HOTKEY_LABEL.to_string(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_window_backdrop(
    _window: &tauri::WebviewWindow,
    requested: WindowsBackdropKind,
    _is_dark: bool,
) -> WindowsBackdropResult {
    WindowsBackdropResult {
        requested,
        applied: WindowsBackdropKind::None,
        build_number: 0,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_taskbar_progress(
    _window: &tauri::WebviewWindow,
    _status: &str,
    _progress: Option<u64>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn update_jump_list(_directories: &[String]) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn set_global_hotkey_enabled(enabled: bool) {
    GLOBAL_HOTKEY_ENABLED.store(enabled, Ordering::Relaxed);
}
