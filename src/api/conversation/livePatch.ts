// ============================================
// ConversationPatch 实时归约（阶段 4）
// ============================================
// 设计文档 §8.7：活动轮 Canonical = 快照 + 后续 patch 重放。
// 本模块为纯函数 reducer：输入 LiveConversationState + ConversationPatch，
// 输出新的状态；重复 seq 幂等忽略，nativeSeq 跳号 / delta offset 不连续
// 标记 needsResync（由调用方重拉活动轮快照覆盖），绝不静默拼接吞字。

import type {
  AssistantStep,
  CanonicalCompaction,
  CanonicalNotice,
  CanonicalPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalTurn,
  CanonicalUserMessage,
  ConversationSnapshot,
  ExecutionSegment,
  NoFinalReason,
  TimelineAnchor,
} from './canonical'
import type { TokenUsage } from '../../types/message'

export interface PatchEnvelope {
  /** 客户端聚合序号（单调递增，用于本地幂等/乱序） */
  seq: number
  /** 上游原生 seq / revision（可选，用于丢帧检测） */
  nativeSeq?: number
}

export type ConversationPatch = PatchEnvelope &
  (
    | { type: 'turn.started'; sessionId: string; turnId: string; user?: CanonicalUserMessage; noticeId?: string }
    | {
        type: 'segment.started'
        turnId: string
        segment: ExecutionSegment
        startedBy: 'user' | 'background-notice' | 'synthetic-wake'
      }
    | { type: 'step.started'; turnId: string; segmentId: string; step: AssistantStep }
    | {
        type: 'step.finished'
        turnId: string
        segmentId: string
        stepId: string
        outcome: AssistantStep['outcome']
        usage?: TokenUsage
        time?: AssistantStep['time']
      }
    | { type: 'part.appended'; turnId: string; segmentId: string; stepId: string; part: CanonicalPart }
    | { type: 'part.completed'; turnId: string; segmentId: string; stepId: string; partId: string }
    | { type: 'part.replaced'; turnId: string; segmentId: string; stepId: string; part: CanonicalPart }
    | {
        type: 'part.delta'
        turnId: string
        segmentId: string
        stepId: string
        partId: string
        field: 'text' | 'reasoning' | 'input'
        delta: string
        offset?: number
      }
    | {
        type: 'tool.updated'
        turnId: string
        segmentId: string
        stepId: string
        partId: string
        patch: Partial<Omit<CanonicalToolCallPart, 'children'>>
      }
    | {
        type: 'tool.child.added'
        turnId: string
        segmentId: string
        stepId: string
        parentPartId: string
        child: CanonicalToolCallPart
        index?: number
      }
    | {
        type: 'tool.child.updated'
        turnId: string
        segmentId: string
        stepId: string
        parentPartId: string
        childPartId: string
        patch: Partial<Omit<CanonicalToolCallPart, 'children'>>
      }
    | { type: 'notice.added'; sessionId: string; notice: CanonicalNotice }
    | { type: 'compaction.updated'; sessionId: string; compaction: CanonicalCompaction }
    | { type: 'turn.truncated'; turnId: string; removedMessageIds?: string[]; boundaryMessageId?: string }
    | { type: 'connection.state'; sessionId: string; state: 'reconnected' | 'disconnected' | 'resyncing' }
    | {
        type: 'turn.settled'
        turnId: string
        outcome: CanonicalTurn['outcome']
        noFinalReason?: string
        time: { startedAt?: number; finishedAt?: number; durationMs?: number }
      }
  )

export type LiveConnectionState = 'connected' | 'disconnected' | 'resyncing' | 'reconnected'

export interface LiveConversationState {
  snapshot: ConversationSnapshot
  lastSeq: number
  lastNativeSeq?: number
  needsResync: boolean
  connection: LiveConnectionState
}

export function createLiveConversationState(
  snapshot: ConversationSnapshot,
  options: { lastSeq?: number; lastNativeSeq?: number; connection?: LiveConnectionState } = {},
): LiveConversationState {
  return {
    snapshot,
    lastSeq: options.lastSeq ?? 0,
    ...(options.lastNativeSeq != null ? { lastNativeSeq: options.lastNativeSeq } : {}),
    needsResync: false,
    connection: options.connection ?? 'connected',
  }
}

