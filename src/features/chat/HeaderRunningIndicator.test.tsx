import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HeaderRunningIndicator } from './HeaderRunningIndicator'
import { backgroundJobStore } from '../../store/backgroundJobStore'
import { childSessionStore } from '../../store/childSessionStore'
import {
  clearWorkStatusPanelVisible,
  setWorkStatusPanelVisible,
} from '../workStatus/workStatusVisibilityStore'

let sidebarBehavior: 'docked' | 'overlay' = 'docked'
const reconcileMock = vi.fn()

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string; count?: number }) => {
      if (opts?.defaultValue) {
        return opts.defaultValue.replace('{{count}}', String(opts.count ?? ''))
      }
      return key
    },
  }),
}))

vi.mock('./chatViewport', () => ({
  useChatViewport: () => ({
    presentation: { isCompact: sidebarBehavior === 'overlay' },
    interaction: { sidebarBehavior, bottomPanelBehavior: sidebarBehavior },
  }),
}))

vi.mock('../../store/paneLayoutStore', () => ({
  usePaneLayout: () => ({ focusedPaneId: 'pane-main' }),
}))

vi.mock('../../hooks/useReconcileBackgroundJobs', () => ({
  useReconcileBackgroundJobs: (...args: unknown[]) => reconcileMock(...args),
}))

vi.mock('../../contexts/SessionNavigationContext', () => ({
  useSessionNavigation: () => ({
    navigateToSession: vi.fn(),
    openSessionInSplit: vi.fn(),
  }),
}))

vi.mock('../workStatus/BackgroundJobDialog', () => ({
  BackgroundJobDialog: ({ job }: { job: { title: string } | null }) =>
    job ? <div data-testid="job-dialog">{job.title}</div> : null,
}))

vi.mock('../workStatus/SubagentDialog', () => ({
  SubagentDialog: ({ child }: { child: { title: string } | null }) =>
    child ? <div data-testid="subagent-dialog">{child.title}</div> : null,
}))

const SESSION_ID = 'srv::ses_main'

describe('HeaderRunningIndicator', () => {
  beforeEach(() => {
    sidebarBehavior = 'docked'
    reconcileMock.mockClear()
    backgroundJobStore.clear(SESSION_ID)
    childSessionStore.clearAll()
    clearWorkStatusPanelVisible('pane-main')
  })

  it('hides when there are no running commands or subagents', () => {
    setWorkStatusPanelVisible('pane-main', false)
    const { container } = render(<HeaderRunningIndicator sessionId={SESSION_ID} serverId="srv" />)
    expect(container.querySelector('[data-running-indicator]')).toBeNull()
  })

  it('hides on desktop when the work status panel is visible', () => {
    setWorkStatusPanelVisible('pane-main', true)
    backgroundJobStore.set(SESSION_ID, {
      id: 'sh_1',
      status: 'running',
      at: 100,
      title: 'npm run build',
      authoritative: true,
    })

    const { container } = render(<HeaderRunningIndicator sessionId={SESSION_ID} serverId="srv" />)
    expect(container.querySelector('[data-running-indicator]')).toBeNull()
    expect(reconcileMock).toHaveBeenCalledWith(null, 'srv')
  })

  it('shows indicator and popover with running commands and subagents when work status panel is collapsed', () => {
    setWorkStatusPanelVisible('pane-main', false)
    backgroundJobStore.set(SESSION_ID, {
      id: 'sh_1',
      status: 'running',
      at: 200,
      title: 'npm run validate',
      authoritative: true,
    })
    // 已注册为子会话的后台子代理应自动从命令列表去重
    backgroundJobStore.set(SESSION_ID, {
      id: 'ses_child_1',
      status: 'running',
      at: 150,
      title: 'duplicated subagent job',
      authoritative: true,
    })
    childSessionStore.registerChildSession(
      {
        id: 'ses_child_1',
        slug: 'ses_child_1',
        parentID: 'ses_main',
        title: '代码审计子代理',
        directory: '/repo/OCC',
        projectID: 'proj',
        version: '1',
        time: { created: 150, updated: 150 },
      },
      'srv',
      'running',
    )
    // 已完成的子代理不计入运行中
    childSessionStore.registerChildSession(
      {
        id: 'ses_child_done',
        slug: 'ses_child_done',
        parentID: 'ses_main',
        title: '已完成子代理',
        directory: '/repo/OCC',
        projectID: 'proj',
        version: '1',
        time: { created: 100, updated: 100 },
      },
      'srv',
      'idle',
    )

    render(<HeaderRunningIndicator sessionId={SESSION_ID} serverId="srv" />)

    const trigger = screen.getByRole('button', { name: '正在运行 2 项任务' })
    expect(trigger).toHaveTextContent('2')

    fireEvent.click(trigger)
    expect(screen.getByText('代码审计子代理')).toBeTruthy()
    expect(screen.getByText('npm run validate')).toBeTruthy()
    expect(screen.queryByText('duplicated subagent job')).toBeNull()
    expect(screen.queryByText('已完成子代理')).toBeNull()

    fireEvent.click(screen.getByText('npm run validate'))
    expect(screen.getByTestId('job-dialog')).toHaveTextContent('npm run validate')
  })

  it('shows indicator on mobile overlay layout even if panel visibility flag is true', () => {
    sidebarBehavior = 'overlay'
    setWorkStatusPanelVisible('pane-main', true)
    childSessionStore.registerChildSession(
      {
        id: 'ses_child_m',
        slug: 'ses_child_m',
        parentID: 'ses_main',
        title: '移动端测试子代理',
        directory: '/repo/OCC',
        projectID: 'proj',
        version: '1',
        time: { created: 100, updated: 100 },
      },
      'srv',
      'running',
    )

    render(<HeaderRunningIndicator sessionId={SESSION_ID} serverId="srv" compact />)

    const trigger = screen.getByRole('button', { name: '正在运行 1 项任务' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByText('移动端测试子代理'))
    expect(screen.getByTestId('subagent-dialog')).toHaveTextContent('移动端测试子代理')
  })
})
