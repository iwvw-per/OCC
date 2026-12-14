import { describe, expect, it } from 'vitest'
import {
  RANGE_KEYS,
  buildHeatmap,
  pastYearWindow,
  rangeToWindow,
  sumSteps,
  toolSuccessRate,
  totalTokens,
} from './usageStatsModel'
import type { UsageStatsInfo } from '../../api/usageStats'

const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)

function infoWithTokens(overrides: Partial<UsageStatsInfo['tokens']> = {}): UsageStatsInfo {
  return {
    range: { from: NOW, to: NOW },
    sessions: 0,
    subagents: 0,
    prompts: 0,
    steps: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 }, ...overrides },
    cost: 0,
    tools: { mode: 'none' },
    activeDays: 0,
    streak: 0,
    activity: [],
    models: [],
  }
}

describe('rangeToWindow', () => {
  it('exposes the four ranges in display order', () => {
    expect(RANGE_KEYS).toEqual(['today', '7d', '30d', 'all'])
  })

  it('starts today at local midnight', () => {
    const { from, to } = rangeToWindow('today', NOW)
    const start = new Date(NOW)
    start.setHours(0, 0, 0, 0)
    expect(from).toBe(start.getTime())
    expect(to).toBe(NOW)
  })

  it('uses rolling day windows for 7d and 30d', () => {
    expect(rangeToWindow('7d', NOW).from).toBe(NOW - 7 * DAY_MS)
    expect(rangeToWindow('30d', NOW).from).toBe(NOW - 30 * DAY_MS)
  })

  it('omits from for all-time so the server picks the earliest message', () => {
    const window = rangeToWindow('all', NOW)
    expect(window.from).toBeUndefined()
    expect(window.to).toBe(NOW)
  })
})

describe('totalTokens', () => {
  it('sums every bucket, treating missing fields as zero', () => {
    expect(totalTokens(infoWithTokens({ input: 10, output: 5, reasoning: 2, cache: { read: 100, write: 3 } }))).toBe(120)
    expect(totalTokens(infoWithTokens({ input: 7 }))).toBe(7)
  })
})

describe('toolSuccessRate', () => {
  it('returns null when nothing was called', () => {
    expect(toolSuccessRate({ calls: 0, succeeded: 0 })).toBeNull()
  })

  it('returns the succeeded / calls ratio', () => {
    expect(toolSuccessRate({ calls: 4, succeeded: 3 })).toBe(0.75)
  })
})