function cloneTurn(turn: CanonicalTurn): CanonicalTurn {
  return {
    ...turn,
    ...(turn.user ? { user: { ...turn.user, attachments: [...turn.user.attachments] } } : {}),
    segments: turn.segments.map(cloneSegment),
  }
}

function cloneSegment(segment: ExecutionSegment): ExecutionSegment {
  return {
    ...segment,
    steps: segment.steps.map(cloneStep),
  }
}

function cloneStep(step: AssistantStep): AssistantStep {
  return {
    ...step,
    parts: step.parts.map(clonePart),
  }
}

function clonePart<T extends CanonicalPart>(part: T): T {
  if (part.type === 'tool') {
    const tool = part as CanonicalToolCallPart
    return {
      ...tool,
      input: { ...tool.input },
      result: { ...tool.result },
      ...(tool.children ? { children: tool.children.map(child => clonePart(child) as CanonicalToolCallPart) } : {}),
    } as T
  }
  return { ...part } as T
}

function updateTurn(
  snapshot: ConversationSnapshot,
  turnId: string,
  updater: (turn: CanonicalTurn) => CanonicalTurn,
): ConversationSnapshot | null {
  const index = snapshot.turns.findIndex(turn => turn.id === turnId)
  if (index < 0) return null
  const turns = snapshot.turns.slice()
  turns[index] = updater(cloneTurn(snapshot.turns[index]!))
  return { ...snapshot, turns }
}

function updateSegment(
  snapshot: ConversationSnapshot,
  turnId: string,
  segmentId: string,
  updater: (segment: ExecutionSegment) => ExecutionSegment,
): ConversationSnapshot | null {
  return updateTurn(snapshot, turnId, turn => {
    const index = turn.segments.findIndex(segment => segment.id === segmentId)
    if (index < 0) return turn
    const segments = turn.segments.slice()
    segments[index] = updater(cloneSegment(turn.segments[index]!))
    return { ...turn, segments }
  })
}

function updateStep(
  snapshot: ConversationSnapshot,
  turnId: string,
  segmentId: string,
  stepId: string,
  updater: (step: AssistantStep) => AssistantStep,
): ConversationSnapshot | null {
  return updateSegment(snapshot, turnId, segmentId, segment => {
    const index = segment.steps.findIndex(step => step.id === stepId)
    if (index < 0) return segment
    const steps = segment.steps.slice()
    steps[index] = updater(cloneStep(segment.steps[index]!))
    return { ...segment, steps }
  })
}

function updatePart(
  snapshot: ConversationSnapshot,
  turnId: string,
  segmentId: string,
  stepId: string,
  partId: string,
  updater: (part: CanonicalPart) => CanonicalPart,
): ConversationSnapshot | null {
  return updateStep(snapshot, turnId, segmentId, stepId, step => {
    const index = step.parts.findIndex(part => part.id === partId)
    if (index < 0) return step
    const parts = step.parts.slice()
    parts[index] = updater(clonePart(step.parts[index]!))
    return { ...step, parts }
  })
}

function sortByOrderKey<T extends { anchor: TimelineAnchor }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      if (a.item.anchor.orderKey !== b.item.anchor.orderKey) {
        return a.item.anchor.orderKey - b.item.anchor.orderKey
      }
      return a.index - b.index
    })
    .map(entry => entry.item)
}

function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex(existing => existing.id === item.id)
  if (index < 0) return [...items, item]
  const next = items.slice()
  next[index] = item
  return next
}

function findToolPart(parts: CanonicalPart[], partId: string): CanonicalToolCallPart | null {
  for (const part of parts) {
    if (part.type !== 'tool') continue
    if (part.id === partId) return part
    const nested = findToolPart(part.children ?? [], partId)
    if (nested) return nested
  }
  return null
}

function updateToolPartRecursive(
  parts: CanonicalPart[],
  partId: string,
  updater: (part: CanonicalToolCallPart) => CanonicalToolCallPart,
): CanonicalPart[] | null {
  let changed = false
  const next = parts.map(part => {
    if (part.type !== 'tool') return part
    if (part.id === partId) {
      changed = true
      return updater(clonePart(part) as CanonicalToolCallPart)
    }
    if (part.children?.length) {
      const children = updateToolPartRecursive(part.children, partId, updater)
      if (children) {
        changed = true
        return { ...clonePart(part), children: children as CanonicalToolCallPart[] }
      }
    }
    return part
  })
  return changed ? next : null
}

