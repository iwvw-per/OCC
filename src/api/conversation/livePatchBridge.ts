// ============================================
// 旧实时事件 → ConversationPatch 桥接（阶段 4）
// ============================================
// 把现有 useGlobalEvents 的 message.updated / part.updated / part.delta /
// session.idle 等回调翻译成 liveTurnStore 可消费的 ConversationPatch[]。
// 纯状态机、无 IO：便于单测，也便于逐步替换
// useSessionManager 的历史加载为 Canonical。

import type {
  AssistantStep,
  CanonicalNotice,
  CanonicalPart,
  CanonicalToolCallPart,
  CanonicalUserMessage,
  ExecutionSegment,
  SegmentTrigger,
} from './canonical'
import type { ConversationPatch } from './livePatch'
import type { ToolContent } from '../../types/message'
import { adaptToolResult, classifyToolKind, mapToolStatus } from './toolAdapter'

export interface BridgeMessageInfo {
  id: string
  sessionID?: string
  role: 'user' | 'assistant' | string
  time?: { created?: number; firstToken?: number; streamed?: number; completed?: number }
  finish?: string
  error?: { name?: string; message?: string; type?: string } | string
  text?: string
  turnId?: string
  triggerKind?: string
  triggerLabel?: string
  triggerPlacement?: string
  triggerTitle?: string
  mcodeSource?: string
  attachments?: Array<{ id?: string; displayName?: string; mime?: string; url?: string }>
}

export interface BridgePart {
  id: string
  sessionID?: string
  messageID: string
  type: string
  text?: string
  synthetic?: boolean
  callID?: string
  tool?: string
  state?: {
    status?: string
    input?: unknown
    output?: unknown
    error?: unknown
    metadata?: unknown
    time?: { start?: number; end?: number }
  }
  time?: { start?: number; end?: number }
}

export interface BridgePartDelta {
  sessionID?: string
  messageID: string
  partID: string
  field: string
  delta: string
  offset?: number
}

interface SessionBridgeState {
  seq: number
  turnId?: string
  segmentId?: string
  turnSettled?: boolean
  pendingBackgroundContinuation?: boolean
  stepByMessageId: Map<string, { stepId: string; ordinal: number }>
  stepIds: Set<string>
  knownParts: Map<string, string>
  nextStepOrdinal: number
}

function stepOutcome(finish: string | undefined, error: unknown): AssistantStep['outcome'] {
  const err = error as { name?: string; type?: string } | undefined
  if (err?.name === 'MessageAbortedError' || err?.type === 'aborted') return 'aborted'
  const raw = (finish ?? '').trim().toLowerCase()
  if (raw === 'stop') return 'stop'
  if (raw === 'length' || raw === 'max_tokens') return 'length'
  if (raw === 'error' || raw === 'failed') return 'error'
  if (raw === 'aborted' || raw === 'abort' || raw === 'interrupted' || raw === 'cancelled' || raw === 'canceled') {
    return 'aborted'
  }
  if (raw === 'tool-calls' || raw === 'tool_calls' || raw === 'tooluse' || raw === 'tool-use') return 'tool-calls'
  return 'tool-calls'
}

function triggerOfMessage(info: BridgeMessageInfo): SegmentTrigger | null {
  const kind = info.triggerKind
  if (!kind) return null
  if (kind === 'background-task') {
    return {
      kind: 'background-task',
      noticeId: info.id,
      taskIds: [],
      tasks: [],
    }
  }
  if (kind === 'goal' || kind === 'automation' || kind === 'agent' || kind === 'system') {
    return {
      kind,
      messageId: info.id,
      ...(info.triggerLabel ? { label: info.triggerLabel } : {}),
      ...(info.triggerTitle ? { title: info.triggerTitle } : {}),
      ...(info.triggerPlacement === 'user' || info.triggerPlacement === 'notice'
        ? { placement: info.triggerPlacement }
        : {}),
    }
  }
  return null
}

function toUserMessage(info: BridgeMessageInfo): CanonicalUserMessage {
  return {
    id: info.id,
    time: { created: info.time?.created ?? Date.now() },
    text: info.text ?? '',
    attachments: [],
    authoredBy: 'user',
  }
}

