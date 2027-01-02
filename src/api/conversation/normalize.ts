// ============================================
// 消息树 → Canonical ConversationSnapshot
// ============================================
// 阶段 1：提供统一 Normalizer，把已适配的消息（mcode / OpenCode 共用
// canonical `Message[]` 中间形态）归一成 ConversationSnapshot。
// 同时提供 mcode / OpenCode 的 raw → snapshot 包装入口，内部复用现有适配器。
//
// 约束：
// - 后台任务回执 / 目标模式触发不进入 CanonicalUserMessage，而是 Notice +
//   ExecutionSegment.trigger（§14 修订：触发块独立成段/成轮）。
// - segments[] 是执行真相源；outcome/noFinalReason 由步骤 finish 计算。
// - 所有锚点带单调 orderKey（原始消息下标）。

import type { Message, AssistantMessageInfo, ToolContent } from '../../types/message'
import {
  getMessageText,
  isBackgroundTaskNotice,
  isHumanUserMessage,
  isTriggerMessage,
  type MessageInfo,
} from '../../types/message'
import { toUIMessage } from '../../utils/messageConversion'
import { adaptMcodeMessage, isMcodeEventRecord, parseMcodeEventRecord } from '../harness/mcode/adapt'
import { adaptMessage } from '../v2/message'
import { rec, str, num } from '../v2/adapt'
import type {
  AssistantStep,
  AttachmentRef,
  BackgroundTaskReceipt,
  BackgroundTaskTask,
  CanonicalCompaction,
  CanonicalNotice,
  CanonicalPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalTurn,
  CanonicalUserMessage,
  ConversationSnapshot,
  ExecutionSegment,
  FinalAnswer,
  NoFinalReason,
  ProcessStats,
  SegmentTrigger,
  StepOutcome,
  TurnSummary,
} from './canonical'
import { classifyTriggerSource } from './trigger'
import { computeProcessStats, sumProcessStats } from './stats'
import { adaptToolInput, adaptToolResult, classifyToolKind, mapToolStatus } from './toolAdapter'

export interface NormalizeOptions {
  revision?: number
  compactions?: CanonicalCompaction[]
  /** 预处理阶段生成的非消息类 Notice（mcode msg_type=3 等） */
  extraNotices?: CanonicalNotice[]
  /** 原始消息总数（含被过滤的 compaction / 事件行），用于按原始序号计算 messageCount */
  rawMessageCount?: number
}

function toAttachmentRefs(message: Message): AttachmentRef[] {
  const list = (message.info as { attachments?: Array<Record<string, unknown>> }).attachments ?? []
  const refs: AttachmentRef[] = []
  for (const item of list) {
    const id = typeof item.id === 'string' && item.id ? item.id : `${message.info.id}-att-${refs.length}`
    const url = typeof item.url === 'string' ? item.url : ''
    const relativePath = typeof item.relativePath === 'string' ? item.relativePath : ''
    const name =
      (typeof item.displayName === 'string' && item.displayName) ||
      relativePath ||
      (typeof item.name === 'string' && item.name) ||
      id
    const mime = typeof item.mime === 'string' && item.mime ? item.mime : 'application/octet-stream'
    const uri = url || relativePath
    // 大头 base64（data: URL / blob:）不入 Store：只保留引用 id，由 Blob 注册表按需加载
    if (!uri || uri.startsWith('data:') || uri.startsWith('blob:')) {
      refs.push({ id, name, mime, source: { kind: 'inline', registryId: id } })
    } else if (/^(?:https?:|s3:|gs:|oss:)/i.test(uri)) {
      refs.push({ id, name, mime, source: { kind: 'url', uri } })
    } else {
      // file://、Windows 盘符与本机绝对路径都按 local 引用保存，由附件回读按需取字节
      refs.push({ id, name, mime, source: { kind: 'local', uri } })
    }
  }
  return refs
}

function toUserMessage(message: Message): CanonicalUserMessage {
  const info = message.info
  const text = getMessageText(message) || (info as { text?: string }).text || ''
  return {
    id: info.id,
    time: { created: info.time?.created ?? 0 },
    text,
    attachments: toAttachmentRefs(message),
    authoredBy: 'user',
  }
}

