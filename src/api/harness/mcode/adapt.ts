// ============================================
// mcode → OCC 内部类型适配（纯映射，不发请求）
// ============================================
//
// mcode 的会话/消息/模型结构与 OpenCode v2 不同：
//   - session: session_id / agent_name / workspace_dir / created_at / model{provider_id,model_id}
//   - message: msg_id / role / msg_content / msg_type / thinking_content / tool_calls[]
//   - tool_call: tool_name / tool_call_id / tool_call_status / tool_call_args / tool_call_result_data
// 这里统一转成 OCC 的 ApiSession / ApiMessageWithParts / ModelInfo 形状。

import type { ApiSession, ApiMessageWithParts, Part, TextPart, ReasoningPart, ToolPart, FilePart } from '../../types'
import type { HarnessSessionActivity, HarnessSessionActivityItem } from '../types'
import type { TokenUsage } from '../../../types/message'
import { rec, str, num, list } from '../../v2/adapt'
import {
  classifyTriggerSource,
  deriveTriggerDisplayText,
  extractGoalObjective,
} from '../../conversation/trigger'

export const MCODE_DEFAULT_AGENT = 'mavis'
export const MCODE_LOCAL_PROJECT_ID = 'mcode-workspace'

/** 去掉尾部斜杠并统一盘符路径的反斜杠写法（与 mcode 的 workspace 项目 key 对齐）。 */
export function canonicalMcodeWorkspacePath(directory: string | undefined | null): string {
  const trimmed = (directory ?? '').trim()
  if (!trimmed) return ''
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed.replace(/\//g, '\\').replace(/\\+$/, '') || trimmed
  return trimmed.replace(/\/+$/, '') || trimmed
}

/** 由工作区目录推导 mcode 的 project key（live 数据格式：`workspace:E:\\Code\\OCC`）。 */
export function mcodeWorkspaceProjectKey(directory: string | undefined | null): string {
  const normalized = canonicalMcodeWorkspacePath(directory)
  return normalized ? `workspace:${normalized}` : MCODE_LOCAL_PROJECT_ID
}

export function baseNameOfMcodePath(value: string | undefined | null): string {
  const trimmed = (value ?? '').trim().replace(/[\\/]+$/, '')
  if (!trimmed) return ''
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] ?? trimmed
}

/**
 * mcode 持久化 session.status 使用 0..3 枚举（idle/started/error/aborted），
 * 且服务端自身同时接受数字与字符串（running/failed/aborted/interrupted…）。
 * 这里统一归一，避免字符串形态被当成 idle 0。
 */
export function normalizeMcodeSessionStatusType(raw: unknown): number {
  if (typeof raw === 'number') return raw >= 0 && raw <= 3 && Number.isFinite(raw) ? raw : 0
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase()
    if (!text) return 0
    if (text === 'idle' || text === '0') return 0
    if (['started', 'running', 'thinking', 'busy', '1'].includes(text)) return 1
    if (['error', 'failed', '2'].includes(text)) return 2
    if (['aborted', 'abort', 'interrupted', '3'].includes(text)) return 3
    return 0
  }
  const s = rec(raw)
  if (Object.keys(s).length === 0) return 0
  const numeric = num(s.status_type) ?? num(s.statusType) ?? num(s.status) ?? num(s.type)
  if (numeric !== undefined) return normalizeMcodeSessionStatusType(numeric)
  const stringValue = str(s.type) ?? str(s.status) ?? str(s.status_type) ?? str(s.statusType)
  return stringValue ? normalizeMcodeSessionStatusType(stringValue) : 0
}

/** mcode 会话状态归一为前端状态标记；只有 started(1) 视为 busy。 */
export function mapMcodeSessionStatus(raw: unknown): { type: 'busy' } | { type: 'idle' } {
  const s = rec(raw)
  const statusValue =
    s.status !== undefined
      ? s.status
      : s.status_type !== undefined || s.statusType !== undefined
        ? s
        : raw
  return normalizeMcodeSessionStatusType(statusValue) === 1 ? { type: 'busy' } : { type: 'idle' }
}

/** 把 mcode 会话对象转为 OCC ApiSession（v1 形状）。 */
export function adaptMcodeSession(raw: unknown, projectKey?: string): ApiSession {
  const s = rec(raw)
  const id = str(s.session_id) ?? str(s.sessionId) ?? str(s.id) ?? ''
  const directory = str(s.workspace_dir) ?? str(s.workspaceDir) ?? ''
  const created = num(s.created_at) ?? num(s.createdAt) ?? 0
  const updated = num(s.updated_at) ?? num(s.updatedAt) ?? created
  const model = rec(s.model)
  const effectiveModel = str(s.effective_model) ?? str(s.effectiveModel)
  const effectiveVariant = str(s.effective_model_variant) ?? str(s.effectiveModelVariant)
  const providerID = str(model.provider_id) ?? (effectiveModel ? effectiveModel.split('/')[0] ?? '' : '')
  const modelID = str(model.model_id) ?? (effectiveModel ? effectiveModel.split('/').slice(1).join('/') : '')
  const archived = s.archived === true
  const statusSource = s.status !== undefined ? s.status : s
  const statusType = normalizeMcodeSessionStatusType(statusSource)
  const rawInteractionMode = s.interaction_mode ?? s.interactionMode
  const interactionMode =
    rawInteractionMode === 'plan' || rawInteractionMode === 1
      ? 'plan'
      : rawInteractionMode === 'default' || rawInteractionMode === 0
        ? 'default'
        : undefined
  const outcome =
    statusType === 2 ? 'failed' : statusType === 3 ? 'interrupted' : statusType === 0 && updated > created ? 'succeeded' : undefined
  return {
    id,
    slug: id,
    projectID: str(s.project_id) ?? str(s.projectId) ?? projectKey ?? mcodeWorkspaceProjectKey(directory),
    directory,
    title: str(s.title) ?? id,
    version: '',
    agent: str(s.agent_name) ?? str(s.agentName) ?? '',
    model:
      providerID || modelID
        ? ({ providerID, id: modelID, modelID, variant: effectiveVariant } as never)
        : undefined,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: {
      created,
      updated,
      archived: archived ? updated || Date.now() : undefined,
      idle: statusType === 0 ? updated : undefined,
    },
    parentID: str(s.parent_session_id) ?? str(s.parentSessionId),
    outcome,
    ...(interactionMode ? { interactionMode } : {}),
    metadata: {
      mcode: {
        sessionId: id,
        agentName: str(s.agent_name) ?? str(s.agentName) ?? '',
        sessionKind: s.session_kind ?? s.sessionKind,
        visibility: s.visibility,
        statusType,
        status: s.status,
        workspaceDir: directory,
        ...(interactionMode ? { interactionMode } : {}),
      },
    },
  } as unknown as ApiSession
}

function toolStatus(raw: unknown): ToolPart['state']['status'] {
  if (typeof raw === 'number') {
    if (raw === 0 || raw === 4 || raw === 5) return 'pending'
    if (raw === 1) return 'running'
    if (raw === 3) return 'error'
    return 'completed'
  }
  const s = str(raw)?.toLowerCase() ?? ''
  if (s.includes('pending')) return 'pending'
  if (s.includes('running') || s.includes('started')) return 'running'
  if (s.includes('error') || s.includes('fail')) return 'error'
  return 'completed'
}

