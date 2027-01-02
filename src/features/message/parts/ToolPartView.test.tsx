import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToolPartView } from './ToolPartView'
import { SessionNavigationContext } from '../../../contexts/SessionNavigationContext'
import type { ToolPart } from '../../../types/message'

const { getActiveCalibratedNowMock, useChildSessionStatusMock, extractToolDataMock } = vi.hoisted(() => ({
  getActiveCalibratedNowMock: vi.fn<() => number | undefined>(() => undefined),
  useChildSessionStatusMock: vi.fn<() => string | undefined>(() => undefined),
  extractToolDataMock: vi.fn<() => Record<string, unknown>>(() => ({})),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (key === 'toolPart.running') return 'Running'
      if (key === 'toolPart.failed') return 'Failed'
      if (key === 'toolPart.interrupted') return 'Interrupted'
      return key
    },
  }),
}))

vi.mock('../../../hooks', () => ({
  useDelayedRender: (show: boolean) => show,
  useDisclosureScrollLock: () => ({
    rootRef: () => undefined,
    headerRef: () => undefined,
    withScrollLock: (action: () => void) => action(),
  }),
  useCompositorExpand: (open: boolean) => ({
    contentRef: { current: null },
    layoutOpen: open,
    keepMounted: open,
    panelClassName: 'transition-[grid-template-rows] duration-300 ease-in-out',
  }),
}))

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({
    inlineToolRequests: false,
    immersiveMode: false,
    compactInlinePermission: false,
  }),
}))

vi.mock('../../../store/childSessionStore', () => ({
  childSessionStore: {
    getSessionInfo: () => undefined,
  },
  useChildSessionStatus: useChildSessionStatusMock,
}))

vi.mock('../../../store/serverStore', () => ({
  serverStore: {
    getActiveCalibratedNow: getActiveCalibratedNowMock,
    // store 模块在导入期会注册 onServerChange 订阅，
    // mock 必须提供这个函数，否则整个模块图加载失败。
    onServerChange: () => () => {},
    getActiveServerId: () => 'local',
  },
}))

vi.mock('../../chat/InlineToolRequestContext', () => ({
  useInlineToolRequests: () => ({
    pendingPermissions: [],
    pendingQuestions: [],
    onPermissionReply: vi.fn(),
    onQuestionReply: vi.fn(),
    onQuestionReject: vi.fn(),
    isReplying: false,
  }),
  findPermissionRequestForTool: () => undefined,
  findQuestionRequestForTool: () => undefined,
}))

vi.mock('../../chat/InlinePermission', () => ({
  InlinePermission: () => null,
}))

vi.mock('../../chat/InlineQuestion', () => ({
  InlineQuestion: () => null,
}))

vi.mock('../tools', () => ({
  getToolIcon: () => <span data-testid="tool-icon">icon</span>,
  getToolColorClass: () => 'tool-color-default',
  extractToolData: extractToolDataMock,
  getToolConfig: () => undefined,
  DefaultRenderer: () => null,
  TaskRenderer: () => null,
  TaskAgentBadge: () => null,
}))

function createRunningToolPart(): ToolPart {
  return {
    id: 'tool-1',
    sessionID: 'session-1',
    messageID: 'message-1',
    type: 'tool',
    callID: 'call-1',
    tool: 'bash',
    state: {
      status: 'running',
      title: 'npm run build',
      time: { start: 7_500 },
    },
  }
}

describe('ToolPartView running duration', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    getActiveCalibratedNowMock.mockReset()
    getActiveCalibratedNowMock.mockReturnValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows the skill name next to the Skill label', () => {
    const part = {
      ...createRunningToolPart(),
      tool: 'skill',
      state: {
        status: 'completed',
        input: { id: 'academic-paper' },
        time: { start: 7_500, end: 8_000 },
      },
    } as unknown as ToolPart
    render(<ToolPartView part={part} />)
    expect(screen.getByText('Skill')).toBeInTheDocument()
    expect(screen.getByText('academic-paper')).toBeInTheDocument()
  })

  it('falls back to local wall clock when calibration is unavailable', () => {
    render(<ToolPartView part={createRunningToolPart()} />)

    expect(screen.getByText('Running')).toBeInTheDocument()
    expect(screen.getByText('2.5s')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(screen.getByText('3.0s')).toBeInTheDocument()
  })

  it('uses calibrated server time for running tools when available', () => {
    getActiveCalibratedNowMock.mockReturnValue(11_000)

    render(<ToolPartView part={createRunningToolPart()} />)

    expect(screen.getByText('3.5s')).toBeInTheDocument()
  })

  it('clamps running duration to zero when calibrated time is earlier than start', () => {
    getActiveCalibratedNowMock.mockReturnValue(7_000)

    render(<ToolPartView part={createRunningToolPart()} />)

    expect(screen.getByText('0ms')).toBeInTheDocument()
  })

  it('rounds calibrated sub-second durations before rendering', () => {
    getActiveCalibratedNowMock.mockReturnValue(7_623.456)

    render(<ToolPartView part={createRunningToolPart()} />)

    expect(screen.getByText('123ms')).toBeInTheDocument()
  })

  it('uses shared item spacing on compact and descriptive roots', () => {
    const part = createRunningToolPart()
    const { container, rerender } = render(<ToolPartView part={part} compact />)
    expect(container.firstElementChild?.className).toContain('pt-1')

    rerender(<ToolPartView part={part} descriptive />)
    expect(container.firstElementChild?.className).toContain('pt-1')
  })

  it('shows duration but no interrupted marker for reconciled tool parts', () => {
    const part = createRunningToolPart()
    part.state = {
      ...part.state,
      status: 'interrupted',
      metadata: { interrupted: true },
      time: { start: 7_500, end: 10_000 },
    }

    render(<ToolPartView part={part} />)

    expect(screen.queryByText('Interrupted')).not.toBeInTheDocument()
    expect(screen.getByText('2.5s')).toBeInTheDocument()
  })
})