function normalizeStepOutcome(info: AssistantMessageInfo, toolCount: number, hasText: boolean): StepOutcome {
  const error = info.error as { name?: string; type?: string } | undefined
  if (error?.name === 'MessageAbortedError' || error?.type === 'aborted') return 'aborted'
  const raw = typeof info.finish === 'string' ? info.finish.trim().toLowerCase() : ''
  if (raw === 'stop') return 'stop'
  if (raw === 'length' || raw === 'max_tokens') return 'length'
  if (raw === 'error' || raw === 'failed') return 'error'
  if (raw === 'aborted' || raw === 'abort' || raw === 'interrupted' || raw === 'cancelled' || raw === 'canceled') {
    return 'aborted'
  }
  if (raw === 'tool-calls' || raw === 'tool_calls' || raw === 'tooluse' || raw === 'tool-use') return 'tool-calls'
  if (raw) return 'stop'
  if (toolCount > 0) return 'tool-calls'
  return hasText ? 'stop' : 'tool-calls'
}

function buildStepParts(message: Message): CanonicalPart[] {
  const parts: CanonicalPart[] = []
  for (const content of message.content) {
    if (content.type === 'reasoning') {
      const text = content.text ?? ''
      parts.push({
        type: 'reasoning',
        id: content.id,
        text,
        ...(content.time ? { time: content.time } : {}),
      })
      continue
    }
    if (content.type === 'text') {
      if (content.synthetic || !content.text.trim()) continue
      parts.push({
        type: 'text',
        id: content.id,
        text: content.text,
        kind: 'commentary',
        ...(content.time ? { time: content.time } : {}),
      })
      continue
    }
    if (content.type === 'tool') {
      const tool = content as ToolContent
      const state = tool.state as unknown as { status?: string; input?: unknown; error?: unknown; time?: { start?: number; end?: number } }
      const input = adaptToolInput(tool)
      const toolPart: CanonicalToolCallPart = {
        type: 'tool',
        id: tool.id,
        callId: tool.callID || tool.id,
        nameRaw: tool.tool,
        kind: classifyToolKind(tool.tool, input),
        status: mapToolStatus(state.status, state.error),
        input,
        result: adaptToolResult(tool),
        ...(state.error != null ? { error: String(state.error) } : {}),
        ...(state.time
          ? {
              time: {
                ...(state.time.start != null ? { created: state.time.start } : {}),
                ...(state.time.end != null ? { completed: state.time.end } : {}),
              },
            }
          : {}),
      }
      parts.push(toolPart)
    }
  }
  return parts
}

function buildStep(message: Message, turnId: string, ordinal: number): AssistantStep {
  const info = message.info as AssistantMessageInfo
  const parts = buildStepParts(message)
  const toolCount = parts.filter(part => part.type === 'tool').length
  const textParts = parts.filter((part): part is CanonicalTextPart => part.type === 'text')
  const outcome = normalizeStepOutcome(info, toolCount, textParts.length > 0)
  // 最终回复判定：stop/length 步骤的最后一段正文是 final，其余是过程说明
  if ((outcome === 'stop' || outcome === 'length') && textParts.length > 0) {
    textParts[textParts.length - 1]!.kind = 'final'
  }
  const errorInfo = info.error as { name?: string; message?: string; type?: string } | undefined
  const tokens = info.tokens as AssistantStep['usage'] | undefined
  const time = info.time ?? {}
  return {
    id: info.id,
    turnId,
    ordinal,
    outcome,
    time: {
      ...(time.created != null ? { created: time.created } : {}),
      ...((time as { firstToken?: number }).firstToken != null ? { firstToken: (time as { firstToken?: number }).firstToken } : {}),
      ...((time as { streamed?: number }).streamed != null ? { streamed: (time as { streamed?: number }).streamed } : {}),
      ...(time.completed != null ? { completed: time.completed } : {}),
    },
    ...(tokens ? { usage: tokens } : {}),
    parts,
    ...(errorInfo
      ? {
          error: {
            ...(errorInfo.name ? { name: errorInfo.name } : {}),
            ...(errorInfo.message ? { message: errorInfo.message } : {}),
            ...(errorInfo.type ? { type: errorInfo.type } : {}),
          },
        }
      : {}),
    ...(message.isStreaming ? { isStreaming: true } : {}),
  }
}

