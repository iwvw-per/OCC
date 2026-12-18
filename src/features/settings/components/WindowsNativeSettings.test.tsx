import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../../i18n'
import { WindowsNativeSettings } from './WindowsNativeSettings'
import type { WindowsNativeSnapshot } from '../../../utils/windowsNative'

const state = vi.hoisted(() => ({
  platform: 'windows' as 'windows' | 'macos' | 'linux' | null,
  snapshot: null as WindowsNativeSnapshot | null,
  setBackdrop: vi.fn(),
  setFollowAccentColor: vi.fn(),
  setTaskbarProgress: vi.fn(),
  setCloseToTray: vi.fn(),
  setGlobalHotkey: vi.fn(),
}))

vi.mock('../../../utils/tauri', () => ({
  getDesktopPlatform: () => state.platform,
}))

vi.mock('../../../utils/windowsNative', () => ({
  windowsNativeStore: {
    subscribe: () => () => {},
    getSnapshot: () => state.snapshot,
    setBackdrop: (value: unknown) => state.setBackdrop(value),
    setFollowAccentColor: (value: unknown) => state.setFollowAccentColor(value),
    setTaskbarProgress: (value: unknown) => state.setTaskbarProgress(value),
    setCloseToTray: (value: unknown) => state.setCloseToTray(value),
    setGlobalHotkey: (value: unknown) => state.setGlobalHotkey(value),
  },
}))

function makeSnapshot(overrides: Partial<WindowsNativeSnapshot> = {}): WindowsNativeSnapshot {
  return {
    settings: {
      backdrop: 'mica',
      followAccentColor: false,
      closeToTray: false,
      globalHotkey: false,
      taskbarProgress: true,
    },
    capabilities: {
      supported: true,
      buildNumber: 22631,
      isWindows11: true,
      supportsMica: true,
      supportsMicaAlt: true,
      supportsAcrylic: true,
      accentHex: '#112233',
      accentHsl: '210 50% 40%',
      closeToTray: false,
      globalHotkeyEnabled: false,
      globalHotkeyLabel: 'Alt+Shift+C',
    },
    appliedBackdrop: 'mica',
    ...overrides,
  }
}

describe('WindowsNativeSettings', () => {
  beforeEach(() => {
    state.platform = 'windows'
    state.snapshot = makeSnapshot()
    state.setBackdrop.mockReset()
    state.setFollowAccentColor.mockReset()
    state.setTaskbarProgress.mockReset()
    state.setCloseToTray.mockReset()
    state.setGlobalHotkey.mockReset()
  })

  it('非 Windows 平台不渲染任何内容', () => {
    state.platform = 'linux'
    const { container } = render(<WindowsNativeSettings />)
    expect(container.firstChild).toBeNull()
  })

  it('渲染翻译后的标题、描述与全部支持的材质选项', () => {
    render(<WindowsNativeSettings />)

    expect(screen.getByText(i18n.t('settings:windowsNative.sectionTitle'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('settings:windowsNative.sectionDescription'))).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: i18n.t('settings:windowsNative.backdropNone') })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Mica' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Mica Alt' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Acrylic' })).toBeInTheDocument()
  })

  it('选择材质时调用 setBackdrop', () => {
    render(<WindowsNativeSettings />)

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Acrylic' }), { button: 0, ctrlKey: false })
    fireEvent.click(screen.getByRole('tab', { name: 'Acrylic' }))

    expect(state.setBackdrop).toHaveBeenCalledWith('acrylic')
  })

  it('不支持 Mica 的系统只显示纯色选项并提示已降级', () => {
    state.snapshot = makeSnapshot({
      appliedBackdrop: 'none',
      capabilities: {
        ...makeSnapshot().capabilities!,
        buildNumber: 19045,
        isWindows11: false,
        supportsMica: false,
        supportsMicaAlt: false,
        supportsAcrylic: false,
      },
    })
    render(<WindowsNativeSettings />)

    expect(screen.getAllByRole('tab')).toHaveLength(1)
    expect(screen.queryByRole('tab', { name: 'Mica' })).toBeNull()
    const buildLabel = i18n.t('settings:windowsNative.buildLabel', { build: 19045 })
    expect(
      screen.getByText(i18n.t('settings:windowsNative.backdropUnsupported', { build: buildLabel })),
    ).toBeInTheDocument()
  })

  it('各个开关分别调用对应的 store 方法', () => {
    render(<WindowsNativeSettings />)

    const switches = screen.getAllByRole('switch')
    expect(switches).toHaveLength(4)

    fireEvent.click(switches[0])
    expect(state.setFollowAccentColor).toHaveBeenCalledWith(true)

    fireEvent.click(switches[1])
    expect(state.setTaskbarProgress).toHaveBeenCalledWith(false)

    fireEvent.click(switches[2])
    expect(state.setCloseToTray).toHaveBeenCalledWith(true)

    fireEvent.click(switches[3])
    expect(state.setGlobalHotkey).toHaveBeenCalledWith(true)
  })
})
