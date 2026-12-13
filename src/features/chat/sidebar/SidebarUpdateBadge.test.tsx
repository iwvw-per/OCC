import { render, screen, fireEvent, act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  available: true,
  progress: { phase: 'idle', downloadedBytes: 0, totalBytes: null, error: null } as {
    phase: string
    downloadedBytes: number
    totalBytes: number | null
    error: string | null
  },
  listeners: new Set<() => void>(),
}))

vi.mock('../../../utils/desktopUpdater', () => ({
  isDesktopUpdaterAvailable: () => state.available,
  desktopUpdater: {
    subscribe: (listener: () => void) => {
      state.listeners.add(listener)
      return () => state.listeners.delete(listener)
    },
    getSnapshot: () => state.progress,
  },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && 'percent' in options ? `${key}:${options.percent}` : key,
  }),
}))

function setProgress(next: Partial<typeof state.progress>) {
  state.progress = { ...state.progress, ...next }
  act(() => {
    state.listeners.forEach(listener => listener())
  })
}

describe('SidebarUpdateBadge', () => {
  beforeEach(() => {
    state.available = true
    state.progress = { phase: 'idle', downloadedBytes: 0, totalBytes: null, error: null }
    state.listeners.clear()
  })

  it('空闲与检查阶段不渲染', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const { container, rerender } = render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    expect(container.firstChild).toBeNull()

    setProgress({ phase: 'checking' })
    rerender(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('下载中显示百分比', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    setProgress({ phase: 'downloading', downloadedBytes: 54, totalBytes: 100 })
    expect(screen.getByText('about.badgeDownloading:54')).toBeTruthy()
  })

  it('缺少总字节时显示不定态文案', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    setProgress({ phase: 'downloading', downloadedBytes: 1024, totalBytes: null })
    expect(screen.getByText('about.badgeDownloadingUnknown')).toBeTruthy()
  })

  it('安装中与就绪分别显示对应文案', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)

    setProgress({ phase: 'installing' })
    expect(screen.getByText('about.badgeInstalling')).toBeTruthy()

    setProgress({ phase: 'ready' })
    expect(screen.getByText('about.badgeReady')).toBeTruthy()
  })

  it('百分比钳制在 0~100 之间', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    render(<SidebarUpdateBadge onOpenAbout={() => {}} />)

    setProgress({ phase: 'downloading', downloadedBytes: 200, totalBytes: 100 })
    expect(screen.getByText('about.badgeDownloading:100')).toBeTruthy()

    setProgress({ phase: 'downloading', downloadedBytes: 0, totalBytes: 100 })
    expect(screen.getByText('about.badgeDownloading:0')).toBeTruthy()
  })

  it('点击跳转关于页', async () => {
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const onOpenAbout = vi.fn()
    render(<SidebarUpdateBadge onOpenAbout={onOpenAbout} />)
    setProgress({ phase: 'ready' })
    fireEvent.click(screen.getByRole('button'))
    expect(onOpenAbout).toHaveBeenCalledTimes(1)
  })

  it('非桌面端不渲染', async () => {
    state.available = false
    const { SidebarUpdateBadge } = await import('./SidebarUpdateBadge')
    const { container } = render(<SidebarUpdateBadge onOpenAbout={() => {}} />)
    setProgress({ phase: 'downloading', downloadedBytes: 1, totalBytes: 2 })
    expect(container.firstChild).toBeNull()
  })
})