function parseJsonSafe(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

const INJECTED_HOOK_PREFIXES = ['<plugin-hook-context>', '<system-reminder>']

/**
 * 剥离 mcode 注入的顶层 hook / reminder 文本块。
 *
 * ⚠️ 只处理「独立 content block 且整块以注入标签开头」的文本；用户 read/grep 到
 * 包含这些标签字面量的源码/文档时必须原样保留，禁止全局正则截断。
 */
export function stripInjectedMcodeBlocks(
  blocks: Array<{ text?: unknown; [key: string]: unknown }>,
): { kept: Array<{ text?: unknown; [key: string]: unknown }>; stripped: string[] } {
  const kept: Array<{ text?: unknown; [key: string]: unknown }> = []
  const stripped: string[] = []
  for (const block of blocks) {
    const text = typeof block.text === 'string' ? block.text.trimStart() : ''
    if (text && INJECTED_HOOK_PREFIXES.some(prefix => text.startsWith(prefix))) {
      stripped.push(text)
      continue
    }
    kept.push(block)
  }
  return { kept, stripped }
}

function flattenMcodeResultDetails(details: Record<string, unknown>, toolName: string): Record<string, unknown> {
  const lower = toolName.toLowerCase()
  const extra: Record<string, unknown> = {}
  const timing = rec(details.timing)
  if (Object.keys(timing).length > 0) extra.timing = timing
  if (details.ptc_child) extra.ptcChild = details.ptc_child

  if (lower === 'bash' || lower === 'shell') {
    const execution = rec(details.execution)
    if (num(execution.exitCode) !== undefined) extra.exit = num(execution.exitCode)
    if (typeof execution.status === 'string') extra.status = execution.status
    if (details.output) extra.outputInfo = details.output
  }
  if (lower === 'edit' || lower === 'write' || lower === 'patch') {
    const diff = str(details.diff) ?? str(details.patch)
    if (diff) extra.diff = diff
    const filepath = str(details.filepath) ?? str(details.filePath) ?? str(details.path)
    if (filepath) extra.filepath = filepath
  }
  if (lower === 'read') {
    const textFile = rec(details.textFile)
    if (Object.keys(textFile).length > 0) {
      extra.filepath = str(textFile.path) ?? extra.filepath
      if (textFile.truncatedByOutputLimit === true || textFile.wholeFileAutoTruncated === true) {
        extra.truncated = true
      }
    }
  }
  if (lower === 'task' || lower === 'subagent') {
    const subSession = str(details.sub_session_id) ?? str(details.subSessionId)
    const taskId = str(details.task_id) ?? str(details.taskId)
    if (subSession) extra.sessionId = subSession
    if (taskId) extra.taskId = taskId
    if (typeof details.status === 'string') extra.taskStatus = details.status
    if (taskId || subSession) extra.background = true
  }
  if (lower === 'run_code' || lower === 'execute') {
    const ptc = rec(details.ptc)
    if (Array.isArray(ptc.child_calls) && ptc.child_calls.length > 0) {
      extra.childCalls = ptc.child_calls
    }
  }
  return extra
}

/** 判断 mcode 消息是否是后台任务完成回执（role=user 的系统注入，不是人类输入）。 */
export function isMcodeBackgroundTaskReceipt(raw: unknown): boolean {
  const m = rec(raw)
  if (str(m.role) !== 'user') return false
  if (str(m.source) !== 'background-task') return false
  const origin = rec(parseJsonSafe(m.origin_json ?? m.originJson))
  return str(origin.kind) === 'background-task-terminal' || str(origin.kind) === 'background-task'
}

/** 解析 mcode 后台任务回执的 origin_json 元数据（不依赖人类用户消息语义）。 */
export function parseMcodeBackgroundTaskOrigin(raw: unknown): Record<string, unknown> {
  const m = rec(raw)
  const origin = rec(parseJsonSafe(m.origin_json ?? m.originJson))
  return {
    kind: str(origin.kind) ?? 'background-task-terminal',
    taskIds: list(origin.taskIds ?? origin.task_ids).map(String),
    tasks: list(origin.tasks).map(item => {
      const t = rec(item)
      return {
        taskId: str(t.taskId) ?? str(t.task_id) ?? '',
        name: str(t.name) ?? str(t.displayName) ?? str(t.display_name) ?? '',
        status: str(t.status) ?? '',
      }
    }),
    continuedFromTurnId: str(origin.continuedFromTurnId) ?? str(origin.continued_from_turn_id),
    observedTerminalCount: num(origin.observedTerminalCount) ?? num(origin.observed_terminal_count),
  }
}

/** 基于原始 tool_calls + raw_json.tool_calls 构造 PTC 子调用归属，供去重使用。 */
export function collectMcodePtcChildCallIds(raw: Record<string, unknown>): Set<string> {
  const childIds = new Set<string>()
  const rawJson = rec(parseJsonSafe(raw.raw_json ?? raw.rawJson))
  for (const rawCall of list(raw.tool_calls ?? raw.toolCalls)) {
    const call = rec(rawCall)
    const result = rec(parseJsonSafe(call.tool_call_result_data ?? call.toolCallResultData ?? call.result))
    const details = rec(result.details)
    const ptc = rec(details.ptc)
    for (const child of list(ptc.child_calls ?? ptc.childCalls)) {
      const c = rec(child)
      const id = str(c.child_tool_call_id) ?? str(c.childToolCallId) ?? str(c.tool_call_id) ?? ''
      if (id) childIds.add(id)
    }
  }
  for (const rawCall of list(rawJson.tool_calls ?? rawJson.toolCalls)) {
    const c = rec(rawCall)
    const id = str(c.tool_call_id) ?? str(c.toolCallId) ?? ''
    const parent = str(c.parent_tool_call_id) ?? str(c.parentToolCallId) ?? ''
    if (id && parent) childIds.add(id)
  }
  return childIds
}

function isMcodeQuestionTool(toolName: string): boolean {
  return toolName.toLowerCase() === 'ask_user'
}

/**
 * mcode ask_user 的入参是 `{ title, steps:[{ question, header, options, selectionMode }] }`，
 * 而 OCC 的提问渲染器读取 `{ questions: [...] }`。在适配层把两边归一成 OCC 的统一形状，
 * 避免 UI 去认识每个 harness 的原始协议。
 */
export function normalizeMcodeQuestionInput(input: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(input.questions)) return input
  const steps = list(input.steps)
  if (steps.length === 0) return input
  const title = str(input.title)
  const questions = steps.map(stepRaw => {
    const step = rec(stepRaw)
    return {
      question: str(step.question) ?? '',
      header: str(step.header) ?? title ?? undefined,
      options: list(step.options).map(optRaw => {
        const opt = rec(optRaw)
        return {
          label: str(opt.label) ?? str(opt.id) ?? '',
          description: str(opt.description) ?? '',
        }
      }),
      multiple: isMultipleSelection(step.selectionMode ?? step.selection_mode),
    }
  })
  return { ...input, questions }
}

/** mcode ask_user 结果里的 answers（按 stepId / selected_option_ids）→ OCC string[][]。 */
function normalizeMcodeQuestionMetadata(
  input: Record<string, unknown>,
  resultObj: Record<string, unknown>,
): Record<string, unknown> {
  if (Array.isArray(resultObj.answers)) return resultObj
  const details = rec(resultObj.details)
  const rawAnswers = Array.isArray(details.answers) ? details.answers : undefined
  if (!rawAnswers) return resultObj
  const steps = list(input.steps)
  const answerRows = rawAnswers.map(rec)
  const answers = steps.map((stepRaw, idx) => {
    const step = rec(stepRaw)
    const stepId = str(step.id) ?? str(step.stepId) ?? str(step.step_id) ?? ''
    const row =
      answerRows.find(a => (str(a.stepId) ?? str(a.step_id) ?? '') === stepId) ?? answerRows[idx] ?? {}
    const selectedIds = list(row.selectedOptionIds ?? row.selected_option_ids).map(v => String(v))
    const optionLabels = new Map<string, string>()
    for (const optRaw of list(step.options)) {
      const opt = rec(optRaw)
      const id = str(opt.id) ?? str(opt.label) ?? ''
      if (id) optionLabels.set(id, str(opt.label) ?? id)
    }
    const selected = selectedIds.map(id => optionLabels.get(id) ?? id)
    const selectedOther = row.selectedOther === true || row.selected_other === true
    const otherText = str(row.otherText) ?? str(row.other_text)
    if (selectedOther && otherText) selected.push(otherText)
    return selected
  })
  return { ...resultObj, answers }
}