function deriveTriggerKind(info: MessageInfo): 'goal' | 'automation' | 'agent' | 'system' {
  switch (info.triggerKind) {
    case 'goal':
      return 'goal'
    case 'automation':
      return 'automation'
    case 'agent':
      return 'agent'
    case 'background-task':
      return 'system'
    default:
      return 'system'
  }
}

function backgroundTasksFromMessage(info: MessageInfo): BackgroundTaskTask[] {
  const origin = (info as { mcodeOrigin?: Record<string, unknown> }).mcodeOrigin
  if (!origin) return []
  const tasks = Array.isArray(origin.tasks) ? origin.tasks : []
  return tasks
    .map(item => {
      const t = (item ?? {}) as Record<string, unknown>
      const taskId = typeof t.taskId === 'string' ? t.taskId : typeof t.task_id === 'string' ? t.task_id : ''
      const name = typeof t.name === 'string' ? t.name : ''
      const status = typeof t.status === 'string' ? t.status : ''
      return { taskId, name, status }
    })
    .filter(t => t.taskId || t.name)
}

function segmentTriggerForBoundary(message: Message): { trigger: SegmentTrigger; notice?: BackgroundTaskReceipt } {
  const info = message.info
  if (info.triggerKind === 'background-task') {
    const tasks = backgroundTasksFromMessage(info)
    const taskIds = tasks.map(t => t.taskId).filter(Boolean)
    const origin = (info as { mcodeOrigin?: Record<string, unknown> }).mcodeOrigin
    const text =
      getMessageText(message) ||
      message.content
        .filter(part => part.type === 'text')
        .map(part => (part.type === 'text' ? part.text : ''))
        .join('')
    const notice: BackgroundTaskReceipt = {
      kind: 'background-task',
      id: info.id,
      time: info.time?.created ?? 0,
      text,
      taskIds,
      tasks,
      ...(typeof origin?.continuedFromTurnId === 'string' ? { continuedFromTurnId: origin.continuedFromTurnId } : {}),
      ...(typeof origin?.observedTerminalCount === 'number'
        ? { observedTerminalCount: origin.observedTerminalCount }
        : {}),
    }
    return {
      trigger: { kind: 'background-task', noticeId: info.id, taskIds, tasks },
      notice,
    }
  }
  const kind = deriveTriggerKind(info)
  return {
    trigger: {
      kind,
      messageId: info.id,
      ...(info.triggerLabel ? { label: info.triggerLabel } : {}),
      ...(info.triggerTitle ? { title: info.triggerTitle } : {}),
      ...(info.triggerPlacement ? { placement: info.triggerPlacement } : {}),
    },
  }
}

function finalAnswersFromSteps(steps: AssistantStep[]): FinalAnswer[] {
  const answers: FinalAnswer[] = []
  for (const step of steps) {
    if (step.outcome !== 'stop' && step.outcome !== 'length') continue
    const finals = step.parts.filter((part): part is CanonicalTextPart => part.type === 'text' && part.kind === 'final')
    if (finals.length === 0) continue
    const text = finals.map(part => part.text).join('')
    if (!text.trim()) continue
    answers.push({
      stepId: step.id,
      partIds: finals.map(part => part.id),
      text,
      ...(step.outcome === 'length' ? { truncated: true } : {}),
      ...(step.time.completed != null ? { time: { completed: step.time.completed } } : {}),
    })
  }
  return answers
}

