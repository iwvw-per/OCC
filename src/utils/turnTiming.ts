import type { TurnTimingStats } from '../types/message'

function readNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function normalizeTurnTiming(raw: unknown): TurnTimingStats | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const llmMs = readNonNegative(value.llmMs)
  const toolMs = readNonNegative(value.toolMs)
  const ttftMs = readNonNegative(value.ttftMs)
  const ttftSteps = readNonNegative(value.ttftSteps)
  const decodeMs = readNonNegative(value.decodeMs)
  const decodeTokens = readNonNegative(value.decodeTokens)
  if (
    llmMs === undefined &&
    toolMs === undefined &&
    ttftMs === undefined &&
    ttftSteps === undefined &&
    decodeMs === undefined &&
    decodeTokens === undefined
  ) {
    return undefined
  }
  return {
    llmMs: llmMs ?? 0,
    toolMs: toolMs ?? 0,
    ttftMs: ttftMs ?? 0,
    ttftSteps: ttftSteps ?? 0,
    decodeMs: decodeMs ?? 0,
    decodeTokens: decodeTokens ?? 0,
  }
}