describe('buildHeatmap', () => {
  it('returns no weeks for an empty activity list', () => {
    const model = buildHeatmap([])
    expect(model.weeks).toEqual([])
    expect(model.maxSteps).toBe(0)
  })

  it('pads gaps between reported days instead of shifting later days to a wrong weekday', () => {
    // 服务端只返回有活动的日期（实测 63 个自然日只有 54 条），中间缺的日子必须补 0
    const model = buildHeatmap([
      { date: '2026-10-14', steps: 10 },
      { date: '2026-10-18', steps: 20 },
    ])

    const cells = model.weeks.flatMap(week => week.cells)
    const indexOf = (date: string) => cells.findIndex(cell => cell.date === date)
    // 10-14 是周三，10-18 是周日：两者之间必须存在 15/16/17 三天
    expect(cells[indexOf('2026-10-14') + 1].date).toBe('2026-10-15')
    expect(cells[indexOf('2026-10-14') + 1].steps).toBe(0)
    expect(indexOf('2026-10-18')).toBe(indexOf('2026-10-14') + 4)
  })

  it('starts every week on Monday and fills the leading/trailing days', () => {
    const model = buildHeatmap([{ date: '2026-10-14', steps: 5 }], {
      requestFrom: Date.UTC(2026, 9, 14),
      requestTo: Date.UTC(2026, 9, 15),
    })

    for (const week of model.weeks) {
      expect(new Date(`${week.weekStart}T00:00:00Z`).getUTCDay()).toBe(1)
      expect(week.cells).toHaveLength(7)
    }
    // 10-14 所在周从 10-12（周一）开始
    expect(model.weeks[0].weekStart).toBe('2026-10-12')
  })

  it('pads a full year to 52~53 complete weeks when spanDays is given', () => {
    // 热图固定展示过去一年，不能因为刚上线几天就只剩一两列
    const model = buildHeatmap([{ date: '2026-12-10', steps: 5 }], {
      requestTo: Date.UTC(2026, 11, 14, 12),
      spanDays: 365,
    })
    expect(model.weeks.length).toBeGreaterThanOrEqual(52)
    expect(model.weeks.length).toBeLessThanOrEqual(54)
    for (const week of model.weeks) {
      expect(new Date(`${week.weekStart}T00:00:00Z`).getUTCDay()).toBe(1)
      expect(week.cells).toHaveLength(7)
    }
    // 起点是请求终点往回 364 天所在周的周一，终点是请求终点所在周的周日
    const first = model.weeks[0].cells[0].date
    const last = model.weeks.at(-1)!.cells[6].date
    expect(first <= '2025-12-15').toBe(true)
    expect(last >= '2026-12-14').toBe(true)
  })

  it('marks padded days before the data range but inside the request as empty, not outside', () => {
    const model = buildHeatmap([{ date: '2026-10-14', steps: 5 }], {
      requestFrom: Date.UTC(2026, 9, 12),
      requestTo: Date.UTC(2026, 9, 15),
    })
    const cells = model.weeks.flatMap(week => week.cells)
    // 10-12 / 10-13 在数据首日之前，但仍在请求区间内 → 补成空档而不是「区间外」
    expect(cells.find(cell => cell.date === '2026-10-12')?.outside).toBe(false)
    expect(cells.find(cell => cell.date === '2026-10-12')?.level).toBe(0)
    expect(cells.find(cell => cell.date === '2026-10-13')?.outside).toBe(false)
  })

  it('marks days outside both the data range and the request as outside', () => {
    const model = buildHeatmap([{ date: '2026-10-14', steps: 5 }], {
      requestFrom: Date.UTC(2026, 9, 14),
      requestTo: Date.UTC(2026, 9, 15),
    })
    const cells = model.weeks.flatMap(week => week.cells)
    // 10-12 在数据首日之前、也在请求区间之前
    expect(cells.find(cell => cell.date === '2026-10-12')?.outside).toBe(true)
    // 10-18 在数据末日之后、也在请求终点之后
    expect(cells.find(cell => cell.date === '2026-10-18')?.outside).toBe(true)
  })

  it('extends to the request end so a quiet today still shows up', () => {
    const model = buildHeatmap([{ date: '2026-12-10', steps: 5 }], {
      requestFrom: Date.UTC(2026, 11, 7),
      requestTo: Date.UTC(2026, 11, 14, 12),
    })
    const cells = model.weeks.flatMap(week => week.cells)
    expect(cells.some(cell => cell.date === '2026-12-14')).toBe(true)
  })

  it('buckets by quantile so one huge day does not flatten every other level', () => {
    // 实测里出现过单日 1501 步与大量几百步并存；按最大值线性切会把多数日子压成一档
    const model = buildHeatmap([
      { date: '2026-12-07', steps: 247 },
      { date: '2026-12-08', steps: 263 },
      { date: '2026-12-09', steps: 273 },
      { date: '2026-12-10', steps: 1501 },
      { date: '2026-12-11', steps: 25 },
    ])
    const levelOf = (date: string) =>
      model.weeks.flatMap(week => week.cells).find(cell => cell.date === date)?.level

    expect(levelOf('2026-12-11')).toBe(1) // 25 步：最低非零档
    expect(levelOf('2026-12-10')).toBe(4) // 1501 步：最高档
    // 247 / 263 / 273 应该落在中间档而不是全部挤在同一档
    const middle = [levelOf('2026-12-07'), levelOf('2026-12-08'), levelOf('2026-12-09')]
    expect(new Set(middle).size).toBeGreaterThan(1)
  })

  it('reports the max single-day steps', () => {
    expect(
      buildHeatmap([
        { date: '2026-12-07', steps: 5 },
        { date: '2026-12-08', steps: 9 },
      ]).maxSteps,
    ).toBe(9)
  })

  it('sums steps for the "contributions in the past year" heading', () => {
    expect(sumSteps([{ steps: 3 }, { steps: 0 }, { steps: 7 }])).toBe(10)
  })
})

describe('pastYearWindow', () => {
  it('spans exactly 365 days ending now', () => {
    const now = Date.UTC(2026, 11, 14, 12)
    const window = pastYearWindow(now)
    expect(window.to).toBe(now)
    expect(window.to - window.from).toBe(365 * 86_400_000)
  })
})