function resolveSegmentOutcome(
  steps: AssistantStep[],
  trigger: SegmentTrigger,
): { outcome: ExecutionSegment['outcome']; noFinalReason?: NoFinalReason } {
  if (steps.some(step => step.isStreaming)) return { outcome: 'running' }
  if (steps.some(step => step.outcome === 'aborted')) return { outcome: 'interrupted', noFinalReason: 'aborted' }
  if (steps.some(step => step.outcome === 'error' || step.error)) {
    return { outcome: 'failed', noFinalReason: 'provider-error' }
  }
  const finals = finalAnswersFromSteps(steps)
  if (finals.length > 0) return { outcome: 'succeeded' }
  if (steps.length === 0) {
    // 空触发段（例如仅触发消息尚无回复）：历史快照按 no-final 记录
    return { outcome: 'no-final', noFinalReason: trigger.kind === 'user' ? 'unknown' : 'unknown' }
  }
  return { outcome: 'no-final', noFinalReason: 'tool-loop' }
}

function resolveTurnOutcome(segments: ExecutionSegment[]): {
  outcome: CanonicalTurn['outcome']
  noFinalReason?: NoFinalReason
} {
  if (segments.some(segment => segment.outcome === 'running')) return { outcome: 'running' }
  const failed = segments.find(segment => segment.outcome === 'failed')
  if (failed) return { outcome: 'failed', noFinalReason: failed.noFinalReason ?? 'provider-error' }
  const interrupted = segments.find(segment => segment.outcome === 'interrupted')
  if (interrupted) return { outcome: 'interrupted', noFinalReason: interrupted.noFinalReason ?? 'aborted' }
  if (segments.some(segment => segment.outcome === 'succeeded')) return { outcome: 'succeeded' }
  const noFinal = segments[segments.length - 1]
  return { outcome: 'no-final', noFinalReason: noFinal?.noFinalReason ?? 'unknown' }
}

interface MessageGroup {
  boundary?: Message
  messages: Message[]
  assistants: Message[]
  trigger?: SegmentTrigger
  backgroundNotice?: BackgroundTaskReceipt
  turnId?: string
  startOrder: number
}

function isNonTriggerSyntheticNotice(message: Message): boolean {
  if (message.info.role !== 'assistant' || isTriggerMessage(message.info)) return false
  const source = (message.info as AssistantMessageInfo).syntheticSource
  if (source) return true
  return message.content.length > 0 && message.content.every(part => part.type === 'text' && part.synthetic === true)
}

function syntheticNoticeText(message: Message): string {
  return message.content
    .filter(part => part.type === 'text')
    .map(part => (part.type === 'text' ? part.text : ''))
    .join('')
}

