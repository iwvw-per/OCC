import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 回归：移动端返回手势 / 系统返回键要能关闭设置页。
 *
 * Android 侧 Tauri 的返回键是「WebView 能回退就 goBack()，否则退出应用」，
 * 设置页必须压入守卫历史项（useBackClose），否则返回会直接退出 App。
 */

const { backCloseMock, escapeMock } = vi.hoisted(() => ({
  backCloseMock: vi.fn(),
  escapeMock: vi.fn(),
}))

vi.mock('../../hooks/useBackClose', () => ({
  useBackClose: (...args: unknown[]) => backCloseMock(...args),
}))

vi.mock('../../hooks/useCaptureEscape', () => ({
  useCaptureEscape: (...args: unknown[]) => escapeMock(...args),
}))

vi.mock('../../hooks', () => ({ useIsMobile: () => false }))
vi.mock('../../utils/tauri', () => ({ isTauri: () => false }))

vi.mock('./KeybindingsSection', () => ({ KeybindingsSection: () => null }))
vi.mock('./components/AgentSettings', () => ({ AgentSettings: () => null }))
vi.mock('./components/AppearanceSettings', () => ({ AppearanceSettings: () => null }))
vi.mock('./components/AboutSettings', () => ({ AboutSettings: () => null }))
vi.mock('./components/ChatSettings', () => ({ ChatSettings: () => null }))
vi.mock('./components/ModelsSettings', () => ({ ModelsSettings: () => null }))
vi.mock('./components/NotificationSettings', () => ({ NotificationSettings: () => null }))
vi.mock('./components/ServiceSettings', () => ({ ServiceSettings: () => null }))
vi.mock('./components/ServersSettings', () => ({ ServersSettings: () => null }))
vi.mock('./components/WorkspaceSettings', () => ({ WorkspaceSettings: () => null }))
vi.mock('./components/ConfigSettings', () => ({ ConfigSettings: () => null }))
vi.mock('./components/OpenCodeCapabilities', () => ({ OpenCodeCapabilities: () => null }))
vi.mock('./SettingsSearch', () => ({ SettingsSearch: () => null }))

const { SettingsSurface } = await import('./SettingsDialog')

describe('SettingsSurface back-close', () => {
  beforeEach(() => {
    backCloseMock.mockReset()
    escapeMock.mockReset()
    vi.stubGlobal('__APP_VERSION__', '0.0.0')
  })

  it('registers a back-close guard while open', () => {
    const onClose = vi.fn()

    render(<SettingsSurface isOpen onClose={onClose} />)

    expect(backCloseMock).toHaveBeenCalledWith(true, onClose)
  })

  it('does not register the guard when closed', () => {
    render(<SettingsSurface isOpen={false} onClose={vi.fn()} />)

    expect(backCloseMock).toHaveBeenCalledWith(false, expect.any(Function))
  })
})
