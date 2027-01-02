// ============================================
// Message Types - 直接对齐 API 数据结构
// ============================================
//
// 前端领域模型已统一为 v2 content[]（text / reasoning / tool 三种）。
// v1 后端的 12 种 part 由适配层（src/utils/messageConversion.ts）折叠为这 3 种，
// v1 专有的基础设施 part（step-start/step-finish/snapshot/patch/subtask/agent 等）
// 不再进入本模型。

import type { Attachment } from '../features/attachment/types'

// ============================================
// Common Types
// ============================================

export interface MessageTime {
  /**
   * v2 轻量投影/流式消息可能整条没有 `time`，或只有 `created`/`completed` 之一。
   * 读取方必须容忍缺失（`info.time?.created ?? 0`），否则渲染期会抛 TypeError
   * 并被 ErrorBoundary 兜成整页「OCC ran into a problem」。
   */
  created?: number
  /**
   * 首 token 到达时刻（`session.step.first-token` 或实时流首段到达兜底）。
   *
   * 语义：该步模型产出第一个 token 的时刻，用于计算 TTFT（`firstToken - created`）。
   */
  firstToken?: number
  /**
   * 流式输出结束时刻（`session.step.streamed`）。
   *
   * 语义：**该步模型把内容吐完的时刻**，不是首 token 时刻。
   * 官方 TUI 的 tok/s 就用它做分母（`streamed - created`），
   * 见 opencode `packages/tui/src/routes/session/rows.ts` 的 `turnTokensPerSecond`。
   *
   * 为什么必须单独有这个字段：v2 的 text part **完全没有 time**，
   * 只有 reasoning / tool 有；用 part 时间算速度永远拿不到样本，
   * 只能退回「整条消息时长」，把 TTFT 与工具执行也算进生成时间。
   */
  streamed?: number
  completed?: number
}

/** 骨架轮由主机 Agent 折叠出的每轮 timing 聚合（ms / token）。 */
export interface TurnTimingStats {
  /** 模型用时：Σ(streamed − created)，含 TTFT、不含工具。 */
  llmMs: number
  /** 工具调用累计用时。 */
  toolMs: number
  /** 首 token 等待累计。 */
  ttftMs: number
  /** 有首 token 记录的步数。 */
  ttftSteps: number
  /** 解码窗口累计：Σ(streamed − firstToken)，不含 TTFT。 */
  decodeMs: number
  /** 与解码窗口同源的输出 token 累计（output + reasoning）。 */
  decodeTokens: number
}

