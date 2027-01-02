// ============================================
// mcode 全局事件流 → OCC GlobalEvent 适配
// ============================================
//
// mcode 的 `/minimax-desktop/api/v1/events` 是 SSE（`data: {kind, type, payload_json}`），
// 每个会话的 `/session/:id/message` POST 也是 SSE（`data_json` 内的流式帧）。
// 这里把两类 mcode 事件统一转成内部 GlobalEvent 形状（与 api/v2/events.ts 同口径）。

import { rec, str, num } from '../../v2/adapt'
import { EventTypes, type GlobalEvent } from '../../../types/api/event'
import type { Part } from '../../types'
import {
  adaptMcodeSession,
  adaptMcodeMessage,
  adaptMcodePermissionRequests,
  adaptMcodeQuestionRequests,
  adaptMcodeToolState,
  normalizeMcodeFinishReason,
} from './adapt'
import { classifyTriggerSource } from '../../conversation/trigger'
import { adaptMcodeBackgroundTask } from './backgroundTasks'

// 流式帧是增量（delta）而不是完整 part；每个 part 首次出现时要先发一条
// message.part.updated 建立空 part，否则 messageStore 会把 delta 暂存并最终丢弃。
const activeStreamMessages = new Set<string>()
const activeStreamParts = new Set<string>()

function streamKey(scopeKey: string, msgId: string): string {
  return `${scopeKey}:${msgId}`
}

function partKey(scopeKey: string, msgId: string, field: string): string {
  return `${scopeKey}:${msgId}:${field}`
}

/** 命中时把 key 移到队尾，让淘汰变成 LRU 而不是纯 FIFO。 */
function touchSetEntry(set: Set<string>, key: string): boolean {
  if (!set.has(key)) return false
  set.delete(key)
  set.add(key)
  return true
}

// mcode 一个工具调用状态会连发多帧完全相同的 tool_calls（实测单个步骤 8~20 帧），
// 每帧都发一次 part.updated + next.tool.progress 会让整个 store 重渲染。这里记住
// 上一次发出的状态签名，完全重复时跳过一次。
const lastToolSignatures = new Map<string, string>()
const MAX_STREAM_STATE_KEYS = 4000