export function adaptMcodeToolState(
  call: Record<string, unknown>,
  partTime: unknown,
  defaultStatus: ToolPart['state']['status'] = 'completed',
): ToolPart['state'] {
  const rawStatus = call.tool_call_status ?? call.toolCallStatus
  const status =
    rawStatus === undefined || rawStatus === null ? defaultStatus : toolStatus(rawStatus)
  const inputRaw = call.tool_call_args ?? call.toolCallArgs ?? call.args
  const rawInput = rec(parseJsonSafe(inputRaw))
  const toolName = str(call.tool_name) ?? str(call.toolName) ?? ''
  // mcode 会把命令摘要放在 args.description（bash）或 args.title（如 ask_user）。
  // 不能把工具名写进 state.title，否则 UI 的标题优先级会盖掉自动命名。
  const title = str(rawInput.description) ?? str(rawInput.title) ?? ''
  const input = isMcodeQuestionTool(toolName) ? normalizeMcodeQuestionInput(rawInput) : rawInput
  const resultRaw = call.tool_call_result_data ?? call.toolCallResultData ?? call.result
  const result = parseJsonSafe(resultRaw)
  const resultObj = rec(result)
  const time = rec(partTime)
  const start = num(time.created) ?? num(time.timestamp)
  const durationMs = num(call.tool_call_duration_ms) ?? num(call.toolCallDurationMs)
  const end =
    num(time.completed) ??
    (start !== undefined && durationMs !== undefined && durationMs >= 0 ? start + durationMs : undefined)
  if (status === 'pending' || status === 'running') {
    return {
      status,
      input,
      raw: typeof inputRaw === 'string' ? inputRaw : JSON.stringify(inputRaw ?? ''),
      title,
      ...(start !== undefined && status === 'running' ? { time: { start } } : {}),
    } as unknown as ToolPart['state']
  }
  if (status === 'error') {
    const errorMsg =
      str(resultObj.message) ??
      str(resultObj.error) ??
      (typeof result === 'string' ? result : '') ??
      'tool error'
    return {
      status: 'error',
      input,
      error: errorMsg || 'tool error',
      title,
      // 没拿到真实完成/耗时字段时保留 end 缺失，不要伪造 0ms
      ...(start !== undefined ? { time: end !== undefined ? { start, end } : { start } } : {}),
    } as unknown as ToolPart['state']
  }
  const details = rec(resultObj.details)
  const flattened = flattenMcodeResultDetails(details, toolName)
  let output = ''
  if (typeof result === 'string') output = result
  else if (result != null) {
    // mcode 的 tool_call_result_data 常是 {content:[{type:'text',text}], details}，
    // 直接 JSON.stringify 会把界面输出变成带转义的大段 JSON；优先取 text 内容。
    // 注入的 hook/system-reminder 独立块只剥离，不进入工具输出正文。
    const contentBlocks = list(resultObj.content).map(item => rec(item))
    const { kept } = stripInjectedMcodeBlocks(contentBlocks)
    const textBlocks = kept
      .map(item => str(item.text))
      .filter((text): text is string => Boolean(text))
    output = textBlocks.length > 0 ? textBlocks.join('\n') : JSON.stringify(result)
  }
  const metadata = isMcodeQuestionTool(toolName)
    ? normalizeMcodeQuestionMetadata(rawInput, resultObj)
    : { ...resultObj, ...flattened, rawDetails: resultObj.details }
  const timing = rec(flattened.timing)
  const timingStart =
    num(timing.commandTimerStartedAt) ??
    num(timing.start) ??
    num(timing.startedAt) ??
    num(timing.createdAt)
  const timingEnd = num(timing.completedAt) ?? num(timing.end) ?? num(timing.endedAt)
  const resolvedStart = timingStart ?? start
  const resolvedEnd =
    timingEnd ??
    end ??
    (resolvedStart !== undefined && durationMs !== undefined && durationMs >= 0
      ? resolvedStart + durationMs
      : undefined)
  return {
    status: 'completed',
    input,
    output,
    title,
    metadata,
    ...(resolvedStart !== undefined
      ? { time: resolvedEnd !== undefined ? { start: resolvedStart, end: resolvedEnd } : { start: resolvedStart } }
      : {}),
  } as unknown as ToolPart['state']
}

export interface McodeMessageUsageSnapshot {
  tokens: TokenUsage
  cost: number
  time: {
    created?: number
    firstToken?: number
    streamed?: number
    completed?: number
  }
  contextWindow?: number
  contextUsage?: { contextWindowTokens?: number; components?: unknown }
}

/**
 * 提取 mcode 单条消息的权威用量与耗时。
 *
 * mcode 的 usage 在顶层（input_tokens/output_tokens/cache_read/context_window），
 * 模型请求耗时在 raw_json.usage（request_duration_ms/decode_duration_ms）。
 * OCC 的轮次统计依赖 created/firstToken/streamed/completed 四个时间点，
 * 直接映射后刷新会话也能还原模型用时、TTFT、TPS 与缓存命中率。
 */
export function extractMcodeMessageUsage(raw: unknown): McodeMessageUsageSnapshot {
  const m = rec(raw)
  const usage = rec(m.usage)
  const rawJson = rec(parseJsonSafe(m.raw_json ?? m.rawJson))
  const rawUsage = rec(rawJson.usage)
  const rawContextUsage = rec(rawJson.context_usage ?? rawJson.contextUsage)
  const topContextUsage = rec(m.context_usage ?? m.contextUsage)
  const contextUsage =
    Object.keys(topContextUsage).length > 0 ? topContextUsage : rawContextUsage
  const timestamp = num(m.timestamp) ?? num(m.created_at) ?? 0
  const requestDuration = num(rawUsage.request_duration_ms) ?? num(rawUsage.requestDurationMs)
  const decodeDuration = num(rawUsage.decode_duration_ms) ?? num(rawUsage.decodeDurationMs)
  const tokens: TokenUsage = {
    input:
      num(usage.input_tokens) ??
      num(usage.inputTokens) ??
      num(rawUsage.input_tokens) ??
      num(rawUsage.inputTokens) ??
      0,
    output:
      num(usage.output_tokens) ??
      num(usage.outputTokens) ??
      num(rawUsage.output_tokens) ??
      num(rawUsage.outputTokens) ??
      0,
    reasoning:
      num(usage.reasoning_tokens) ??
      num(usage.reasoningTokens) ??
      num(rawUsage.reasoning_tokens) ??
      num(rawUsage.reasoningTokens) ??
      0,
    cache: {
      read:
        num(usage.cache_read) ??
        num(usage.cache_read_tokens) ??
        num(usage.cacheReadTokens) ??
        num(rawUsage.cache_read) ??
        0,
      write:
        num(usage.cache_write) ??
        num(usage.cache_write_tokens) ??
        num(usage.cacheWriteTokens) ??
        num(rawUsage.cache_write) ??
        0,
    },
  }
  const contextWindowTokens =
    num(topContextUsage.context_window_tokens) ??
    num(topContextUsage.contextWindowTokens) ??
    num(rawContextUsage.context_window_tokens) ??
    num(rawContextUsage.contextWindowTokens) ??
    num(contextUsage.context_window_tokens) ??
    num(contextUsage.contextWindowTokens) ??
    num(contextUsage.context_window)
  const contextWindow =
    num(usage.context_window) ??
    num(usage.contextWindow) ??
    contextWindowTokens
  const contextComponents =
    contextUsage.components ??
    rawContextUsage.components ??
    topContextUsage.components
  const cost = num(usage.cost_usd) ?? num(usage.cost) ?? num(rawUsage.cost_usd) ?? num(rawUsage.cost) ?? 0

  let time: McodeMessageUsageSnapshot['time'] = timestamp > 0 ? { created: timestamp, completed: timestamp } : {}
  if (timestamp > 0 && requestDuration !== undefined && requestDuration > 0) {
    const created = Math.max(0, timestamp - requestDuration)
    const completed = timestamp
    if (decodeDuration !== undefined && decodeDuration >= 0) {
      const firstToken = Math.max(created, completed - decodeDuration)
      time = { created, firstToken, streamed: completed, completed }
    } else {
      time = { created, streamed: completed, completed }
    }
  }
  return {
    tokens,
    cost,
    time,
    ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
    ...(contextWindowTokens !== undefined || contextComponents !== undefined
      ? {
          contextUsage: {
            ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
            ...(contextComponents !== undefined ? { components: contextComponents } : {}),
          },
        }
      : {}),
  }
}

/**
 * mcode 的 finish_reason 取值与 OCC 约定不一致：
 * - `toolUse` 是工具循环中间步骤，对应 OCC 的 `tool-calls`；
 * - `aborted` 表示被用户/系统中断，需要映射成 `error + MessageAbortedError`，
 *   否则该条已经写出的正文既不会被识别为中断轮，也不会露到过程折叠块外；
 * - `max_tokens` 等截断原因归一成 `length`。
 */
export function normalizeMcodeFinishReason(raw: string | undefined): {
  finish: string | undefined
  aborted: boolean
} {
  if (!raw) return { finish: undefined, aborted: false }
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return { finish: undefined, aborted: false }
  if (
    normalized === 'stop' ||
    normalized === 'end_turn' ||
    normalized === 'endturn' ||
    normalized === 'completed' ||
    normalized === 'complete' ||
    normalized === 'stop_sequence' ||
    normalized === 'stopsequence' ||
    normalized === 'eos'
  ) {
    return { finish: 'stop', aborted: false }
  }
  if (
    normalized === 'tooluse' ||
    normalized === 'tool_use' ||
    normalized === 'toolcalls' ||
    normalized === 'tool_calls' ||
    normalized === 'tool-calls' ||
    normalized === 'tool-call' ||
    normalized === 'tool_call' ||
    normalized === 'function_call' ||
    normalized === 'functioncall'
  ) {
    return { finish: 'tool-calls', aborted: false }
  }
  if (normalized === 'aborted' || normalized === 'abort' || normalized === 'interrupted' || normalized === 'cancelled' || normalized === 'canceled') {
    return { finish: 'error', aborted: true }
  }
  if (normalized === 'error' || normalized === 'failed') return { finish: 'error', aborted: false }
  if (normalized === 'length' || normalized === 'max_tokens' || normalized === 'max_output_tokens') {
    return { finish: 'length', aborted: false }
  }
  return { finish: raw, aborted: false }
}

function parseMcodeBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase()
    if (lower === 'true' || lower === '1') return true
    if (lower === 'false' || lower === '0') return false
  }
  if (typeof value === 'number') return value !== 0
  return undefined
}

function parseMcodeActions(raw: unknown): { fork?: boolean; rewind?: boolean } | undefined {
  const actions = rec(parseJsonSafe(raw))
  const fork = parseMcodeBool(actions.fork)
  const rewind = parseMcodeBool(actions.rewind)
  if (fork === undefined && rewind === undefined) return undefined
  return {
    ...(fork !== undefined ? { fork } : {}),
    ...(rewind !== undefined ? { rewind } : {}),
  }
}

export interface McodeEventRecordData {
  id: string
  time: number
  kind: 'subagent-lifecycle' | 'runtime-warning'
  eventType: string
  text: string
  payload: Record<string, unknown>
}

/** 判断原始 mcode 记录是否为 msg_type=3 事件（无 role 的 evt_* 记录也算）。 */
export function isMcodeEventRecord(raw: unknown): boolean {
  const m = rec(raw)
  const rawMsgType = m.msg_type ?? m.msgType
  const msgType =
    typeof rawMsgType === 'number'
      ? rawMsgType
      : typeof rawMsgType === 'string' && rawMsgType.trim() !== ''
        ? Number(rawMsgType)
        : undefined
  if (msgType === 3) return true
  if (str(m.role)) return false
  const id = str(m.msg_id) ?? str(m.msgId) ?? ''
  return id.startsWith('evt_') || id.includes('runtime_warning') || id.includes('subagent')
}

/** 解析 mcode 事件消息，统一 runtime-warning / subagent-lifecycle 与关联键。 */
export function parseMcodeEventRecord(raw: unknown): McodeEventRecordData | null {
  if (!isMcodeEventRecord(raw)) return null
  const m = rec(raw)
  const id = str(m.msg_id) ?? str(m.msgId) ?? ''
  const timestamp = num(m.timestamp) ?? num(m.created_at) ?? num(m.createdAt) ?? 0
  const contentRaw = str(m.msg_content) ?? str(m.msgContent) ?? ''
  const parsed = parseJsonSafe(contentRaw)
  const obj = rec(parsed)
  const eventType =
    str(obj.eventType) ?? str(obj.event_type) ?? str(m.event_type) ?? str(m.eventType) ?? ''
  const lower = `${eventType} ${id}`.toLowerCase()
  const kind: 'subagent-lifecycle' | 'runtime-warning' = lower.includes('subagent')
    ? 'subagent-lifecycle'
    : 'runtime-warning'
  const text =
    str(obj.message) ??
    str(obj.text) ??
    str(obj.detail) ??
    (typeof parsed === 'string' ? parsed : '')
  const payload: Record<string, unknown> = {
    ...obj,
    ...(eventType ? { eventType } : {}),
    ...(Object.keys(obj).length === 0 && contentRaw && typeof parsed !== 'string'
      ? { raw: contentRaw }
      : {}),
  }
  const taskId = str(obj.taskId) ?? str(obj.task_id)
  if (taskId) payload.taskId = taskId
  const childSessionId =
    str(obj.childSessionId) ??
    str(obj.child_session_id) ??
    str(obj.subSessionId) ??
    str(obj.sub_session_id) ??
    str(obj.sessionId) ??
    str(obj.session_id)
  if (childSessionId) payload.childSessionId = childSessionId
  const turnId = str(obj.turnId) ?? str(obj.turn_id)
  if (turnId) payload.turnId = turnId
  const subTurnId = str(obj.subTurnId) ?? str(obj.sub_turn_id)
  if (subTurnId) payload.subTurnId = subTurnId
  const status = str(obj.status)
  if (status) payload.status = status
  return { id, time: timestamp, kind, eventType, text, payload }
}

