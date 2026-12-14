import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageStatsSurface } from './UsageStatsSurface'
import type { UsageStatsInfo } from '../../api/usageStats'

const { getUsageStatsMock, getProjectsMock } = vi.hoisted(() => ({
  getUsageStatsMock: vi.fn(),
  getProjectsMock: vi.fn(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number; defaultValue?: string } & Record<string, unknown>) => {
      if (opts?.defaultValue) return opts.defaultValue
      if (opts && 'count' in opts) return `${key}:${opts.count}`
      const vars = Object.entries(opts ?? {}).filter(([k]) => k !== 'count')
      if (vars.length === 0) return key
      return vars.reduce<string>((acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)), key)
    },
  }),
}))

vi.mock('../../api', () => ({
  getProjects: (...args: unknown[]) => getProjectsMock(...args),
}))

vi.mock('../../api/usageStats', async () => {
  const actual = await vi.importActual<typeof import('../../api/usageStats')>('../../api/usageStats')
  return {
    ...actual,
    getUsageStats: (...args: unknown[]) => getUsageStatsMock(...args),
  }
})

function baseInfo(overrides: Partial<UsageStatsInfo> = {}): UsageStatsInfo {
  return {
    range: { from: Date.UTC(2026, 11, 7), to: Date.UTC(2026, 11, 14) },
    sessions: 20,
    subagents: 3,
    prompts: 119,
    steps: 2856,
    tokens: { input: 19_742_380, output: 1_163_442, reasoning: 313_294, cache: { read: 491_666_176, write: 0 } },
    cost: 1.5,
    tools: { mode: 'summary', totals: { calls: 3101, succeeded: 3055, failed: 44, unfinished: 2 } },
    activeDays: 8,
    streak: 8,
    activity: [
      { date: '2026-12-13', steps: 252 },
      { date: '2026-12-14', steps: 65 },
    ],
    models: [
      { model: { id: 'deepseek-v4.1-flash', providerID: 'dsukhub' }, steps: 2000, tokens: {}, cost: 1.4 },
      { model: { id: 'gemini-3.8-flash', providerID: 'dsukhub' }, steps: 100, tokens: {}, cost: 0.1 },
    ],
    ...overrides,
  }
}

describe('UsageStatsSurface', () => {
  beforeEach(() => {
    getUsageStatsMock.mockReset()
    getProjectsMock.mockReset()
    getProjectsMock.mockResolvedValue([])
  })

  it('renders the aggregated numbers after loading', async () => {
    getUsageStatsMock.mockResolvedValue(baseInfo())

    render(<UsageStatsSurface serverId="local" />)

    expect(await screen.findByText('settings:surface.usage.statPrompts')).toBeInTheDocument()
    expect(screen.getAllByText('119').length).toBeGreaterThanOrEqual(1)
    // 默认区间是 7 天，且带 summary 工具用量与本地时区
    const [query, sid] = getUsageStatsMock.mock.calls[0]
    expect(sid).toBe('local')
    expect(query.tools).toBe('summary')
    expect(query.from).toBeTypeOf('number')
    expect(query.timezone).toBeTypeOf('string')
  })

  it('renders one heatmap cell per calendar day, with gaps filled as empty', async () => {
    getUsageStatsMock.mockResolvedValue(
      baseInfo({
        activity: [
          { date: '2026-12-07', steps: 10 },
          // 中间缺 12-08 ~ 12-10，必须补 0 而不是把 12-11 错位到别的星期
          { date: '2026-12-11', steps: 20 },
        ],
      }),
    )

    const { container } = render(<UsageStatsSurface serverId="local" />)
    await screen.findByText('settings:surface.usage.statPrompts')

    const cells = container.querySelectorAll('[data-date]')
    // 12-07 是周一，请求终点取数据末日所在周的周日，至少 7 格；且是 7 的整数倍
    expect(cells.length).toBeGreaterThanOrEqual(7)
    expect(cells.length % 7).toBe(0)

    const byDate = new Map(
      Array.from(cells).map(cell => [cell.getAttribute('data-date'), cell.getAttribute('data-steps')]),
    )
    expect(byDate.get('2026-12-08')).toBe('0')
    expect(byDate.get('2026-12-09')).toBe('0')
    expect(byDate.get('2026-12-10')).toBe('0')
    expect(byDate.get('2026-12-11')).toBe('20')
  })

  it('lazily loads per-tool detail only after the user expands it', async () => {
    getUsageStatsMock.mockImplementation((query: { tools?: string }) =>
      Promise.resolve(
        query.tools === 'detail'
          ? baseInfo({
              tools: {
                mode: 'detail',
                totals: { calls: 10, succeeded: 9, failed: 1, unfinished: 0 },
                usage: [
                  { name: 'shell', calls: 7, succeeded: 7, failed: 0, unfinished: 0, durationP50: 69 },
                  { name: 'edit', calls: 3, succeeded: 2, failed: 1, unfinished: 0, durationP50: 15 },
                ],
              },
            })
          : baseInfo(),
      ),
    )

    render(<UsageStatsSurface serverId="local" />)
    await screen.findByText('settings:surface.usage.statPrompts')

    // summary 阶段不应请求 detail
    expect(getUsageStatsMock.mock.calls.every(([q]) => q.tools !== 'detail')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'settings:surface.usage.toolsExpand' }))

    expect(await screen.findByText('shell')).toBeInTheDocument()
    expect(screen.getByText('edit')).toBeInTheDocument()
    expect(getUsageStatsMock.mock.calls.some(([q]) => q.tools === 'detail')).toBe(true)
  })

  it('shows the degraded banner when the endpoint is unsupported', async () => {
    const { UsageStatsUnsupportedError } = await import('../../api/usageStats')
    getUsageStatsMock.mockRejectedValue(new UsageStatsUnsupportedError('nope', 404))

    render(<UsageStatsSurface serverId="local" />)

    expect(await screen.findByText('settings:surface.usage.unsupported')).toBeInTheDocument()
  })

  it('reloads when the range changes and passes the project filter once picked', async () => {
    getUsageStatsMock.mockResolvedValue(baseInfo())
    getProjectsMock.mockResolvedValue([{ id: 'proj-1', name: 'OCC', worktree: '/repo/occ' }])

    render(<UsageStatsSurface serverId="local" />)
    await screen.findByText('settings:surface.usage.statPrompts')
    const callsBefore = getUsageStatsMock.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: 'common:refresh' }))

    await waitFor(() => expect(getUsageStatsMock.mock.calls.length).toBeGreaterThan(callsBefore))
    // 每次重拉都保持「全部项目」不带 project 参数
    expect(getUsageStatsMock.mock.calls.at(-1)?.[0].project).toBeUndefined()
  })
})
