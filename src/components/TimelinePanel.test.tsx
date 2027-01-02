import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { timelineStore } from '../store/timelineStore'
import { TimelinePanel } from './TimelinePanel'
import type { TimelineTask, TimelineTree } from '../api/timeline'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const table: Record<string, string> = {
        'workStatus.timeline.unavailableTitle': '未检测到时间线插件',
        'workStatus.timeline.installPromptLabel': '发给 Agent 的安装指令',
        'workStatus.timeline.installPromptCopy': '复制安装指令',
        'workStatus.timeline.installPromptCopied': '已复制',
        'workStatus.timeline.installPrompt': '请安装 opencode.timeline 插件',
        'workStatus.timeline.mcodeUnavailableHint': '未检测到 mcode bridge 的 Timeline 支持',
        'workStatus.timeline.mcodeInstallPrompt': '请在本机安装/更新 OCC Timeline 并验证 mcode bridge',
        'workStatus.timeline.emptyTitle': '本次会话还没有任务树',
        'workStatus.timeline.loading': '正在读取任务树…',
        'workStatus.timeline.progress': '进度',
        'workStatus.timeline.status.done': '已完成',
        'workStatus.timeline.status.active': '进行中',
        'workStatus.timeline.status.pending': '待办',
        'workStatus.timeline.status.paused': '已暂停',
        'workStatus.timeline.status.blocked': '受阻',
        'workStatus.timeline.status.retired': '已归档',
      }
      const value = table[key] ?? key
      if (opts && typeof opts.count === 'number') return value.replace('{{count}}', String(opts.count))
      return value
    },
  }),
}))

const CLIPBOARD = vi.hoisted(() => ({ copyTextToClipboard: vi.fn() }))
vi.mock('../utils', async () => {
  const actual = await vi.importActual<typeof import('../utils')>('../utils')
  return { ...actual, copyTextToClipboard: CLIPBOARD.copyTextToClipboard }
})

const RPC = vi.hoisted(() => ({ getSessionTimeline: vi.fn() }))
vi.mock('../api/timeline', async () => {
  const actual = await vi.importActual<typeof import('../api/timeline')>('../api/timeline')
  return { ...actual, getSessionTimeline: RPC.getSessionTimeline }
})

const HARNESS = vi.hoisted(() => ({ id: 'opencode' as 'opencode' | 'mcode' }))
vi.mock('../api/harness/registry', async () => {
  const actual = await vi.importActual<typeof import('../api/harness/registry')>('../api/harness/registry')
  return { ...actual, getHarnessId: () => HARNESS.id }
})

const SERVER = 'server-a'
const RAW = 'ses_panel'
const SESSION = `${SERVER}::${RAW}`
const KEY = SESSION

function task(id: string, extra: Partial<TimelineTask> = {}): TimelineTask {
  return {
    id,
    parent: null,
    title: id,
    description: '',
    status: 'pending',
    done: [0, 1],
    timeShare: 1,
    remaining: null,
    mode: 'serial',
    note: '',
    details: '',
    priority: null,
    createdAt: 1,
    updatedAt: 1,
    history: [],
    ...extra,
  }
}

function tree(tasks: TimelineTask[]): TimelineTree {
  return { id: 't1', sessionID: RAW, title: '计划', description: '', tasks, createdAt: 1, updatedAt: 1 }
}

beforeEach(() => {
  HARNESS.id = 'opencode'
  timelineStore.reset()
  RPC.getSessionTimeline.mockReset()
  CLIPBOARD.copyTextToClipboard.mockReset()
})