describe('ToolPartView task completion icon', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function createTaskPart(status: 'running' | 'completed'): ToolPart {
    return {
      id: 'tool-task',
      sessionID: 'session-1',
      messageID: 'message-1',
      type: 'tool',
      callID: 'call-task',
      tool: 'task',
      state:
        status === 'running'
          ? { status: 'running', title: 'explore', time: { start: 1 } }
          : { status: 'completed', title: 'explore', output: 'done', time: { start: 1, end: 2 } },
    }
  }

  it('shows the outlined check icon when a task is completed', () => {
    const { container } = render(<ToolPartView part={createTaskPart('completed')} />)

    // 完成态不再用通用工具图标，而是绿色空心圆对勾
    expect(screen.queryByTestId('tool-icon')).not.toBeInTheDocument()
    const svg = container.querySelector('svg')
    expect(svg?.querySelector('circle')).not.toBeNull()
    // 空心：svg 不填充
    expect(svg?.getAttribute('fill')).toBe('none')
  })

  it('keeps the tool icon (spinner) while the task is running', () => {
    render(<ToolPartView part={createTaskPart('running')} />)
    expect(screen.getByTestId('tool-icon')).toBeInTheDocument()
  })
})

describe('ToolPartView background subagent', () => {
  beforeEach(() => {
    useChildSessionStatusMock.mockReturnValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function createBackgroundPart(): ToolPart {
    return {
      id: 'tool-bg',
      sessionID: 'session-1',
      messageID: 'message-1',
      type: 'tool',
      callID: 'call-bg',
      tool: 'subagent',
      state: {
        status: 'completed',
        title: '深入分析 core 包',
        output: 'The subagent is working in the background (sessionID: ses_bg123). You will be notified.',
        time: { start: 1, end: 2 },
      },
    }
  }

  it('shows the running-in-background label and keeps the running visual while the child runs', () => {
    useChildSessionStatusMock.mockReturnValue('running')

    render(<ToolPartView part={createBackgroundPart()} />)

    expect(screen.getByText('task.backgroundRunning')).toBeInTheDocument()
    // 父工具虽已返回，子会话仍在跑 → 不显示「已完成」对勾，仍渲染工具图表
    expect(screen.getByTestId('tool-icon')).toBeInTheDocument()
  })

  it('drops the background label once the child session is no longer running', () => {
    useChildSessionStatusMock.mockReturnValue('idle')

    render(<ToolPartView part={createBackgroundPart()} />)

    expect(screen.queryByText('task.backgroundRunning')).not.toBeInTheDocument()
  })
})

describe('ToolPartView todowrite', () => {
  it('不渲染待办卡片（待办只在信息栏与工作面板展示）', () => {
    /**
     * 对话流里再画一张待办卡片是第三份重复：输入框下方信息栏有一行进度 +
     * 可展开明细，右侧工作状态面板有完整的 Tasks 板块。
     */
    const part: ToolPart = {
      id: 'tool-todo',
      sessionID: 'session-1',
      messageID: 'message-1',
      type: 'tool',
      callID: 'call-todo',
      tool: 'todowrite',
      state: {
        status: 'completed',
        input: {
          todos: [
            { id: 't1', content: '第一步', status: 'pending', priority: 'medium' },
            { id: 't2', content: '第二步', status: 'in_progress', priority: 'medium' },
          ],
        },
        output: 'Todos updated',
        time: { start: 1, end: 2 },
      },
    }

    render(<ToolPartView part={part} />)

    /**
     * 外层工具行（图标 + 名称 + 时长）仍由 ToolPartView 提供，但**正文为空**：
     * 不再渲染任何待办条目。真实对话里这一整条也会被 MessageRenderer 的
     * stripTodoItems 剔除，不会出现在消息流中。
     */
    expect(screen.queryByText('第一步')).not.toBeInTheDocument()
    expect(screen.queryByText('第二步')).not.toBeInTheDocument()
    // 不再是待办卡片：没有「已完成 / 总数」进度
    expect(screen.queryByText(/\d+\/\d+/)).not.toBeInTheDocument()
  })
})

describe('ToolPartView parameter chip', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function toolPart(tool: string, input: Record<string, unknown>): ToolPart {
    return {
      id: 'tool-chip',
      sessionID: 'session-1',
      messageID: 'message-1',
      type: 'tool',
      callID: 'call-chip',
      tool,
      state: { status: 'completed', input, time: { start: 1, end: 2 } },
    }
  }

  /** 提供会话目录，路径才会被裁成相对形式 */
  function renderInSession(part: ToolPart, directory = '/repo') {
    return render(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: directory }}>
        <ToolPartView part={part} />
      </SessionNavigationContext.Provider>,
    )
  }

  /**
   * 回归：v2 的 tool part 不带 state.title / input.description，
   * 此前 read/edit 行只剩「Read」「Edit」，看不出作用在哪个文件上。
   */
  it('shows the file name for a read tool without a server title', () => {
    renderInSession(toolPart('read', { path: '/repo/src/App.tsx' }))

    expect(screen.getByText('Read')).toBeInTheDocument()
    expect(screen.getByText('src/App.tsx')).toBeInTheDocument()
  })

  it('shows the search term for grep', () => {
    renderInSession(toolPart('grep', { pattern: 'DisclosureRow', path: '/repo/src' }))

    expect(screen.getByText('DisclosureRow')).toBeInTheDocument()
  })

  it('drops the native title in favor of the self-drawn tooltip', () => {
    renderInSession(toolPart('edit', { path: '/repo/src/App.tsx' }))

    const chip = screen.getByText('src/App.tsx')
    // 展示相对路径，hover 仍是完整绝对路径
    expect(chip.closest('span[title]')).toBeNull()
    expect(chip.closest('[data-state]')).not.toBeNull()
  })

  it('does not render a file glyph for URL parameters and avoids boxed red border on failed descriptive rows', () => {
    const failedWebfetch: ToolPart = {
      id: 'tool-webfetch-err',
      sessionID: 'session-1',
      messageID: 'message-1',
      type: 'tool',
      callID: 'call-webfetch-err',
      tool: 'webfetch',
      state: {
        status: 'error',
        error: 'HTTP 404',
        input: { url: 'https://huggingface.co/HiggsQi/essay-humanizer/raw/main/README.md' },
        time: { start: 1, end: 2 },
      },
    }
    const { container, rerender } = render(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: '/repo' }}>
        <ToolPartView part={failedWebfetch} descriptive elevated />
      </SessionNavigationContext.Provider>,
    )

    const root = container.firstElementChild
    expect(root).toHaveAttribute('data-elevated', 'true')
    expect(root?.className).not.toContain('border-danger-100')
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()

    rerender(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: '/repo' }}>
        <ToolPartView part={toolPart('read', { path: '/repo/src/README.md' })} descriptive />
      </SessionNavigationContext.Provider>,
    )
    expect(container.querySelector('img')).not.toBeNull()
  })

  it('shows +N -M for an edit tool whose diff is a unified patch string when collapsed', () => {
    const part = toolPart('edit', { file_path: '/repo/src/App.tsx', old_string: 'a', new_string: 'b' })
    part.state.metadata = { diff: '@@ -1,2 +1 @@\n-old one\n-old two\n+new one' }
    extractToolDataMock.mockReturnValue({
      filePath: 'src/App.tsx',
      diff: '@@ -1,2 +1 @@\n-old one\n-old two\n+new one',
    })

    const { container } = render(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: '/repo' }}>
        <ToolPartView part={part} descriptive compact defaultExpanded={false} />
      </SessionNavigationContext.Provider>,
    )

    expect(container.textContent).toContain('+1')
    expect(container.textContent).toContain('-2')
    extractToolDataMock.mockReturnValue({})
  })

  it('reacts immediately when defaultExpanded changes dynamically from stepDetail settings', () => {
    const completedBash = toolPart('bash', { command: 'echo hi' })
    const { rerender } = render(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: '/repo' }}>
        <ToolPartView part={completedBash} descriptive compact defaultExpanded={false} />
      </SessionNavigationContext.Provider>,
    )

    const trigger = screen.getByRole('button')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    rerender(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: '/repo' }}>
        <ToolPartView part={completedBash} descriptive compact defaultExpanded={true} />
      </SessionNavigationContext.Provider>,
    )
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    rerender(
      <SessionNavigationContext.Provider value={{ navigateToSession: vi.fn(), currentDirectory: '/repo' }}>
        <ToolPartView part={completedBash} descriptive compact defaultExpanded={false} />
      </SessionNavigationContext.Provider>,
    )
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })
})
