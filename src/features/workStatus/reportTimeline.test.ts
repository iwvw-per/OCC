import { describe, expect, it } from 'vitest'
import {
  buildMarks,
  formatSpan,
  formatTick,
  HOUR_MS,
  placeReports,
  placeReportsByLevel,
  pixelsPerHour,
  reportDensity,
  scaleStops,
  tickInterval,
  zoomFor,
} from './reportTimeline'

describe('pixelsPerHour', () => {
  it('端点处返回刻度本身', () => {
    const stops = [2, 24, 120]
    expect(pixelsPerHour(0, stops)).toBe(2)
    expect(pixelsPerHour(2, stops)).toBe(120)
  })

  it('档位之间做几何插值', () => {
    const stops = [2, 8]
    const mid = pixelsPerHour(0.5, stops)
    expect(mid).toBeCloseTo(4, 5)
  })

  it('超出范围时夹到边界', () => {
    const stops = [2, 8]
    expect(pixelsPerHour(-5, stops)).toBe(2)
    expect(pixelsPerHour(99, stops)).toBe(8)
  })

  it('空刻度返回一小时像素', () => {
    expect(pixelsPerHour(3, [])).toBe(HOUR_MS)
  })
})

describe('zoomFor', () => {
  it('与 pixelsPerHour 互为逆运算', () => {
    const stops = [2, 24, 120, 360]
    for (const zoom of [0, 0.5, 1, 1.7, 2.2]) {
      const px = pixelsPerHour(zoom, stops)
      expect(zoomFor(px, stops)).toBeCloseTo(zoom, 5)
    }
  })

  it('空刻度返回 0', () => {
    expect(zoomFor(100, [])).toBe(0)
  })
})

describe('scaleStops', () => {
  it('递增且末项随视口变化', () => {
    const stops = scaleStops(800)
    expect(stops[0]).toBe(2)
    for (let index = 1; index < stops.length; index += 1) {
      expect(stops[index]).toBeGreaterThan(stops[index - 1])
    }
    expect(stops.at(-1)).toBeGreaterThanOrEqual(3600)
  })
})

describe('tickInterval', () => {
  it('像素密度越高刻度越细', () => {
    const sparse = tickInterval(2)
    const dense = tickInterval(2000)
    expect(dense).toBeLessThan(sparse)
  })

  it('返回值总能覆盖最小间距', () => {
    for (const px of [1, 10, 100, 1000]) {
      expect(tickInterval(px, 44)).toBeGreaterThan(0)
    }
  })
})

describe('formatTick', () => {
  it('输出时分', () => {
    const at = new Date(2026, 0, 2, 3, 4).getTime()
    expect(formatTick(at, HOUR_MS)).toBe('03:04')
  })

  // 回归:每一格都补日期会让整根轴变成两行重复文字。
  it('跨天窗口里只在日期变化处补日期', () => {
    const first = new Date(2026, 0, 2, 23, 0).getTime()
    const sameDay = new Date(2026, 0, 2, 22, 0).getTime()
    const nextDay = new Date(2026, 0, 3, 0, 0).getTime()
    expect(formatTick(first, 24 * HOUR_MS)).toBe('1/2 23:00')
    expect(formatTick(sameDay, 24 * HOUR_MS, first)).toBe('22:00')
    expect(formatTick(nextDay, 24 * HOUR_MS, first)).toBe('1/3 00:00')
  })
})

describe('buildMarks', () => {
  it('从锚点向下生成刻度并保持递减', () => {
    const anchor = new Date(2026, 0, 2, 12, 0).getTime()
    const marks = buildMarks(anchor, 120, anchor - 2 * HOUR_MS)
    expect(marks.length).toBeGreaterThan(0)
    for (let index = 1; index < marks.length; index += 1) {
      expect(marks[index].at).toBeLessThan(marks[index - 1].at)
      expect(marks[index].px).toBeGreaterThan(marks[index - 1].px)
    }
  })

  it('不会早于 floor', () => {
    const anchor = new Date(2026, 0, 2, 12, 0).getTime()
    const floor = anchor - 30 * 60_000
    const marks = buildMarks(anchor, 120, floor)
    expect(marks.every(mark => mark.at >= floor)).toBe(true)
  })
})