export function normalizeMessagesToSnapshot(
  messages: Message[],
  sessionId: string,
  options: NormalizeOptions = {},
): ConversationSnapshot {
  const groups: MessageGroup[] = []
  const notices: CanonicalNotice[] = [...(options.extraNotices ?? [])]
  let current: MessageGroup | null = null
  let pendingBackgroundContinuation = false

  const pushCurrent = () => {
    if (current) groups.push(current)
    current = null
  }

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    const info = message.info
    const role = info.role
    const orderKey = typeof info.mcodeOrderKey === 'number' ? info.mcodeOrderKey : index

    if (isTriggerMessage(info) && isBackgroundTaskNotice(info)) {
      // 后台任务回执只保留 Notice 数据，不作为前台处理块边界。
      const derived = segmentTriggerForBoundary(message)
      if (derived.notice) {
        notices.push({ ...derived.notice, anchor: { orderKey } })
      }
      pendingBackgroundContinuation = true
      continue
    }

    if (isTriggerMessage(info) || isHumanUserMessage(info)) {
      pushCurrent()
      pendingBackgroundContinuation = false
      const group: MessageGroup = {
        boundary: message,
        messages: [message],
        assistants: [],
        turnId: info.turnId,
        startOrder: orderKey,
      }
      if (isTriggerMessage(info)) {
        const derived = segmentTriggerForBoundary(message)
        group.trigger = derived.trigger
        if (derived.notice) {
          group.backgroundNotice = derived.notice
          notices.push({ ...derived.notice, anchor: { orderKey } })
        }
      }
      current = group
      continue
    }

    if (role === 'user') {
      // 未识别的非人类 user 消息：不进用户消息流，转成 system notice
      const text = getMessageText(message) || ''
      notices.push({ kind: 'system', id: message.info.id, time: message.info.time?.created ?? 0, anchor: { orderKey }, text })
      continue
    }

    if (role !== 'assistant') continue

    if (isNonTriggerSyntheticNotice(message)) {
      const source = (info as AssistantMessageInfo).syntheticSource
      const meta = (info as AssistantMessageInfo).syntheticMeta
      const isMcodeEvent =
        source === 'mcode.runtime-warning' || source === 'mcode.subagent-lifecycle'
      const kind =
        source === 'opencode.timeline'
          ? 'reminder'
          : source === 'mcode.runtime-warning'
            ? 'runtime-warning'
            : source === 'mcode.subagent-lifecycle'
              ? 'subagent-lifecycle'
              : 'synthetic'
      const text = syntheticNoticeText(message) || (info as AssistantMessageInfo).syntheticDescription || ''
      notices.push({
        kind,
        id: info.id,
        time: info.time?.created ?? 0,
        anchor: { orderKey },
        text,
        payload: isMcodeEvent
          ? { ...(meta ?? {}) }
          : {
              ...(source ? { source } : {}),
              ...(meta ? { metadata: meta } : {}),
            },
      })
      continue
    }

    const turnId = info.turnId
    if (!current) {
      current = { messages: [message], assistants: [message], turnId, startOrder: orderKey }
      continue
    }
    if (turnId && current.turnId && turnId !== current.turnId) {
      const isBackgroundContinuation =
        pendingBackgroundContinuation ||
        (info as { mcodeSource?: string }).mcodeSource === 'background-task'
      if (isBackgroundContinuation) {
        pendingBackgroundContinuation = false
        current.turnId = turnId
        current.messages.push(message)
        current.assistants.push(message)
        continue
      }
      // 后端轮次切换但无可见边界消息（隐藏续跑）：切出独立处理块
      pushCurrent()
      const meta = classifyTriggerSource((info as { mcodeSource?: string }).mcodeSource)
      const trigger: SegmentTrigger = meta
        ? {
            kind: deriveTriggerKind({ ...info, triggerKind: meta.kind } as MessageInfo),
            messageId: message.info.id,
            label: meta.label,
            title: meta.kind === 'goal' ? '目标模式续跑' : meta.label,
            placement: meta.placement,
          }
        : { kind: 'system', messageId: message.info.id, label: '续跑' }
      current = { messages: [message], assistants: [message], turnId, startOrder: orderKey, trigger }
      continue
    }
    if (turnId && !current.turnId) current.turnId = turnId
    current.messages.push(message)
    current.assistants.push(message)
  }
  pushCurrent()

  const turns: CanonicalTurn[] = []
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]!
    const nextGroup = groups[groupIndex + 1]
    const boundary = group.boundary
    const turnId = group.turnId ?? boundary?.info.id ?? group.assistants[0]?.info.id ?? `turn-${group.startOrder}`
    const steps = group.assistants.map((message, ordinal) => buildStep(message, turnId, ordinal))
    const trigger: SegmentTrigger = group.trigger ?? { kind: 'user' }
    const segmentOutcome = resolveSegmentOutcome(steps, trigger)
    const firstMessage = group.messages[0]
    const rawMessageCount = options.rawMessageCount
    const nextOrderKey = nextGroup?.startOrder
    const spanMessageCount =
      typeof rawMessageCount === 'number'
        ? nextOrderKey !== undefined && nextOrderKey > group.startOrder
          ? nextOrderKey - group.startOrder
          : Math.max(group.messages.length, Math.max(0, rawMessageCount - group.startOrder))
        : group.messages.length
    const segment: ExecutionSegment = {
      id: `${turnId}:seg-0`,
      turnId,
      ordinal: 0,
      trigger,
      steps,
      ...segmentOutcome,
      range: {
        messageCount: spanMessageCount,
        ...(firstMessage ? { firstMessageId: firstMessage.info.id } : {}),
        ...(nextGroup?.boundary ? { beforeMessageId: nextGroup.boundary.info.id } : {}),
        ...(nextGroup?.boundary && isHumanUserMessage(nextGroup.boundary.info)
          ? { nextTurnUserMessageId: nextGroup.boundary.info.id }
          : {}),
      },
      anchor: { orderKey: group.startOrder },
    }
    const outcome = resolveTurnOutcome([segment])
    const user = boundary && isHumanUserMessage(boundary.info) ? toUserMessage(boundary) : undefined
    const turn: CanonicalTurn = {
      id: turnId,
      ordinal: turns.length,
      ...(user ? { user } : {}),
      segments: [segment],
      anchor: { orderKey: group.startOrder },
      ...outcome,
    }
    turns.push(turn)
  }

  notices.sort((a, b) => a.anchor.orderKey - b.anchor.orderKey)

  return {
    sessionId,
    revision: options.revision ?? 1,
    turns,
    compactions: options.compactions ?? [],
    notices,
  }
}

