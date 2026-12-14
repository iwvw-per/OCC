import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveBackgroundJob } from '../../store/backgroundJobStore'
import { SurfacePage } from './SurfacePage'
import { AutomationsSurface } from './AutomationsSurface'
import { BackgroundTasksSurface } from './BackgroundTasksSurface'

const {
  openSurfaceMock,
  setActiveServerMock,
  refreshAutomationMock,
  tryGetShellOutputMock,
  restoreWorkspaceMock,
  jobSnapshotRef,
  backCloseMock,
} = vi.hoisted(() => ({
  openSurfaceMock: vi.fn(),
  setActiveServerMock: vi.fn(),
  refreshAutomationMock: vi.fn().mockResolvedValue(undefined),
  tryGetShellOutputMock: vi.fn().mockResolvedValue({ output: 'hello world', truncated: false }),
  restoreWorkspaceMock: vi.fn(),
  jobSnapshotRef: { current: new Map<string, LiveBackgroundJob>() },
  backCloseMock: vi.fn(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
    i18n: { language: 'zh-CN' },
  }),
}))

vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}))

vi.mock('../../hooks/useCaptureEscape', () => ({
  useCaptureEscape: vi.fn(),
}))

vi.mock('../../hooks/useBackClose', () => ({
  useBackClose: (...args: unknown[]) => backCloseMock(...args),
}))

vi.mock('../../hooks/useServerStore', () => ({
  useServerStore: () => ({
    servers: [
      { id: 'local', name: 'Local', enabled: true },
      { id: 'remote', name: 'ARM', enabled: true },
    ],
    activeServer: { id: 'local', name: 'Local', enabled: true },
    setActiveServer: setActiveServerMock,
  }),
}))

vi.mock('../../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
  },
}))

vi.mock('../../store/surfaceStore', () => ({
  openSurface: (...args: unknown[]) => openSurfaceMock(...args),
  closeSurface: vi.fn(),
}))

vi.mock('../../hooks/useSessions', () => ({
  useSessions: () => ({
    sessions: [
      {
        id: 'sess-1',
        title: 'Demo session',
        directory: '/repo/occ',
        projectID: 'proj-1',
      },
    ],
  }),
}))

vi.mock('../../store/automationStore', () => ({
  automationStore: {
    refresh: (...args: unknown[]) => refreshAutomationMock(...args),
    create: vi.fn(),
    remove: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  },
  useAutomations: () => ({
    items: [],
    status: 'ready',
  }),
}))

vi.mock('../../store/backgroundJobStore', () => ({
  backgroundJobStore: {
    subscribe: () => () => {},
    getVersion: () => 1,
    sessionKeys: () => (jobSnapshotRef.current.size > 0 ? ['local::sess-1'] : []),
    getSnapshot: () => jobSnapshotRef.current,
    clearSettled: vi.fn(),
  },
}))

vi.mock('../../hooks/useRouter', () => ({
  useRouter: () => ({
    restoreWorkspace: restoreWorkspaceMock,
  }),
}))

vi.mock('../../store/messageStore', () => ({
  messageStore: {
    getSessionDirectory: () => '/repo/occ',
    getSessionTitle: () => 'Demo session',
  },
}))

vi.mock('../../api/shell', () => ({
  tryGetShellOutput: (...args: unknown[]) => tryGetShellOutputMock(...args),
}))

vi.mock('../../api/opencodeFeatures', () => ({
  cancelBackgroundJob: vi.fn(),
}))

vi.mock('../../api/usageStats', () => ({
  getUsageStats: vi.fn().mockResolvedValue({
    range: { from: 0, to: 1 },
    sessions: 0,
    subagents: 0,
    prompts: 0,
    steps: 0,
    tokens: {},
    cost: 0,
    tools: { mode: 'summary', totals: { calls: 0, succeeded: 0, failed: 0, unfinished: 0 } },
    activeDays: 0,
    streak: 0,
    activity: [],
    models: [],
  }),
  isUsageStatsUnsupported: () => false,
  localTimezone: () => 'UTC',
}))

vi.mock('../../api', () => ({
  getProjects: vi.fn().mockResolvedValue([]),
}))

describe('Surface components', () => {
  beforeEach(() => {
    openSurfaceMock.mockReset()
    setActiveServerMock.mockReset()
    refreshAutomationMock.mockClear()
    tryGetShellOutputMock.mockClear()
    restoreWorkspaceMock.mockReset()
    backCloseMock.mockReset()
    jobSnapshotRef.current = new Map()
  })

  it('SurfacePage renders nav, host selector, and invokes onClose from close IconButton', () => {
    const onClose = vi.fn()

    render(<SurfacePage active="automations" onClose={onClose} automationsDirectory="/repo/occ" />)

    expect(screen.getByRole('button', { name: 'surface.automations' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'surface.backgroundJobs' })).not.toHaveAttribute('aria-current')
    expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('Local')

    fireEvent.click(screen.getByRole('button', { name: 'surface.close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('SurfacePage mounts the usage stats surface when active', async () => {
    render(<SurfacePage active="usage" onClose={vi.fn()} automationsDirectory="/repo/occ" />)

    expect(screen.getByRole('button', { name: 'surface.usage.title' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByText('settings:surface.usage.hint')).toBeInTheDocument()
  })

  /**
   * 回归：移动端返回手势 / 系统返回键要能关闭工作台。
   * Android 侧 Tauri 的返回键是「WebView 能回退就 goBack，否则退出应用」，
   * 承载页必须压入守卫历史项，否则返回会直接退出 App。
   */
  it('SurfacePage registers a back-close guard while open', () => {
    const onClose = vi.fn()

    render(<SurfacePage active="automations" onClose={onClose} automationsDirectory="/repo/occ" />)

    expect(backCloseMock).toHaveBeenCalledWith(true, onClose)
  })

  it('SurfacePage does not register the back-close guard when closed', () => {
    render(<SurfacePage active={null} onClose={vi.fn()} automationsDirectory="/repo/occ" />)

    expect(backCloseMock).toHaveBeenCalledWith(false, expect.any(Function))
  })

  it('AutomationsSurface shows empty state and toggles editor card on New / Cancel', () => {
    render(<AutomationsSurface serverId="local" defaultDirectory="/repo/occ" defaultSessionId="local::sess-1" />)

    expect(screen.getByText('还没有自动化任务')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '新建自动化' }))
    expect(screen.getByRole('heading', { name: '新建自动化' })).toBeInTheDocument()
    expect(screen.getAllByText('occ').length).toBeGreaterThanOrEqual(1)

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText('还没有自动化任务')).toBeInTheDocument()
  })

  it('BackgroundTasksSurface opens job detail from a table row and navigates back', async () => {
    jobSnapshotRef.current = new Map([
      [
        'sh_123',
        {
          id: 'sh_123',
          status: 'completed',
          at: Date.UTC(2026, 11, 7, 10, 0, 0),
          title: 'npm run validate',
          exit: 0,
        },
      ],
    ])

    render(<BackgroundTasksSurface serverId="local" />)

    fireEvent.click(screen.getByText('npm run validate'))

    expect(screen.getByText('sh_123')).toBeInTheDocument()
    expect(await screen.findByText('hello world')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(screen.getByRole('table')).toBeInTheDocument()
  })
})