function markFinalTextParts(step: AssistantStep): AssistantStep {
  if (step.outcome !== 'stop' && step.outcome !== 'length') return step
  const parts = step.parts.map(part => clonePart(part))
  let lastTextIndex = -1
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i]!
    if (part.type === 'text' && part.text.trim().length > 0) {
      lastTextIndex = i
      break
    }
  }
  if (lastTextIndex >= 0) {
    const part = parts[lastTextIndex] as CanonicalTextPart
    parts[lastTextIndex] = { ...part, kind: 'final' }
  }
  return { ...step, parts }
}

/**
 * 把一个 turns[] 中的活动轮 settle 为终态（纯函数）。
 * 供 turn.settled patch 与 liveTurnStore.settle（settle 后原子产出 TurnSummary）共用。
 */
export function settleConversationTurn(
  snapshot: ConversationSnapshot,
  params: { turnId: string; outcome: CanonicalTurn['outcome']; noFinalReason?: NoFinalReason | string },
): ConversationSnapshot | null {
  const noFinalReason = params.noFinalReason as NoFinalReason | undefined
  return updateTurn(snapshot, params.turnId, turn => ({
    ...turn,
    outcome: params.outcome,
    ...(noFinalReason ? { noFinalReason } : {}),
    segments: turn.segments.map(segment => ({
      ...segment,
      ...(segment.outcome === 'running' ? { outcome: params.outcome } : {}),
      ...(noFinalReason && segment.outcome !== 'succeeded' ? { noFinalReason } : {}),
      steps: segment.steps.map(step => {
        const settledStep = markFinalTextParts({ ...step, isStreaming: false })
        return {
          ...settledStep,
          parts: settledStep.parts.map(part =>
            part.type !== 'tool' && part.isStreaming ? { ...part, isStreaming: false } : part,
          ),
        }
      }),
    })),
  }))
}