function isMcodeCompactionRecord(raw: unknown): boolean {
  const m = rec(raw)
  const id = str(m.msg_id) ?? str(m.msgId) ?? ''
  return str(m.kind) === 'compaction' || str(m.type) === 'compaction' || id.startsWith('compaction-')
}

function adaptMcodeCompactionRecord(raw: unknown, orderKey: number): CanonicalCompaction | null {
  const m = rec(raw)
  const id = str(m.msg_id) ?? str(m.msgId) ?? ''
  if (!id) return null
  const at = num(m.timestamp) ?? num(m.created_at) ?? num(m.createdAt) ?? 0
  const rawStatus = (str(m.status) ?? '').toLowerCase()
  const status: CanonicalCompaction['status'] =
    rawStatus.includes('fail')
      ? 'failed'
      : rawStatus.includes('run')
        ? 'running'
        : rawStatus.includes('unknown')
          ? 'unknown'
          : 'completed'
  const reason = str(m.reason)
  const summary = str(m.summary) ?? str(m.msg_content) ?? str(m.msgContent)
  const tokensRaw = rec(m.tokens)
  const input = num(tokensRaw.input) ?? num(tokensRaw.input_tokens) ?? num(tokensRaw.inputTokens)
  const output = num(tokensRaw.output) ?? num(tokensRaw.output_tokens) ?? num(tokensRaw.outputTokens)
  const metadata = rec(m.metadata)
  const keepId = str(m.keep_id) ?? str(m.keepId) ?? str(metadata.keepID) ?? str(metadata.keep_id)
  return {
    id,
    at,
    anchor: { orderKey },
    status,
    ...(reason ? { reason } : {}),
    ...(summary ? { summary } : {}),
    ...(input !== undefined || output !== undefined
      ? { tokens: { ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}) } }
      : {}),
    ...(keepId ? { keepId } : {}),
  }
}

function adaptMcodeEventNotice(raw: unknown, orderKey: number): CanonicalNotice | null {
  const event = parseMcodeEventRecord(raw)
  if (!event) return null
  return {
    kind: event.kind,
    id: event.id || `mcode-event-${orderKey}`,
    time: event.time,
    anchor: { orderKey },
    ...(event.text ? { text: event.text } : {}),
    payload: event.payload,
  }
}

/** mcode raw messages → Canonical snapshot */
export function normalizeMcodeConversation(
  rawMessages: unknown[],
  sessionId: string,
  options: NormalizeOptions = {},
): ConversationSnapshot {
  const messages: Message[] = []
  const notices: CanonicalNotice[] = []
  const compactions: CanonicalCompaction[] = [...(options.compactions ?? [])]
  for (let index = 0; index < rawMessages.length; index += 1) {
    const raw = rawMessages[index]
    if (isMcodeCompactionRecord(raw)) {
      const compaction = adaptMcodeCompactionRecord(raw, index)
      if (compaction && !compactions.some(item => item.id === compaction.id)) {
        compactions.push(compaction)
      }
      continue
    }
    if (isMcodeEventRecord(raw)) {
      const notice = adaptMcodeEventNotice(raw, index)
      if (notice) notices.push(notice)
      continue
    }
    const adapted = adaptMcodeMessage(raw, sessionId)
    if (!adapted) continue
    // 保留原始消息序号（含被过滤的 msg_type=3 / compaction 行），供 Notice/Compaction
    // 与 Turn/Segment 锚点保持同一坐标系。
    ;(adapted.info as { mcodeOrderKey?: number }).mcodeOrderKey = index
    messages.push(toUIMessage(adapted))
  }
  compactions.sort((a, b) => (a.anchor?.orderKey ?? 0) - (b.anchor?.orderKey ?? 0))
  return normalizeMessagesToSnapshot(messages, sessionId, {
    ...options,
    compactions,
    extraNotices: [...(options.extraNotices ?? []), ...notices],
    rawMessageCount: rawMessages.length,
  })
}

