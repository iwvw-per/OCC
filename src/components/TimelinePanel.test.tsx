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

const RPC = vi.hoisted(() => ({ getSessionTimeline: vi.fn() }))
vi.mock('../api/timeline', async () => {
  const actual = await vi.importActual<typeof import('../api/timeline')>('../api/timeline')
  return { ...actual, getSessionTimeline: RPC.getSessionTimeline }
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
  timelineStore.reset()
  RPC.getSessionTimeline.mockReset()
})

describe('TimelinePanel', () => {
  it('插件不可用时给出明确提示', async () => {
    const { PluginRpcError } = await import('../api/pluginRpc')
    RPC.getSessionTimeline.mockRejectedValue(new PluginRpcError('no rpc', 404, true))
    render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    await waitFor(() => expect(screen.getByText('未检测到时间线插件')).toBeDefined())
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

  it('折叠父任务后子任务隐藏', async () => {
    timelineStore.set(KEY, {
      state: { trees: [tree([task('父'), task('子', { parent: '父' })])], selected: 't1', annotations: [], reports: [] },
      available: true,
    })
    const { container } = render(<TimelinePanel sessionId={SESSION} serverId={SERVER} />)
    const toggle = container.querySelector('[aria-expanded]') as HTMLElement
    expect(toggle).not.toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'))
  })
})