function applyPatchToSnapshot(snapshot: ConversationSnapshot, patch: ConversationPatch): ConversationSnapshot | null {
  switch (patch.type) {
    case 'turn.started': {
      if (snapshot.turns.some(turn => turn.id === patch.turnId)) return snapshot
      const orderKey = snapshot.turns.length
      const turn: CanonicalTurn = {
        id: patch.turnId,
        ordinal: snapshot.turns.length,
        ...(patch.user ? { user: patch.user } : {}),
        segments: [],
        anchor: { orderKey },
        outcome: 'running',
      }
      return { ...snapshot, turns: [...snapshot.turns, turn] }
    }
    case 'segment.started': {
      const next = updateTurn(snapshot, patch.turnId, turn => {
        if (turn.segments.some(segment => segment.id === patch.segment.id)) return turn
        return { ...turn, segments: [...turn.segments, patch.segment], outcome: 'running' }
      })
      if (next) return next
      // 容错：turn 尚未到达时创建空 turn 再挂段
      const created: CanonicalTurn = {
        id: patch.turnId,
        ordinal: snapshot.turns.length,
        segments: [patch.segment],
        anchor: { orderKey: snapshot.turns.length },
        outcome: 'running',
      }
      return { ...snapshot, turns: [...snapshot.turns, created] }
    }
    case 'step.started': {
      return updateSegment(snapshot, patch.turnId, patch.segmentId, segment => {
        if (segment.steps.some(step => step.id === patch.step.id)) return segment
        return { ...segment, steps: [...segment.steps, patch.step] }
      })
    }
    case 'step.finished': {
      const next = updateStep(snapshot, patch.turnId, patch.segmentId, patch.stepId, step => {
        const merged: AssistantStep = {
          ...step,
          outcome: patch.outcome,
          ...(patch.usage ? { usage: patch.usage } : {}),
          ...(patch.time ? { time: { ...step.time, ...patch.time } } : {}),
          isStreaming: false,
          ...(patch.outcome === 'stop' || patch.outcome === 'length' ? { isFinal: true } : {}),
        }
        return markFinalTextParts(merged)
      })
      return next
    }
    case 'part.appended': {
      return updateStep(snapshot, patch.turnId, patch.segmentId, patch.stepId, step => {
        if (step.parts.some(part => part.id === patch.part.id)) return step
        return { ...step, parts: [...step.parts, patch.part] }
      })
    }
    case 'part.replaced': {
      return updateStep(snapshot, patch.turnId, patch.segmentId, patch.stepId, step => {
        const index = step.parts.findIndex(part => part.id === patch.part.id)
        if (index < 0) return { ...step, parts: [...step.parts, patch.part] }
        const parts = step.parts.slice()
        parts[index] = patch.part
        return { ...step, parts }
      })
    }
    case 'part.completed': {
      return updatePart(snapshot, patch.turnId, patch.segmentId, patch.stepId, patch.partId, part => {
        if (part.type === 'tool') {
          const tool = part as CanonicalToolCallPart
          return {
            ...tool,
            status: tool.status === 'running' || tool.status === 'pending' ? 'completed' : tool.status,
          }
        }
        return { ...part, isStreaming: false }
      })
    }
    case 'part.delta': {
      let offsetMismatch = false
      const next = updatePart(snapshot, patch.turnId, patch.segmentId, patch.stepId, patch.partId, part => {
        if (patch.field === 'text' || patch.field === 'reasoning') {
          if (part.type !== 'text' && part.type !== 'reasoning') return part
          const current = part.text ?? ''
          if (patch.offset != null && patch.offset !== current.length) {
            offsetMismatch = true
            return part
          }
          return { ...part, text: current + patch.delta, isStreaming: true }
        }
        // input delta：在 input 上累积原始字符串，等待 tool.updated/part.replaced 覆盖为结构化对象
        if (part.type !== 'tool') return part
        const tool = part as CanonicalToolCallPart
        const prevRaw = typeof tool.input.__raw === 'string' ? (tool.input.__raw as string) : ''
        if (patch.offset != null && patch.offset !== prevRaw.length) {
          offsetMismatch = true
          return part
        }
        return { ...tool, input: { ...tool.input, __raw: prevRaw + patch.delta } }
      })
      if (offsetMismatch) return null
      return next
    }
    case 'tool.updated': {
      return updatePart(snapshot, patch.turnId, patch.segmentId, patch.stepId, patch.partId, part => {
        if (part.type !== 'tool') return part
        const tool = part as CanonicalToolCallPart
        const restPatch = patch.patch
        return {
          ...tool,
          ...restPatch,
          input: restPatch.input ? { ...restPatch.input } : tool.input,
          result: restPatch.result ? { ...tool.result, ...restPatch.result } : tool.result,
        }
      })
    }
    case 'tool.child.added': {
      return updateStep(snapshot, patch.turnId, patch.segmentId, patch.stepId, step => {
        const parts = updateToolPartRecursive(step.parts, patch.parentPartId, parent => {
          const children = [...(parent.children ?? [])]
          if (children.some(child => child.id === patch.child.id)) return parent
          if (patch.index != null && patch.index >= 0 && patch.index <= children.length) {
            children.splice(patch.index, 0, patch.child)
          } else {
            children.push(patch.child)
          }
          return { ...parent, children }
        })
        return parts ? { ...step, parts } : step
      })
    }
    case 'tool.child.updated': {
      return updateStep(snapshot, patch.turnId, patch.segmentId, patch.stepId, step => {
        const parts = updateToolPartRecursive(step.parts, patch.childPartId, child => {
          const restPatch = patch.patch
          return {
            ...child,
            ...restPatch,
            input: restPatch.input ? { ...restPatch.input } : child.input,
            result: restPatch.result ? { ...child.result, ...restPatch.result } : child.result,
          }
        })
        return parts ? { ...step, parts } : step
      })
    }
    case 'notice.added': {
      const notices = upsertById(snapshot.notices, patch.notice)
      return { ...snapshot, notices: sortByOrderKey(notices) }
    }
    case 'compaction.updated': {
      const compactions = upsertById(snapshot.compactions, patch.compaction)
      return { ...snapshot, compactions: sortByOrderKey(compactions) }
    }
    case 'turn.truncated': {
      const removed = new Set(patch.removedMessageIds ?? [])
      const next = updateTurn(snapshot, patch.turnId, turn => ({
        ...turn,
        segments: turn.segments.map(segment => {
          let steps = segment.steps.filter(step => !removed.has(step.id))
          if (patch.boundaryMessageId) {
            const boundaryIndex = steps.findIndex(step => step.id === patch.boundaryMessageId)
            if (boundaryIndex >= 0) steps = steps.slice(0, boundaryIndex + 1)
          }
          return { ...segment, steps }
        }),
      }))
      return next
    }
    case 'turn.settled': {
      return settleConversationTurn(snapshot, {
        turnId: patch.turnId,
        outcome: patch.outcome,
        ...(patch.noFinalReason ? { noFinalReason: patch.noFinalReason } : {}),
      })
    }
    case 'connection.state':
      return snapshot
  }
}

