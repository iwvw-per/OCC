// ============================================
// Windows Desktop Native Features Store & Sync
// ============================================
//
// 统一管理 Windows 桌面端原生系统特性：
// - DWM 窗口材质（Mica / Mica Alt / Acrylic / None）与深浅色主题同步
// - Windows 系统强调色（Accent Color）读取与 CSS 变量注入
// - 任务栏进度条与状态指示（订阅 activeSessionStore）
// - 任务栏 Jump List（最近项目目录 + 新建窗口）
// - 系统托盘「关闭时最小化到托盘」与全局唤起快捷键（Alt+Shift+C）
//
// 非 Windows / 非 Tauri 环境下全部安全 no-op，零运行时开销。

import { invoke } from '@tauri-apps/api/core'
import { getDesktopPlatform } from './tauri'
import { themeStore } from '../store/themeStore'
import { activeSessionStore, type ActiveSessionEntry } from '../store/activeSessionStore'

export type WindowsBackdropMaterial = 'none' | 'mica' | 'mica-alt' | 'acrylic'

export type TaskbarProgressStatus = 'none' | 'normal' | 'indeterminate' | 'paused' | 'error'

export interface WindowsNativeCapabilities {
  supported: boolean
  buildNumber: number
  isWindows11: boolean
  supportsMica: boolean
  supportsMicaAlt: boolean
  supportsAcrylic: boolean
  accentHex: string | null
  accentHsl: string | null
  closeToTray: boolean
  globalHotkeyEnabled: boolean
  globalHotkeyLabel: string
}

export interface WindowsBackdropResult {
  requested: WindowsBackdropMaterial
  applied: WindowsBackdropMaterial
  buildNumber: number
}

export interface WindowsNativeSettings {
  backdrop: WindowsBackdropMaterial
  followAccentColor: boolean
  closeToTray: boolean
  globalHotkey: boolean
  taskbarProgress: boolean
}

export interface WindowsNativeSnapshot {
  settings: WindowsNativeSettings
  capabilities: WindowsNativeCapabilities | null
  appliedBackdrop: WindowsBackdropMaterial
}

const STORAGE_KEY = 'occ:windows-native-settings'
const HOTKEY_MIGRATION_KEY = 'occ:windows-native-settings:hotkey-v2'

const VALID_BACKDROPS: readonly WindowsBackdropMaterial[] = ['none', 'mica', 'mica-alt', 'acrylic']

export const DEFAULT_WINDOWS_NATIVE_SETTINGS: WindowsNativeSettings = {
  backdrop: 'mica',
  followAccentColor: false,
  closeToTray: false,
  globalHotkey: true,
  taskbarProgress: true,
}

export function normalizeWindowsNativeSettings(raw: unknown): WindowsNativeSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WINDOWS_NATIVE_SETTINGS }
  }
  const obj = raw as Record<string, unknown>
  const backdrop = VALID_BACKDROPS.includes(obj.backdrop as WindowsBackdropMaterial)
    ? (obj.backdrop as WindowsBackdropMaterial)
    : DEFAULT_WINDOWS_NATIVE_SETTINGS.backdrop

  return {
    backdrop,
    followAccentColor:
      typeof obj.followAccentColor === 'boolean'
        ? obj.followAccentColor
        : DEFAULT_WINDOWS_NATIVE_SETTINGS.followAccentColor,
    closeToTray:
      typeof obj.closeToTray === 'boolean' ? obj.closeToTray : DEFAULT_WINDOWS_NATIVE_SETTINGS.closeToTray,
    globalHotkey:
      typeof obj.globalHotkey === 'boolean' ? obj.globalHotkey : DEFAULT_WINDOWS_NATIVE_SETTINGS.globalHotkey,
    taskbarProgress:
      typeof obj.taskbarProgress === 'boolean'
        ? obj.taskbarProgress
        : DEFAULT_WINDOWS_NATIVE_SETTINGS.taskbarProgress,
  }
}

/**
 * 根据活跃会话状态计算 Windows 任务栏状态：
 * - 有待审批权限或提问 → paused（黄色高亮提醒用户介入）
 * - 有会话处于 retry → error（红色警示）
 * - 有会话正在运行 → indeterminate（任务栏脉冲进度）
 * - 全部空闲 → none
 */
