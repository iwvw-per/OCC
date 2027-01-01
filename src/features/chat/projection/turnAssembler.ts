// ============================================
// TurnAssembler — CanonicalTurn → ResolvedTurn（阶段 2）
// ============================================
// 只做派生，不写回 Canonical；segments[] 是唯一真相源。
// 负责：最终回复判定（含多段 stop / interrupted 兜底 / length 截断）、
// outcome/noFinalReason、耗时、changedFiles、processStats（调用唯一统计口径）。

import type {
  AssistantStep,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalTurn,
  ConversationSnapshot,
  FileChange,
  FinalAnswer,
  NoFinalReason,
  TurnSummary,
} from '../../../api/conversation/canonical'
import { computeProcessStats, sumProcessStats } from '../../../api/conversation/stats'
import type { ResolvedSegment, ResolvedTurn } from './rowModel'

function endsWithVisibleText(step: AssistantStep): boolean {
  for (let i = step.parts.length - 1; i >= 0; i -= 1) {
    const part = step.parts[i]!
    if (part.type === 'text') return part.text.trim().length > 0
    if (part.type === 'reasoning') continue
    return false
  }
  return false
}

/**
 * 从单个 AssistantStep 提取最终回复文本：
 * 取末尾连续可见 text（与旧 UI 的 splitProcessRenderItems 口径一致）。
 */
function extractStepFinalText(step: AssistantStep): { text: string; partIds: string[] } | null {
  const parts = step.parts
  let lastTextIndex = -1
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i]!
    if (part.type === 'text' && part.text.trim().length > 0) {
      lastTextIndex = i
      break
    }
  }
  if (lastTextIndex < 0) return null
  let start = lastTextIndex
  // 末尾连续 text 块都视为同一最终回复（中间不能夹工具/reasoning）
  while (start - 1 >= 0) {
    const prev = parts[start - 1]!
    if (prev.type === 'text') start -= 1
    else break
  }
  const finals = parts.slice(start, lastTextIndex + 1).filter(
    (part): part is CanonicalTextPart => part.type === 'text' && part.text.trim().length > 0,
  )
  if (finals.length === 0) return null
  return {
    text: finals.map(part => part.text).join(''),
    partIds: finals.map(part => part.id),
  }
}

function finalAnswerForStep(step: AssistantStep): FinalAnswer | null {
  const extracted = extractStepFinalText(step)
  if (!extracted) return null
  return {
    stepId: step.id,
    partIds: extracted.partIds,
    text: extracted.text,
    ...(step.outcome === 'length' ? { truncated: true } : {}),
    ...(step.time.completed != null ? { time: { completed: step.time.completed } } : {}),
  }
}

/** 是否带实质工具工作（用于 wrap-up nudge 过滤的等价保留）。 */
function hasSubstantiveToolWork(steps: AssistantStep[], start: number, end: number): boolean {
  const HOUSEKEEPING = new Set(['timeline_tree', 'timeline_plan', 'timeline_report', 'todowrite'])
  for (let i = start; i < end; i += 1) {
    for (const part of steps[i]!.parts) {
      if (part.type === 'tool' && !HOUSEKEEPING.has(part.nameRaw)) return true
    }
  }
  return false
}

function isWrapUpNudgeStep(step: AssistantStep): boolean {
  // Canonical 层已剥离 synthetic 文本；仅当步骤同时带 nudge 标记（保留在 error? 无）
  // 时使用。当前约定：带 `wrap-up-nudge` 元数据的步骤视作收尾提醒。
  return (step as AssistantStep & { syntheticNudge?: boolean }).syntheticNudge === true
}

interface StepFinalSelection {
  indexes: number[]
  partialText?: string
}