export interface TokenUsage {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

export interface ModelRef {
  providerID: string
  modelID: string
  variant?: string
}

export interface PathInfo {
  cwd: string
  root: string
}

export interface MessageSummary {
  title?: string
  body?: string
  diffs?: FileDiff[]
}

export interface FileDiff {
  path: string
  additions: number
  deletions: number
  diff?: string
}

// ============================================
// Error Types
// ============================================

export interface ProviderAuthError {
  name: 'ProviderAuthError'
  data: { providerID: string; message: string }
}

export interface UnknownError {
  name: 'UnknownError'
  data: { message: string }
}

export interface MessageOutputLengthError {
  name: 'MessageOutputLengthError'
  data: Record<string, never>
}

export interface MessageAbortedError {
  name: 'MessageAbortedError'
  data: { message: string }
}

export interface APIError {
  name: 'APIError'
  data: {
    message: string
    statusCode?: number
    isRetryable: boolean
    responseHeaders?: Record<string, string>
    responseBody?: string
    metadata?: Record<string, string>
  }
}

export type MessageError = ProviderAuthError | UnknownError | MessageOutputLengthError | MessageAbortedError | APIError

// ============================================
// Message Info (元信息)
// ============================================

export type MessageTriggerKind = 'goal' | 'automation' | 'background-task' | 'agent' | 'system'
export type MessageTriggerPlacement = 'user' | 'notice'

/** 触发型消息 / 轮次标识：所有消息 info 共有的可选字段。 */
export interface TriggerInfoFields {
  /**
   * 触发型消息（Agent/系统代用户发送的指令，如目标模式续跑、自动化任务、后台任务回执）。
   * 这类消息不是人类输入，但会开启新的处理块；按 placement 决定显示在用户侧还是系统通知条。
   */
  triggerKind?: MessageTriggerKind
  triggerLabel?: string
  triggerPlacement?: MessageTriggerPlacement
  triggerTitle?: string
  /**
   * 后端轮次标识（mcode `turn_id`）。
   * 用于把「没有可见触发消息的续跑轮」切开成独立处理块，以及禁止跨轮合并工具链。
   */
  turnId?: string
  /** mcode 排队投递后的来源队列项 id（`source_message_id`），用于认领排队乐观占位。 */
  sourceMessageId?: string
  /** mcode 原始消息的序号（含被过滤的 msg_type=3 / compaction 行），用于 Canonical orderKey。 */
  mcodeOrderKey?: number
  /** mcode 消息级操作许可（`actions: { fork, rewind }`）。 */
  mcodeActions?: { fork?: boolean; rewind?: boolean }
  /** mcode `raw_json.context_usage` 中的上下文构成明细（透传给后续统计/调试 UI）。 */
  mcodeContextUsage?: { contextWindowTokens?: number; components?: unknown }
}

// User message info
export interface UserMessageInfo extends TriggerInfoFields {
  id: string
  sessionID: string
  role: 'user'
  time: MessageTime
  agent: string
  model: ModelRef
  summary?: MessageSummary
  /**
   * 用户输入的正文。
   *
   * v2 的 user 消息**不带 content[]**，正文就在这个字段（实测 `{id,time,text,type}`）；
   * content 只在带工具/附件时才出现。上下文估算必须读它，否则用户输入全被算成 0。
   */
  text?: string
  /** 用户消息附带的文件 / agent 引用（v2 user message 的 files[]/agents[]，或 v1 file/agent part 折叠） */
  attachments?: Attachment[]
  /**
   * 后端来源标记（mcode：`source` 字段）。`background-task` 表示这是 mcode 服务端
   * 注入的后台任务完成回执，虽然 role=user 但不是人类输入；用户语义入口必须用
   * `isHumanUserMessage` 排除。
   */
  mcodeSource?: string
  /** mcode 后台任务回执的 origin_json 解析结果（tasks/continuedFromTurnId 等）。 */
  mcodeOrigin?: Record<string, unknown>
}

// Assistant message info
export interface AssistantMessageInfo extends TriggerInfoFields {
  id: string
  sessionID: string
  role: 'assistant'
  time: MessageTime
  parentID: string // 指向用户消息
  modelID: string
  providerID: string
  mode: string
  agent: string
  path: PathInfo
  cost: number
  tokens: TokenUsage
  /** mcode 等后端在消息用量里带出的上下文窗口（模型列表缺少 context_limit 时兜底） */
  contextWindow?: number
  finish?: 'stop' | 'tool-calls' | string
  error?: MessageError
  summary?: boolean // 是否为摘要消息
  /** OpenCode synthetic 消息的来源（metadata.source：goal/shell/subagent/opencode.timeline…） */
  syntheticSource?: string
  /** OpenCode synthetic 消息的完整 metadata（goalID 等）。 */
  syntheticMeta?: Record<string, unknown>
  /** OpenCode synthetic 消息的短描述（description，如 `Goal: ...`）。 */
  syntheticDescription?: string
}

export type MessageInfo = UserMessageInfo | AssistantMessageInfo

// ============================================
// Content Types (v2 content[] 内容)
// ============================================

interface ContentBase {
  id: string
  sessionID: string
  messageID: string
}

export interface TextContent extends ContentBase {
  type: 'text'
  text: string
  synthetic?: boolean // 系统生成的上下文
  time?: { start: number; end?: number }
}

export interface ReasoningContent extends ContentBase {
  type: 'reasoning'
  text: string
  time: { start: number; end?: number }
}

// 宽松的 ToolState 类型，用于实际渲染（API 返回的数据可能不完全符合严格类型）
export interface ToolState {
  /**
   * interrupted：前端对账出来的兜底态。后端未回传完成事件（进程卡死/事件丢失），
   * 会话已 idle/error 时把仍 running/pending 的 part 落定为该状态，避免永久转圈。
   * 服务端后续若补发权威完成事件，会被正常覆盖。
   */
  status: 'pending' | 'running' | 'completed' | 'error' | 'interrupted'
  input?: Record<string, unknown>
  output?: string
  title?: string
  error?: string
  time?: { start: number; end?: number; compacted?: number }
  metadata?: Record<string, unknown>
  attachments?: FileContent[]
  /**
   * 工具结果里被**丢弃**的内联文件体积（字节）。
   *
   * v2 的 content[] 可能带 `type: "file"` 块，`uri` 是完整的 base64
   * （实测一张截图 2.3MB）。这些字节不留在前端内存（只拼文本 output），
   * 但它们**仍在服务端上下文里**，会让转发给模型的请求体膨胀 ——
   * 真实故障：5 张截图累计 11MB，触发上游 16MB 上限返回 413。
   *
   * 只记数字用于发送前预警，不保留任何字节。
   */
  omittedFileBytes?: number
  raw?: string
}

export interface ToolContent extends ContentBase {
  type: 'tool'
  callID: string
  tool: string
  state: ToolState
}

// FileContent - 工具完成时携带的产物附件（源自 v2 ToolFileContent，或 v1 file part 折叠）
export interface FileContent {
  uri: string
  mime: string
  name?: string
  /** v1 file part 折叠时保留的原始字段 */
  url?: string
  filename?: string
}

export type Content = TextContent | ReasoningContent | ToolContent

// ============================================
// Message (完整消息)
// ============================================

export interface Message {
  info: MessageInfo
  content: Content[]
  // UI 状态
  isStreaming?: boolean
  /**
   * 历史压缩标记：该消息属于较早的轮次，reasoning 与工具大输出已被清空，
   * 只保留渲染与统计所需的最小投影。展开对应过程折叠块时按需回拉完整 content。
   */
  isCompressed?: boolean
  /**
   * 该消息来自「轻量/骨架投影」快照（主机 Agent 剥掉了过程正文）。
   *
   * 与 `isCompressed`（本地按轮压缩老轮次）区分：快照只是**某一时刻的过期副本**，
   * 一旦同一轮拿到完整消息（实时流 / 按轮回拉），快照必须被丢弃 ——
   * 否则同轮的步数/思考数会重复统计，且折叠块会因 isCompressed 再次触发回拉。
   */
  skeletonSnapshot?: boolean
  /** 压缩前的过程统计，供折叠块 header 在压缩态仍能显示规模 */
  compressedStats?: {
    reasoningCount: number
    stepCount: number
    /** 轮次总耗时（ms）：骨架路径由主机 Agent 直接给出，无法从消息反推 */
    durationMs?: number
    /** 每轮 timing 聚合：骨架剥掉了中间步，模型用时/TTFT/TPS 只能靠它还原 */
    timing?: TurnTimingStats
  }
  /**
   * 本轮改动文件（仅「轮次骨架」路径带回）。
   *
   * 骨架里没有 tool part，所以无法从 content 反推改动文件；由主机 Agent 单独
   * 回填这份最小清单（路径 + 增删行数），供最终回复下的 DiffChips 渲染。
   */
  skeletonChangedFiles?: Array<{ path: string; additions?: number; deletions?: number }>
}

// ============================================
// 辅助类型
// ============================================

/** 检查消息是否为用户消息 */
export function isUserMessage(info: MessageInfo): info is UserMessageInfo {
  return info.role === 'user'
}

/**
 * mcode 消息级操作许可：服务端在消息上返回 actions: { fork, rewind }。
 * 只有显式 false 才禁用；其它 harness 未带该字段时保持原有可用性。
 */
export function isMessageActionAllowed(info: MessageInfo, action: 'fork' | 'rewind'): boolean {
  return info.mcodeActions?.[action] !== false
}

/**
 * 是否为真正的人类用户输入。
 *
 * 与 `isUserMessage` 的区别：mcode 会把后台任务完成回执写成 role=user 的消息
 * （source=background-task），它不是人类输入，不能参与轮次切分、大纲、撤回/编辑、
 * 标题派生与未回答用户消息检测。只有人类用户消息的 info 带 mcodeSource 且不是
 * background-task（OpenCode 机器人消息没有该字段，视为人类输入）。
 */
export function isHumanUserMessage(info: MessageInfo): info is UserMessageInfo {
  if (info.role !== 'user') return false
  // 已明确归类为触发型消息的（目标模式/自动化/后台回执/Agent 代发）不是人类输入
  if (info.triggerKind != null) return false
  const source = (info as UserMessageInfo).mcodeSource
  if (!source || source === 'user' || source === 'api') return true
  // 渠道消息（channel:feishu / channel:telegram…）来自 IM 里的真实用户，不是系统注入
  return source.startsWith('channel:')
}

/**
 * 是否为「触发型消息」：Agent/系统代用户发送的指令或通知，会开启新的处理块。
 * 包括目标模式续跑（mcode thread-goal / OpenCode synthetic goal）、自动化任务、
 * 后台任务回执（mcode background-task / OpenCode synthetic shell|subagent）。
 */
/**
 * 后台任务完成回执（shell / subagent / background-task）。
 *
 * 它不是人类输入，也不应该打断当前处理过程或占用前台消息流；只用于后台
 * 任务面板和轮次内续跑归并。
 */
export function isBackgroundTaskNotice(info: MessageInfo): boolean {
  return info.triggerKind === 'background-task' || info.triggerPlacement === 'notice'
}

export function isTriggerMessage(info: MessageInfo): boolean {
  return info.triggerKind != null
}

/**
 * 是否开启新的处理块（人类用户提问，或用户侧触发型消息）。
 * 后台任务回执不切轮次，继续归入当前处理过程。
 */
export function isTurnBoundaryMessage(info: MessageInfo): boolean {
  if (isBackgroundTaskNotice(info)) return false
  return isHumanUserMessage(info) || isTriggerMessage(info)
}

/** 检查 content 是否为工具调用 */
export function isToolContent(content: Content): content is ToolContent {
  return content.type === 'tool'
}

/** 检查 content 是否为可见文本 */
export function isVisibleTextContent(content: Content): content is TextContent {
  return content.type === 'text' && !!content.text.trim() && !content.synthetic
}

/** 检查 content 是否为可见 reasoning */
export function isVisibleReasoningContent(content: Content): content is ReasoningContent {
  return content.type === 'reasoning' && !!content.text.trim()
}

/** 检查 content 是否会在信息流里产生实际内容 */
export function isRenderableContent(content: Content): boolean {
  switch (content.type) {
    case 'text':
      return isVisibleTextContent(content)
    case 'reasoning':
      return isVisibleReasoningContent(content)
    case 'tool':
      return true
    default:
      return false
  }
}

export function isAbortedMessage(info: MessageInfo): boolean {
  return info.role === 'assistant' && info.error?.name === 'MessageAbortedError'
}

export function hasRenderableContent(message: Message): boolean {
  // 纯图片/纯附件消息：content[] 里只有一个空 text（正文为空），
  // 但 attachments 里有内容。只判 content 会把这类消息整条过滤掉，
  // 用户看到的就是「我发了图片，但消息不见了」。
  if (message.info.role === 'user') {
    const attachments = (message.info as UserMessageInfo).attachments
    if (attachments && attachments.length > 0) return true
  }
  return message.content.some(isRenderableContent)
}

/** 获取消息的纯文本内容 */
export function getMessageText(message: Message): string {
  return message.content
    .filter((c): c is TextContent => c.type === 'text' && !c.synthetic)
    .map(c => c.text)
    .join('')
}

// 兼容旧名：供仍引用 Part 的模块平滑迁移（过渡期后移除）
/** @deprecated 使用 Content */
export type Part = Content
/** @deprecated 使用 TextContent */
export type TextPart = TextContent
/** @deprecated 使用 ReasoningContent */
export type ReasoningPart = ReasoningContent
/** @deprecated 使用 ToolPart */
export type ToolPart = ToolContent
