// ============================================
// reportTimeline — 报告时间轴的布局纯函数
// ============================================
//
// 时间轴是纵向的:顶端是现在,越往下越早。所有布局都换算成「相对现在的像素偏移」,
// 这样滚动与缩放只需要改一个 `pxPerHour`,不必重算每张卡片的位置来源。
//
// 与 DSH 的 TimeScale 同构:缩放在一组离散刻度之间做几何插值,
// 保证放大/缩小的手感在各档之间均匀,而不是线性跳变。

import { formatClock } from './timelineFormat'

export const MINUTE_MS = 60_000
export const HOUR_MS = 3_600_000

/** 时间轴能看到的历史窗口(向上追溯多久)。 */
export const HISTORY_MS = 24 * HOUR_MS

export interface ScaleMark {
  /** 刻度时间(毫秒) */
  at: number
  /** 相对锚点的像素偏移(向下为正) */
  px: number
  label: string
  /**
   * 主刻度:整点(或整段起点)。
   *
   * 全部刻度同权重时,轴上一排小字既读不出层次也找不到落点;
   * 主刻度提亮加粗后,眼睛能顺着整点快速定位。
   */
  major: boolean
}

/**
 * 计算「一小时占多少像素」。
 *
 * 离散缩放档位之间用几何插值:0 档到 1 档之间的中点,像素倍率也应当是
 * 两端倍率的几何平均,否则低档位附近会显得迟钝、高档位附近会显得突兀。
 */
export function pixelsPerHour(zoom: number, stops: readonly number[]): number {
  if (stops.length === 0) return HOUR_MS
  const position = Math.max(0, Math.min(stops.length - 1, zoom))
  const lower = Math.floor(position)
  const start = stops[lower] ?? stops[0]
  const end = stops[Math.ceil(position)] ?? start
  return start * (end / start) ** (position - lower)
}

/** 把像素/小时反解成缩放档位(用于 Ctrl+滚轮基于当前实际像素继续缩放)。 */
export function zoomFor(pixels: number, stops: readonly number[]): number {
  if (stops.length === 0) return 0
  const upper = stops.findIndex(value => value >= pixels)
  if (upper <= 0) return upper === 0 ? 0 : stops.length - 1
  const low = stops[upper - 1] ?? stops[0]
  const high = stops[upper] ?? low
  if (low <= 0 || high <= low) return upper - 1
  return upper - 1 + Math.log(pixels / low) / Math.log(high / low)
}

/** 默认缩放的「像素/小时」阶梯:2px 到一整屏,覆盖从秒级到天级。 */
export function scaleStops(viewportHeight: number): number[] {
  return [2, 24, 120, 360, 1200, 3600, Math.max(3600, viewportHeight * 60)]
}

/** 标尺刻度间隔:挑一个让相邻刻度至少相距 `minPx` 的「整分钟」间隔。 */
export function tickInterval(pxPerHour: number, minPx = 44): number {
  const candidates = [
    MINUTE_MS,
    5 * MINUTE_MS,
    15 * MINUTE_MS,
    30 * MINUTE_MS,
    HOUR_MS,
    2 * HOUR_MS,
    4 * HOUR_MS,
    6 * HOUR_MS,
    12 * HOUR_MS,
    24 * HOUR_MS,
  ]
  for (const interval of candidates) {
    if ((interval / HOUR_MS) * pxPerHour >= minPx) return interval
  }
  return candidates[candidates.length - 1]
}

/**
 * 刻度标签。
 *
 * 窗口跨过午夜时,同一时刻 (比如 `03:00`) 会出现两次,必须补日期才能分清;
 * 但每一格都带 `M/D` 会让整根轴变成两行重复文字。这里只在**日期变化**的
 * 那一格补日期,其余仍只显示时分。
 */
