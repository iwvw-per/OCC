import { useSyncExternalStore } from 'react'
import { getDesktopPlatform } from '../../../utils/tauri'
import {
  windowsNativeStore,
  type WindowsBackdropMaterial,
} from '../../../utils/windowsNative'
import { SegmentedControl, SettingField, SettingRow, SettingsSection, Toggle } from './SettingsUI'

const BACKDROP_OPTIONS: { value: WindowsBackdropMaterial; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'mica', label: 'Mica' },
  { value: 'mica-alt', label: 'Mica Alt' },
  { value: 'acrylic', label: 'Acrylic' },
]

export function WindowsNativeSettings() {
  const snapshot = useSyncExternalStore(windowsNativeStore.subscribe, windowsNativeStore.getSnapshot)

  if (getDesktopPlatform() !== 'windows') {
    return null
  }

  const { settings, capabilities, appliedBackdrop } = snapshot
  const buildLabel = capabilities?.buildNumber ? `Windows Build ${capabilities.buildNumber}` : 'Windows Desktop'
  const backdropHint =
    capabilities && !capabilities.supportsMica
      ? `当前系统（${buildLabel}）不支持 Windows 11 原生 Mica 材质，已自动降级为纯色背景。`
      : `为无边框窗口启用 Windows 11 DWM 原生材质与圆角阴影，自动跟随深浅色主题切换（当前生效：${appliedBackdrop} · ${buildLabel}）。`

  return (
    <SettingsSection
      plain
      title="Windows 系统特性"
      description="适配 Windows 11/10 原生窗口材质、系统强调色、任务栏指示、系统托盘与全局唤起快捷键。"
    >
      <SettingField label="窗口材质（DWM Backdrop）" description={backdropHint}>
        <SegmentedControl
          value={settings.backdrop}
          onChange={value => windowsNativeStore.setBackdrop(value)}
          options={BACKDROP_OPTIONS}
        />
      </SettingField>

      <SettingRow
        label={
          <span className="inline-flex items-center gap-2">
            <span>跟随 Windows 系统强调色</span>
            {capabilities?.accentHex && (
              <span
                className="inline-block h-3 w-3 rounded-full border border-edge"
                style={{ backgroundColor: capabilities.accentHex }}
                title={capabilities.accentHex}
              />
            )}
          </span>
        }
        description="读取 Windows 个性化主题色并应用到界面主强调色。"
      >
        <Toggle
          enabled={settings.followAccentColor}
          onChange={() => windowsNativeStore.setFollowAccentColor(!settings.followAccentColor)}
        />
      </SettingRow>

      <SettingRow
        label="任务栏进度与状态指示"
        description="会话运行中在任务栏图标显示进度脉冲；等待权限审批或提问时亮黄灯提醒；重试异常时亮红灯。"
      >
        <Toggle
          enabled={settings.taskbarProgress}
          onChange={() => windowsNativeStore.setTaskbarProgress(!settings.taskbarProgress)}
        />
      </SettingRow>

      <SettingRow
        label="关闭窗口时最小化到系统托盘"
        description="点击右上角关闭按钮时隐藏至右下角托盘继续运行，单击托盘图标可快速恢复窗口。"
      >
        <Toggle
          enabled={settings.closeToTray}
          onChange={() => windowsNativeStore.setCloseToTray(!settings.closeToTray)}
        />
      </SettingRow>

      <SettingRow
        label={`全局唤起快捷键（${capabilities?.globalHotkeyLabel ?? 'Alt+Shift+C'}）`}
        description="在任意应用中按下快捷键即可快速显示并聚焦 OCC 窗口。"
      >
        <Toggle
          enabled={settings.globalHotkey}
          onChange={() => windowsNativeStore.setGlobalHotkey(!settings.globalHotkey)}
        />
      </SettingRow>
    </SettingsSection>
  )
}