function selectFinalSteps(
  steps: AssistantStep[],
  segmentOutcome: ResolvedSegment['outcome'],
): StepFinalSelection {
  const indexes: number[] = []
  const interrupted = segmentOutcome === 'interrupted'
  const hasStop = steps.some(step => step.outcome === 'stop' || step.outcome === 'length')

  if (!interrupted) {
    if (hasStop) {
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i]!
        if ((step.outcome === 'stop' || step.outcome === 'length') && extractStepFinalText(step)) {
          indexes.push(i)
        }
      }
    } else if (segmentOutcome === 'succeeded' || segmentOutcome === 'no-final') {
      // 无 finish 的历史/骨架数据兜底：最后一条以可见正文收尾的步骤
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        if (endsWithVisibleText(steps[i]!)) {
          if (extractStepFinalText(steps[i]!)) indexes.push(i)
          break
        }
      }
      if (indexes.length === 0) {
        for (let i = steps.length - 1; i >= 0; i -= 1) {
          if (extractStepFinalText(steps[i]!)) {
            indexes.push(i)
            break
          }
        }
      }
    }
  } else {
    // 中断轮：先保留所有正常 stop/length 结论
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]!
      if ((step.outcome === 'stop' || step.outcome === 'length') && extractStepFinalText(step)) indexes.push(i)
    }
    // 整轮没有正常结论时，补「以正文收尾」的最后一条（打断前已写出的回答）
    if (indexes.length === 0) {
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        if (endsWithVisibleText(steps[i]!)) {
          if (extractStepFinalText(steps[i]!)) indexes.push(i)
          break
        }
      }
    }
  }

  // 收尾 nudge 过滤：若 nudge 前有真实结论、nudge 后无实质工具工作则保留旧结论；
  // 有实质推进则只保留 nudge 后的新结论。
  const markers: number[] = []
  for (let i = 0; i < steps.length; i += 1) {
    if (isWrapUpNudgeStep(steps[i]!)) markers.push(i)
  }
  let filtered = indexes
  if (markers.length > 0 && indexes.length > 0) {
    const kept: number[] = []
    for (const finalIndex of indexes) {
      let marker = -1
      for (const candidate of markers) {
        if (candidate >= finalIndex) break
        marker = candidate
      }
      if (marker < 0 || !indexes.some(index => index < marker)) {
        kept.push(finalIndex)
        continue
      }
      if (hasSubstantiveToolWork(steps, marker + 1, finalIndex)) kept.push(finalIndex)
    }
    const lastMarker = markers[markers.length - 1]!
    const hasKeptAfter = kept.some(index => index > lastMarker)
    filtered = hasKeptAfter ? kept.filter(index => index > lastMarker) : kept
  }

  // 过渡/半截文本：未被选为 final 且以可见正文收尾的步骤（通常是 aborted 前的 tool-calls 说明）
  let partialText: string | undefined
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (filtered.includes(i)) continue
    const step = steps[i]!
    if (step.outcome === 'aborted' || step.outcome === 'tool-calls') {
      partialText = extractStepFinalText(step)?.text
      if (partialText) break
    }
  }

  return { indexes: filtered, partialText }
}

function collectChangedFiles(steps: AssistantStep[]): FileChange[] {
  const byPath = new Map<string, FileChange>()
  const visit = (part: CanonicalToolCallPart) => {
    for (const file of part.result.files ?? []) {
      const existing = byPath.get(file.path)
      if (!existing) {
        byPath.set(file.path, { ...file })
      } else {
        existing.additions = (existing.additions ?? 0) + (file.additions ?? 0)
        existing.deletions = (existing.deletions ?? 0) + (file.deletions ?? 0)
      }
    }
    for (const child of part.children ?? []) visit(child)
  }
  for (const step of steps) {
    for (const part of step.parts) {
      if (part.type === 'tool') visit(part)
    }
  }
  return [...byPath.values()]
}

function stepTimeRange(steps: AssistantStep[]): {
  startedAt?: number
  finishedAt?: number
  durationMs?: number
} {
  let startedAt: number | undefined
  let finishedAt: number | undefined
  for (const step of steps) {
    const created = step.time.created
    const completed = step.time.completed
    if (created != null && (startedAt == null || created < startedAt)) startedAt = created
    if (completed != null && (finishedAt == null || completed > finishedAt)) finishedAt = completed
  }
  return {
    ...(startedAt != null ? { startedAt } : {}),
    ...(finishedAt != null ? { finishedAt } : {}),
    ...(startedAt != null && finishedAt != null && finishedAt >= startedAt
      ? { durationMs: finishedAt - startedAt }
      : {}),
  }
}

function resolveSegmentNoFinalReason(
  segmentOutcome: ResolvedSegment['outcome'],
  steps: AssistantStep[],
  finalAnswers: FinalAnswer[],
): NoFinalReason | undefined {
  if (segmentOutcome === 'succeeded' && finalAnswers.length > 0) return undefined
  if (segmentOutcome === 'interrupted') return 'aborted'
  if (segmentOutcome === 'failed') return 'provider-error'
  if (steps.some(step => step.error?.name === 'MessageAbortedError')) return 'aborted'
  if (steps.some(step => step.error)) return 'provider-error'
  if (steps.length > 0) return 'tool-loop'
  return 'unknown'
}

export function assembleSegment(
  turn: CanonicalTurn,
  segment: CanonicalTurn['segments'][number],
  input: { messageCount?: number } = {},
): ResolvedSegment {
  const steps = segment.steps
  const selection = selectFinalSteps(steps, segment.outcome)
  const finalAnswers = selection.indexes
    .map(index => finalAnswerForStep(steps[index]!))
    .filter((answer): answer is FinalAnswer => answer != null)
  const stats = computeProcessStats(steps, input.messageCount ?? segment.range.messageCount)
  const changedFiles = collectChangedFiles(steps)
  const time = stepTimeRange(steps)
  const outcome = steps.some(step => step.isStreaming) ? 'running' : segment.outcome
  const noFinalReason = resolveSegmentNoFinalReason(outcome, steps, finalAnswers)
  return {
    segmentId: segment.id,
    turnId: turn.id,
    ordinal: segment.ordinal,
    trigger: segment.trigger,
    outcome,
    ...(noFinalReason ? { noFinalReason } : {}),
    steps,
    finalAnswers,
    ...(selection.partialText ? { partialText: selection.partialText } : {}),
    processStats: stats,
    time,
    changedFiles,
    ...(segment.anchor ? { anchor: segment.anchor } : {}),
    range: segment.range,
  }
}

