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

// ============================================
// mcode 自动压缩阈值（对齐 local-runtime-v2 context-manager）
// ============================================
//
// mcode 的自动触发：
//   providerInputLimit = min(floor(window * 95%), window - 16384, window - min(output, 16384) - 2048)
//   outputReserve      = min(outputLimit, floor(window / 4))
//   builtInTrigger     = min(providerInputLimit, floor((window - outputReserve) * 95%))
// 用户 contextManagement.compactionTriggerAt 只能把触发线提前，不能推后。

export const MCODE_COMPACTION_RESERVE_TOKENS = 16_384
export const MCODE_COMPACTION_SAFETY_MARGIN_TOKENS = 2_048

export function mcodeBuiltInAutoCompactCeiling(window: number, outputLimit = 0): number {
  if (!Number.isFinite(window) || window <= 0) return 0
  const configuredOutput =
    Number.isFinite(outputLimit) && outputLimit > 0 ? Math.floor(outputLimit) : 0
  const outputFloor = Math.min(configuredOutput, MCODE_COMPACTION_RESERVE_TOKENS)
  const providerInputLimit = Math.max(
    1,
    Math.min(
      Math.floor((window * 95) / 100),
      window - MCODE_COMPACTION_RESERVE_TOKENS,
      window - outputFloor - MCODE_COMPACTION_SAFETY_MARGIN_TOKENS,
    ),
  )
  const outputReserve = Math.min(configuredOutput, Math.floor(window / 4))
  const outputReservedTrigger = Math.floor(((window - outputReserve) * 95) / 100)
  return Math.min(providerInputLimit, Math.max(1, outputReservedTrigger))
}

export function resolveMcodeCompactionThreshold(
  window: number,
  outputLimit = 0,
  compactionTriggerAt?: number | null,
): CompactionThreshold | null {
  if (!Number.isFinite(window) || window <= 0) return null
  const builtIn = mcodeBuiltInAutoCompactCeiling(window, outputLimit)
  let configured: number | undefined
  if (
    typeof compactionTriggerAt === 'number' &&
    Number.isFinite(compactionTriggerAt) &&
    compactionTriggerAt > 0
  ) {
    configured =
      compactionTriggerAt <= 1
        ? Math.max(1, Math.floor(window * compactionTriggerAt))
        : Math.floor(compactionTriggerAt)
  }
  const ceiling = configured === undefined ? builtIn : Math.min(builtIn, configured)
  return { window, ceiling, reserve: window - ceiling, custom: configured !== undefined }
}