export function computeTaskbarState(entries: readonly ActiveSessionEntry[]): {
  status: TaskbarProgressStatus
  progress?: number
} {
  if (entries.length === 0) {
    return { status: 'none' }
  }
  if (entries.some(e => Boolean(e.pendingAction))) {
    return { status: 'paused', progress: 100 }
  }
  if (entries.some(e => e.status.type === 'retry')) {
    return { status: 'error', progress: 100 }
  }
  return { status: 'indeterminate' }
}

function isWindowsDesktop(): boolean {
  return getDesktopPlatform() === 'windows'
}

function loadSettings(): WindowsNativeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_WINDOWS_NATIVE_SETTINGS }
    const parsed: unknown = JSON.parse(raw)
    const settings = normalizeWindowsNativeSettings(parsed)
    if (!localStorage.getItem(HOTKEY_MIGRATION_KEY)) {
      settings.globalHotkey = true
      localStorage.setItem(HOTKEY_MIGRATION_KEY, '1')
      saveSettings(settings)
    }
    return settings
  } catch {
    return { ...DEFAULT_WINDOWS_NATIVE_SETTINGS }
  }
}

function saveSettings(settings: WindowsNativeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore quota / privacy mode errors
  }
}

/** 把 Windows 强调色注入到 :root（可选覆写主题主色） */
export function applyWindowsAccentToDocument(
  followAccent: boolean,
  accentHex: string | null,
  accentHsl: string | null,
): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement

  if (accentHex) {
    root.style.setProperty('--win-accent-color', accentHex)
  } else {
    root.style.removeProperty('--win-accent-color')
  }

  if (accentHsl) {
    root.style.setProperty('--win-accent-hsl', accentHsl)
  } else {
    root.style.removeProperty('--win-accent-hsl')
  }

  if (followAccent && accentHsl) {
    root.dataset.winAccent = 'true'
    root.style.setProperty('--accent-brand', accentHsl)
    root.style.setProperty('--accent-main-100', accentHsl)
  } else {
    delete root.dataset.winAccent
    root.style.removeProperty('--accent-brand')
    root.style.removeProperty('--accent-main-100')
    // 恢复 themeStore 原本的主题强调色
    themeStore.applyTheme()
  }
}

function setDocumentBackdropAttr(applied: WindowsBackdropMaterial): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (applied === 'none') {
    delete root.dataset.winBackdrop
  } else {
    root.dataset.winBackdrop = applied
  }
}