/** OpenCode v2 raw messages → Canonical snapshot */
export function normalizeOpencodeConversation(
  rawMessages: unknown[],
  options: NormalizeOptions = {},
): ConversationSnapshot {
  const messages: Message[] = []
  let sessionId = ''
  for (const raw of rawMessages) {
    const adapted = adaptMessage(raw)
    if (!adapted) continue
    if (!sessionId) sessionId = adapted.info.sessionID
    messages.push(toUIMessage(adapted))
  }
  return normalizeMessagesToSnapshot(messages, sessionId || 'unknown', options)
}

/** 段级统计（唯一口径入口） */
export function segmentProcessStats(segment: ExecutionSegment): ProcessStats {
  return computeProcessStats(segment.steps, segment.range.messageCount)
}

/** 轮次摘要（首屏读模型；只含文本/统计/引用，不含 reasoning/tool output/base64） */
export function buildTurnSummary(turn: CanonicalTurn): TurnSummary {
  const segmentSummaries = turn.segments.map(segment => {
    const finalAnswers = finalAnswersFromSteps(segment.steps)
    const stats = segmentProcessStats(segment)
    const times = segment.steps.flatMap(step => [step.time.created, step.time.completed]).filter(
      (value): value is number => value != null,
    )
    const startedAt = segment.steps[0]?.time.created ?? segment.anchor?.orderKey
    const finishedAt = segment.steps[segment.steps.length - 1]?.time.completed ?? times[times.length - 1]
    return {
      id: segment.id,
      trigger: segment.trigger,
      outcome: segment.outcome,
      ...(segment.noFinalReason ? { noFinalReason: segment.noFinalReason } : {}),
      finalAnswers,
      processStats: stats,
      time: {
        ...(startedAt != null ? { startedAt } : {}),
        ...(finishedAt != null ? { finishedAt } : {}),
        ...(startedAt != null && finishedAt != null && finishedAt >= startedAt
          ? { durationMs: finishedAt - startedAt }
          : {}),
      },
      range: segment.range,
    }
  })
  const stats = sumProcessStats(segmentSummaries.map(segment => segment.processStats))
  const finalAnswers = segmentSummaries.flatMap(segment => segment.finalAnswers)
  const startedAt = segmentSummaries[0]?.time.startedAt
  const finishedAt = segmentSummaries[segmentSummaries.length - 1]?.time.finishedAt
  return {
    turnId: turn.id,
    ...(turn.user
      ? { user: { id: turn.user.id, text: turn.user.text, time: turn.user.time.created, attachments: turn.user.attachments } }
      : {}),
    outcome: turn.outcome,
    ...(turn.noFinalReason ? { noFinalReason: turn.noFinalReason } : {}),
    finalAnswers,
    processStats: stats,
    time: {
      ...(startedAt != null ? { startedAt } : {}),
      ...(finishedAt != null ? { finishedAt } : {}),
      ...(startedAt != null && finishedAt != null && finishedAt >= startedAt
        ? { durationMs: finishedAt - startedAt }
        : {}),
    },
    ...(segmentSummaries.length > 1 ? { segments: segmentSummaries } : {}),
    ...(turn.linkedTurnId ? { linkedTurnId: turn.linkedTurnId } : {}),
  }
}

/** 整个会话快照 → 首屏摘要列表（TurnSummary[]，已落定轮次使用）。 */
export function buildTurnSummaries(snapshot: ConversationSnapshot): TurnSummary[] {
  return snapshot.turns.map(buildTurnSummary)
}
