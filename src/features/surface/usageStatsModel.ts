// ============================================
// usageStatsModel — 用量统计承载页的纯计算部分
// ============================================
//
// 从 UsageStatsSurface 抽出：这些是「区间换算 / 数值折算 / 成功率」之类的
// 纯函数，与渲染无关，放独立文件既方便单测，也避免组件文件被 react-refresh
// 规则判成「既导出组件又导出函数」。
//
// 与 automationDraft.ts / hostMetricsModel.ts 同一思路。

import type { UsageStatsInfo } from '../../api/usageStats'

/** 区间快捷项。`all` 不传 from，由服务端取最早一条消息。 */
export type RangeKey = 'today' | '7d' | '30d' | 'all'

export const RANGE_KEYS: RangeKey[] = ['today', '7d', '30d', 'all']

const DAY_MS = 86_400_000

/**
 * 区间 → [from, to]（Unix 毫秒，左闭右开）。
 *
 * `today` 从**本地零点**算起，因为用户对「今天」的直觉是本地日历日；
 * `7d` / `30d` 用滚动窗口，与大多数用量面板的口径一致。
 */
export function rangeToWindow(range: RangeKey, now = Date.now()): { from?: number; to?: number } {
  switch (range) {
    case 'today': {
      const start = new Date(now)
      start.setHours(0, 0, 0, 0)
      return { from: start.getTime(), to: now }
    }
    case '7d':
      return { from: now - 7 * DAY_MS, to: now }
    case '30d':
      return { from: now - 30 * DAY_MS, to: now }
    case 'all':
    default:
      return { to: now }
  }
}

/** token 总量：输入 + 输出 + 推理 + 缓存读 + 缓存写。 */
export function totalTokens(info: UsageStatsInfo): number {
  const t = info.tokens
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
}

/** 工具成功率；没有任何调用时返回 null，让 UI 显示占位而不是 0%。 */
export function toolSuccessRate(totals: { calls: number; succeeded: number }): number | null {
  if (totals.calls <= 0) return null
  return totals.succeeded / totals.calls
}

/** 热图一格。`outside` 用于把首尾不完整的周补成直角网格。 */
export interface HeatmapCell {
  date: string
  steps: number
  level: 0 | 1 | 2 | 3 | 4
  /** 属于补位格子：既不在数据覆盖区间内，也不在请求区间内 */
  outside: boolean
}

/** 热图一列 = 一周（周一到周日）。 */
export interface HeatmapWeek {
  /** 该周周一（本地日历）的 `YYYY-MM-DD` */
  weekStart: string
  cells: HeatmapCell[]
}

export interface HeatmapModel {
  weeks: HeatmapWeek[]
  /** 分档阈值原值，供图例与单测核对 */
  thresholds: number[]
  /** 数据覆盖区间内最大单日步数 */
  maxSteps: number
  /** 区间内的总步数（用于「过去一年 N 次」标题） */
  totalSteps: number
}

const HEATMAP_LEVELS = 4

export interface HeatmapOptions {
  /** 观察窗口起点（Unix 毫秒）。传入 `spanDays` 时忽略，按终点回推 */
  requestFrom?: number
  /** 观察窗口终点（Unix 毫秒）；缺省用数据末日 */
  requestTo?: number
  /**
   * 强制铺满 N 天（含今天），首尾都补到整周。
   *
   * 用于「过去一年」热图：窗口固定 365 天，不从数据首日开始，
   * 否则刚上线几天就只剩一两列，退化成一个方块。
   */
  spanDays?: number
}

/**
 * 把服务端的按天活动量铺成 GitHub 风格的周 × 7 网格。
 *
 * 三个必须自己处理的事实（都来自实测）：
 *   1. `activity` 只返回**有活动**的日期，中间会跳日（实测 63 个自然日只有 54 条），
 *      不做补洞的话日期会错位到别的星期几上；
 *   2. 区间可能没覆盖到整周，首尾要用 `outside` 补位，否则网格缺角；
 *   3. 分档不能按最大值线性切，单日 1501 步会把其余几百步全压成同一档，
 *      所以按非零日的分位数切四档，色彩才有区分度。
 */
