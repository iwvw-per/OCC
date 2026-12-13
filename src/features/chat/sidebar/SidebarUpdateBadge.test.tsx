import { render, screen, fireEvent, act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '../../../store/updateStore'

const state = vi.hoisted(() => ({
  available: true,
  progress: { phase: 'idle', downloadedBytes: 0, totalBytes: null, error: null } as {
    phase: string
    downloadedBytes: number
    totalBytes: number | null
    error: string | null
  },
  updateState: {
    currentVersion: '2.2.52',
    currentChannel: 'stable',
    latestRelease: null,
    lastCheckedAt: null,
    dismissedVersion: null,
    hiddenToastVersion: null,
    checking: false,
    error: null,
  } as UpdateState,
  listeners: new Set<() => void>(),
  updateListeners: new Set<() => void>(),
  hideToast: vi.fn(),
  installLatest: vi.fn().mockResolvedValue(true),
  relaunchApp: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../../utils/desktopUpdater', () => ({
  isDesktopUpdaterAvailable: () => state.available,
  desktopUpdater: {
    subscribe: (listener: () => void) => {
      state.listeners.add(listener)
      return () => state.listeners.delete(listener)
    },
    getSnapshot: () => state.progress,
    installLatest: (url?: string) => state.installLatest(url),
    relaunchApp: () => state.relaunchApp(),
  },
}))

vi.mock('../../../store/updateStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../store/updateStore')>()
  return {
    ...actual,
    useUpdateStore: () => {
      return state.updateState
    },
    updateStore: {
      ...actual.updateStore,
      hideToastForCurrentVersion: () => state.hideToast(),
    },
  }
})

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (!options) return key
      if ('percent' in options) return `${key}:${options.percent}`
      if ('version' in options) return `${key}:${options.version}`
      if ('error' in options) return `${key}:${options.error}`
      return key
    },
  }),
}))

function setProgress(next: Partial<typeof state.progress>) {
  state.progress = { ...state.progress, ...next }
  act(() => {
    state.listeners.forEach(listener => listener())
  })
}

function setUpdateState(next: Partial<UpdateState>) {
  state.updateState = { ...state.updateState, ...next }
}

describe('SidebarUpdateBadge', () => {
  beforeEach(() => {
    state.available = true
    state.progress = { phase: 'idle', downloadedBytes: 0, totalBytes: null, error: null }
    state.updateState = {
      currentVersion: '2.2.52',
      currentChannel: 'stable',
      latestRelease: null,
      lastCheckedAt: null,
      dismissedVersion: null,
      hiddenToastVersion: null,
      checking: false,
      error: null,
    }
    state.listeners.clear()
    state.hideToast.mockReset()
    state.installLatest.mockReset().mockResolvedValue(true)
    state.relaunchApp.mockReset().mockResolvedValue(undefined)
  })

  it('无可用更新且空闲/检查阶段不渲染', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const { container, rerender } = render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    expect(container.firstChild).toBeNull()

    setProgress({ phase: 'checking' })
    rerender(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('发现新版本且未忽略时显示可用更新态（桌面与 Web 均生效）', async () => {
    state.available = false
    setUpdateState({
      latestRelease: {
        version: '2.2.53',
        tagName: 'v2.2.53',
        url: 'https://example.com',
        publishedAt: null,
        name: null,
      },
    })
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    const btn = screen.getByRole('button')
    expect(btn.getAttribute('data-update-badge')).toBe('available')
    expect(screen.getByText('about.badgeAvailable')).toBeTruthy()
  })

  it('已忽略该版本时不显示可用更新态', async () => {
    setUpdateState({
      latestRelease: {
        version: '2.2.53',
        tagName: 'v2.2.53',
        url: 'https://example.com',
        publishedAt: null,
        name: null,
      },
      dismissedVersion: '2.2.53',
    })
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const { container } = render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('下载中显示百分比与进度条', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    setProgress({ phase: 'downloading', downloadedBytes: 54, totalBytes: 100 })
    expect(screen.getByText('about.badgeDownloading:54')).toBeTruthy()
    expect(screen.getByRole('button').getAttribute('data-update-badge')).toBe('downloading')
  })

  it('缺少总字节时显示不定态文案', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    setProgress({ phase: 'downloading', downloadedBytes: 1024, totalBytes: null })
    expect(screen.getByText('about.badgeDownloadingUnknown')).toBeTruthy()
  })

  it('安装中、就绪与失败分别显示对应文案与状态标记', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)

    setProgress({ phase: 'installing' })
    expect(screen.getByText('about.badgeInstalling')).toBeTruthy()
    expect(screen.getByRole('button').getAttribute('data-update-badge')).toBe('installing')

    setProgress({ phase: 'ready' })
    expect(screen.getByText('about.badgeReady')).toBeTruthy()
    expect(screen.getByRole('button').getAttribute('data-update-badge')).toBe('ready')

    setProgress({ phase: 'error', error: 'network timeout' })
    expect(screen.getByText('about.badgeError')).toBeTruthy()
    expect(screen.getByRole('button').getAttribute('data-update-badge')).toBe('error')
  })

  it('百分比钳制在 0~100 之间', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)

    setProgress({ phase: 'downloading', downloadedBytes: 200, totalBytes: 100 })
    expect(screen.getByText('about.badgeDownloading:100')).toBeTruthy()

    setProgress({ phase: 'downloading', downloadedBytes: 0, totalBytes: 100 })
    expect(screen.getByText('about.badgeDownloading:0')).toBeTruthy()
  })

  it('桌面端点击「有更新」一键触发下载安装，Web 端点击跳转关于页', async () => {
    setUpdateState({
      latestRelease: {
        version: '2.2.53',
        tagName: 'v2.2.53',
        url: 'https://example.com',
        publishedAt: null,
        name: null,
      },
    })
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const onOpenAbout = vi.fn()
    const { unmount } = render(<SidebarUpdateBadge onOpenAbout={onOpenAbout} />)
    fireEvent.click(screen.getByRole('button'))
    expect(state.hideToast).toHaveBeenCalledTimes(1)
    expect(state.installLatest).toHaveBeenCalledWith(
      'https://github.com/iwvw-per/OCC/releases/download/v2.2.53/latest.json',
    )
    expect(onOpenAbout).not.toHaveBeenCalled()
    unmount()

    state.available = false
    render(<SidebarUpdateBadge onOpenAbout={onOpenAbout} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onOpenAbout).toHaveBeenCalledTimes(1)
  })

  it('桌面端点击「重启更新」直接重启应用；下载/失败态点击跳转关于页', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const onOpenAbout = vi.fn()
    render(<SidebarUpdateBadge onOpenAbout={onOpenAbout} />)

    setProgress({ phase: 'ready' })
    fireEvent.click(screen.getByRole('button'))
    expect(state.hideToast).toHaveBeenCalledTimes(1)
    expect(state.relaunchApp).toHaveBeenCalledTimes(1)
    expect(onOpenAbout).not.toHaveBeenCalled()

    setProgress({ phase: 'error', error: 'timeout' })
    fireEvent.click(screen.getByRole('button'))
    expect(onOpenAbout).toHaveBeenCalledTimes(1)
  })

  it('非桌面端忽略桌面 updater 进度且无可用更新时不渲染', async () => {
    state.available = false
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const { container } = render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    setProgress({ phase: 'downloading', downloadedBytes: 1, totalBytes: 2 })
    expect(container.firstChild).toBeNull()
  })
})