describe('placeReports', () => {
  const anchor = 10 * HOUR_MS

  it('较晚的报告更靠上', () => {
    const placed = placeReports(
      [
        { id: 'old', start: 1 * HOUR_MS, end: 2 * HOUR_MS },
        { id: 'new', start: 8 * HOUR_MS, end: 9 * HOUR_MS },
      ],
      anchor,
      120,
    )
    expect(placed[0].report.id).toBe('new')
    expect(placed[0].top).toBeLessThan(placed[1].top)
  })

  it('短报告保留最小高度', () => {
    const placed = placeReports([{ id: 'tiny', start: anchor - 1000, end: anchor - 500 }], anchor, 1)
    expect(placed[0].height).toBeGreaterThanOrEqual(28)
  })

  it('锚点之后的报告不参与布局', () => {
    const placed = placeReports([{ id: 'future', start: anchor + 1, end: anchor + 2 }], anchor, 120)
    expect(placed).toHaveLength(0)
  })

  // 回归:只做最小高度不做推挤时,密集时段的多张短报告卡片会直接叠在一起,
  // 文字互相覆盖,比「位置略有偏移」难读得多。
  it('密集短报告不重叠', () => {
    const placed = placeReports(
      [
        { id: 'a', start: anchor - 60_000, end: anchor - 30_000 },
        { id: 'b', start: anchor - 50_000, end: anchor - 20_000 },
        { id: 'c', start: anchor - 40_000, end: anchor - 10_000 },
      ],
      anchor,
      120,
    )
    for (let index = 1; index < placed.length; index += 1) {
      const previous = placed[index - 1]
      expect(placed[index].top).toBeGreaterThanOrEqual(previous.top + previous.height)
    }
  })

  it('间隔足够的报告保持真实位置', () => {
    const placed = placeReports(
      [
        { id: 'a', start: anchor - 3 * HOUR_MS, end: anchor - 2 * HOUR_MS },
        { id: 'b', start: anchor - 1 * HOUR_MS, end: anchor },
      ],
      anchor,
      120,
    )
    expect(placed[0].report.id).toBe('b')
    expect(placed[0].top).toBe(0)
    expect(placed[1].top).toBeCloseTo(240, 5)
  })
})

// 回归:不同层级的粒度差得远,塞进同一列时短报告会被挤成一坨。
describe('placeReportsByLevel', () => {
  const anchor = 10 * HOUR_MS

  it('按层级分列,各列独立推挤', () => {
    const levels = placeReportsByLevel(
      [
        { id: 'sum', level: 0, start: anchor - 15 * 60_000, end: anchor },
        { id: 'd1', level: 1, start: anchor - 60_000, end: anchor - 30_000 },
        { id: 'd2', level: 1, start: anchor - 50_000, end: anchor - 20_000 },
        { id: 'd3', level: 1, start: anchor - 40_000, end: anchor - 10_000 },
      ],
      anchor,
      120,
    )
    expect(levels.map(entry => entry.level)).toEqual([0, 1])
    expect(levels[0].items).toHaveLength(1)
    expect(levels[1].items).toHaveLength(3)
    // 同列内不重叠
    for (let index = 1; index < levels[1].items.length; index += 1) {
      const previous = levels[1].items[index - 1]
      expect(levels[1].items[index].top).toBeGreaterThanOrEqual(previous.top + previous.height)
    }
  })

  it('空层不返回', () => {
    const levels = placeReportsByLevel(
      [{ id: 'a', level: 2, start: anchor - 60_000, end: anchor }],
      anchor,
      120,
    )
    expect(levels).toHaveLength(1)
    expect(levels[0].level).toBe(2)
  })
})

describe('formatSpan', () => {
  it('分钟级', () => {
    expect(formatSpan(15 * 60_000 + 18_000)).toBe('15m 18s')
  })

  it('整分钟不带秒', () => {
    expect(formatSpan(10 * 60_000)).toBe('10m')
  })

  it('小时级', () => {
    expect(formatSpan(2 * HOUR_MS + 5 * 60_000)).toBe('2h 5m')
  })

  it('整小时', () => {
    expect(formatSpan(3 * HOUR_MS)).toBe('3h')
  })
})

// 卡片高度按时长换算,短报告只有几十像素。分档确保半行字不会被硬切。
describe('reportDensity', () => {
  it('足够高时完整展示', () => {
    expect(reportDensity(80)).toBe('full')
    expect(reportDensity(56)).toBe('full')
  })

  it('中等高度只留一行摘要', () => {
    expect(reportDensity(55)).toBe('compact')
    expect(reportDensity(34)).toBe('compact')
  })

  it('极短退化成色条', () => {
    expect(reportDensity(33)).toBe('bar')
    expect(reportDensity(28)).toBe('bar')
  })
})
