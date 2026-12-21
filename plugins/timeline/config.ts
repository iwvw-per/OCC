export const LANGUAGES = ['ui', 'en', 'zh'] as const
export type Language = (typeof LANGUAGES)[number]

export const PROGRESS_PRECISIONS = [0, 1, 2] as const
export type ProgressPrecision = (typeof PROGRESS_PRECISIONS)[number]

export interface TimelineConfig {
  language: Language
  progressDecimals: ProgressPrecision
  segmentedProgress: boolean
  autoOpenSidebar: boolean
  /** 每多少步提醒智能体更新任务树,0 表示关闭 */
  reminderIterations: number
  /** 任务规划提示词;空串表示使用内置默认 */
  taskPrompt: string
  /** 定时报告是否启用 */
  reportsEnabled: boolean
  /**
   * 报告层级时长(毫秒),从细到粗递增。
   *
   * 对齐 DSH 的 reportPeriods:第 1 级是最细的间隔,后一级覆盖前几级,
   * 轴上的每一列对应这里的一项。
   */
  reportPeriods: number[]
  /** 每一级的报告要求;索引与 reportPeriods 对齐,空串表示用内置默认 */
  levelPrompts: string[]
}

export const DEFAULT_CONFIG: TimelineConfig = {
  language: 'ui',
  progressDecimals: 1,
  segmentedProgress: true,
  autoOpenSidebar: false,
  reminderIterations: 8,
  taskPrompt: '',
  reportsEnabled: true,
  reportPeriods: [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000],
  levelPrompts: [],
}

export const CONFIG_LIMITS = {
  promptLength: 8000,
  reminderMax: 1000,
  /** 最多 5 级,与 DSH 的 periodPolicy 一致 */
  maxReportLevels: 5,
  minPeriodMs: 60_000,
  maxPeriodMs: 86_400_000,
} as const

function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value)
}

function isPrecision(value: unknown): value is ProgressPrecision {
  return typeof value === 'number' && (PROGRESS_PRECISIONS as readonly number[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把存储里的任意值收成一份可用配置。
 *
 * 逐字段回落到默认值而不是整份丢弃:旧版本写入的配置缺新字段时,
 * 用户已改过的项不该被一并重置。
 */
export function normalizeConfig(raw: unknown): TimelineConfig {
  if (!isRecord(raw)) return { ...DEFAULT_CONFIG }
  return {
    language: isLanguage(raw.language) ? raw.language : DEFAULT_CONFIG.language,
    progressDecimals: isPrecision(raw.progressDecimals)
      ? raw.progressDecimals
      : DEFAULT_CONFIG.progressDecimals,
    segmentedProgress:
      typeof raw.segmentedProgress === 'boolean' ? raw.segmentedProgress : DEFAULT_CONFIG.segmentedProgress,
    autoOpenSidebar:
      typeof raw.autoOpenSidebar === 'boolean' ? raw.autoOpenSidebar : DEFAULT_CONFIG.autoOpenSidebar,
    reminderIterations:
      typeof raw.reminderIterations === 'number' &&
      Number.isSafeInteger(raw.reminderIterations) &&
      raw.reminderIterations >= 0 &&
      raw.reminderIterations <= CONFIG_LIMITS.reminderMax
        ? raw.reminderIterations
        : DEFAULT_CONFIG.reminderIterations,
    taskPrompt:
      typeof raw.taskPrompt === 'string' && raw.taskPrompt.length <= CONFIG_LIMITS.promptLength
        ? raw.taskPrompt
        : DEFAULT_CONFIG.taskPrompt,
    reportsEnabled:
      typeof raw.reportsEnabled === 'boolean' ? raw.reportsEnabled : DEFAULT_CONFIG.reportsEnabled,
    reportPeriods: normalizePeriods(raw.reportPeriods),
    levelPrompts: normalizeLevelPrompts(raw.levelPrompts),
  }
}

/**
 * 归一化层级时长。
 *
 * 只保留合法且严格递增的前 5 项:层级是「覆盖范围逐级变大」的语义,
 * 乱序或重复会让上层报告先于下层失效,轴上的列也无法对应。
 * 一项都不合法时回落到默认层级,而不是返回空数组——空层级等于没有报告轴。
 */
function normalizePeriods(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...DEFAULT_CONFIG.reportPeriods]
  const periods: number[] = []
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item)) continue
    if (item < CONFIG_LIMITS.minPeriodMs || item > CONFIG_LIMITS.maxPeriodMs) continue
    const previous = periods.at(-1)
    if (previous !== undefined && item <= previous) continue
    periods.push(item)
    if (periods.length >= CONFIG_LIMITS.maxReportLevels) break
  }
  return periods.length > 0 ? periods : [...DEFAULT_CONFIG.reportPeriods]
}

function normalizeLevelPrompts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is string => typeof item === 'string' && item.length <= CONFIG_LIMITS.promptLength)
    .slice(0, CONFIG_LIMITS.maxReportLevels)
}

/** 写入前的校验:返回给用户看的错误,通过则返回 null。 */
export function validateConfig(config: TimelineConfig): string | null {
  if (!isLanguage(config.language)) return 'language is invalid'
  if (!isPrecision(config.progressDecimals)) return 'progressDecimals must be 0, 1 or 2'
  if (
    !Number.isSafeInteger(config.reminderIterations) ||
    config.reminderIterations < 0 ||
    config.reminderIterations > CONFIG_LIMITS.reminderMax
  ) {
    return `reminderIterations must be an integer between 0 and ${CONFIG_LIMITS.reminderMax}`
  }
  if (config.taskPrompt.length > CONFIG_LIMITS.promptLength) {
    return `taskPrompt is limited to ${CONFIG_LIMITS.promptLength} characters`
  }
  const periodsError = validatePeriods(config.reportPeriods)
  if (periodsError !== null) return periodsError
  if (config.levelPrompts.some(prompt => prompt.length > CONFIG_LIMITS.promptLength)) {
    return `each level prompt is limited to ${CONFIG_LIMITS.promptLength} characters`
  }
  return null
}

/** 层级时长必须是 1..5 项、严格递增、落在 1 分钟到 24 小时之间。 */
export function validatePeriods(periods: readonly number[]): string | null {
  if (periods.length === 0) return 'at least one report level is required'
  if (periods.length > CONFIG_LIMITS.maxReportLevels) {
    return `at most ${CONFIG_LIMITS.maxReportLevels} report levels`
  }
  for (const [index, period] of periods.entries()) {
    if (!Number.isSafeInteger(period)) return 'each report level must be a whole number of milliseconds'
    if (period < CONFIG_LIMITS.minPeriodMs || period > CONFIG_LIMITS.maxPeriodMs) {
      return 'each report level must be between 1 minute and 24 hours'
    }
    const previous = periods[index - 1]
    if (previous !== undefined && period <= previous) {
      return 'report levels must increase from top to bottom'
    }
  }
  return null
}

/** 把毫秒压成 `15m` / `1h` / `4h` 这类紧凑标签,用于设置面板与层级提示。 */
export function formatPeriod(ms: number): string {
  if (ms >= 86_400_000) return `${Number((ms / 86_400_000).toFixed(2))}d`
  if (ms >= 3_600_000) return `${Number((ms / 3_600_000).toFixed(2))}h`
  if (ms >= 60_000) return `${Number((ms / 60_000).toFixed(2))}m`
  return `${Number((ms / 1000).toFixed(2))}s`
}

export const CONFIG_KEY = 'config'