function toCanonicalPart(part: BridgePart): CanonicalPart | null {
  if (part.synthetic) return null
  if (part.type === 'text') {
    if (!(part.text ?? '').trim()) return null
    return {
      type: 'text',
      id: part.id,
      text: part.text ?? '',
      kind: 'commentary',
      isStreaming: true,
      ...(part.time ?? {}),
    }
  }
  if (part.type === 'reasoning') {
    return {
      type: 'reasoning',
      id: part.id,
      text: part.text ?? '',
      isStreaming: true,
      ...(part.time ? { time: part.time } : {}),
    }
  }
  if (part.type === 'tool') {
    const state = part.state ?? {}
    const input = (state.input && typeof state.input === 'object' ? state.input : {}) as Record<string, unknown>
    const toolContent = {
      type: 'tool',
      id: part.id,
      sessionID: part.sessionID ?? '',
      messageID: part.messageID,
      callID: part.callID ?? part.id,
      tool: part.tool ?? '',
      state: {
        status: state.status ?? 'pending',
        input,
        ...(state.output !== undefined ? { output: state.output } : {}),
        ...(state.error !== undefined ? { error: state.error } : {}),
        ...(state.metadata !== undefined ? { metadata: state.metadata } : {}),
        ...(state.time ? { time: state.time } : {}),
      },
    } as unknown as ToolContent
    const canonical: CanonicalToolCallPart = {
      type: 'tool',
      id: part.id,
      callId: part.callID ?? part.id,
      nameRaw: part.tool ?? '',
      kind: classifyToolKind(part.tool ?? '', input),
      status: mapToolStatus(state.status, state.error),
      input,
      result: adaptToolResult(toolContent),
      ...(state.error !== undefined ? { error: String(state.error) } : {}),
      ...(state.time
        ? {
            time: {
              ...(state.time.start != null ? { created: state.time.start } : {}),
              ...(state.time.end != null ? { completed: state.time.end } : {}),
            },
          }
        : {}),
    }
    return canonical
  }
  return null
}

function backgroundTaskFromInfo(info: BridgeMessageInfo): CanonicalNotice | null {
  if (info.triggerKind !== 'background-task') return null
  return {
    kind: 'background-task',
    id: info.id,
    time: info.time?.created ?? Date.now(),
    text: info.text ?? '',
    taskIds: [],
    tasks: [],
    anchor: { orderKey: Number.MAX_SAFE_INTEGER },
  }
}

export class LivePatchBridge {
  private sessions = new Map<string, SessionBridgeState>()

  private stateOf(sessionKey: string): SessionBridgeState {
    let state = this.sessions.get(sessionKey)
    if (!state) {
      state = {
        seq: 0,
        stepByMessageId: new Map(),
        stepIds: new Set(),
        knownParts: new Map(),
        nextStepOrdinal: 0,
      }
      this.sessions.set(sessionKey, state)
    }
    return state
  }

  private envelope(sessionKey: string, patch: Record<string, unknown>): ConversationPatch {
    const state = this.stateOf(sessionKey)
    state.seq += 1
    return { ...patch, seq: state.seq } as unknown as ConversationPatch
  }