export function formatTick(at: number, span: number, previousAt?: number): string {
  const time = formatClock(at)
  if (span <= 18 * HOUR_MS) return time
  if (previousAt !== undefined && sameDay(previousAt, at)) return time
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`
}

function sameDay(a: number, b: number): boolean {
  const left = new Date(a)
  const right = new Date(b)
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

/** 生成从锚点向下到历史窗口末尾的刻度。 */
export function buildMarks(anchor: number, pxPerHour: number, floor: number): ScaleMark[] {
  const interval = tickInterval(pxPerHour)
  const pxPerMs = pxPerHour / HOUR_MS
  const oldest = Math.max(floor, anchor - HISTORY_MS)
  const marks: ScaleMark[] = []
  // 从锚点向下对齐到第一个整刻度,避免刷新后刻度整体抖动。
  let cursor = Math.floor(anchor / interval) * interval
  let previous = cursor + interval
  while (cursor >= oldest) {
    marks.push({
      at: cursor,
      px: (anchor - cursor) * pxPerMs,
      label: formatTick(cursor, HISTORY_MS, previous),
      // 整点即主刻度:间隔小于一小时的档位里只有整点时标主刻度。
      major: cursor % HOUR_MS === 0,
    })
    previous = cursor
    cursor -= interval
  }
  return marks
}

export interface PlacedReport<T> {
  report: T
  top: number
  height: number
}

export type ReportDensity = 'full' | 'compact' | 'bar'

/**
 * 按卡片可见高度选渲染色度。
 *
 * 卡片高度按时长换算,短报告只有几十像素。固定渲染「时长 + 三行摘要」会被
 * overflow-hidden 硬切,露出半行字。这里分出三档:够高就完整展示,中等高度
 * 只留一行摘要,再矮就退化成一条色条,用 hover 看全。
 */
export function reportDensity(height: number): ReportDensity {
  if (height >= 56) return 'full'
  if (height >= 34) return 'compact'
  return 'bar'
}

/**
 * 把报告摆到时间轴上。
 *
 * 高度按真实时长换算,但有两个约束:
 *   1. 下限 `minHeight`:30 秒的报告只有 0.3px 高,既看不见也点不中;
 *   2. 同一列内不重叠:按时间顺序自上而下推挤,后一张不早于前一张底部。
 *
 * 调用方会按 `level` 分列调用(见 `placeReportsByLevel`),同一层级内才需要
 * 推挤——不同层级各占一列,天然不会互相遮挡。
 */
export function placeReports<T extends { start: number; end: number }>(
  reports: readonly T[],
  anchor: number,
  pxPerHour: number,
  minHeight = 28,
  gap = 4,
): PlacedReport<T>[] {
  const pxPerMs = pxPerHour / HOUR_MS
  const placed = reports
    .filter(report => report.end <= anchor && report.start < anchor)
    .map(report => {
      const top = Math.max(0, (anchor - report.end) * pxPerMs)
      const height = Math.max(minHeight, (report.end - report.start) * pxPerMs)
      return { report, top, height }
    })
    .sort((left, right) => left.top - right.top)

  let floor = 0
  for (const item of placed) {
    if (item.top < floor) item.top = floor
    floor = item.top + item.height + gap
  }
  return placed
}

export interface LevelPlacement<T> {
  level: number
  items: PlacedReport<T>[]
  /** 该层是否有报告需要显示 */
  count: number
}

/**
 * 按报告层级分列摆放。
 *
 * 对齐 DSH 的 Schedule:`<52px> <level0列> <level1列> ...`。
 * 不同层级的粒度差得远(15 分钟的汇总 vs 30 秒的明细),塞进同一列时
 * 短报告会被挤成一坨;分列后每列各自推挤,互不影响。
 *
 * 返回的列按 level 升序,空层不返回,调用方据此决定网格列数。
 */
export function placeReportsByLevel<T extends { start: number; end: number; level: number }>(
  reports: readonly T[],
  anchor: number,
  pxPerHour: number,
  minHeight = 28,
  gap = 4,
): LevelPlacement<T>[] {
  const levels = [...new Set(reports.map(report => report.level))].sort((a, b) => a - b)
  return levels
    .map(level => {
      const items = placeReports(
        reports.filter(report => report.level === level),
        anchor,
        pxPerHour,
        minHeight,
        gap,
      )
      return { level, items, count: items.length }
    })
    .filter(entry => entry.count > 0)
}

/** 把毫秒时长压缩成 `15m 18s` 这类紧凑标签。 */
export function formatSpan(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`
}
