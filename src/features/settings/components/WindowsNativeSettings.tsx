import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { getDesktopPlatform } from '../../../utils/tauri'
import {
  windowsNativeStore,
  type WindowsBackdropMaterial,
} from '../../../utils/windowsNative'
import { SegmentedControl, SettingField, SettingRow, SettingsSection, Toggle } from './SettingsUI'

const BACKDROP_LABEL_KEYS: Record<WindowsBackdropMaterial, string> = {
  none: 'windowsNative.backdropNone',
  mica: 'windowsNative.backdropMica',
  'mica-alt': 'windowsNative.backdropMicaAlt',
  acrylic: 'windowsNative.backdropAcrylic',
}

export function WindowsNativeSettings() {
  const { t } = useTranslation('settings')
  const snapshot = useSyncExternalStore(windowsNativeStore.subscribe, windowsNativeStore.getSnapshot)

  if (getDesktopPlatform() !== 'windows') {
    return null
  }

  const { settings, capabilities, appliedBackdrop } = snapshot
  const buildLabel = capabilities?.buildNumber
    ? t('windowsNative.buildLabel', { build: capabilities.buildNumber })
    : t('windowsNative.desktopLabel')
  const backdropLabel = (material: WindowsBackdropMaterial) => t(BACKDROP_LABEL_KEYS[material])
  const appliedLabel = backdropLabel(appliedBackdrop)

  const backdropOptions: { value: WindowsBackdropMaterial; label: string }[] = [
    { value: 'none', label: t('windowsNative.backdropNone') },
  ]
  if (!capabilities || capabilities.supportsMica) {
    backdropOptions.push({ value: 'mica', label: t('windowsNative.backdropMica') })
  }
  if (!capabilities || capabilities.supportsMicaAlt) {
    backdropOptions.push({ value: 'mica-alt', label: t('windowsNative.backdropMicaAlt') })
  }
  if (!capabilities || capabilities.supportsAcrylic) {
    backdropOptions.push({ value: 'acrylic', label: t('windowsNative.backdropAcrylic') })
  }

  const selectedBackdrop = backdropOptions.some(option => option.value === settings.backdrop)
    ? settings.backdrop
    : appliedBackdrop

  const backdropHint =
    capabilities && !capabilities.supportsMica
      ? t('windowsNative.backdropUnsupported', { build: buildLabel })
      : t('windowsNative.backdropHint', { applied: appliedLabel, build: buildLabel })

  const followAccentLabel = t('windowsNative.followAccentColor')
  const globalHotkeyLabel = t('windowsNative.globalHotkey', {
    hotkey: capabilities?.globalHotkeyLabel ?? 'Alt+Shift+C',
  })

  return (
    <SettingsSection title={t('windowsNative.sectionTitle')} description={t('windowsNative.sectionDescription')}>
      <SettingField label={t('windowsNative.backdrop')} description={backdropHint}>
        <SegmentedControl
          value={selectedBackdrop}
          onChange={value => windowsNativeStore.setBackdrop(value)}
          options={backdropOptions}
        />
      </SettingField>

      <SettingRow
        label={
          <span className="inline-flex items-center gap-2">
            <span>{followAccentLabel}</span>
            {capabilities?.accentHex && (
              <span
                className="inline-block h-3 w-3 rounded-full border border-edge"
                style={{ backgroundColor: capabilities.accentHex }}
                title={capabilities.accentHex}
              />
            )}
          </span>
        }
        description={t('windowsNative.followAccentColorDesc')}
        searchLabel={followAccentLabel}
      >
        <Toggle
          enabled={settings.followAccentColor}
          onChange={() => windowsNativeStore.setFollowAccentColor(!settings.followAccentColor)}
        />
      </SettingRow>

      <SettingRow
        label={t('windowsNative.taskbarProgress')}
        description={t('windowsNative.taskbarProgressDesc')}
      >
        <Toggle
          enabled={settings.taskbarProgress}
          onChange={() => windowsNativeStore.setTaskbarProgress(!settings.taskbarProgress)}
        />
      </SettingRow>

      <SettingRow label={t('windowsNative.closeToTray')} description={t('windowsNative.closeToTrayDesc')}>
        <Toggle
          enabled={settings.closeToTray}
          onChange={() => windowsNativeStore.setCloseToTray(!settings.closeToTray)}
        />
      </SettingRow>

      <SettingRow label={globalHotkeyLabel} description={t('windowsNative.globalHotkeyDesc')}>
        <Toggle
          enabled={settings.globalHotkey}
          onChange={() => windowsNativeStore.setGlobalHotkey(!settings.globalHotkey)}
        />
      </SettingRow>
    </SettingsSection>
  )
}
