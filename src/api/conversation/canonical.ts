// ============================================
// Canonical Conversation Model（阶段 1）
// ============================================
//
// 设计文档 §5 的落地类型：快照以 turns[].segments[] 为唯一真相源；
// 派生展示字段（步骤/最终回复/统计/耗时）不在模型里重复存储，由投影层
// 统一从 segments 计算。本文件只定义数据契约，不依赖 UI。

import type { TokenUsage } from '../../types/message'

export interface TimelineAnchor {
  /** 原始消息列表中的单调序号（session 级 0..N） */
  orderKey: number
  afterTurnId?: string
  afterStepId?: string
  afterMessageId?: string
}

export interface ConversationSnapshot {
  sessionId: string
  revision: number
  turns: CanonicalTurn[]
  compactions: CanonicalCompaction[]
  notices: CanonicalNotice[]
}

export interface CanonicalTurn {
  /** mcode: turn_id；OpenCode/无 turn_id: 由轮次边界消息 id 派生 */
  id: string
  ordinal: number
  /** 仅人类用户消息；触发型消息放在 segments[].trigger */
  user?: CanonicalUserMessage
  segments: ExecutionSegment[]
  anchor?: TimelineAnchor
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  linkedTurnId?: string
}

export type CanonicalOutcome = 'running' | 'succeeded' | 'interrupted' | 'failed' | 'no-final'
export type NoFinalReason = 'aborted' | 'provider-error' | 'tool-loop' | 'unknown'

export interface BackgroundTaskTask {
  taskId: string
  name: string
  status: string
}

export type SegmentTrigger =
  | { kind: 'user' }
  | {
      kind: 'background-task'
      noticeId: string
      taskIds: string[]
      tasks: BackgroundTaskTask[]
    }
  | {
      /** 目标模式 / 自动化任务 / Agent 代发 / 系统触发的独立处理块（§14） */
      kind: 'goal' | 'automation' | 'agent' | 'system'
      messageId: string
      label?: string
      title?: string
      placement?: 'user' | 'notice'
    }

export interface ExecutionSegment {
  id: string
  turnId: string
  ordinal: number
  trigger: SegmentTrigger
  steps: AssistantStep[]
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  range: SegmentRange
  anchor?: TimelineAnchor
}

export interface SegmentRange {
  messageCount: number
  firstMessageId?: string
  beforeMessageId?: string
  nextTurnUserMessageId?: string
}

export interface ProcessStats {
  stepCount: number
  reasoningCount: number
  toolCount: number
  subagentCount?: number
  toolBreakdown?: Record<string, number>
  messageCount: number
  processBytes?: number
}

export interface AttachmentRef {
  id: string
  name: string
  mime: string
  source:
    | { kind: 'inline'; data?: string; registryId?: string }
    | { kind: 'url' | 'local'; uri: string }
}

export interface CanonicalUserMessage {
  id: string
  time: { created: number }
  text: string
  attachments: AttachmentRef[]
  authoredBy: 'user'
}

export type StepOutcome = 'stop' | 'length' | 'tool-calls' | 'error' | 'aborted'

export interface AssistantStep {
  id: string
  turnId: string
  ordinal: number
  outcome: StepOutcome
  time: { created?: number; firstToken?: number; streamed?: number; completed?: number }
  usage?: TokenUsage
  parts: CanonicalPart[]
  error?: CanonicalError
  isStreaming?: boolean
  isFinal?: boolean
}

export interface CanonicalError {
  name?: string
  message?: string
  type?: string
}

export interface CanonicalReasoningPart {
  type: 'reasoning'
  id: string
  text: string
  time?: { start?: number; end?: number }
  isStreaming?: boolean
}

export interface CanonicalTextPart {
  type: 'text'
  id: string
  text: string
  /** settle 后最终回复段为 final，其余为 commentary */
  kind: 'commentary' | 'final'
  time?: { start?: number; end?: number }
  isStreaming?: boolean
}

export type ToolCallKind = 'shell' | 'read' | 'edit' | 'search' | 'subagent' | 'code' | 'mcp' | 'other'
export type ToolCallStatus = 'pending' | 'running' | 'completed' | 'error' | 'canceled'

export interface FileChange {
  path: string
  additions?: number
  deletions?: number
}

export interface CanonicalToolResult {
  text?: string
  exitCode?: number
  diff?: string
  files?: FileChange[]
  childSession?: { id: string; background: boolean; taskId?: string }
  background?: boolean
  timing?: { startedAt?: number; endedAt?: number; durationMs?: number }
  rawDetails?: unknown
}

export interface CanonicalToolCallPart {
  type: 'tool'
  id: string
  callId: string
  parentId?: string
  nameRaw: string
  kind: ToolCallKind
  status: ToolCallStatus
  input: Record<string, unknown>
  result: CanonicalToolResult
  children?: CanonicalToolCallPart[]
  error?: string
  time?: { created?: number; ran?: number; completed?: number }
}

export type CanonicalPart = CanonicalReasoningPart | CanonicalTextPart | CanonicalToolCallPart

export interface CanonicalCompaction {
  id: string
  at: number
  anchor: TimelineAnchor
  status: 'running' | 'completed' | 'failed' | 'unknown'
  reason?: string
  summary?: string
  tokens?: { input?: number; output?: number }
  keepId?: string
}

export interface BackgroundTaskReceipt {
  kind: 'background-task'
  id: string
  time: number
  text: string
  taskIds: string[]
  tasks: BackgroundTaskTask[]
  continuedFromTurnId?: string
  observedTerminalCount?: number
}

export type CanonicalNotice =
  | {
      kind:
        | 'synthetic'
        | 'system'
        | 'reminder'
        | 'background'
        | 'subagent-lifecycle'
        | 'runtime-warning'
        | 'agent-switched'
        | 'model-switched'
        | 'idle'
      id: string
      time: number
      anchor: TimelineAnchor
      text?: string
      payload?: unknown
    }
  | (BackgroundTaskReceipt & { anchor: TimelineAnchor })

export interface FinalAnswer {
  stepId: string
  partIds: string[]
  text: string
  truncated?: boolean
  time?: { completed?: number }
}

/** 历史摘要/首屏读模型（由已落定轮次生成） */
export interface TurnSummary {
  turnId: string
  user?: { id: string; text: string; time: number; attachments: AttachmentRef[] }
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  finalAnswers: FinalAnswer[]
  processStats: ProcessStats
  time: { startedAt?: number; finishedAt?: number; durationMs?: number }
  changedFiles?: FileChange[]
  segments?: Array<{
    id: string
    trigger: SegmentTrigger
    outcome: CanonicalOutcome
    noFinalReason?: NoFinalReason
    finalAnswers: FinalAnswer[]
    processStats: ProcessStats
    time: { startedAt?: number; finishedAt?: number; durationMs?: number }
    range: SegmentRange
  }>
  linkedTurnId?: string
}