/**
 * 应用单条 patch（纯函数）。
 *
 * - seq <= lastSeq：重复/陈旧，原样返回；
 * - nativeSeq 跳号：不应用 patch，置 needsResync=true（调用方重拉活动轮快照）；
 * - delta offset 不连续：不应用并置 needsResync=true。
 */
export function applyLivePatch(state: LiveConversationState, patch: ConversationPatch): LiveConversationState {
  if (patch.seq <= state.lastSeq) return state
  if (state.needsResync) return state
  if (patch.nativeSeq != null && state.lastNativeSeq != null && patch.nativeSeq > state.lastNativeSeq + 1) {
    return { ...state, needsResync: true }
  }
  if (patch.nativeSeq != null && state.lastNativeSeq != null && patch.nativeSeq <= state.lastNativeSeq) {
    return state
  }
  if (patch.type === 'connection.state') {
    return {
      ...state,
      lastSeq: patch.seq,
      ...(patch.nativeSeq != null ? { lastNativeSeq: patch.nativeSeq } : {}),
      connection: patch.state,
      needsResync: patch.state === 'resyncing' ? true : state.needsResync,
    }
  }
  const nextSnapshot = applyPatchToSnapshot(state.snapshot, patch)
  if (nextSnapshot === null) {
    return {
      ...state,
      lastSeq: patch.seq,
      ...(patch.nativeSeq != null ? { lastNativeSeq: patch.nativeSeq } : {}),
      needsResync: true,
    }
  }
  return {
    ...state,
    snapshot: nextSnapshot,
    lastSeq: patch.seq,
    ...(patch.nativeSeq != null ? { lastNativeSeq: patch.nativeSeq } : {}),
  }
}

/** 批量应用（按给定顺序）；遇到需要 resync 时停止继续应用，等待快照覆盖。 */
export function batchApplyLivePatches(
  state: LiveConversationState,
  patches: ConversationPatch[],
): LiveConversationState {
  let next = state
  for (const patch of patches) {
    next = applyLivePatch(next, patch)
    if (next.needsResync) break
  }
  return next
}

/** 用权威快照覆盖活动轮（重连/resync 后调用），保留/重置序号由调用方给出。 */
export function replaceLiveSnapshot(
  state: LiveConversationState,
  snapshot: ConversationSnapshot,
  options: { lastSeq?: number; lastNativeSeq?: number; connection?: LiveConnectionState } = {},
): LiveConversationState {
  return {
    snapshot,
    lastSeq: options.lastSeq ?? state.lastSeq,
    ...(options.lastNativeSeq != null
      ? { lastNativeSeq: options.lastNativeSeq }
      : state.lastNativeSeq != null
        ? { lastNativeSeq: state.lastNativeSeq }
        : {}),
    needsResync: false,
    connection: options.connection ?? 'connected',
  }
}

/** 在段内查找工具 part（含 PTC 子树）；供 reducer/测试使用。 */
export function findCanonicalToolPart(
  snapshot: ConversationSnapshot,
  turnId: string,
  segmentId: string,
  stepId: string,
  partId: string,
): CanonicalToolCallPart | null {
  const turn = snapshot.turns.find(item => item.id === turnId)
  const segment = turn?.segments.find(item => item.id === segmentId)
  const step = segment?.steps.find(item => item.id === stepId)
  return step ? findToolPart(step.parts, partId) : null
}