describe('TimelinePanel', () => {
  it('插件不可用时给出明确提示', async () => {
    const { PluginRpcError } = await import('../api/pluginRpc')
    RPC.getSessionTimeline.mockRejectedValue(new PluginRpcError('no rpc', 404, true))
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('未检测到时间线插件')).toBeDefined())
  })

  it('插件不可用时提供可复制的 Agent 安装指令', async () => {
    const { PluginRpcError } = await import('../api/pluginRpc')
    RPC.getSessionTimeline.mockRejectedValue(new PluginRpcError('no rpc', 404, true))
    CLIPBOARD.copyTextToClipboard.mockResolvedValue(undefined)
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('请安装 opencode.timeline 插件')).toBeDefined())
    fireEvent.click(screen.getByText('复制安装指令'))
    await waitFor(() =>
      expect(CLIPBOARD.copyTextToClipboard).toHaveBeenCalledWith('请安装 opencode.timeline 插件'),
    )
    await waitFor(() => expect(screen.getByText('已复制')).toBeDefined())
  })

  it('mcode 不可用时复制 mcode bridge 专用的 Agent 安装指令', async () => {
    HARNESS.id = 'mcode'
    const { PluginRpcError } = await import('../api/pluginRpc')
    RPC.getSessionTimeline.mockRejectedValue(new PluginRpcError('timeline core not found next to bridge', 500, true))
    CLIPBOARD.copyTextToClipboard.mockResolvedValue(undefined)
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('未检测到 mcode bridge 的 Timeline 支持')).toBeDefined())
    expect(screen.getByText('请在本机安装/更新 OCC Timeline 并验证 mcode bridge')).toBeDefined()
    fireEvent.click(screen.getByText('复制安装指令'))
    await waitFor(() =>
      expect(CLIPBOARD.copyTextToClipboard).toHaveBeenCalledWith('请在本机安装/更新 OCC Timeline 并验证 mcode bridge'),
    )
  })

  it('没有任务树时给出空态', async () => {
    RPC.getSessionTimeline.mockResolvedValue({ trees: [], selected: null, annotations: [], reports: [] })
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('本次会话还没有任务树')).toBeDefined())
  })

  it('渲染树标题与进度百分比', async () => {
    RPC.getSessionTimeline.mockResolvedValue({
      trees: [tree([task('写代码', { status: 'done' }), task('做联调')])],
      selected: 't1', annotations: [], reports: [],
    })
    const { container } = render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('计划')).toBeDefined())
    expect(container.textContent).toContain('50.0')
    expect(screen.getByText('写代码')).toBeDefined()
  })

  it('已归档任务不出现', async () => {
    RPC.getSessionTimeline.mockResolvedValue({
      trees: [tree([task('保留'), task('归档', { status: 'retired' })])],
      selected: 't1', annotations: [], reports: [],
    })
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('保留')).toBeDefined())
    expect(screen.queryByText('归档')).toBeNull()
  })

  it('store 已有数据时不再请求', async () => {
    timelineStore.set(KEY, { state: { trees: [tree([task('a')])], selected: 't1', annotations: [], reports: [] }, available: true })
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(RPC.getSessionTimeline).not.toHaveBeenCalled()
  })

  it('进度条分段带动态纹路类名', async () => {
    timelineStore.set(KEY, {
      state: {
        trees: [tree([task('任务', { status: 'active', done: [1, 2] })])],
        selected: 't1', annotations: [], reports: [],
      },
      available: true,
    })
    const { container } = render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    expect(container.querySelector('[role="progressbar"] [data-part="active"]')?.className).toContain('timeline-progress-fill')
  })

  it('点击进度段显示该段明细', async () => {
    timelineStore.set(KEY, {
      state: {
        trees: [tree([task('任务', { status: 'active', done: [1, 2] })])],
        selected: 't1', annotations: [], reports: [],
      },
      available: true,
    })
    const { container } = render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    expect(screen.getAllByText('任务')).toHaveLength(1)
    const donePart = container.querySelector('[role="progressbar"] [data-part="done"]') as HTMLElement
    fireEvent.click(donePart)
    expect(screen.getAllByText('任务').length).toBeGreaterThan(1)
  })

  it('优先级标签排在状态标签之前', async () => {
    timelineStore.set(KEY, {
      state: {
        trees: [tree([task('任务', { status: 'active', priority: 'P1' })])],
        selected: 't1', annotations: [], reports: [],
      },
      available: true,
    })
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    const meta = screen.getByText('P1').parentElement!
    expect(meta.textContent!.indexOf('P1')).toBeLessThan(meta.textContent!.indexOf('进行中'))
  })

  it('展开/折叠全部合并为单个切换按钮', async () => {
    timelineStore.set(KEY, {
      state: {
        trees: [tree([task('父', { parent: null }), task('子', { parent: '父' })])],
        selected: 't1',
        annotations: [],
        reports: [],
      },
      available: true,
    })
    const { container } = render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    const rowToggle = () => container.querySelector('button[aria-expanded]') as HTMLElement
    expect(rowToggle().getAttribute('aria-expanded')).toBe('true')
    const toggle = screen.getByLabelText('workStatus.timeline.collapseAll')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByLabelText('workStatus.timeline.expandAll')).toBeNull()
    fireEvent.click(toggle)
    await waitFor(() => expect(rowToggle().getAttribute('aria-expanded')).toBe('false'))
    expect(screen.getByLabelText('workStatus.timeline.expandAll').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByLabelText('workStatus.timeline.expandAll'))
    await waitFor(() => expect(rowToggle().getAttribute('aria-expanded')).toBe('true'))
    expect(screen.getByLabelText('workStatus.timeline.collapseAll').getAttribute('aria-pressed')).toBe('false')
  })

  it('折叠父任务后子任务隐藏', async () => {
    timelineStore.set(KEY, {
      state: { trees: [tree([task('父'), task('子', { parent: '父' })])], selected: 't1', annotations: [], reports: [] },
      available: true,
    })
    const { container } = render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    const toggle = container.querySelector('button[aria-expanded]') as HTMLElement
    expect(toggle).not.toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'))
  })
})