export function buildHeatmap(
  activity: Array<{ date: string; steps: number }>,
  options: HeatmapOptions = {},
): HeatmapModel {
  const byDate = new Map<string, number>()
  for (const item of activity) byDate.set(item.date, item.steps)

  const stepValues = activity.map(item => item.steps)
  const maxSteps = stepValues.reduce((acc, value) => Math.max(acc, value), 0)
  const totalSteps = stepValues.reduce((acc, value) => acc + value, 0)
  const nonZero = stepValues.filter(value => value > 0).sort((a, b) => a - b)
  const thresholds = [1, 2, 3, 4].map(level => quantile(nonZero, level / (HEATMAP_LEVELS + 1)))

  const covered = activity.map(item => item.date).sort()
  const lastCovered = covered[covered.length - 1]
  if (!lastCovered) return { weeks: [], thresholds, maxSteps, totalSteps }

  // 窗口终点：优先用调用方给的 requestTo，否则用数据末日
  const endDate = options.requestTo !== undefined ? timestampToDateKey(options.requestTo) : lastCovered

  // 窗口起点：spanDays 模式下按终点回推 N 天；否则从数据首日开始
  const fromDate =
    options.spanDays !== undefined
      ? addDays(endDate, -options.spanDays + 1)
      : options.requestFrom !== undefined
        ? timestampToDateKey(options.requestFrom)
        : covered[0]

  // 首尾都补齐到整周：起点所在周的周一 ~ 终点所在周的周日
  const start = mondayOf(fromDate)
  const end = sundayOf(endDate < lastCovered ? lastCovered : endDate)

  // 「区间外」= 既不在数据覆盖范围、也不在观察窗口里。
  // 只是补个直角而已，不能当成「那天没干活」涂成正档。
  const outside = (date: string) => (date < fromDate || date > endDate) && (date < covered[0] || date > lastCovered)

  const weeks: HeatmapWeek[] = []
  let cursor = start
  while (cursor <= end) {
    const cells: HeatmapCell[] = []
    for (let i = 0; i < 7; i++) {
      const date = addDays(cursor, i)
      const steps = byDate.get(date) ?? 0
      cells.push({
        date,
        steps,
        level: levelOf(steps, thresholds),
        outside: outside(date),
      })
    }
    weeks.push({ weekStart: cursor, cells })
    cursor = addDays(cursor, 7)
  }

  return { weeks, thresholds, maxSteps, totalSteps }
}

function levelOf(steps: number, thresholds: number[]): HeatmapCell['level'] {
  if (steps <= 0) return 0
  if (steps >= thresholds[3]) return 4
  if (steps >= thresholds[2]) return 3
  if (steps >= thresholds[1]) return 2
  return 1
}

/** 线性插值分位数；空数组返回 0。 */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0
  const position = (sorted.length - 1) * q
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sorted[lower]
  const weight = position - lower
  return sorted[lower] * (1 - weight) + sorted[upper] * weight
}

/**
 * `YYYY-MM-DD` → UTC 零点时间戳。
 *
 * 这里**故意用 UTC**：日历加减与「星期几」只关心年月日这个三元组，
 * 用本地时区会让 UTC+8 / UTC-5 之间的结果漂移一天。真正的「时间戳 → 日期键」
 * 转换才走本地日历（见 `timestampToDateKey`），因为服务端按传入的 timezone 切日。
 */
function dateKeyToUtc(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

function utcToDateKey(timestamp: number): string {
  const date = new Date(timestamp)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 时间戳（本地日历）→ `YYYY-MM-DD`，与服务端 timezone 口径一致。 */
export function timestampToDateKey(timestamp: number): string {
  const date = new Date(timestamp)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function addDays(date: string, days: number): string {
  return utcToDateKey(dateKeyToUtc(date) + days * DAY_MS)
}

/** 该日期所在周的周一。 */
function mondayOf(date: string): string {
  const weekday = new Date(dateKeyToUtc(date)).getUTCDay() // 0=周日
  const offset = weekday === 0 ? 6 : weekday - 1
  return addDays(date, -offset)
}

/** 该日期所在周的周日。 */
function sundayOf(date: string): string {
  const weekday = new Date(dateKeyToUtc(date)).getUTCDay()
  const offset = weekday === 0 ? 0 : 7 - weekday
  return addDays(date, offset)
}

/** 热图配色：0 档是空网格，1~4 档逐级加深；全部走主题令牌，跟随明暗模式。 */
export const HEATMAP_LEVEL_CLASS: Record<HeatmapCell['level'], string> = {
  0: 'bg-text-100/[0.055]',
  1: 'bg-accent-main-100/25',
  2: 'bg-accent-main-100/45',
  3: 'bg-accent-main-100/70',
  4: 'bg-accent-main-100/95',
}

/**
 * 热图的固定观察窗口：过去一年。
 *
 * 为什么不跟着区间选择器走：热图的价值在于「一眼扫完一年」的密度感，
 * 切到「今天」只剩 1 列就退化成一个方块。GitHub 贡献图也是固定一年，
 * 上方的数字卡片才随区间变化。
 */
export const HEATMAP_YEAR_DAYS = 365

export function pastYearWindow(now = Date.now()): { from: number; to: number } {
  return { from: now - HEATMAP_YEAR_DAYS * DAY_MS, to: now }
}

/** 热图覆盖范围内的总步数，用于「过去一年贡献 N 次」的标题。 */
export function sumSteps(activity: Array<{ steps: number }>): number {
  return activity.reduce((acc, item) => acc + item.steps, 0)
}