function adaptMcodeEventCarrier(event: McodeEventRecordData, sessionID: string): ApiMessageWithParts {
  const id = event.id || `mcode-event-${event.time}`
  const syntheticSource =
    event.kind === 'subagent-lifecycle' ? 'mcode.subagent-lifecycle' : 'mcode.runtime-warning'
  const time = event.time > 0 ? { created: event.time, completed: event.time } : {}
  return {
    info: {
      id,
      sessionID,
      role: 'assistant',
      time,
      parentID: '',
      modelID: '',
      providerID: '',
      mode: '',
      agent: '',
      path: { cwd: '', root: '' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      syntheticSource,
      syntheticMeta: event.payload,
      ...(event.text ? { syntheticDescription: event.text } : {}),
    } as never,
    parts: event.text
      ? [
          {
            id: `${id}-text`,
            sessionID,
            messageID: id,
            type: 'text',
            text: event.text,
            synthetic: true,
          } as TextPart,
        ]
      : [],
  }
}

/** 单条 mcode SessionMessageView → OCC MessageWithParts。 */
export function adaptMcodeMessage(raw: unknown, sessionID: string): ApiMessageWithParts | null {
  if (isMcodeEventRecord(raw)) {
    const event = parseMcodeEventRecord(raw)
    return event ? adaptMcodeEventCarrier(event, sessionID) : null
  }
  const m = rec(raw)
  const id = str(m.msg_id) ?? str(m.msgId) ?? ''
  const role = str(m.role)
  if (!id || (role !== 'user' && role !== 'assistant')) return null
  const timestamp = num(m.timestamp) ?? num(m.created_at) ?? 0
  const content = str(m.msg_content) ?? str(m.msgContent) ?? ''
  const parts: Part[] = []
  // 后台任务完成回执在 mcode 里是一条 role=user 消息，但它是系统注入而不是人类输入。
  // 在消息 info 上打标记（meta.source），由 isHumanUserMessage 及各用户语义入口排除；
  // 同时按触发源归类（triggerKind/triggerPlacement），在时间线上作为新处理块边界显示。
  const mcodeSource = str(m.source)
  const mcodeTurnId = str(m.turn_id) ?? str(m.turnId)
  const sourceMessageId = str(m.source_message_id) ?? str(m.sourceMessageId)
  const mcodeActions = parseMcodeActions(m.actions ?? m.action)
  const backgroundReceipt = isMcodeBackgroundTaskReceipt(m)
  const trigger = classifyTriggerSource(mcodeSource)
  if (role === 'user') {
    if (backgroundReceipt) {
      const origin = parseMcodeBackgroundTaskOrigin(m)
      const tasks = list(origin.tasks).map(item => rec(item))
      const taskName = str(tasks[0]?.name)
      const status = str(tasks[0]?.status)
      const displayTitle =
        taskName && status
          ? `${taskName} · ${status}`
          : taskName || deriveTriggerDisplayText({ kind: 'background-task', text: content })
      return {
        info: {
          id,
          sessionID,
          role: 'user',
          time: { created: timestamp },
          agent: '',
          model: { providerID: '', modelID: '' },
          text: content,
          mcodeSource: 'background-task',
          mcodeOrigin: origin,
          ...(mcodeTurnId ? { turnId: mcodeTurnId } : {}),
          ...(sourceMessageId ? { sourceMessageId } : {}),
          ...(mcodeActions ? { mcodeActions } : {}),
          triggerKind: 'background-task',
          triggerLabel: trigger?.label ?? '后台任务',
          triggerPlacement: 'notice',
          triggerTitle: displayTitle,
        } as never,
        parts: content
          ? [
              {
                id: `${id}-text`,
                sessionID,
                messageID: id,
                type: 'text',
                text: content,
                synthetic: true,
              } as TextPart,
            ]
          : [],
      }
    }
  }
  if (role === 'user') {
    if (content) {
      parts.push({
        id: `${id}-text`,
        sessionID,
        messageID: id,
        type: 'text',
        text: content,
        synthetic: false,
      } as TextPart)
    }
    for (const rawAtt of list(m.attachments)) {
      const att = rec(rawAtt)
      const meta = rec(att.meta)
      const local = rec(att.local)
      const cloud = rec(att.cloud)
      const name =
        str(meta.name) ??
        str(meta.file_name) ??
        str(meta.fileName) ??
        str(att.name) ??
        str(att.file_name) ??
        str(att.fileName) ??
        ''
      const mime =
        str(meta.mime) ??
        str(meta.mime_type) ??
        str(meta.mimeType) ??
        str(att.mime) ??
        str(att.mime_type) ??
        str(att.mimeType) ??
        'application/octet-stream'
      // 真实历史流里附件是 {meta, local:{asset_id,file_path}, cloud:{}}：
      // 旧实现只认 local.url/data_url，导致图片/文件附件在刷新后全部消失。
      // file_path 是主机可回读的本地路径（跨端由 useRemoteAttachmentImage 走 getFileContent），
      // 优先于内联 data_url，避免把大 base64 常驻消息模型。
      const filePath =
        str(local.file_path) ||
        str(local.filePath) ||
        str(att.file_path) ||
        str(att.filePath) ||
        ''
      const dataUrl =
        str(local.data_url) ||
        str(local.dataUrl) ||
        str(att.data_url) ||
        str(att.dataUrl) ||
        ''
      const cloudUrl = str(cloud.url) || str(cloud.download_url) || str(cloud.downloadUrl) || ''
      const url =
        str(local.url) ||
        filePath ||
        dataUrl ||
        cloudUrl ||
        str(att.url) ||
        ''
      if (!url && !name) continue
      const assetId =
        str(local.asset_id) ??
        str(local.assetId) ??
        str(att.asset_id) ??
        str(att.assetId) ??
        ''
      parts.push({
        id: assetId || `${id}-file-${parts.length}`,
        sessionID,
        messageID: id,
        type: 'file',
        mime,
        filename: name,
        url,
        ...(filePath ? { source: { path: filePath } } : {}),
      } as unknown as FilePart)
    }
    // 非人类触发的用户消息（目标模式续跑 thread-goal、自动化 cron、渠道通信等）：
    // 保留原始 role=user（延续既有渲染入口），但标记 triggerKind/triggerPlacement，
    // 让它成为独立处理块边界，并在用户侧带来源徽章显示。
    const triggerPlacement = trigger?.placement ?? (trigger ? 'user' : undefined)
    const triggerTitle = trigger
      ? deriveTriggerDisplayText({
          kind: trigger.kind,
          description: str(m.description) ?? str(m.display_content) ?? str(m.displayContent),
          text: content || extractGoalObjective(content) || '',
        })
      : undefined
    const triggerFields =
      trigger && mcodeSource !== 'background-task'
        ? {
            triggerKind: trigger.kind,
            triggerLabel: trigger.label,
            triggerPlacement,
            ...(triggerTitle ? { triggerTitle } : {}),
          }
        : {}
    return {
      info: {
        id,
        sessionID,
        role: 'user',
        time: { created: timestamp },
        agent: '',
        model: { providerID: '', modelID: '' },
        ...(mcodeSource ? { mcodeSource } : {}),
        ...(mcodeTurnId ? { turnId: mcodeTurnId } : {}),
        ...(sourceMessageId ? { sourceMessageId } : {}),
        ...(mcodeActions ? { mcodeActions } : {}),
        ...triggerFields,
        ...(content ? { text: content } : {}),
      } as never,
      parts,
    }
  }

  const usageSnapshot = extractMcodeMessageUsage(m)
  const messageTime = usageSnapshot.time
  const created = messageTime.created ?? timestamp
  const completed = messageTime.completed ?? timestamp
  const firstToken = messageTime.firstToken ?? created
  const thinking = str(m.thinking_content) ?? str(m.thinkingContent)
  const thinkingMs = num(m.thinking_duration_ms) ?? num(m.thinkingDurationMs)
  if (thinking) {
    parts.push({
      id: `${id}-reasoning-0`,
      sessionID,
      messageID: id,
      type: 'reasoning',
      text: thinking,
      time: { start: created, end: Math.min(completed, created + (thinkingMs ?? 0)) },
    } as ReasoningPart)
  }
  if (content) {
    parts.push({
      id: `${id}-text-0`,
      sessionID,
      messageID: id,
      type: 'text',
      text: content,
      synthetic: false,
      time: { start: firstToken, end: completed },
    } as TextPart)
  }
  // 每个工具的真实起始时间只来自它自己的 details.timing.commandTimerStartedAt；没有就回退消息 created。
  const toolTimes = new Map<string, number>()
  for (const rawCall of list(m.tool_calls ?? m.toolCalls)) {
    const call = rec(rawCall)
    const callID = str(call.tool_call_id) ?? str(call.toolCallId) ?? ''
    if (!callID) continue
    const result = rec(parseJsonSafe(call.tool_call_result_data ?? call.toolCallResultData ?? call.result))
    const timing = rec(rec(result.details).timing)
    const startedAt = num(timing.commandTimerStartedAt) ?? num(timing.start) ?? num(timing.startedAt)
    if (startedAt !== undefined) toolTimes.set(callID, startedAt)
  }
  // PTC 去重：mcode 的 tool_calls[] 同时包含 run_code 包装父调用与其内部真实调用，
  // 默认会把每个工具步渲染两遍（父 run_code + 真实工具）。这里把带子调用的 run_code
  // 保留为「包装」元数据而不渲染成独立工具卡，只输出内部真实调用；失败或无子调用的
  // run_code（纯计算脚本 / 语法错误）仍保留为可见工具卡，避免丢失信息。
  const ptcChildIds = collectMcodePtcChildCallIds(m)
  let toolIndex = 0
  for (const rawCall of list(m.tool_calls ?? m.toolCalls)) {
    const call = rec(rawCall)
    const callID = str(call.tool_call_id) ?? str(call.toolCallId) ?? `${id}-tool-${toolIndex}`
    const toolName = str(call.tool_name) ?? str(call.toolName) ?? ''
    if (toolName.toLowerCase() === 'run_code' && ptcChildIds.size > 0) {
      const callStatus = toolStatus(call.tool_call_status ?? call.toolCallStatus)
      if (callStatus !== 'error') {
        // 仅包装成功的子调用：跳过父卡，子调用本身在下一个迭代中以独立 part 出现
        toolIndex++
        continue
      }
    }
    const toolStart = toolTimes.get(callID)
    parts.push({
      id: callID,
      sessionID,
      messageID: id,
      type: 'tool',
      callID,
      tool: toolName,
      state: adaptMcodeToolState(call, { created: toolStart ?? created, completed: undefined }),
    } as unknown as ToolPart)
    toolIndex++
  }
  const rawFinish = str(m.finish_reason) ?? str(m.finishReason)
  const errorMessage =
    str(m.error) ?? str(m.error_message) ?? str(m.errorMessage) ?? str(rec(parseJsonSafe(m.raw_json ?? m.rawJson)).error)
  const { finish, aborted } = normalizeMcodeFinishReason(rawFinish)
  const error = aborted
    ? { name: 'MessageAbortedError', data: { message: errorMessage || 'mcode turn aborted' } }
    : finish === 'error'
      ? { name: 'APIError', data: { message: errorMessage || 'mcode turn failed', isRetryable: true } }
      : undefined
  return {
    info: {
      id,
      sessionID,
      role: 'assistant',
      time: messageTime,
      parentID: str(m.parent_msg_id) ?? str(m.parentMsgId) ?? '',
      modelID: str(m.model_id) ?? str(m.modelId) ?? '',
      providerID: str(m.provider_id) ?? str(m.providerId) ?? '',
      mode: '',
      agent: '',
      path: { cwd: '', root: '' },
      cost: usageSnapshot.cost,
      tokens: usageSnapshot.tokens,
      ...(usageSnapshot.contextWindow ? { contextWindow: usageSnapshot.contextWindow } : {}),
      ...(usageSnapshot.contextUsage ? { mcodeContextUsage: usageSnapshot.contextUsage } : {}),
      finish,
      ...(error ? { error } : {}),
      ...(mcodeSource ? { mcodeSource } : {}),
      ...(mcodeTurnId ? { turnId: mcodeTurnId } : {}),
      ...(sourceMessageId ? { sourceMessageId } : {}),
      ...(mcodeActions ? { mcodeActions } : {}),
    } as never,
    parts,
  }
}

/** mcode models/list → OCC ModelInfo[]。 */
export function adaptMcodeModels(raw: unknown): Array<{
  id: string
  name: string
  providerId: string
  providerName: string
  family: string
  contextLimit: number
  inputLimit: number
  outputLimit: number
  supportsReasoning: boolean
  supportsImages: boolean
  supportsPdf: boolean
  supportsAudio: boolean
  supportsVideo: boolean
  supportsToolcall: boolean
  variants: string[]
}> {
  const data = rec(raw)
  const models = [...list(data.models)].sort(
    (a, b) => Number(rec(b).selected === true) - Number(rec(a).selected === true),
  )
  return models.flatMap(item => {
    const m = rec(item)
    if (m.enabled === false) return []
    const providerId = str(m.provider_id) ?? str(m.providerId) ?? ''
    const modelId = str(m.model_id) ?? str(m.modelId) ?? ''
    const modalities = rec(m.modalities)
    const input = list(modalities.input).map(String)
    const thinkingConfig = rec(m.thinking_config ?? m.thinkingConfig)
    const effortRaw = m.effort_options ?? m.effortOptions
    const effortOptions = Array.isArray(effortRaw)
      ? effortRaw.map(String).filter(v => v.length > 0 && v !== 'default')
      : []
    const supportedRaw = m.supported_variants ?? m.supportedVariants
    const supported = Array.isArray(supportedRaw) ? supportedRaw.map(String).filter(v => v.length > 0) : []
    const thinkingMode = str(thinkingConfig.mode)
    let variants = effortOptions
    if (variants.length === 0 && supported.length > 0) {
      if (supported.includes('thinking')) {
        // forced_on（如 MiniMax-M4）没有关闭思考的档位；只有可切换模型才提供 none
        variants = thinkingMode === 'forced_on' ? ['thinking'] : Array.from(new Set(['thinking', 'none']))
      } else {
        variants = supported
      }
    }
    if (variants.length === 0 && thinkingMode === 'switchable') {
      variants = ['thinking', 'none']
    }
    // 支持 effort 档位且 thinking 可切换时，仍要保留关闭思考的档位（对齐 OpenCode toggle）。
    if (
      variants.length > 0 &&
      thinkingConfig.mode === 'switchable' &&
      !variants.includes('none') &&
      !variants.includes('off')
    ) {
      variants = [...variants, 'none']
    }
    const contextOptionsRaw = m.context_window_options ?? m.contextWindowOptions
    const contextOptions = Array.isArray(contextOptionsRaw)
      ? contextOptionsRaw.map(Number).filter(n => Number.isFinite(n) && n > 0)
      : []
    const contextLimit =
      num(m.context_limit) ??
      num(m.contextLimit) ??
      num(m.default_context_limit) ??
      num(m.defaultContextLimit) ??
      contextOptions[0] ??
      0
    return [{
      id: modelId,
      name: str(m.display_name) ?? str(m.displayName) ?? modelId,
      providerId,
      providerName: str(m.provider_name) ?? str(m.providerName) ?? providerId,
      family: str(m.family) ?? '',
      contextLimit,
      inputLimit: 0,
      outputLimit: num(m.max_output_tokens) ?? num(m.maxOutputTokens) ?? 0,
      supportsReasoning: Boolean(
        effortOptions.length > 0 ||
          Array.isArray(m.effort_options ?? m.effortOptions) ||
          m.thinking_config ||
          m.thinkingConfig ||
          supported.includes('thinking'),
      ),
      supportsImages: input.includes('image'),
      supportsPdf: input.includes('pdf'),
      supportsAudio: input.includes('audio'),
      supportsVideo: input.includes('video'),
      supportsToolcall: true,
      variants,
    }]
  })
}

/** 把 mcode 模型列表组装成 OCC 的 { providers } 响应（nativeGetProviders 使用）。 */
export function adaptMcodeProviders(raw: unknown): { providers: Array<Record<string, unknown>> } {
  const models = adaptMcodeModels(raw)
  const byProvider = new Map<string, { id: string; name: string; models: Record<string, Record<string, unknown>> }>()
  for (const m of models) {
    const pid = m.providerId || 'mcode'
    if (!byProvider.has(pid)) byProvider.set(pid, { id: pid, name: m.providerName || pid, models: {} })
    const provider = byProvider.get(pid)!
    provider.models[m.id] = {
      id: m.id,
      providerID: pid,
      name: m.name,
      status: 'active',
      limit: { context: m.contextLimit, output: m.outputLimit },
      capabilities: {
        reasoning: m.supportsReasoning,
        attachment: m.supportsImages || m.supportsPdf || m.supportsAudio || m.supportsVideo,
        toolcall: true,
        input: {
          text: true,
          image: m.supportsImages,
          pdf: m.supportsPdf,
          audio: m.supportsAudio,
          video: m.supportsVideo,
        },
      },
      variants: Object.fromEntries(m.variants.map(v => [v, { id: v }])),
    }
  }
  return { providers: [...byProvider.values()] }
}

// ============================================
// 扩展能力适配（文件 / Git / 权限 / 提问 / 技能 / 插件 / 项目）
// ============================================

function parsePatchStats(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

function normalizeDiffStatus(raw: unknown): 'added' | 'deleted' | 'modified' {
  const s = typeof raw === 'string' ? raw.toLowerCase() : ''
  if (s.includes('add') || s.includes('new') || s.includes('untracked')) return 'added'
  if (s.includes('del') || s.includes('remove')) return 'deleted'
  return 'modified'
}

/** mcode 文件树 `entries` → OCC FileNode[]。 */
export function adaptMcodeFileEntries(raw: unknown, workspace: string, parentPath = ''): Array<{
  name: string
  path: string
  absolute: string
  type: 'file' | 'directory'
  ignored: boolean
}> {
  const root = canonicalMcodeWorkspacePath(workspace)
  const normalizeRelativePath = (value: string): string =>
    value
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+|\/+$/g, '')
  const parent = normalizeRelativePath(parentPath)
  const source = Array.isArray(raw) ? raw : list(rec(raw).entries)
  return source.flatMap(item => {
    const e = rec(item)
    const rawPath = str(e.path) ?? str(e.name) ?? ''
    const normalizedPath = normalizeRelativePath(rawPath)
    if (!normalizedPath) return []
    // mcode 在 Windows 下可能返回反斜杠或带尾分隔符的相对路径（甚至直接回传
    // workspace 相对路径）。统一成正斜杠并避免重复拼 parent，否则二级目录会变成
    // `src/src\\components` 这类不存在的路径，点击后无法继续展开。
    const isAbsoluteEntry = /^(?:[A-Za-z]:\/|\/)/.test(normalizedPath)
    const fullPath = isAbsoluteEntry
      ? normalizedPath
      : parent && normalizedPath !== parent && !normalizedPath.startsWith(`${parent}/`)
        ? `${parent}/${normalizedPath}`
        : normalizedPath
    const relative = fullPath.replace(/^[\\/]+/, '')
    const absolute = relative.startsWith('/')
      ? relative
      : !root
        ? relative
        : /^[A-Za-z]:[\\/]/.test(root)
          ? `${root}\\${relative.replace(/\//g, '\\')}`
          : `${root}/${relative.replace(/\\/g, '/')}`
    const rawName = str(e.name)
    const name = rawName ? baseNameOfMcodePath(rawName) || rawName : baseNameOfMcodePath(fullPath) || fullPath
    return [
      {
        name,
        path: fullPath,
        absolute,
        type: e.type === 'directory' || e.type === 'dir' ? ('directory' as const) : ('file' as const),
        ignored: e.ignored === true,
      },
    ]
  })
}

/** mcode session diff / turn diff / file diff 响应 → FileDiff[]。 */
export function adaptMcodeDiffs(raw: unknown): Array<{
  file: string
  patch: string
  additions: number
  deletions: number
  status: 'added' | 'deleted' | 'modified'
}> {
  const root = rec(raw)
  const candidates = [
    ...list(root.diffs),
    ...list(root.files),
    ...list(root.fileChanges),
    ...list(root.file_changes),
  ]
  const items = candidates.length > 0 ? candidates : Array.isArray(raw) ? raw : []
  return items.flatMap(item => {
    const d = rec(item)
    const file = str(d.file) ?? str(d.path) ?? str(d.filename) ?? str(d.new_path) ?? ''
    if (!file) return []
    const patch = str(d.patch) ?? str(d.diff) ?? str(d.content) ?? ''
    const fallback = parsePatchStats(patch)
    return [
      {
        file,
        patch,
        additions: num(d.additions) ?? num(d.added) ?? fallback.additions,
        deletions: num(d.deletions) ?? num(d.removed) ?? fallback.deletions,
        status: normalizeDiffStatus(d.status ?? d.type),
      },
    ]
  })
}

/** mcode file/status 或 file/git/changes → VcsStatus 行。 */
export function adaptMcodeFileStatus(raw: unknown): Array<{
  file: string
  additions: number
  deletions: number
  status: 'added' | 'deleted' | 'modified'
}> {
  const root = rec(raw)
  const rows = list(root.files).length > 0 ? list(root.files) : list(root.changed_files)
  return rows.flatMap(item => {
    const row = rec(item)
    const file = str(row.path) ?? str(row.file) ?? ''
    if (!file) return []
    return [
      {
        file,
        additions: num(row.added) ?? num(row.additions) ?? 0,
        deletions: num(row.removed) ?? num(row.deletions) ?? 0,
        status: normalizeDiffStatus(row.status),
      },
    ]
  })
}

/** mcode /permission/requests → OCC PermissionRequest[]。 */
export function adaptMcodePermissionRequests(raw: unknown): Array<{
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata: Record<string, unknown>
  always: string[]
}> {
  const root = rec(raw)
  const rows = Array.isArray(raw) ? raw : list(root.requests)
  return rows.flatMap(item => {
    const r = rec(item)
    const id = str(r.requestId) ?? str(r.request_id) ?? str(r.id) ?? ''
    if (!id) return []
    const sessionID =
      str(r.sessionId) ??
      str(r.session_id) ??
      str(rec(r.session).sessionId) ??
      str(rec(r.session).session_id) ??
      ''
    const toolName = str(r.toolName) ?? str(r.tool_name) ?? str(r.permission) ?? str(r.tool) ?? 'permission'
    const rawPatterns = r.ruleContents ?? r.rule_contents ?? r.patterns ?? r.resources ?? []
    const patterns = Array.isArray(rawPatterns)
      ? rawPatterns.map(v => (typeof v === 'string' ? v : JSON.stringify(v)))
      : []
    const description =
      str(r.description) ??
      str(r.title) ??
      str(r.toolDescription) ??
      str(r.tool_description) ??
      str(r.reason) ??
      ''
    const rawToolInput = r.toolInput ?? r.tool_input
    const parsedToolInput = parseJsonSafe(rawToolInput)
    const toolInputObj = rec(parsedToolInput)
    const command =
      str(toolInputObj.command) ??
      str(toolInputObj.cmd) ??
      str(r.command) ??
      str(r.tool_input) ??
      ''
    return [
      {
        id,
        sessionID,
        permission: toolName,
        patterns: patterns.length > 0 ? patterns : [toolName],
        metadata: {
          mcode: r,
          agentName:
            str(r.agentName) ??
            str(r.agent_name) ??
            str(rec(r.requester).agentName) ??
            str(rec(r.requester).agent_name) ??
            '',
          description:
            str(toolInputObj.description) ??
            description,
          reason: str(r.reason) ?? '',
          toolInput: parsedToolInput ?? rawToolInput,
          command,
          allowAlwaysSupported: r.allowAlwaysSupported ?? r.allow_always_supported,
        },
        always: [],
      },
    ]
  })
}

function isMultipleSelection(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw === 2
  const s = typeof raw === 'string' ? raw.toLowerCase() : ''
  return s.includes('multi') || s === 'multiple' || s === 'checkbox'
}

/** mcode questionnaire pending requests → OCC QuestionRequest[]。 */

const MCODE_ACTIVITY_KIND_LABELS: Record<number, string> = {
  1: 'turn',
  2: 'queued_messages',
  3: 'background_task',
  4: 'task_notification',
  5: 'thread_goal',
  6: 'team_plan',
  7: 'cron_run',
  8: 'cron_schedule',
  9: 'questionnaire',
  10: 'permission',
  11: 'paused_queue',
}

const MCODE_ACTIVITY_STATE_LABELS: Record<number, HarnessSessionActivity['stateLabel']> = {
  0: 'idle',
  1: 'running',
  2: 'waiting_for_user',
  3: 'scheduled',
}

/** mcode /session/:id/activity → 结构化活动快照；缺失 state 时返回 null。 */
export function adaptMcodeSessionActivity(raw: unknown): HarnessSessionActivity | null {
  const root = rec(raw)
  const rawState = num(root.state)
  if (rawState === null || rawState === undefined || !Number.isFinite(rawState)) return null
  const state = Math.min(3, Math.max(0, Math.trunc(rawState))) as HarnessSessionActivity['state']
  const items: HarnessSessionActivityItem[] = list(root.items).flatMap(itemRaw => {
    const item = rec(itemRaw)
    const kindRaw = num(item.kind)
    if (kindRaw === null || kindRaw === undefined) return []
    const kind = Math.trunc(kindRaw)
    const sessionID = str(item.sessionId) ?? str(item.session_id)
    const refID = str(item.refId) ?? str(item.ref_id)
    const status = str(item.status)
    const detail = str(item.detail)
    const atMs = num(item.atMs) ?? num(item.at_ms)
    return [
      {
        kind,
        kindLabel: MCODE_ACTIVITY_KIND_LABELS[kind] ?? 'unknown',
        ...(sessionID ? { sessionID } : {}),
        ...(refID ? { refID } : {}),
        ...(status ? { status } : {}),
        ...(detail ? { detail } : {}),
        ...(atMs !== null && atMs !== undefined ? { atMs } : {}),
      },
    ]
  })
  const checkedAtMs = num(root.checkedAtMs) ?? num(root.checked_at_ms)
  return {
    state,
    stateLabel: MCODE_ACTIVITY_STATE_LABELS[state] ?? 'idle',
    sessionCount: num(root.sessionCount) ?? num(root.session_count) ?? 1,
    items,
    ...(root.truncated === true ? { truncated: true } : {}),
    ...(checkedAtMs !== null && checkedAtMs !== undefined ? { checkedAtMs } : {}),
  }
}

export interface McodePlanReviewInfo {
  markdown: string
  path: string
}

export function adaptMcodeQuestionRequests(raw: unknown): Array<{
  id: string
  sessionID: string
  agentName?: string
  tool?: { messageID?: string; callID?: string }
  questions: Array<Record<string, unknown>>
  mcode: Record<string, unknown>
  mcodeMode?: string
  mcodePlanReview?: McodePlanReviewInfo
  mcodePlanEntry?: boolean
}> {
  const root = rec(raw)
  const rows = Array.isArray(raw) ? raw : list(root.requests)
  return rows.flatMap(item => {
    const r = rec(item)
    const id = str(r.id) ?? str(r.requestId) ?? str(r.request_id) ?? ''
    if (!id) return []
    const requester = rec(r.requester)
    const sessionID =
      str(r.sessionId) ??
      str(r.session_id) ??
      str(requester.sessionId) ??
      str(requester.session_id) ??
      ''
    const agentName =
      str(r.agentName) ?? str(r.agent_name) ?? str(requester.agentName) ?? str(requester.agent_name) ?? ''
    const toolRaw = rec(r.tool)
    const toolMessageID = str(toolRaw.message_id) ?? str(toolRaw.messageId)
    const toolCallID =
      str(toolRaw.call_id) ?? str(toolRaw.callId) ?? str(requester.toolCallId) ?? str(requester.tool_call_id)
    const steps = list(r.steps)
    const questions = steps.map(stepRaw => {
      const step = rec(stepRaw)
      const stepId = str(step.id) ?? str(step.step_id) ?? ''
      const multiple = isMultipleSelection(step.selectionMode ?? step.selection_mode)
      const allowOther = step.allowOther ?? step.allow_other
      const options = list(step.options).map(optRaw => {
        const opt = rec(optRaw)
        return {
          label: str(opt.label) ?? str(opt.id) ?? '',
          description: str(opt.description) ?? '',
          mcodeOptionId: str(opt.id) ?? str(opt.label) ?? '',
        }
      })
      return {
        question: str(step.question) ?? str(step.header) ?? str(r.title) ?? '',
        header: str(step.header) ?? str(r.title) ?? '',
        description: str(step.description) ?? '',
        options,
        multiple,
        custom: allowOther !== false,
        required: step.required !== false,
        fieldKey: stepId,
        fieldType: multiple ? 'multiselect' : 'string',
      }
    })
    const mode = str(r.mode) ?? str(r.mcodeMode) ?? undefined
    const modePayload = rec(r.modePayload ?? r.mode_payload)
    const planReviewRaw = rec(modePayload.planReview ?? modePayload.plan_review)
    const planReviewMarkdown = str(planReviewRaw.markdown) ?? ''
    const planReviewPath = str(planReviewRaw.path) ?? ''
    const planReview: McodePlanReviewInfo | undefined =
      planReviewMarkdown || planReviewPath
        ? { markdown: planReviewMarkdown, path: planReviewPath }
        : undefined
    const planEntry = steps.some(stepRaw => {
      const step = rec(stepRaw)
      const stepId = str(step.id) ?? str(step.step_id) ?? ''
      return stepId === 'plan-enter'
    })
    return [
      {
        id,
        sessionID,
        ...(agentName ? { agentName } : {}),
        ...(toolCallID ? { tool: { ...(toolMessageID ? { messageID: toolMessageID } : {}), callID: toolCallID } } : {}),
        questions,
        mcode: r,
        ...(mode ? { mcodeMode: mode } : {}),
        ...(planReview ? { mcodePlanReview: planReview } : {}),
        ...(planEntry ? { mcodePlanEntry: true } : {}),
      },
    ]
  })
}

/** mcode skills / runtime/skills → OCC SkillList。 */
export function adaptMcodeSkills(raw: unknown): Array<{
  name: string
  description?: string
  location: string
  content: string
  id?: string
}> {
  const root = rec(raw)
  const rows = Array.isArray(raw) ? raw : list(root.skills)
  return rows.flatMap(item => {
    const s = rec(item)
    const name = str(s.name) ?? str(s.display_name) ?? str(s.displayName) ?? ''
    if (!name) return []
    return [
      {
        id: str(s.id) ?? name,
        name,
        description: str(s.description) ?? str(s.display_description) ?? str(s.displayDescription),
        location: str(s.location_uri) ?? str(s.locationUri) ?? str(s.location) ?? '',
        content: str(s.content) ?? '',
      },
    ]
  })
}

/** mcode installed/enabled plugins → OCC PluginStatus[]。 */
export function adaptMcodePlugins(installedRaw: unknown, enabledRaw: unknown): Array<{
  id: string
  source: { type: 'package' | 'local' | 'builtin' | 'sdk'; target?: string; version?: string; path?: string }
  features: Record<string, unknown>
  state: { status: 'active' } | { status: 'failed'; error: string; ref?: string }
}> {
  const installedRoot = rec(installedRaw)
  const installed = Array.isArray(installedRaw) ? installedRaw : list(installedRoot.plugins)
  const enabledRoot = rec(enabledRaw)
  const enabledRows = Array.isArray(enabledRaw) ? enabledRaw : list(enabledRoot.plugins)
  const enabledNames = new Set<string>()
  for (const item of enabledRows) {
    const p = rec(item)
    const name = str(p.name) ?? str(p.id) ?? str(p.plugin_name) ?? (typeof item === 'string' ? item : '')
    if (name) enabledNames.add(name)
  }
  return installed.flatMap(item => {
    const p = rec(item)
    const name = str(p.name) ?? str(p.id) ?? str(p.plugin_name) ?? ''
    if (!name) return []
    const sourceType = str(p.source)
    const unavailable = str(p.unavailableReason) ?? str(p.unavailable_reason)
    const enabled = p.enabled === true || enabledNames.has(name)
    return [
      {
        id: name,
        source: {
          type: sourceType === 'local' ? 'local' : sourceType === 'builtin' ? 'builtin' : 'package',
          target: name,
          version: str(p.version),
          ...(sourceType === 'local' ? { path: str(p.source) } : {}),
        },
        features: {},
        state: unavailable
          ? { status: 'failed', error: unavailable }
          : enabled || enabledNames.size === 0
            ? { status: 'active' }
            : { status: 'failed', error: 'plugin is disabled' },
      },
    ]
  })
}

/** mcode MCP servers/runtime → OCC MCPStatusResponse map。 */
export function adaptMcodeMcpStatus(serversRaw: unknown, runtimeRaw?: unknown): Record<string, unknown> {
  const serversRoot = rec(serversRaw)
  const servers = Array.isArray(serversRaw) ? serversRaw : list(serversRoot.servers)
  const runtimeRoot = rec(runtimeRaw)
  const runtime = Array.isArray(runtimeRaw) ? runtimeRaw : list(runtimeRoot.servers)
  const out: Record<string, unknown> = {}
  const runtimeByName = new Map<string, Record<string, unknown>>()
  for (const item of runtime) {
    const r = rec(item)
    const name = str(r.name) ?? str(r.serverName) ?? str(r.server_name) ?? ''
    if (name) runtimeByName.set(name, r)
  }
  for (const item of servers) {
    const s = rec(item)
    const name = str(s.name) ?? str(s.serverName) ?? str(s.server_name) ?? ''
    if (!name) continue
    const rt = runtimeByName.get(name) ?? {}
    const statusRaw = (str(s.status) ?? str(rt.status) ?? '').toLowerCase()
    const enabled = s.enabled !== false && rt.enabled !== false
    const authStatus = (
      str(s.authState) ??
      str(s.auth_state) ??
      str(rt.authStatus) ??
      str(rt.auth_status) ??
      ''
    ).toLowerCase()
    if (!enabled) {
      out[name] = { status: 'disabled' }
    } else if (statusRaw.includes('fail') || statusRaw.includes('error')) {
      out[name] = { status: 'failed', error: str(s.error) ?? str(rt.error) ?? 'MCP server failed' }
    } else if (authStatus === 'failed' || authStatus.includes('fail') || authStatus.includes('error')) {
      out[name] = {
        status: 'failed',
        error: str(s.error) ?? str(rt.error) ?? str(s.reason) ?? str(rt.reason) ?? 'MCP server auth failed',
      }
    } else if (
      authStatus.includes('need') ||
      authStatus.includes('unauth') ||
      authStatus.includes('required') ||
      authStatus.includes('pending') ||
      authStatus.includes('authorizing')
    ) {
      out[name] = { status: 'needs_auth' }
    } else if (rt.configured === false) {
      out[name] = { status: 'disabled' }
    } else {
      out[name] = { status: 'connected' }
    }
  }
  for (const [name, rt] of runtimeByName) {
    if (out[name]) continue
    const statusRaw = (str(rt.status) ?? '').toLowerCase()
    const authStatus = (str(rt.authStatus) ?? str(rt.auth_status) ?? '').toLowerCase()
    if (statusRaw.includes('fail') || statusRaw.includes('error') || authStatus === 'failed') {
      out[name] = { status: 'failed', error: str(rt.error) ?? 'MCP server failed' }
    } else if (rt.enabled === false || rt.configured === false) {
      out[name] = { status: 'disabled' }
    } else if (
      authStatus.includes('need') ||
      authStatus.includes('unauth') ||
      authStatus.includes('required') ||
      authStatus.includes('pending') ||
      authStatus.includes('authorizing')
    ) {
      out[name] = { status: 'needs_auth' }
    } else {
      out[name] = { status: 'connected' }
    }
  }
  return out
}

/** mcode /projects 响应 → ApiProject[]。 */
export function adaptMcodeProjects(raw: unknown): Array<{
  id: string
  worktree: string
  name?: string
  time: { created: number; updated: number }
}> {
  const root = rec(raw)
  const rows = Array.isArray(raw) ? raw : list(root.projects)
  return rows.flatMap(item => {
    const row = rec(item)
    const project = rec(row.project ?? item)
    const id = str(project.key) ?? String(project.project_id ?? project.projectId ?? '')
    if (!id) return []
    const created = num(project.created_at) ?? num(project.createdAt) ?? 0
    const updated = num(project.updated_at) ?? num(project.updatedAt) ?? num(project.latest_activity_at) ?? created
    return [
      {
        id,
        worktree: str(project.workspace_dir) ?? str(project.workspaceDir) ?? '',
        name: str(project.display_name) ?? str(project.displayName) ?? undefined,
        time: { created, updated },
      },
    ]
  })
}

/** mcode /projects 里的会话展平 → ApiSession[]。 */
export function adaptMcodeProjectSessions(raw: unknown): ApiSession[] {
  const root = rec(raw)
  const direct = Array.isArray(raw) ? raw : list(root.sessions)
  const rows =
    direct.length > 0
      ? direct
      : list(root.projects).flatMap(item => list(rec(item).sessions))
  const sessions: ApiSession[] = []
  for (const item of rows) {
    const row = rec(item)
    const adapted = adaptMcodeSession(row.session ?? row)
    if (adapted.id) sessions.push(adapted)
  }
  return sessions
}