class WindowsNativeStore {
  private snapshot: WindowsNativeSnapshot = {
    settings: loadSettings(),
    capabilities: null,
    appliedBackdrop: 'none',
  }
  private listeners = new Set<() => void>()
  private lastJumpListSignature = ''
  private lastTaskbarSignature = ''

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): WindowsNativeSnapshot => this.snapshot

  private emit() {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private updateSnapshot(patch: Partial<WindowsNativeSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    this.emit()
  }

  private updateSettings(patch: Partial<WindowsNativeSettings>) {
    const next = { ...this.snapshot.settings, ...patch }
    saveSettings(next)
    this.updateSnapshot({ settings: next })
    return next
  }

  async refreshCapabilities(): Promise<WindowsNativeCapabilities | null> {
    if (!isWindowsDesktop()) return null
    try {
      const caps = await invoke<WindowsNativeCapabilities>('windows_get_capabilities')
      this.updateSnapshot({ capabilities: caps })
      applyWindowsAccentToDocument(this.snapshot.settings.followAccentColor, caps.accentHex, caps.accentHsl)
      return caps
    } catch {
      return null
    }
  }

  async applyBackdrop(material?: WindowsBackdropMaterial): Promise<WindowsBackdropMaterial> {
    if (!isWindowsDesktop()) return 'none'
    const target = material ?? this.snapshot.settings.backdrop
    const isDark = themeStore.getResolvedMode() === 'dark'
    try {
      const res = await invoke<WindowsBackdropResult>('windows_set_backdrop', {
        material: target,
        isDark,
      })
      const applied = VALID_BACKDROPS.includes(res.applied) ? res.applied : 'none'
      setDocumentBackdropAttr(applied)
      if (this.snapshot.appliedBackdrop !== applied) {
        this.updateSnapshot({ appliedBackdrop: applied })
      }
      return applied
    } catch {
      setDocumentBackdropAttr('none')
      return 'none'
    }
  }

  setBackdrop(material: WindowsBackdropMaterial): void {
    this.updateSettings({ backdrop: material })
    void this.applyBackdrop(material)
  }

  setFollowAccentColor(enabled: boolean): void {
    this.updateSettings({ followAccentColor: enabled })
    const caps = this.snapshot.capabilities
    applyWindowsAccentToDocument(enabled, caps?.accentHex ?? null, caps?.accentHsl ?? null)
  }

  setCloseToTray(enabled: boolean): void {
    this.updateSettings({ closeToTray: enabled })
    if (!isWindowsDesktop()) return
    void invoke('windows_set_close_to_tray', { enabled }).catch(() => {})
  }

  setGlobalHotkey(enabled: boolean): void {
    this.updateSettings({ globalHotkey: enabled })
    if (!isWindowsDesktop()) return
    void invoke('windows_set_global_hotkey', { enabled }).catch(() => {})
  }

  setTaskbarProgress(enabled: boolean): void {
    this.updateSettings({ taskbarProgress: enabled })
    if (!isWindowsDesktop()) return
    if (!enabled) {
      this.lastTaskbarSignature = ''
      void invoke('windows_set_taskbar_progress', { status: 'none', progress: null }).catch(() => {})
    } else {
      this.syncTaskbarNow()
    }
  }

  syncTaskbarNow(): void {
    if (!isWindowsDesktop()) return
    if (!this.snapshot.settings.taskbarProgress) return
    const entries = activeSessionStore.getBusySessionsSnapshot()
    const state = computeTaskbarState(entries)
    const sig = `${state.status}:${state.progress ?? ''}`
    if (sig === this.lastTaskbarSignature) return
    this.lastTaskbarSignature = sig
    void invoke('windows_set_taskbar_progress', {
      status: state.status,
      progress: state.progress ?? null,
    }).catch(() => {})
  }

  syncJumpList(directories: readonly string[]): void {
    if (!isWindowsDesktop()) return
    const unique = Array.from(new Set(directories.map(d => d.trim()).filter(Boolean))).slice(0, 8)
    const sig = unique.join('\n')
    if (sig === this.lastJumpListSignature) return
    this.lastJumpListSignature = sig
    void invoke('windows_update_jump_list', { directories: unique }).catch(() => {})
  }

  /** 启动 Windows 原生特性同步器（应用启动时调用一次） */
  initSync(): () => void {
    if (!isWindowsDesktop()) return () => {}

    // 1. 探测系统能力并同步初始配置到 Rust 宿主
    void this.refreshCapabilities().then(() => {
      void this.applyBackdrop()
    })
    void invoke('windows_set_close_to_tray', { enabled: this.snapshot.settings.closeToTray }).catch(() => {})
    void invoke('windows_set_global_hotkey', { enabled: this.snapshot.settings.globalHotkey }).catch(() => {})

    // 2. 监听主题变化：实时同步 DWM 深浅色材质与系统强调色
    let lastResolvedMode = themeStore.getResolvedMode()
    const unsubTheme = themeStore.subscribe(() => {
      const nextMode = themeStore.getResolvedMode()
      if (nextMode !== lastResolvedMode) {
        lastResolvedMode = nextMode
        void this.applyBackdrop()
      }
      // 主题 preset 切换会重写 CSS 变量，若开启了跟随 Windows 强调色则重新覆盖
      if (this.snapshot.settings.followAccentColor && this.snapshot.capabilities?.accentHsl) {
        applyWindowsAccentToDocument(
          true,
          this.snapshot.capabilities.accentHex,
          this.snapshot.capabilities.accentHsl,
        )
      }
    })

    // 3. 监听活跃会话状态：实时同步任务栏进度条/警示态
    this.syncTaskbarNow()
    const unsubSessions = activeSessionStore.subscribe(() => {
      this.syncTaskbarNow()
    })

    return () => {
      unsubTheme()
      unsubSessions()
    }
  }
}

export const windowsNativeStore = new WindowsNativeStore()

export function initWindowsNativeSync(): () => void {
  return windowsNativeStore.initSync()
}

export function syncWindowsJumpList(directories: readonly string[]): void {
  windowsNativeStore.syncJumpList(directories)
}