function resolveTurnOutcome(
  segments: ResolvedSegment[],
): { outcome: CanonicalTurn['outcome']; noFinalReason?: NoFinalReason } {
  if (segments.some(segment => segment.outcome === 'running')) return { outcome: 'running' }
  const failed = segments.find(segment => segment.outcome === 'failed')
  if (failed) return { outcome: 'failed', noFinalReason: failed.noFinalReason ?? 'provider-error' }
  const interrupted = segments.find(segment => segment.outcome === 'interrupted')
  if (interrupted) return { outcome: 'interrupted', noFinalReason: interrupted.noFinalReason ?? 'aborted' }
  if (segments.some(segment => segment.finalAnswers.length > 0)) return { outcome: 'succeeded' }
  if (segments.some(segment => segment.outcome === 'succeeded')) return { outcome: 'succeeded' }
  const last = segments[segments.length - 1]
  return { outcome: 'no-final', noFinalReason: last?.noFinalReason ?? 'unknown' }
}

function mergeTime(segments: ResolvedSegment[]): ResolvedTurn['time'] {
  let startedAt: number | undefined
  let finishedAt: number | undefined
  for (const segment of segments) {
    if (segment.time.startedAt != null && (startedAt == null || segment.time.startedAt < startedAt)) {
      startedAt = segment.time.startedAt
    }
    if (segment.time.finishedAt != null && (finishedAt == null || segment.time.finishedAt > finishedAt)) {
      finishedAt = segment.time.finishedAt
    }
  }
  return {
    ...(startedAt != null ? { startedAt } : {}),
    ...(finishedAt != null ? { finishedAt } : {}),
    ...(startedAt != null && finishedAt != null && finishedAt >= startedAt
      ? { durationMs: finishedAt - startedAt }
      : {}),
  }
}

function mergeChangedFiles(segments: ResolvedSegment[]): FileChange[] {
  const byPath = new Map<string, FileChange>()
  for (const segment of segments) {
    for (const file of segment.changedFiles) {
      const existing = byPath.get(file.path)
      if (!existing) byPath.set(file.path, { ...file })
      else {
        existing.additions = (existing.additions ?? 0) + (file.additions ?? 0)
        existing.deletions = (existing.deletions ?? 0) + (file.deletions ?? 0)
      }
    }
  }
  return [...byPath.values()]
}

export function assembleTurn(turn: CanonicalTurn): ResolvedTurn {
  const segments = turn.segments.map(segment => assembleSegment(turn, segment))
  const outcome = resolveTurnOutcome(segments)
  const steps = segments.flatMap(segment => segment.steps)
  const finalAnswers = segments.flatMap(segment => segment.finalAnswers)
  const processStats = sumProcessStats(segments.map(segment => segment.processStats))
  const time = mergeTime(segments)
  const changedFiles = mergeChangedFiles(segments)
  return {
    turnId: turn.id,
    ordinal: turn.ordinal,
    ...(turn.user ? { user: turn.user } : {}),
    outcome: outcome.outcome,
    ...(outcome.noFinalReason ? { noFinalReason: outcome.noFinalReason } : {}),
    segments,
    steps,
    finalAnswers,
    processStats,
    time,
    changedFiles,
    ...(turn.linkedTurnId ? { linkedTurnId: turn.linkedTurnId } : {}),
    ...(turn.anchor ? { anchor: turn.anchor } : {}),
  }
}

export function assembleSnapshot(snapshot: ConversationSnapshot): ResolvedTurn[] {
  return snapshot.turns.map(assembleTurn)
}

/** 由已 settle 的 ResolvedTurn 生成首屏 TurnSummary（最终回复判定与统计均复用 TurnAssembler）。 */
export function buildTurnSummaryFromResolved(resolved: ResolvedTurn): TurnSummary {
  const segments = resolved.segments.map(segment => ({
    id: segment.segmentId,
    trigger: segment.trigger,
    outcome: segment.outcome,
    ...(segment.noFinalReason ? { noFinalReason: segment.noFinalReason } : {}),
    finalAnswers: segment.finalAnswers,
    processStats: segment.processStats,
    time: segment.time,
    range: segment.range,
  }))
  return {
    turnId: resolved.turnId,
    ...(resolved.user
      ? {
          user: {
            id: resolved.user.id,
            text: resolved.user.text,
            time: resolved.user.time.created,
            attachments: resolved.user.attachments,
          },
        }
      : {}),
    outcome: resolved.outcome,
    ...(resolved.noFinalReason ? { noFinalReason: resolved.noFinalReason } : {}),
    finalAnswers: resolved.finalAnswers,
    processStats: resolved.processStats,
    time: resolved.time,
    ...(resolved.changedFiles.length > 0 ? { changedFiles: resolved.changedFiles } : {}),
    ...(segments.length > 1 ? { segments } : {}),
    ...(resolved.linkedTurnId ? { linkedTurnId: resolved.linkedTurnId } : {}),
  }
}