function capSetSize<T>(set: Set<T>): void {
  while (set.size > MAX_STREAM_STATE_KEYS) {
    const oldest = set.values().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}

function capMapSize<K, V>(map: Map<K, V>): void {
  while (map.size > MAX_STREAM_STATE_KEYS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function clearSessionStreamState(scopeKey: string): void {
  const prefix = `${scopeKey}:`
  for (const key of activeStreamMessages) {
    if (key.startsWith(prefix)) activeStreamMessages.delete(key)
  }
  for (const key of activeStreamParts) {
    if (key.startsWith(prefix)) activeStreamParts.delete(key)
  }
  for (const key of lastToolSignatures.keys()) {
    if (key.startsWith(prefix)) lastToolSignatures.delete(key)
  }
}

/** 测试用：清空流式状态缓存。 */
export function resetMcodeStreamStateForTest(): void {
  activeStreamMessages.clear()
  activeStreamParts.clear()
  lastToolSignatures.clear()
}

function globalEvent(directory: string, type: string, properties: Record<string, unknown>): GlobalEvent {
  return { directory, payload: { type, properties } } as unknown as GlobalEvent
}

/** 解析 mcode 全局事件 SSE data：`{kind:"event", type, payload_json}`。 */
export function parseMcodeGlobalEventSse(data: string): Record<string, unknown> | null {
  const trimmed = data.trim()
  if (!trimmed || trimmed === '[DONE]') return null
  try {
    return rec(JSON.parse(trimmed))
  } catch {
    return null
  }
}

/** 解析 mcode 全局事件信封（兼容 payload 与 payload_json），供异步补齐会话详情使用。 */
export function parseMcodeGlobalEvent(raw: unknown): {
  type: string
  payload: Record<string, unknown>
  timestamp: number
} | null {
  const e = rec(raw)
  if (e.kind === 'heartbeat') return null
  const type = str(e.type)
  if (!type) return null
  let payload = rec(e.payload)
  const payloadJson = str(e.payload_json)
  if (payloadJson) {
    try {
      payload = rec(JSON.parse(payloadJson))
    } catch {
      payload = {}
    }
  }
  return { type, payload, timestamp: num(e.timestamp) ?? Date.now() }
}

/**
 * 把 mcode 全局事件（session.start / session.finish / session.created / session.deleted …）
 * 映射成 OCC GlobalEvent。无法对应的事件返回 null。
 */
export function mcodeGlobalEventToGlobalEvent(raw: unknown, serverId = ''): GlobalEvent | null {
  const parsed = parseMcodeGlobalEvent(raw)
  if (!parsed) return null
  const { type, payload, timestamp } = parsed
  const sessionID = str(payload.sessionId) ?? str(payload.session_id) ?? ''
  const scopeKey = serverId ? `${serverId}::${sessionID}` : sessionID
  const directory = str(payload.workspaceDir) ?? str(payload.workspace_dir) ?? ''

  switch (type) {
    case 'session.created': {
      if (!sessionID) return null
      const session = adaptMcodeSession({
        session_id: sessionID,
        agent_name: str(payload.agentName) ?? str(payload.agent_name) ?? '',
        ...(payload.title !== undefined && str(payload.title) ? { title: str(payload.title) } : {}),
        workspace_dir: directory,
        created_at: timestamp,
        updated_at: timestamp,
        session_kind: payload.sessionKind ?? payload.session_kind,
        visibility: payload.visibility,
        parent_session_id: payload.parentSessionId ?? payload.parent_session_id,
      })
      return globalEvent(directory, EventTypes.SESSION_CREATED, { info: session })
    }
    case 'session.deleted':
      if (!sessionID) return null
      clearSessionStreamState(scopeKey)
      return globalEvent(directory, EventTypes.SESSION_DELETED, { sessionID })
    case 'session.title_updated':
    case 'session.metadata_updated': {
      if (!sessionID) return null
      return globalEvent(directory, EventTypes.SESSION_RENAMED, {
        sessionID,
        title: str(payload.title) ?? '',
      })
    }
    case 'session.model_updated': {
      if (!sessionID) return null
      const providerID = str(payload.providerId) ?? str(payload.provider_id) ?? str(rec(payload.model).provider_id) ?? ''
      const modelID =
        str(payload.modelId) ?? str(payload.model_id) ?? str(rec(payload.model).model_id) ?? str(rec(payload.model).id) ?? ''
      const variant = str(payload.variant) ?? str(rec(payload.model).variant)
      const agent = str(payload.agentName) ?? str(payload.agent_name) ?? ''
      // 不填 title，避免只带模型变更的事件把已有标题冲成 session id；
      // 完整会话信息由 connectViaMcode 异步 GetSession 补齐。
      const info = {
        id: sessionID,
        slug: sessionID,
        projectID: '',
        ...(directory ? { directory } : {}),
        version: '',
        ...(agent ? { agent } : {}),
        ...(providerID || modelID
          ? { model: { providerID, id: modelID, modelID, ...(variant ? { variant } : {}) } }
          : {}),
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { updated: timestamp },
        metadata: {
          mcode: { sessionId: sessionID, agentName: agent, workspaceDir: directory },
        },
      }
      return globalEvent(directory, EventTypes.SESSION_UPDATED, { info })
    }
    case 'session.workspace_updated': {
      if (!sessionID) return null
      const info = {
        id: sessionID,
        slug: sessionID,
        projectID: '',
        ...(directory ? { directory } : {}),
        version: '',
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { updated: timestamp },
      }
      return globalEvent(directory, EventTypes.SESSION_UPDATED, { info })
    }
    case 'session.visibility_updated': {
      if (!sessionID) return null
      const info = {
        id: sessionID,
        slug: sessionID,
        projectID: '',
        version: '',
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { updated: timestamp },
        metadata: { mcode: { sessionId: sessionID, visibility: payload.visibility } },
      }
      return globalEvent(directory, EventTypes.SESSION_UPDATED, { info })
    }
    case 'session.interaction_mode.changed': {
      if (!sessionID) return null
      const modeRaw = str(payload.interactionMode) ?? str(payload.interaction_mode)
      const interactionMode = modeRaw === 'plan' ? 'plan' : modeRaw === 'default' ? 'default' : undefined
      if (!interactionMode) return null
      const info = {
        id: sessionID,
        slug: sessionID,
        projectID: '',
        ...(directory ? { directory } : {}),
        version: '',
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { updated: timestamp },
        interactionMode,
        metadata: { mcode: { sessionId: sessionID, interactionMode, workspaceDir: directory } },
      }
      return globalEvent(directory, EventTypes.SESSION_UPDATED, { info })
    }
    case 'session.start':
      if (!sessionID) return null
      return globalEvent(directory, EventTypes.SESSION_STATUS, { sessionID, status: { type: 'busy' } })
    case 'session.finish': {
      if (!sessionID) return null
      return globalEvent(directory, EventTypes.SESSION_IDLE, {
        sessionID,
        timestamp,
        outcome: payload.error || payload.failed ? 'failed' : 'succeeded',
      })
    }
    case 'session.abort': {
      if (!sessionID) return null
      return globalEvent(directory, EventTypes.SESSION_IDLE, {
        sessionID,
        timestamp,
        outcome: 'interrupted',
        interruptReason: 'user',
      })
    }
    case 'session.error': {
      if (!sessionID) return null
      return globalEvent(directory, EventTypes.SESSION_ERROR, {
        sessionID,
        name: 'APIError',
        data: { message: str(payload.message) ?? str(payload.error) ?? 'mcode session error' },
      })
    }
    case 'session.compaction.started':
    case 'session.compaction.completed':
    case 'session.compaction.failed': {
      if (!sessionID) return null
      const status = type.endsWith('.started')
        ? 'started'
        : type.endsWith('.completed')
          ? 'completed'
          : 'failed'
      const compactionId = str(payload.compactionId) ?? str(payload.compaction_id)
      const reason = str(payload.reason) ?? str(payload.mode)
      return globalEvent(directory, EventTypes.SESSION_COMPACTED, {
        sessionID,
        status,
        ...(compactionId ? { inputID: compactionId } : {}),
        ...(reason ? { reason } : {}),
        ...(str(payload.error) ? { error: str(payload.error) } : {}),
        time: timestamp,
      })
    }
    case 'session.llm_retry': {
      if (!sessionID) return null
      const errorObj = rec(payload.error)
      const retryAttempt = num(payload.retryAttempt) ?? num(payload.attempt) ?? 1
      const nextRetryAtMs = num(payload.nextRetryAtMs) ?? num(payload.at) ?? timestamp
      return globalEvent(directory, EventTypes.SESSION_RETRY_SCHEDULED, {
        sessionID,
        // mcode 重试沿用同一条 assistant 消息，没有独立的 assistantMessageID；
        // 用 callId 兜底占位，避免因空串被事件层直接丢弃重试提示。
        assistantMessageID:
          str(payload.assistantMessageID) ??
          str(payload.messageId) ??
          str(payload.message_id) ??
          str(payload.callId) ??
          str(payload.call_id) ??
          sessionID,
        attempt: retryAttempt,
        at: nextRetryAtMs,
        error: {
          message: str(errorObj.reason) ?? str(errorObj.message) ?? str(payload.error) ?? str(payload.message) ?? 'retrying',
          ...(num(errorObj.code) != null ? { code: num(errorObj.code) } : {}),
        },
      })
    }
    case 'session.usage_updated': {
      if (!sessionID) return null
      const usage = rec(payload.usage ?? payload)
      return globalEvent(directory, EventTypes.SESSION_USAGE_UPDATED, {
        sessionID,
        tokens: {
          input: num(usage.input_tokens) ?? num(usage.inputTokens) ?? num(usage.input) ?? 0,
          output: num(usage.output_tokens) ?? num(usage.outputTokens) ?? num(usage.output) ?? 0,
          reasoning: num(usage.reasoning_tokens) ?? num(usage.reasoningTokens) ?? num(usage.reasoning) ?? 0,
          cache: {
            read:
              num(usage.cache_read) ??
              num(usage.cache_read_tokens) ??
              num(usage.cacheRead) ??
              num(usage.cacheReadTokens) ??
              0,
            write:
              num(usage.cache_write) ??
              num(usage.cache_write_tokens) ??
              num(usage.cacheWrite) ??
              num(usage.cacheWriteTokens) ??
              0,
          },
        },
        cost: num(usage.cost_usd) ?? num(usage.cost) ?? 0,
      })
    }
    case 'permission.ask':
    case 'permission.requested': {
      const adapted = adaptMcodePermissionRequests([payload])[0]
      if (!adapted) return null
      const metadata = rec(adapted.metadata)
      const agentName = str(metadata.agentName) ?? str(payload.agentName) ?? str(payload.agent_name) ?? ''
      const allowAlwaysSupported = payload.allowAlwaysSupported ?? payload.allow_always_supported
      const explicitAlwaysRaw = payload.always ?? payload.allow_always
      const explicitAlways = Array.isArray(explicitAlwaysRaw)
        ? explicitAlwaysRaw.map(item => String(item)).filter(Boolean)
        : []
      return globalEvent(directory, EventTypes.PERMISSION_ASKED, {
        ...adapted,
        sessionID: adapted.sessionID || (str(payload.sessionId) ?? str(payload.session_id) ?? sessionID),
        patterns: adapted.patterns.length > 0 ? adapted.patterns : Array.isArray(payload.ruleContents)
          ? payload.ruleContents
          : Array.isArray(payload.rule_contents)
            ? payload.rule_contents
            : [],
        metadata: {
          ...metadata,
          mcode: payload,
          mcodeAgent: agentName,
          agentName,
        },
        always: explicitAlways.length > 0
          ? explicitAlways
          : allowAlwaysSupported === false
            ? []
            : adapted.patterns,
      })
    }
    case 'permission.resolved':
    case 'permission.replied': {
      const requestID = str(payload.requestId) ?? str(payload.request_id) ?? str(payload.id) ?? ''
      if (!requestID) return null
      return globalEvent(directory, EventTypes.PERMISSION_REPLIED, { sessionID, requestID })
    }
    case 'question.questionnaire_asked':
    case 'questionnaire.asked':
    case 'questionnaire.ask':
    case 'question.requested':
    case 'questionnaire.updated': {
      const requestRaw = rec(payload.request ?? payload)
      if (Object.keys(requestRaw).length === 0) return null
      const requester = rec(requestRaw.requester)
      const requestId =
        str(requestRaw.id) ??
        str(requestRaw.requestId) ??
        str(requestRaw.request_id) ??
        str(payload.requestId) ??
        str(payload.request_id) ??
        ''
      if (!requestId) return null
      const schemaVersion =
        num(requestRaw.schema_version) ??
        num(requestRaw.schemaVersion) ??
        num(payload.schemaVersion) ??
        num(payload.schema_version) ??
        2
      const agentName =
        str(requester.agent_name) ??
        str(requester.agentName) ??
        str(requestRaw.agent_name) ??
        str(requestRaw.agentName) ??
        str(payload.agentName) ??
        str(payload.agent_name) ??
        ''
      const merged = {
        ...requestRaw,
        id: requestId,
        schema_version: schemaVersion,
        requester: {
          ...requester,
          session_id:
            str(requester.session_id) ??
            str(requester.sessionId) ??
            str(payload.sessionId) ??
            str(payload.session_id) ??
            sessionID,
          ...(agentName ? { agent_name: agentName } : {}),
        },
      }
      const adapted = adaptMcodeQuestionRequests([merged])[0]
      if (!adapted) return null
      const props = adapted as unknown as Record<string, unknown>
      return globalEvent(directory, EventTypes.QUESTION_ASKED, {
        ...props,
        sessionID: adapted.sessionID || sessionID,
      })
    }
    case 'questionnaire.state':
      // state 只带 { requestId, sessionId, state }，不含题目；等待中的请求
      // 已由 questionnaire.ask 下发，这里再映射会把题目清空成空卡片。
      return null
    case 'questionnaire.dismiss': {
      const requestID =
        str(payload.requestId) ?? str(payload.request_id) ?? str(payload.id) ?? str(rec(payload.request).id) ?? ''
      if (!requestID) return null
      const request = rec(payload.request)
      const requester = rec(request.requester ?? payload.requester)
      const questionSessionID =
        sessionID || str(requester.session_id) || str(requester.sessionId) || ''
      if (str(payload.status) === 'answered') {
        return globalEvent(directory, EventTypes.QUESTION_REPLIED, { sessionID: questionSessionID, requestID })
      }
      return globalEvent(directory, EventTypes.QUESTION_REJECTED, { sessionID: questionSessionID, requestID })
    }
    case 'questionnaire.superseded':
    case 'questionnaire.dismissed': {
      const requestID =
        str(payload.requestId) ?? str(payload.request_id) ?? str(payload.id) ?? str(rec(payload.request).id) ?? ''
      if (!requestID) return null
      const request = rec(payload.request)
      const requester = rec(request.requester ?? payload.requester)
      const questionSessionID =
        sessionID || str(requester.session_id) || str(requester.sessionId) || ''
      return globalEvent(directory, EventTypes.QUESTION_REJECTED, { sessionID: questionSessionID, requestID })
    }
    case 'questionnaire.answered':
    case 'questionnaire.replied': {
      const requestID =
        str(payload.requestId) ?? str(payload.request_id) ?? str(payload.id) ?? str(rec(payload.request).id) ?? ''
      if (!requestID) return null
      const request = rec(payload.request)
      const requester = rec(request.requester ?? payload.requester)
      const questionSessionID =
        sessionID || str(requester.session_id) || str(requester.sessionId) || ''
      return globalEvent(directory, EventTypes.QUESTION_REPLIED, { sessionID: questionSessionID, requestID })
    }
    case 'turn.prompt_suggestion.generated': {
      const suggestion = str(payload.suggestion) ?? ''
      const sid = sessionID || str(payload.sessionId) || str(payload.session_id) || ''
      if (!sid || !suggestion) return null
      return globalEvent(directory, EventTypes.SESSION_PROMPT_SUGGESTION, {
        sessionID: sid,
        turnID: str(payload.turnId) ?? str(payload.turn_id) ?? '',
        messageID: str(payload.msgId) ?? str(payload.msg_id) ?? '',
        suggestion,
        promptVersion: str(payload.promptVersion) ?? str(payload.prompt_version) ?? '',
        model: str(payload.model) ?? '',
        elapsedMs: num(payload.elapsedMs) ?? num(payload.elapsed_ms) ?? 0,
      })
    }
    case 'session.queue.updated':
      // 入队/投递/取消需要回查队列项内容，由 events.ts 的 connectViaMcode 异步处理。
      return null
    case 'message.rewind': {
      const messageID = str(payload.messageId) ?? str(payload.message_id) ?? ''
      if (!sessionID || !messageID) return null
      return globalEvent(directory, EventTypes.MESSAGE_REMOVED, { sessionID, messageID })
    }
    case 'background_task.updated':
    case 'background_task.created': {
      // mcode 的 background_task.updated 事件载荷只有 { sessionId, taskId }，
      // 不含状态和标题；真正详情由 events.ts 按 taskId 回查 GetBackgroundTask。
      // 只有载荷本身带完整任务字段（status 等）时才在这里直接映射。
      const task = rec(payload.task ?? payload)
      const statusRaw = task.status
      if (typeof statusRaw !== 'number' && !str(statusRaw)) return null
      const adapted = adaptMcodeBackgroundTask({ ...task, owner_session_id: task.owner_session_id ?? task.ownerSessionId ?? sessionID }, sessionID)
      if (!adapted) return null
      return globalEvent(directory, EventTypes.JOB_UPDATED, {
        kind: adapted.kind,
        id: adapted.id,
        sessionID: adapted.sessionID || sessionID,
        status: adapted.status,
        title: adapted.title,
        time: adapted.time,
      })
    }
    case 'workspace.git.changed':
    case 'vcs.branch.updated': {
      const branch = str(payload.branch) ?? str(payload.current) ?? str(payload.head)
      return globalEvent(directory, EventTypes.VCS_BRANCH_UPDATED, {
        ...(branch ? { branch } : {}),
        ...(sessionID ? { sessionID } : {}),
      })
    }
    case 'mcp.auth_updated':
    case 'mcp.auth_required':
    case 'mcp.project_updated':
    case 'mcp.tools_changed':
    case 'mcp.server.updated':
    case 'mcp.updated':
      return globalEvent(directory, EventTypes.MCP_TOOLS_CHANGED, { ...payload })
    case 'config.permission_mode.changed':
      return globalEvent(directory, EventTypes.CONFIG_UPDATED, { ...payload })
    case 'thread_goal.updated': {
      const goal = rec(payload.goal ?? payload)
      const id = str(goal.goalId) ?? str(goal.goal_id) ?? str(goal.id) ?? ''
      if (!id) return null
      const statusRaw = (str(goal.status) ?? '').toLowerCase()
      const status =
        statusRaw === 'complete' || statusRaw === 'completed'
          ? 'complete'
          : statusRaw === 'active'
            ? 'active'
            : 'paused'
      return globalEvent(directory, EventTypes.GOAL_CHANGED, {
        sessionID: str(goal.sessionId) ?? str(goal.session_id) ?? sessionID,
        goal: {
          id,
          objective: str(goal.objective) ?? '',
          status,
          reason: str(goal.statusReason) ?? str(goal.status_reason),
          rounds: num(goal.turnsUsed) ?? num(goal.turns_used) ?? 0,
          maxRounds: num(goal.requestLimit) ?? num(goal.request_limit) ?? 0,
          boot: '',
          updatedAt: num(goal.updatedAt) ?? num(goal.updated_at) ?? timestamp,
        },
      })
    }
    case 'thread_goal.cleared': {
      if (!sessionID) return null
      return globalEvent(directory, EventTypes.GOAL_CHANGED, { sessionID, goal: null })
    }
    case 'subagent.execution': {
      const fact = rec(payload.fact ?? payload)
      const parentSessionID =
        str(fact.parent_session_id) ?? str(fact.parentSessionId) ?? str(payload.parent_session_id) ?? sessionID
      const childSessionID = str(fact.child_session_id) ?? str(fact.childSessionId) ?? ''
      const turnID = str(fact.turn_id) ?? str(fact.turnId) ?? ''
      const rawStatus = str(fact.status) ?? ''
      const status =
        rawStatus === 'started' ||
        rawStatus === 'completed' ||
        rawStatus === 'failed' ||
        rawStatus === 'aborted' ||
        rawStatus === 'interrupted'
          ? rawStatus
          : undefined
      const agent = str(fact.agent_name) ?? str(fact.agentName) ?? ''
      if (!parentSessionID || !childSessionID || !turnID || !status || !agent) return null
      const agentDisplayName = str(fact.agent_display_name) ?? str(fact.agentDisplayName)
      const pluginName = str(fact.plugin_name) ?? str(fact.pluginName)
      const pluginIconUrl = str(fact.plugin_icon_url) ?? str(fact.pluginIconUrl)
      const pluginDarkIconUrl = str(fact.plugin_dark_icon_url) ?? str(fact.pluginDarkIconUrl)
      const subModel = str(fact.sub_model) ?? str(fact.subModel)
      const parentModel = str(fact.parent_model) ?? str(fact.parentModel)
      const subModelSource = str(fact.sub_model_source) ?? str(fact.subModelSource)
      const msgID = str(fact.msgId) ?? str(fact.msg_id)
      const factTimestamp = num(fact.timestamp)
      return globalEvent(
        str(fact.workspaceDir) ?? str(fact.workspace_dir) ?? directory,
        EventTypes.SUBAGENT_EXECUTION,
        {
          parentSessionID,
          childSessionID,
          turnID,
          agent,
          status,
          ...(agentDisplayName ? { agentDisplayName } : {}),
          ...(pluginName ? { pluginName } : {}),
          ...(pluginIconUrl ? { pluginIconUrl } : {}),
          ...(pluginDarkIconUrl ? { pluginDarkIconUrl } : {}),
          ...(subModel ? { subModel } : {}),
          ...(parentModel ? { parentModel } : {}),
          ...(subModelSource ? { subModelSource } : {}),
          ...(msgID ? { msgID } : {}),
          ...(factTimestamp !== undefined ? { timestamp: factTimestamp } : { timestamp }),
        },
      )
    }
    default:
      return null
  }
}

export interface McodeSessionStreamFrame {
  cursor?: string
  eventJson?: string
  dataJson?: string
  data_json?: string
  messageActionDeltas?: unknown[]
}

/**
 * 把 mcode 单会话消息流的 `data_json` 帧映射为 OCC 事件。
 * 返回多个 GlobalEvent（一条帧可能同时建立消息骨架并追加文本增量）。
 */
export function mcodeStreamFrameToGlobalEvents(
  frame: McodeSessionStreamFrame,
  sessionID: string,
  directory = '',
  serverId = '',
): GlobalEvent[] {
  const dataText = frame.dataJson ?? frame.data_json
  if (!dataText) return []
  let data: Record<string, unknown>
  try {
    data = rec(JSON.parse(dataText))
  } catch {
    return []
  }
  const type = data.type
  if (type === 10) return []
  const scopeKey = serverId ? `${serverId}::${sessionID}` : sessionID
  const events: GlobalEvent[] = []

  // type === 3: SESSION_STATUS（mcode 状态枚举 1 RUNNING / 2 WAITING_ACTION / 3 IDLE / 4 FAILED / 5 ABORTED / 6 COMPLETED）
  if (type === 3 || type === '3') {
    const runtimePayload = rec(data.payload)
    const statusPayload = rec(data.session_status ?? data.sessionStatus ?? data.status ?? runtimePayload)
    const rawStatus =
      num(statusPayload.status_type) ??
      num(statusPayload.statusType) ??
      num(statusPayload.status) ??
      num(data.status) ??
      num(runtimePayload.status)
    const statusValue =
      typeof data.status === 'string'
        ? data.status
        : typeof statusPayload.type === 'string'
          ? statusPayload.type
          : ''
    if (rawStatus === 1 || rawStatus === 2 || statusValue === 'running' || statusValue === 'started') {
      return [globalEvent(directory, EventTypes.SESSION_STATUS, { sessionID, status: { type: 'busy' } })]
    }
    if (rawStatus === 4 || statusValue === 'failed' || statusValue === 'error') {
      clearSessionStreamState(scopeKey)
      return [
        globalEvent(directory, EventTypes.SESSION_ERROR, {
          sessionID,
          name: 'APIError',
          data: { message: str(statusPayload.message) ?? str(data.message) ?? 'mcode session error' },
        }),
        globalEvent(directory, EventTypes.SESSION_IDLE, { sessionID, timestamp: Date.now(), outcome: 'failed' }),
      ]
    }
    if (rawStatus === 5 || statusValue === 'aborted') {
      clearSessionStreamState(scopeKey)
      return [
        globalEvent(directory, EventTypes.SESSION_IDLE, {
          sessionID,
          timestamp: Date.now(),
          outcome: 'interrupted',
          interruptReason: 'user',
        }),
      ]
    }
    if (rawStatus === 3 || rawStatus === 6 || statusValue === 'idle' || statusValue === 'completed') {
      clearSessionStreamState(scopeKey)
      return [globalEvent(directory, EventTypes.SESSION_IDLE, { sessionID, timestamp: Date.now() })]
    }
    return []
  }

  // type === 4: TURN_TERMINAL（轮次终态，统一收敛为 idle/error）
  if (type === 4 || type === '4') {
    clearSessionStreamState(scopeKey)
    const terminal = rec(data.turn_terminal ?? data.turnTerminal ?? data)
    const reason = str(terminal.reason) ?? str(terminal.finish_reason) ?? str(terminal.status)
    if (reason && /error|fail/.test(reason.toLowerCase())) {
      return [
        globalEvent(directory, EventTypes.SESSION_ERROR, {
          sessionID,
          name: 'APIError',
          data: { message: str(terminal.error) ?? str(terminal.message) ?? reason },
        }),
        globalEvent(directory, EventTypes.SESSION_IDLE, { sessionID, timestamp: Date.now(), outcome: 'failed' }),
      ]
    }
    if (reason && /abort|interrupt|cancel/.test(reason.toLowerCase())) {
      return [
        globalEvent(directory, EventTypes.SESSION_IDLE, {
          sessionID,
          timestamp: Date.now(),
          outcome: 'interrupted',
          interruptReason: 'user',
        }),
      ]
    }
    return [globalEvent(directory, EventTypes.SESSION_IDLE, { sessionID, timestamp: Date.now(), outcome: 'succeeded' })]
  }

  // type === 2: 完整的 agent_message（用户/助手消息定稿）
  if (type === 2 || type === '2') {
    const rawMessage = rec(data.agent_message ?? data.agentMessage)
    const sessionId = str(rawMessage.sessionID) ?? sessionID
    const adapted = adaptMcodeMessage(rawMessage, sessionId)
    if (!adapted) return []
    const role = str(rawMessage.role)
    const msgId = adapted.info.id
    if (role === 'user') {
      // 用户消息由发送端乐观渲染，但 mcode 的 SendMessageReq 不接受客户端
      // message id，服务端会生成自己的 msg_id。这里把服务端定稿消息连同
      // parts 文本一起发出：messageStore 会按文本认领并移除乐观占位，再落成
      // canonical 消息，避免「乐观占位 + 历史消息」两条重复。
      const partsForMatch = adapted.parts
        .filter((part): part is Part & { type: 'text'; text: string } => part.type === 'text')
        .map(part => ({ type: 'text' as const, text: (part as { text?: string }).text ?? '' }))
      const infoWithMatch = { ...(adapted.info as unknown as Record<string, unknown>), parts: partsForMatch }
      events.push(globalEvent(directory, EventTypes.MESSAGE_UPDATED, { info: infoWithMatch }))
      for (const part of adapted.parts) {
        events.push(globalEvent(directory, EventTypes.MESSAGE_PART_UPDATED, { part }))
      }
      return events
    }
    events.push(globalEvent(directory, EventTypes.MESSAGE_UPDATED, { info: adapted.info }))
    for (const part of adapted.parts) {
      events.push(globalEvent(directory, EventTypes.MESSAGE_PART_UPDATED, { part }))
    }
    activeStreamMessages.delete(streamKey(scopeKey, msgId))
    activeStreamParts.delete(partKey(scopeKey, msgId, 'text'))
    activeStreamParts.delete(partKey(scopeKey, msgId, 'reasoning'))
    // 定稿消息替同一工具调用盖棺定论，清掉流式去重签名，避免后续帧被误跳过。
    for (const key of lastToolSignatures.keys()) {
      if (key.startsWith(`${scopeKey}:`)) {
        for (const part of adapted.parts) {
          if (part.type === 'tool' && key === `${scopeKey}:${part.callID}`) {
            lastToolSignatures.delete(key)
          }
        }
      }
    }
    return events
  }

  // type === 6: agent_message_chunk 流式增量
  if (type === 6 || type === '6') {
    const chunk = rec(data.agent_message_chunk ?? data.agentMessageChunk)
    const msgId = str(chunk.msg_id) ?? str(chunk.msgId)
    if (!msgId) return []
    const timestamp = num(chunk.timestamp) ?? Date.now()
    const role = str(chunk.role)
    const chunkSource = str(chunk.source)
    const chunkTurnId = str(chunk.turn_id) ?? str(chunk.turnId)
    if (role === 'assistant') {
      const messageKey = streamKey(scopeKey, msgId)
      if (!touchSetEntry(activeStreamMessages, messageKey)) {
        activeStreamMessages.add(messageKey)
        capSetSize(activeStreamMessages)
        events.push(
          globalEvent(directory, EventTypes.MESSAGE_UPDATED, {
            info: {
              id: msgId,
              sessionID,
              role: 'assistant',
              time: { created: timestamp },
              parentID: '',
              modelID: '',
              providerID: '',
              mode: '',
              agent: '',
              path: { cwd: '', root: '' },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              ...(chunkSource ? { mcodeSource: chunkSource } : {}),
              ...(chunkTurnId ? { turnId: chunkTurnId } : {}),
            },
          }),
        )
      }
      const thinking = str(chunk.thinking_content) ?? str(chunk.thinkingContent)
      if (thinking) {
        const key = partKey(scopeKey, msgId, 'reasoning')
        if (!touchSetEntry(activeStreamParts, key)) {
          activeStreamParts.add(key)
          capSetSize(activeStreamParts)
          events.push(
            globalEvent(directory, EventTypes.MESSAGE_PART_UPDATED, {
              part: {
                id: `${msgId}-reasoning-0`,
                sessionID,
                messageID: msgId,
                type: 'reasoning',
                text: '',
                time: { start: timestamp },
              } as Part,
            }),
          )
        }
        events.push(
          globalEvent(directory, EventTypes.MESSAGE_PART_DELTA, {
            sessionID,
            messageID: msgId,
            assistantMessageID: msgId,
            partID: `${msgId}-reasoning-0`,
            field: 'reasoning',
            delta: thinking,
          }),
        )
      }
      const content = str(chunk.msg_content) ?? str(chunk.msgContent)
      if (content) {
        const key = partKey(scopeKey, msgId, 'text')
        if (!touchSetEntry(activeStreamParts, key)) {
          activeStreamParts.add(key)
          capSetSize(activeStreamParts)
          events.push(
            globalEvent(directory, EventTypes.MESSAGE_PART_UPDATED, {
              part: {
                id: `${msgId}-text-0`,
                sessionID,
                messageID: msgId,
                type: 'text',
                text: '',
                synthetic: false,
              } as Part,
            }),
          )
        }
        events.push(
          globalEvent(directory, EventTypes.MESSAGE_PART_DELTA, {
            sessionID,
            messageID: msgId,
            assistantMessageID: msgId,
            partID: `${msgId}-text-0`,
            field: 'text',
            delta: content,
          }),
        )
      }
      const rawToolCalls = chunk.tool_calls ?? chunk.toolCalls
      if (Array.isArray(rawToolCalls)) {
        rawToolCalls.forEach((rawCall, idx) => {
          const call = rec(rawCall)
          const callID = str(call.tool_call_id) ?? str(call.toolCallId) ?? str(call.id) ?? `${msgId}-tool-${idx}`
          const toolName = str(call.tool_name) ?? str(call.toolName) ?? str(call.name) ?? ''
          const state = adaptMcodeToolState(call, { created: timestamp }, 'running')
          const status = state.status
          const stateRecord = state as unknown as {
            output?: string
            error?: string
            metadata?: Record<string, unknown>
          }
          const output = stateRecord.output ?? stateRecord.error ?? ''
          const part = {
            id: callID,
            sessionID,
            messageID: msgId,
            type: 'tool',
            callID,
            tool: toolName,
            state,
          }
          const toolSig = JSON.stringify({
            toolName,
            status,
            title: (state as { title?: string }).title ?? '',
            input: 'input' in state ? state.input : undefined,
            output,
          })
          const toolSigKey = `${scopeKey}:${callID}`
          if (lastToolSignatures.get(toolSigKey) === toolSig) return
          if (lastToolSignatures.has(toolSigKey)) lastToolSignatures.delete(toolSigKey)
          lastToolSignatures.set(toolSigKey, toolSig)
          capMapSize(lastToolSignatures)
          events.push(globalEvent(directory, EventTypes.MESSAGE_PART_UPDATED, { part }))
          if (status === 'completed') {
            events.push(
              globalEvent(directory, EventTypes.SESSION_NEXT_TOOL_SUCCESS, {
                sessionID,
                callID,
                output,
                ...(stateRecord.metadata ? { metadata: stateRecord.metadata } : {}),
              }),
            )
          } else if (status === 'error') {
            events.push(
              globalEvent(directory, EventTypes.SESSION_NEXT_TOOL_FAILED, {
                sessionID,
                callID,
                error: output || 'tool error',
              }),
            )
          } else {
            events.push(
              globalEvent(directory, EventTypes.SESSION_NEXT_TOOL_PROGRESS, {
                sessionID,
                callID,
                metadata: { name: toolName },
              }),
            )
          }
        })
      }
      if (chunk.finish === true || chunk.finish === 1) {
        const finishReason = str(chunk.finish_reason) ?? str(chunk.finishReason)
        // 流式最终帧的 finish_reason 与 type 2 定稿帧取值一致（end_turn / toolUse /
        // max_tokens ...），必须走同一套归一化；否则 chatPageModel 只认 stop/length，
        // 会把已写出的最终回复当成过程折叠，直到 type 2 定稿帧到达才展开。
        const normalizedFinish = normalizeMcodeFinishReason(finishReason).finish
        events.push(
          globalEvent(directory, EventTypes.MESSAGE_UPDATED, {
            info: {
              id: msgId,
              sessionID,
              role: 'assistant',
              time: { completed: timestamp },
              ...(normalizedFinish ? { finish: normalizedFinish } : {}),
              ...(chunkSource ? { mcodeSource: chunkSource } : {}),
              ...(chunkTurnId ? { turnId: chunkTurnId } : {}),
            },
          }),
        )
      }
    } else if (role === 'user') {
      const content = str(chunk.msg_content) ?? str(chunk.msgContent) ?? ''
      const chunkTrigger = classifyTriggerSource(chunkSource)
      events.push(
        globalEvent(directory, EventTypes.MESSAGE_UPDATED, {
          info: {
            id: msgId,
            sessionID,
            role: 'user',
            time: { created: timestamp },
            agent: '',
            model: { providerID: '', modelID: '' },
            ...(chunkSource ? { mcodeSource: chunkSource } : {}),
            ...(chunkTurnId ? { turnId: chunkTurnId } : {}),
            ...(chunkTrigger
              ? {
                  triggerKind: chunkTrigger.kind,
                  triggerLabel: chunkTrigger.label,
                  triggerPlacement: chunkTrigger.placement,
                }
              : {}),
            ...(content ? { text: content } : {}),
          },
        }),
      )
      if (content) {
        events.push(
          globalEvent(directory, EventTypes.MESSAGE_PART_UPDATED, {
            part: {
              id: `${msgId}-text`,
              sessionID,
              messageID: msgId,
              type: 'text',
              text: content,
              synthetic: false,
            } as Part,
          }),
        )
      }
    }
    return events
  }

  // 旧 runtime 事件封装
  const session = str(data.session_id) ?? str(data.sessionId) ?? sessionID
  switch (str(data.type)) {
    case 'session_status': {
      const status = rec(data.session_status)
      const st = str(status.type)
      if (st === 'finished' || st === 'idle' || st === 'completed') {
        return [globalEvent(directory, EventTypes.SESSION_IDLE, { sessionID: session, timestamp: Date.now() })]
      }
      if (st === 'started' || st === 'running') {
        return [globalEvent(directory, EventTypes.SESSION_STATUS, { sessionID: session, status: { type: 'busy' } })]
      }
      if (st === 'error' || st === 'failed') {
        return [
          globalEvent(directory, EventTypes.SESSION_ERROR, {
            sessionID: session,
            name: 'APIError',
            data: { message: str(status.message) ?? 'mcode error' },
          }),
          globalEvent(directory, EventTypes.SESSION_IDLE, {
            sessionID: session,
            timestamp: Date.now(),
            outcome: 'failed',
          }),
        ]
      }
      if (st === 'aborted') {
        return [
          globalEvent(directory, EventTypes.SESSION_IDLE, {
            sessionID: session,
            timestamp: Date.now(),
            outcome: 'interrupted',
            interruptReason: 'user',
          }),
        ]
      }
      return []
    }
    case 'text.delta': {
      const messageID = str(data.messageID) ?? str(data.msgId) ?? 'mcode'
      return [
        globalEvent(directory, EventTypes.MESSAGE_PART_DELTA, {
          sessionID: session,
          messageID,
          partID: `${messageID}-text-0`,
          field: 'text',
          delta: str(data.text) ?? '',
        }),
      ]
    }
    case 'tool.started':
      return [
        globalEvent(directory, EventTypes.SESSION_NEXT_TOOL_PROGRESS, {
          sessionID: session,
          callID: str(data.callID) ?? str(data.id) ?? '',
          metadata: { name: str(data.name) ?? '' },
        }),
      ]
    case 'tool.finished': {
      const failed = data.ok === false
      return [
        globalEvent(
          directory,
          failed ? EventTypes.SESSION_NEXT_TOOL_FAILED : EventTypes.SESSION_NEXT_TOOL_SUCCESS,
          {
            sessionID: session,
            callID: str(data.callID) ?? str(data.id) ?? '',
            output: str(data.text) ?? '',
            error: failed ? str(data.error) ?? 'tool error' : undefined,
          },
        ),
      ]
    }
    default:
      return []
  }
}

/**
 * 单会话消息流返回的 `data: {...}` 行解析为帧对象。
 *
 * 服务端 SSE 信封字段是 snake_case（`data_json` / `event_json`），
 * 而内部帧类型使用 camelCase；不归一化会导致所有帧都因缺少 `dataJson`
 * 被静默丢弃，表现为「只有最终整段回复、没有流式」。
 */
function normalizeMcodeStreamFrame(raw: Record<string, unknown>): McodeSessionStreamFrame | null {
  const dataJson = str(raw.data_json) ?? str(raw.dataJson)
  const eventJson = str(raw.event_json) ?? str(raw.eventJson)
  const cursor = str(raw.cursor)
  if (!dataJson && !eventJson && !cursor) return null
  const rawDeltas = raw.message_action_deltas ?? raw.messageActionDeltas
  const frame: McodeSessionStreamFrame = {
    ...(cursor ? { cursor } : {}),
    ...(eventJson ? { eventJson } : {}),
    ...(dataJson ? { dataJson } : {}),
    ...(Array.isArray(rawDeltas) ? { messageActionDeltas: rawDeltas } : {}),
  }
  return frame
}

export function parseMcodeSessionStreamChunk(data: string): McodeSessionStreamFrame[] {
  const trimmed = data.trim()
  if (!trimmed || trimmed === '[DONE]') return []
  try {
    const parsed = JSON.parse(trimmed)
    const items = Array.isArray(parsed) ? parsed : [parsed]
    const frames: McodeSessionStreamFrame[] = []
    for (const item of items) {
      const normalized = normalizeMcodeStreamFrame(rec(item))
      if (normalized) frames.push(normalized)
    }
    return frames
  } catch {
    return []
  }
}

/**
 * 这一帧是否已经宣告本轮结束（session_status idle/completed/aborted/failed
 * 或 TURN_TERMINAL）。流在收到终态前断开时，前端要靠 cursor 走 `/resume` 续传。
 */
export function isMcodeStreamTerminalFrame(frame: McodeSessionStreamFrame): boolean {
  const dataText = frame.dataJson ?? frame.data_json
  if (!dataText) return false
  let data: Record<string, unknown>
  try {
    data = rec(JSON.parse(dataText))
  } catch {
    return false
  }
  const type = data.type
  if (type === 4 || type === '4') return true
  if (type === 3 || type === '3') {
    const runtimePayload = rec(data.payload)
    const statusPayload = rec(data.session_status ?? data.sessionStatus ?? data.status ?? runtimePayload)
    const rawStatus =
      num(statusPayload.status_type) ??
      num(statusPayload.statusType) ??
      num(statusPayload.status) ??
      num(data.status) ??
      num(runtimePayload.status)
    const statusValue =
      typeof data.status === 'string'
        ? data.status
        : typeof statusPayload.type === 'string'
          ? statusPayload.type
          : ''
    return rawStatus === 3 || rawStatus === 4 || rawStatus === 5 || rawStatus === 6 ||
      ['idle', 'completed', 'failed', 'error', 'aborted', 'interrupted'].includes(statusValue)
  }
  if (type === 'session_status') {
    const status = rec(data.session_status ?? data.sessionStatus ?? data.status ?? data.payload)
    const st = (str(status.type) ?? str(data.status) ?? '').toLowerCase()
    return ['finished', 'idle', 'completed', 'failed', 'error', 'aborted', 'interrupted'].includes(st)
  }
  return false
}