  private ensureTurnAndSegment(sessionKey: string, info?: BridgeMessageInfo): ConversationPatch[] {
    const state = this.stateOf(sessionKey)
    const patches: ConversationPatch[] = []
    if (!state.turnId) {
      const turnId = info?.turnId || `turn_${info?.id ?? Date.now()}`
      state.turnId = turnId
      state.turnSettled = false
      state.nextStepOrdinal = 0
      state.stepByMessageId.clear()
      state.stepIds.clear()
      state.knownParts.clear()
      const isTrigger = info ? triggerOfMessage(info) : null
      const isHumanUser = info?.role === 'user' && !isTrigger
      patches.push(
        this.envelope(sessionKey, {
          type: 'turn.started',
          sessionId: info?.sessionID ?? sessionKey,
          turnId,
          ...(isHumanUser ? { user: toUserMessage(info) } : {}),
        }) as ConversationPatch,
      )
      state.segmentId = `${turnId}:seg-0`
      const segment: ExecutionSegment = {
        id: state.segmentId,
        turnId,
        ordinal: 0,
        trigger: isTrigger ?? { kind: 'user' },
        steps: [],
        outcome: 'running',
        range: { messageCount: 0 },
      }
      patches.push(
        this.envelope(sessionKey, {
          type: 'segment.started',
          turnId,
          segment,
          startedBy: isTrigger ? 'background-notice' : 'user',
        }) as ConversationPatch,
      )
      if (isTrigger) {
        const notice = backgroundTaskFromInfo(info!)
        if (notice) patches.push(this.envelope(sessionKey, { type: 'notice.added', sessionId: info!.sessionID ?? sessionKey, notice }) as ConversationPatch)
      }
    } else if (info?.turnId && info.turnId !== state.turnId) {
      if (state.pendingBackgroundContinuation) {
        // 后台任务唤醒的续跑沿用当前处理轮，不另开折叠块。
        state.pendingBackgroundContinuation = false
        return patches
      }
      // 明确的新 turnId：结束旧句柄并开启新轮
      state.turnId = undefined
      state.segmentId = undefined
      return this.ensureTurnAndSegment(sessionKey, info)
    }
    return patches
  }

  private ensureStep(
    sessionKey: string,
    messageId: string,
    info?: { time?: BridgeMessageInfo['time']; turnId?: string },
  ): { patches: ConversationPatch[]; stepId: string } {
    const state = this.stateOf(sessionKey)
    const existing = state.stepByMessageId.get(messageId)
    const patches = this.ensureTurnAndSegment(sessionKey, info ? ({ ...info, id: messageId, role: 'assistant' } as BridgeMessageInfo) : undefined)
    if (existing) return { patches, stepId: existing.stepId }
    const stepId = messageId
    const ordinal = state.nextStepOrdinal++
    state.stepByMessageId.set(messageId, { stepId, ordinal })
    state.stepIds.add(stepId)
    const step: AssistantStep = {
      id: stepId,
      turnId: state.turnId!,
      ordinal,
      outcome: 'tool-calls',
      time: { ...(info?.time ?? {}) },
      parts: [],
      isStreaming: true,
    }
    patches.push(
      this.envelope(sessionKey, {
        type: 'step.started',
        turnId: state.turnId!,
        segmentId: state.segmentId!,
        step,
      }) as ConversationPatch,
    )
    return { patches, stepId }
  }

  handleMessageUpdated(sessionKey: string, info: BridgeMessageInfo): ConversationPatch[] {
    const state = this.stateOf(sessionKey)
    const patches: ConversationPatch[] = []
    if (info.role === 'user') {
      const trigger = triggerOfMessage(info)
      const isHuman = !trigger
      if (isHuman) {
        // 只有人类用户消息或触发消息才开启新轮；同一 user id 的后续更新忽略
        if (state.turnId && state.stepByMessageId.size === 0) {
          // 可能只是同一 user 消息的二次 updated（包含元数据变化），无需重开
          return []
        }
        // 若上一轮已 settle，下一轮开始
        state.turnId = undefined
        state.segmentId = undefined
        return this.ensureTurnAndSegment(sessionKey, info)
      }
      // 后台任务回执不打断当前处理轮：只记 Notice 并标记后续续跑归并到当前轮。
      if (trigger?.kind === 'background-task') {
        state.pendingBackgroundContinuation = true
        const notice = backgroundTaskFromInfo(info)
        return notice
          ? [this.envelope(sessionKey, { type: 'notice.added', sessionId: info.sessionID ?? sessionKey, notice })]
          : []
      }
      // 触发消息：若当前有活动轮且来自同 turnId，视为同轮；否则另开独立轮（§14）
      if (state.turnId && info.turnId && info.turnId === state.turnId) {
        return []
      }
      state.turnId = undefined
      state.segmentId = undefined
      return this.ensureTurnAndSegment(sessionKey, info)
    }
    if (info.role !== 'assistant') return []

    // assistant 消息：finish 字段存在 → step.finished；否则确保 step 存在
    const { patches: startPatches, stepId } = this.ensureStep(sessionKey, info.id, {
      time: info.time,
      turnId: info.turnId,
    })
    patches.push(...startPatches)
    if (info.finish || info.error) {
      patches.push(
        this.envelope(sessionKey, {
          type: 'step.finished',
          turnId: state.turnId!,
          segmentId: state.segmentId!,
          stepId,
          outcome: stepOutcome(info.finish, info.error),
          ...(info.time ? { time: info.time } : {}),
        }) as ConversationPatch,
      )
    }
    return patches
  }

