export function effectiveContextWindow(
  model:
    | {
        contextLimit?: number
        inputLimit?: number
      }
    | null
    | undefined,
): number {
  if (!model) return 0
  const input = typeof model.inputLimit === 'number' && model.inputLimit > 0 ? model.inputLimit : 0
  const context = typeof model.contextLimit === 'number' && model.contextLimit > 0 ? model.contextLimit : 0
  if (input > 0 && context > 0) return Math.min(input, context)
  return input > 0 ? input : context
}

export const COMPACTION_RESERVE_MIN = 16_000

export const COMPACTION_RESERVE_SHARE = 0.15

export type CompactionBuffer = number | string

export const COMPACTION_PERCENT_RE = /^([1-9]\d?(\.\d+)?)%$/

export function isValidCompactionBuffer(value: unknown): value is CompactionBuffer {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0
  if (typeof value === 'string') return COMPACTION_PERCENT_RE.test(value)
  return false
}

export interface CompactionThreshold {
  window: number
  ceiling: number
  reserve: number
  custom: boolean
}

export function resolveCompactionThreshold(
  window: number,
  buffer?: CompactionBuffer | null,
): CompactionThreshold | null {
  if (!Number.isFinite(window) || window <= 0) return null
  const tokens =
    typeof buffer === 'string' && COMPACTION_PERCENT_RE.test(buffer)
      ? Math.round((window * Number.parseFloat(buffer)) / 100)
      : typeof buffer === 'number' && Number.isInteger(buffer) && buffer >= 0
        ? buffer
        : undefined
  if (tokens !== undefined && tokens >= 0 && tokens < window) {
    return { window, ceiling: window - tokens, reserve: tokens, custom: true }
  }
  return {
    window,
    ceiling: autoCompactCeiling(window),
    reserve: window - autoCompactCeiling(window),
    custom: false,
  }
}

export function autoCompactCeiling(window: number, buffer?: CompactionBuffer | null): number {
  if (!Number.isFinite(window) || window <= 0) return 0
  const tokens =
    typeof buffer === 'string' && COMPACTION_PERCENT_RE.test(buffer)
      ? Math.round((window * Number.parseFloat(buffer)) / 100)
      : typeof buffer === 'number' && Number.isInteger(buffer) && buffer >= 0
        ? buffer
        : undefined
  if (tokens !== undefined && tokens >= 0 && tokens < window) return window - tokens
  return (
    window -
    Math.max(
      Math.floor(window * COMPACTION_RESERVE_SHARE),
      window >= 2 * COMPACTION_RESERVE_MIN ? COMPACTION_RESERVE_MIN : 0,
    )
  )
}

export function compactRatio(used: number, window: number, buffer?: CompactionBuffer | null): number | null {
  const ceiling = autoCompactCeiling(window, buffer)
  if (ceiling <= 0 || !Number.isFinite(used)) return null
  return used / ceiling
}

export const COMPACTION_THRESHOLD_PRESETS = [128_000, 256_000, 512_000, 768_000] as const

export function compactionBufferForThreshold(window: number, threshold: number): number | null {
  if (!Number.isFinite(window) || window <= 0) return null
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > window) return null
  return Math.round(window - threshold)
}

export function compactionBufferForFill(window: number, fillPercent: number): CompactionBuffer | null {
  if (!Number.isFinite(window) || window <= 0) return null
  if (!Number.isFinite(fillPercent)) return null
  const trigger = Math.round(fillPercent * 10) / 10
  const reserve = Math.round((100 - trigger) * 10) / 10
  if (trigger <= 0 || trigger >= 100 || reserve <= 0 || reserve >= 100) return null
  return `${reserve}%`
}

export function compactionThresholdPercent(threshold: CompactionThreshold | null): number {
  if (!threshold || threshold.window <= 0) return 0
  return Math.round((threshold.ceiling / threshold.window) * 1000) / 10
}