  handlePartUpdated(sessionKey: string, part: BridgePart): ConversationPatch[] {
    const state = this.stateOf(sessionKey)
    if (part.synthetic) return []
    const canonical = toCanonicalPart(part)
    if (!canonical) return []
    if (part.type === 'text' && !(part.text ?? '').trim()) return []
    const { patches: startPatches, stepId } = this.ensureStep(sessionKey, part.messageID)
    const patches = [...startPatches]
    const knownKey = `${part.messageID}:${part.id}`
    const existed = state.knownParts.has(knownKey)
    state.knownParts.set(knownKey, canonical.type)
    patches.push(
      this.envelope(sessionKey, {
        type: existed ? 'part.replaced' : 'part.appended',
        turnId: state.turnId!,
        segmentId: state.segmentId!,
        stepId,
        part: canonical,
      }) as ConversationPatch,
    )
    if (part.type === 'tool' && (part.state?.status === 'completed' || part.state?.status === 'error')) {
      patches.push(
        this.envelope(sessionKey, {
          type: 'part.completed',
          turnId: state.turnId!,
          segmentId: state.segmentId!,
          stepId,
          partId: canonical.id,
        }) as ConversationPatch,
      )
    }
    return patches
  }

  handlePartDelta(sessionKey: string, data: BridgePartDelta): ConversationPatch[] {
    const state = this.stateOf(sessionKey)
    const { patches: startPatches, stepId } = this.ensureStep(sessionKey, data.messageID)
    const patches = [...startPatches]
    const knownKey = `${data.messageID}:${data.partID}`
    const field = data.field === 'text' ? 'text' : data.field === 'reasoning' ? 'reasoning' : 'input'
    if (!state.knownParts.has(knownKey)) {
      const base: CanonicalPart =
        field === 'reasoning'
          ? { type: 'reasoning', id: data.partID, text: '', isStreaming: true }
          : field === 'text'
            ? { type: 'text', id: data.partID, text: '', kind: 'commentary', isStreaming: true }
            : {
                type: 'tool',
                id: data.partID,
                callId: data.partID,
                nameRaw: '',
                kind: 'other',
                status: 'running',
                input: {},
                result: {},
              }
      state.knownParts.set(knownKey, base.type)
      patches.push(
        this.envelope(sessionKey, {
          type: 'part.appended',
          turnId: state.turnId!,
          segmentId: state.segmentId!,
          stepId,
          part: base,
        }) as ConversationPatch,
      )
    }
    patches.push(
      this.envelope(sessionKey, {
        type: 'part.delta',
        turnId: state.turnId!,
        segmentId: state.segmentId!,
        stepId,
        partId: data.partID,
        field,
        delta: data.delta,
        ...(data.offset != null ? { offset: data.offset } : {}),
      }) as ConversationPatch,
    )
    return patches
  }

  handleSessionIdle(sessionKey: string, outcome: 'succeeded' | 'failed' | 'interrupted' | string): ConversationPatch[] {
    const state = this.stateOf(sessionKey)
    if (!state.turnId || state.turnSettled) return []
    state.turnSettled = true
    const mapped = outcome === 'failed' ? 'failed' : outcome === 'interrupted' ? 'interrupted' : 'succeeded'
    return [
      this.envelope(sessionKey, {
        type: 'turn.settled',
        turnId: state.turnId,
        outcome: mapped,
        time: { finishedAt: Date.now() },
      }) as ConversationPatch,
    ]
  }

  handleConnection(
    sessionKey: string,
    connection: 'reconnected' | 'disconnected' | 'resyncing',
  ): ConversationPatch[] {
    return [
      this.envelope(sessionKey, {
        type: 'connection.state',
        sessionId: sessionKey,
        state: connection,
      }) as ConversationPatch,
    ]
  }

  reset(sessionKey?: string): void {
    if (sessionKey) this.sessions.delete(sessionKey)
    else this.sessions.clear()
  }
}
