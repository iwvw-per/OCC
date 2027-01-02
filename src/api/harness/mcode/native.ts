// ============================================
// mcode 原生 Session / Message / Agent 访问层
// ============================================
//
// 把 DesktopService 路由适配成 OCC 的 ApiSession / ApiMessageWithParts / ApiAgent
// 等形状，供 v2Native* 层在 backend=mcode 时分派调用。

import { mcodeRequest, mcodeApi } from '../../mcodeClient'
import { buildHeaders, getApiRequestGeneration, trackedFetch } from '../../sdk'
import {
  adaptMcodeSession,
  adaptMcodeSessionActivity,
  adaptMcodeMessage,
  adaptMcodeModels,
  adaptMcodeProviders,
  canonicalMcodeWorkspacePath,
  mcodeWorkspaceProjectKey,
  baseNameOfMcodePath,
  MCODE_DEFAULT_AGENT,
} from './adapt'
import { parseMcodeSessionStreamChunk, isMcodeStreamTerminalFrame } from './events'
import { withMcodeStreamScope } from './streamScope'
import { emitMcodeSessionStream } from './streamBus'
import { serverStore } from '../../../store/serverStore'
import { markEphemeralSession, unmarkEphemeralSession } from '../../../utils/ephemeralSessions'
import { resolveMcodeQueueInboxID, resolveMcodeQueueItemID } from './queue'
import { rec, str, list, num } from '../../v2/adapt'
import { isSameDirectory } from '../../../utils/directoryUtils'
import type { ApiSession, ApiMessageWithParts, ApiAgent } from '../../types'
import type {
  HarnessPermissionAction,
  HarnessPermissionPolicy,
  HarnessPermissionRule,
  HarnessPermissionRuleInput,
  HarnessSessionActivity,
} from '../types'
import type { ProvidersResponse } from '../../../types/api/model'
import type { CompactionRow } from '../../../types/api/message'
import type { TokenUsage } from '../../../types/message'
import type { McpServerConfig } from '../../../types/api/mcp'

function workspaceOf(directory?: string): string {
  return directory || ''
}

/** Windows 盘符路径统一成反斜杠，避免 mcode 按字符串精确匹配 workspace_dir 时漏会话。 */
function canonicalMcWorkspaceDir(directory?: string): string {
  return canonicalMcodeWorkspacePath(workspaceOf(directory))
}

function clientRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // ignore
  }
  return `occ-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

// ============================================
// Session
// ============================================

export async function nativeListSessions(
  serverId: string | undefined,
  input: {
    directory?: string
    search?: string
    limit?: number
    cursor?: string
    rootsOnly?: boolean
    parentID?: string
  } = {},
): Promise<{ sessions: ApiSession[]; nextCursor?: string; prevCursor?: string }> {
  const ws = workspaceOf(input.directory)
  const targetLimit = Math.max(1, input.limit ?? 50)
  const params = new URLSearchParams()
  params.set('limit', String(targetLimit))
  if (input.search) params.set('keyword', input.search)
  params.set('include_archived', 'true')
  // 不在服务端带 workspace_dirs：mcode 对 Windows 路径按原始字符串精确匹配，
  // 同一目录若混入正斜杠（如 E:/Code/参考 与 E:\Code\参考）会被服务端过滤掉。
  // 改为取回后在本地按路径语义比较，并按游标补页直到凑够当前目录的会话。
  const sessions: ApiSession[] = []
  const seen = new Set<string>()
  let cursor = input.cursor
  let nextCursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    if (cursor) params.set('cursor', cursor)
    else params.delete('cursor')
    const res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/search?${params.toString()}`),
    )
    // /session/search 会同时返回 session → project key 的权威映射，直接用它填 projectID。
    const projectBySession = new Map<string, string>()
    for (const rawProject of list(res.session_projects)) {
      const p = rec(rawProject)
      const sid = str(p.session_id) ?? str(p.sessionId) ?? ''
      const key = str(p.project_key) ?? str(p.projectKey) ?? ''
      if (sid && key) projectBySession.set(sid, key)
    }
    for (const rawSession of list(res.sessions)) {
      const rawRecord = rec(rawSession)
      const rawID = str(rawRecord.session_id) ?? str(rawRecord.sessionId) ?? str(rawRecord.id) ?? ''
      const session = adaptMcodeSession(rawSession, rawID ? projectBySession.get(rawID) : undefined)
      if (!session.id || seen.has(session.id)) continue
      if (ws && session.directory && !isSameDirectory(session.directory, ws)) continue
      seen.add(session.id)
      sessions.push(session)
    }
    nextCursor = str(res.next_cursor) ?? str(res.nextCursor)
    if (sessions.length >= targetLimit || !nextCursor) break
    cursor = nextCursor
  }
  const roots = input.rootsOnly ? sessions.filter(s => !s.parentID) : sessions
  const byParent = input.parentID ? sessions.filter(s => s.parentID === input.parentID) : roots
  return {
    sessions: byParent.slice(0, targetLimit),
    nextCursor,
  }
}

export async function nativeGetSession(serverId: string | undefined, sessionID: string): Promise<ApiSession> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}`),
  )
  return adaptMcodeSession(res.session ?? res)
}

export async function nativeCreateSession(
  serverId: string | undefined,
  input: { directory?: string; title?: string; parentID?: string },
): Promise<ApiSession> {
  const agent = MCODE_DEFAULT_AGENT
  const body: Record<string, unknown> = {
    title: input.title,
    workspace_dir: canonicalMcWorkspaceDir(input.directory),
  }
  if (input.parentID) body.parent_session_id = input.parentID
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(agent)}/session`),
    { method: 'POST', body },
  )
  return adaptMcodeSession(res.session ?? rec(res.session))
}

export async function nativeUpdateSession(
  serverId: string | undefined,
  input: { sessionID: string; title?: string; archived?: number },
): Promise<ApiSession> {
  if (input.title !== undefined) {
    await mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(input.sessionID)}`), {
      method: 'PATCH',
      body: { title: input.title },
    })
  }
  if (input.archived !== undefined) {
    await mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/archive`), {
      method: 'POST',
      body: { archived: input.archived !== 0 },
    })
  }
  return nativeGetSession(serverId, input.sessionID)
}

export async function nativeRemoveSession(serverId: string | undefined, sessionID: string): Promise<boolean> {
  await mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(sessionID)}`), { method: 'DELETE' })
  // 清理该会话的 timeline 数据；旧版 bridge 无此路由时忽略。
  await mcodeRequest(serverId, mcodeApi(`/timeline/cleanup?session_id=${encodeURIComponent(sessionID)}`), {
    method: 'DELETE',
  }).catch(() => {})
  return true
}

async function cleanupMcodePendingForSession(
  serverId: string | undefined,
  sessionID: string,
): Promise<void> {
  try {
    const pending = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/permission/requests'))
    for (const request of adaptMcodePermissionRequests(pending)) {
      if (request.sessionID !== sessionID) continue
      await mcodeRequest(
        serverId,
        mcodeApi(`/permission/requests/${encodeURIComponent(request.id)}`),
        { method: 'DELETE' },
      ).catch(() => {})
    }
  } catch {
    // 清理失败不影响主流程
  }
  try {
    const pending = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/questionnaire/pending'))
    for (const request of adaptMcodeQuestionRequests(pending)) {
      if (request.sessionID !== sessionID) continue
      await nativeDismissQuestionnaire(serverId, { requestId: request.id, sessionID }).catch(() => {})
    }
  } catch {
    // 同上
  }
}

export async function nativeInterruptSession(serverId: string | undefined, sessionID: string): Promise<boolean> {
  await mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(sessionID)}/abort`), {
    method: 'POST',
    body: { reason: 'user' },
  })
  await cleanupMcodePendingForSession(serverId, sessionID)
  return true
}

export async function nativeWaitSession(serverId: string | undefined, sessionID: string): Promise<void> {
  // mcode 没有长轮询等待接口；用会话状态轮询补一个有限等待。
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const session = await nativeGetSession(serverId, sessionID).catch(() => null)
    const statusType = (session?.metadata as { mcode?: { statusType?: number } } | undefined)?.mcode?.statusType
    if (statusType !== 1) return
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

export async function nativeBackgroundSession(_serverId: string | undefined, _sessionID: string): Promise<void> {
  // mcode 没有前台工具转后台接口，忽略
}

export async function nativeRevertMessage(
  serverId: string | undefined,
  input: { sessionID: string; messageID: string },
): Promise<ApiSession> {
  try {
    await mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/rewind`), {
      method: 'POST',
      body: {
        user_message_id: input.messageID,
        client_request_id: clientRequestId(),
        rewind_turn_diff: true,
      },
    })
  } catch (error) {
    // OCC requestUndo 只在错误名为 SessionBusyError 时先 abort 再重试。
    if ((error as { status?: number } | null)?.status === 409) {
      const busy = new Error(error instanceof Error ? error.message : 'session busy')
      busy.name = 'SessionBusyError'
      throw busy
    }
    throw error
  }
  // 撤回/重编辑后旧轮次的审批请求已经失效，清理掉避免侧栏一直显示「等待你处理」。
  await cleanupMcodePendingForSession(serverId, input.sessionID)
  return nativeGetSession(serverId, input.sessionID)
}

export async function nativeUnrevertSession(serverId: string | undefined, sessionID: string): Promise<ApiSession> {
  // rewind 没有对应的 clear 接口，重新读取会话
  return nativeGetSession(serverId, sessionID)
}

export interface McodeForkOptions {
  canFork: boolean
  unavailableReason?: string
  suggestedTitle?: string
  nextForkOrdinal?: number
  sourceTitle?: string
  worktreeVisible: boolean
  worktreeEligible: boolean
  worktreeUnavailableReason?: string
  resolvedAssistantMessageID?: string
  historyRevision?: string
  displayRevision?: string
}

export async function nativeGetSessionForkOptions(
  serverId: string | undefined,
  input: { sessionID: string; assistantMessageID?: string },
): Promise<McodeForkOptions> {
  const params = new URLSearchParams()
  if (input.assistantMessageID) params.set('assistant_message_id', input.assistantMessageID)
  const qs = params.toString()
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/fork/options${qs ? `?${qs}` : ''}`),
  )
  return {
    canFork: res.canFork !== false && res.can_fork !== false,
    ...(str(res.unavailableReason) ?? str(res.unavailable_reason)
      ? { unavailableReason: str(res.unavailableReason) ?? str(res.unavailable_reason) }
      : {}),
    ...(str(res.suggestedTitle) ?? str(res.suggested_title)
      ? { suggestedTitle: str(res.suggestedTitle) ?? str(res.suggested_title) }
      : {}),
    ...(num(res.nextForkOrdinal) ?? num(res.next_fork_ordinal) !== undefined
      ? { nextForkOrdinal: num(res.nextForkOrdinal) ?? num(res.next_fork_ordinal) }
      : {}),
    ...(str(res.sourceTitle) ?? str(res.source_title)
      ? { sourceTitle: str(res.sourceTitle) ?? str(res.source_title) }
      : {}),
    worktreeVisible: res.worktreeVisible === true || res.worktree_visible === true,
    worktreeEligible: res.worktreeEligible === true || res.worktree_eligible === true,
    ...(str(res.worktreeUnavailableReason) ?? str(res.worktree_unavailable_reason)
      ? { worktreeUnavailableReason: str(res.worktreeUnavailableReason) ?? str(res.worktree_unavailable_reason) }
      : {}),
    ...(str(res.resolvedAssistantMessageId) ?? str(res.resolved_assistant_message_id)
      ? { resolvedAssistantMessageID: str(res.resolvedAssistantMessageId) ?? str(res.resolved_assistant_message_id) }
      : {}),
    ...(str(res.historyRevision) ?? str(res.history_revision)
      ? { historyRevision: str(res.historyRevision) ?? str(res.history_revision) }
      : {}),
    ...(str(res.displayRevision) ?? str(res.display_revision)
      ? { displayRevision: str(res.displayRevision) ?? str(res.display_revision) }
      : {}),
  }
}

export async function nativeForkSession(
  serverId: string | undefined,
  input: {
    sessionID: string
    messageID?: string
    title?: string
    useSuggestedTitle?: boolean
    createIsolatedWorktree?: boolean
  },
): Promise<ApiSession> {
  const forkAt = (assistantMessageID: string | undefined) =>
    mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/fork`),
      {
        method: 'POST',
        body: {
          client_request_id: clientRequestId(),
          use_suggested_title: input.useSuggestedTitle === true,
          create_isolated_worktree: input.createIsolatedWorktree === true,
          ...(input.title ? { title: input.title } : {}),
          ...(assistantMessageID ? { assistant_message_id: assistantMessageID } : {}),
        },
      },
    )
  try {
    const res = await forkAt(input.messageID)
    return adaptMcodeSession(res.session ?? res)
  } catch (error) {
    // mcode 的 fork 只能落在已持久化的 assistant 消息上。OCC 的「侧边对话」
    // 也可以从用户消息发起（opencode 语义是 fork before 该消息），直接传
    // 用户 msg_id 会得到 400 MESSAGE_BOUNDARY_INVALID。这里按消息顺序退化：
    // 用户消息 → 上一条 assistant（即该用户消息之前的完整上下文）；若它是
    // 首条消息则新建空会话，等价于从开头分叉。
    const status = (error as { status?: number } | null)?.status
    const message = error instanceof Error ? error.message : String(error)
    if (status !== 400 && !/MESSAGE_BOUNDARY_INVALID|persisted assistant/i.test(message)) throw error
    if (!input.messageID) throw error
    const page = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/message?limit=200`),
    )
    const messages = list(page.messages).map(rec)
    const index = messages.findIndex(item => (str(item.msg_id) ?? str(item.msgId)) === input.messageID)
    if (index < 0) throw error
    const targetRole = str(messages[index].role)
    if (targetRole !== 'user') throw error
    for (let i = index - 1; i >= 0; i--) {
      const candidate = messages[i]
      if (str(candidate.role) !== 'assistant') continue
      const candidateID = str(candidate.msg_id) ?? str(candidate.msgId)
      if (!candidateID) continue
      const res = await forkAt(candidateID)
      return adaptMcodeSession(res.session ?? res)
    }
    // 首条用户消息之前没有可挂靠的 assistant：新建同工作区空会话。
    const parent = await nativeGetSession(serverId, input.sessionID).catch(() => null)
    const created = await nativeCreateSession(serverId, {
      directory: parent?.directory,
      title: input.title ?? parent?.title ?? '',
    })
    return { ...created, parentID: input.sessionID, metadata: { ...(created.metadata ?? {}), mcodeForkFrom: input.sessionID } } as ApiSession
  }
}

export async function nativeCompactSession(serverId: string | undefined, sessionID: string): Promise<boolean> {
  let agent = MCODE_DEFAULT_AGENT
  try {
    const info = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(sessionID)}`),
    )
    const session = rec(info.session ?? info)
    agent = str(session.agent_name) ?? str(session.agentName) ?? agent
  } catch {
    // 读取失败时退回默认 agent
  }
  // 注意：`/session/:id/compress` 在 mcode 里是归档会话（archive），不是压缩上下文。
  await mcodeRequest(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(agent)}/session/${encodeURIComponent(sessionID)}/request-compaction`),
    {
      method: 'POST',
      body: {},
    },
  )
  return true
}

export async function nativeListChildSessions(serverId: string | undefined, parentID: string): Promise<ApiSession[]> {
  const result = await nativeListSessions(serverId, { parentID, rootsOnly: false, limit: 100 })
  return result.sessions.filter(s => s.parentID === parentID)
}

export async function nativeActiveSessions(serverId: string | undefined): Promise<Record<string, { type: 'busy' }>> {
  const sessions = await nativeListSessions(serverId, { limit: 200, rootsOnly: false })
  const map: Record<string, { type: 'busy' }> = {}
  for (const s of sessions.sessions) {
    const meta = (s.metadata as { mcode?: { statusType?: number } } | undefined)?.mcode
    if (meta?.statusType === 1) map[s.id] = { type: 'busy' }
  }
  return map
}

/** 单会话活动快照（比扫描整张会话列表轻量）：结构化 state / items，供 UI 细分运行与等待状态。 */
export async function nativeGetSessionActivity(
  serverId: string | undefined,
  sessionID: string,
): Promise<HarnessSessionActivity | null> {
  try {
    const res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(sessionID)}/activity`),
    )
    return adaptMcodeSessionActivity(res)
  } catch {
    return null
  }
}

export async function nativeReplyForm(
  serverId: string | undefined,
  input: { sessionID: string; formID: string; answer: Record<string, string | number | boolean | string[]> },
): Promise<void> {
  await mcodeRequest(
    serverId,
    withMcodeStreamScope(mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/message`)),
    {
      method: 'POST',
      body: { content: JSON.stringify(input.answer) },
    },
  )
}

export async function nativeCancelForm(_serverId: string | undefined, _input: { sessionID: string; formID: string }): Promise<void> {
  // mcode 没有 form 概念
}

export async function nativeListInbox(serverId: string | undefined, sessionID: string): Promise<unknown[]> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/queue`),
  )
  const items = list(res.items)
  return items.flatMap(item => {
    const queueItem = rec(item)
    const itemID = str(queueItem.item_id) ?? str(queueItem.itemId) ?? ''
    if (!itemID) return []
    const id = resolveMcodeQueueInboxID(serverId, sessionID, itemID)
    const content = str(queueItem.content) ?? ''
    const createdAt = num(queueItem.created_at) ?? num(queueItem.createdAt) ?? Date.now()
    return [
      {
        type: 'user',
        id,
        payload: { text: content },
        time: { created: createdAt },
      },
    ]
  })
}

export async function nativeCancelInbox(serverId: string | undefined, sessionID: string, inboxID: string): Promise<void> {
  let targetID = resolveMcodeQueueItemID(serverId, sessionID, inboxID) ?? inboxID
  try {
    const res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(sessionID)}/queue`),
    )
    for (const item of list(res.items)) {
      const queueItem = rec(item)
      const itemID = str(queueItem.item_id) ?? str(queueItem.itemId) ?? ''
      if (itemID && itemID === inboxID) {
        targetID = itemID
        break
      }
    }
  } catch {
    // 列表失败时直接按传入 id 删除
  }
  await mcodeRequest(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/queue/${encodeURIComponent(targetID)}`),
    { method: 'DELETE' },
  )
}

/** 按当前排队顺序提交 mcode 服务端队列重排；本地索引 id 先映射回队列 item_id。 */
export async function nativeReorderMcodeQueue(
  serverId: string | undefined,
  sessionID: string,
  orderedInboxIDs: string[],
): Promise<void> {
  if (orderedInboxIDs.length === 0) return
  const itemIDs = orderedInboxIDs.map(
    id => resolveMcodeQueueItemID(serverId, sessionID, id) ?? id,
  )
  await mcodeRequest(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/queue/reorder`),
    { method: 'POST', body: { item_ids: itemIDs } },
  )
}

export async function nativeGetSessionContext(serverId: string | undefined, sessionID: string): Promise<unknown[]> {
  const usageRes = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/usage`),
  ).catch(() => null)
  /**
   * mcode 的 `/usage` 已经按时间给出每条 assistant 请求的 token / cost，
   * 足够还原累计用量与最新上下文快照；不要再去翻 `/message` 全量原始消息
   * （大会话 7 页 ≈ 15MB，会拖慢首屏）。骨架回复的逐条用量由 summary 投影
   * 直接带回（见 mcode-bridge 的 reply.usage）。
   */
  const rows = list(usageRes?.rows)
    .map((item, index) => ({ item: rec(item), index }))
    .sort((a, b) => {
      const ta = num(a.item.ts) ?? num(a.item.timestamp) ?? 0
      const tb = num(b.item.ts) ?? num(b.item.timestamp) ?? 0
      return ta - tb || a.index - b.index
    })
  const snapshots: unknown[] = []
  for (const { item: row } of rows) {
    const tokens: TokenUsage = {
      input: num(row.input_tokens) ?? num(row.inputTokens) ?? 0,
      output: num(row.output_tokens) ?? num(row.outputTokens) ?? 0,
      reasoning: num(row.reasoning_tokens) ?? num(row.reasoningTokens) ?? 0,
      cache: {
        read: num(row.cache_read_tokens) ?? num(row.cacheReadTokens) ?? 0,
        write: num(row.cache_write_tokens) ?? num(row.cacheWriteTokens) ?? 0,
      },
    }
    const ts = num(row.ts) ?? num(row.timestamp)
    snapshots.push({
      type: 'assistant',
      tokens,
      cost: num(row.cost_usd) ?? num(row.cost) ?? 0,
      ...(ts != null ? { time: { created: ts } } : {}),
    })
  }
  const summary = rec(usageRes?.summary)
  if (Object.keys(summary).length > 0) {
    const tokens: TokenUsage = {
      input: num(summary.input_tokens) ?? num(summary.inputTokens) ?? 0,
      output: num(summary.output_tokens) ?? num(summary.outputTokens) ?? 0,
      reasoning: num(summary.reasoning_tokens) ?? num(summary.reasoningTokens) ?? 0,
      cache: {
        read: num(summary.cache_read_tokens) ?? num(summary.cacheReadTokens) ?? 0,
        write: num(summary.cache_write_tokens) ?? num(summary.cacheWriteTokens) ?? 0,
      },
    }
    snapshots.push({
      type: 'summary',
      tokens,
      cost: num(summary.cost_usd) ?? num(summary.cost) ?? 0,
    })
  }
  return snapshots
}

async function collectMcodePromptText(
  serverId: string | undefined,
  sessionID: string,
  body: Record<string, unknown>,
): Promise<string> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const base = serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
  // SSE 生成可能超过普通请求的 30s 超时，给单独的 3 分钟上限并在结束时清理。
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(new Error('mcode generate timed out')), 180_000)
  try {
    const response = await trackedFetch(
      `${base}${withMcodeStreamScope(mcodeApi(`/session/${encodeURIComponent(sessionID)}/message`))}`,
      {
        method: 'POST',
        headers: {
          Accept: 'text/event-stream',
          'Content-Type': 'application/json',
          ...buildHeaders(sid),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
      getApiRequestGeneration(),
    )
    if (!response.ok || !response.body) {
      throw new Error(`mcode generate failed: HTTP ${response.status}`)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    const handleData = (data: string) => {
      for (const frame of parseMcodeSessionStreamChunk(data)) {
        const dataText = frame.dataJson
        if (!dataText) continue
        let parsed: Record<string, unknown>
        try {
          parsed = rec(JSON.parse(dataText))
        } catch {
          continue
        }
        const type = num(parsed.type) ?? str(parsed.type)
        if (type !== 2 && type !== '2') continue
        const raw = rec(parsed.agent_message ?? parsed.agentMessage)
        if (str(raw.role) !== 'assistant') continue
        const content = str(raw.msg_content) ?? str(raw.msgContent)
        if (content) text = content
      }
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '')
        buffer = buffer.slice(idx + 1)
        if (line.startsWith('data:')) handleData(line.slice(5).trim())
      }
    }
    return text
  } finally {
    clearTimeout(timeoutId)
  }
}

async function generateWithTempSession(
  serverId: string | undefined,
  input: {
    prompt: string
    workspace?: string
    model?: { provider_id: string; model_id: string }
  },
): Promise<string> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(MCODE_DEFAULT_AGENT)}/session`),
    {
      method: 'POST',
      body: {
        title: '',
        workspace_dir: input.workspace ?? '',
        ...(input.model ? { model: input.model } : {}),
      },
    },
  )
  const temp = adaptMcodeSession(res.session ?? res)
  if (!temp.id) throw new Error('mcode temp session creation failed')
  markEphemeralSession(temp.id)
  try {
    const text = await collectMcodePromptText(serverId, temp.id, {
      content: input.prompt,
      ...(input.model ? { model: input.model } : {}),
    })
    if (!text) throw new Error('mcode generate returned empty text')
    return text
  } finally {
    await mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(temp.id)}`), { method: 'DELETE' }).catch(
      () => {},
    )
    unmarkEphemeralSession(temp.id)
  }
}

export async function nativeGenerateSessionText(
  serverId: string | undefined,
  input: { sessionID: string; prompt: string },
): Promise<string> {
  const session = await nativeGetSession(serverId, input.sessionID).catch(() => null)
  const model = session?.model as { providerID?: string; id?: string; modelID?: string } | undefined
  const modelID = model?.modelID ?? model?.id
  const modelPayload =
    model?.providerID && modelID
      ? { provider_id: model.providerID, model_id: modelID }
      : undefined
  return generateWithTempSession(serverId, {
    prompt: input.prompt,
    workspace: session?.directory ?? '',
    model: modelPayload,
  })
}

export async function nativeViewSession(_serverId: string | undefined, _input: { sessionID: string; idle: number }): Promise<boolean> {
  return true
}

// ============================================
// Message
// ============================================

function extractMcodePromptPayload(parts: unknown[]): {
  content: string
  attachments: Array<Record<string, unknown>>
} {
  const textChunks: string[] = []
  const attachments: Array<Record<string, unknown>> = []
  for (const raw of parts) {
    const p = rec(raw)
    if (str(p.type) === 'text' && str(p.text)) textChunks.push(str(p.text)!)
    else if (str(p.type) === 'file') {
      const url = str(p.url)
      if (url && url.startsWith('data:')) {
        const match = /^data:([^;]+);base64,(.*)$/.exec(url)
        if (match) {
          const mime = str(p.mime) ?? match[1]
          const fileName = str(p.filename) ?? 'attachment'
          attachments.push({
            meta: {
              attachment_type: mime.startsWith('image/') ? 1 : 2,
              file_name: fileName,
              mime_type: mime,
              size_bytes: Math.floor((match[2].length * 3) / 4),
            },
            local: { data_url: url },
          })
        }
      }
    }
  }
  return { content: textChunks.join('\n'), attachments }
}


export interface McodeEditMessageResult {
  rewound: boolean
  turnId?: string
  userMessageId?: string
  deletedMessageIds: string[]
  displayRevision?: string
  historyRevision?: string
}

export async function nativeEditSessionMessage(
  serverId: string | undefined,
  input: {
    sessionID: string
    userMessageID: string
    parts?: unknown[]
    content?: string
    rewindTurnDiff?: boolean
  },
): Promise<McodeEditMessageResult> {
  const payload = extractMcodePromptPayload(input.parts ?? [])
  const content = input.content ?? payload.content
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/message/edit`),
    {
      method: 'POST',
      body: {
        client_request_id: clientRequestId(),
        user_message_id: input.userMessageID,
        content,
        ...(payload.attachments.length > 0 ? { attachments: payload.attachments } : {}),
        ...(input.rewindTurnDiff === true ? { rewind_turn_diff: true } : {}),
      },
    },
  )
  const result = rec(res.result ?? res)
  const deleted = result.deletedMessageIds ?? result.deleted_message_ids
  return {
    rewound: result.rewound !== false,
    ...(str(result.turnId) ?? str(result.turn_id)
      ? { turnId: str(result.turnId) ?? str(result.turn_id) }
      : {}),
    ...(str(result.userMessageId) ?? str(result.user_message_id)
      ? { userMessageId: str(result.userMessageId) ?? str(result.user_message_id) }
      : {}),
    deletedMessageIds: Array.isArray(deleted) ? deleted.map(item => String(item)) : [],
    ...(str(result.displayRevision) ?? str(result.display_revision)
      ? { displayRevision: str(result.displayRevision) ?? str(result.display_revision) }
      : {}),
    ...(str(result.historyRevision) ?? str(result.history_revision)
      ? { historyRevision: str(result.historyRevision) ?? str(result.history_revision) }
      : {}),
  }
}

export async function nativePrompt(
  serverId: string | undefined,
  input: {
    sessionID: string
    parts?: unknown[]
    model?: { providerID: string; modelID: string; variant?: string }
    variant?: string
    agent?: string
    messageID?: string
    delivery?: 'steer' | 'queue'
    clientIntent?: string
    skipAgentSwitch?: boolean
    skipModelSwitch?: boolean
  },
): Promise<unknown> {
  const { content, attachments } = extractMcodePromptPayload(input.parts ?? [])
  const variant = input.model?.variant ?? input.variant
  // mcode 的思维档位放在 model.thinking.effort；none/off 走 reasoning=false。
  const effort = variant && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(variant) ? variant : undefined
  const thinkingOff = variant === 'none' || variant === 'off'
  const model = input.model
    ? {
        provider_id: input.model.providerID,
        model_id: input.model.modelID,
        ...(effort
          ? { thinking: { effort } }
          : thinkingOff
            ? { reasoning: false, variant: '' }
            : variant
              ? { variant }
              : {}),
      }
    : undefined
  const body: Record<string, unknown> = { content }
  if (model) body.model = model
  if (attachments.length > 0) body.attachments = attachments
  if (input.clientIntent) body.client_intent = input.clientIntent
  if (input.delivery === 'queue') {
    return mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/queue`), {
      method: 'POST',
      body: { ...body, client_request_id: input.messageID },
    })
  }
  // mcode 的 POST /message 是 SSE 流式响应：立即返回，后台读取完整事件流并广播。
  const sid = serverId ?? serverStore.getActiveServerId()
  // POST /message 是 SSE 流式响应：等首个响应头确认发送成功后，后台读取完整事件流。
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const settle = (error?: Error) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve()
    }
    void readMcodeMessageStream(sid, input.sessionID, body as Record<string, unknown>, settle).catch(error => {
      settle(error instanceof Error ? error : new Error(String(error)))
    })
  })
  return undefined
}

const MCODE_STREAM_RESUME_LIMIT = 20

function mcodeStreamSleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * 流在收到终态前断开（常见于长工具等待期间反向代理读超时、连接抖动）时，
 * 带最后一个 cursor 调 `/session/:id/resume` 续传，而不是让界面停在旧快照。
 * 连续无进展的 resume 视为本次轮次已结束，主动按会话状态兜底收尾。
 */
async function settleMcodeStreamIfIdle(
  serverId: string,
  sessionID: string,
  generation: number,
): Promise<boolean> {
  try {
    // 单会话 activity 比拉整张会话列表便宜；失败时回退旧的列表检查。
    const activity = await nativeGetSessionActivity(serverId, sessionID)
    if (generation !== getApiRequestGeneration()) return true
    if (activity) {
      if (activity.state !== 0) return false
      emitMcodeSessionStream(
        serverId,
        sessionID,
        [{ dataJson: JSON.stringify({ type: 'session_status', session_status: { type: 'finished' } }) }],
        sessionDirectory(serverId, sessionID),
      )
      return true
    }
    const active = await nativeActiveSessions(serverId)
    if (generation !== getApiRequestGeneration()) return true
    if (active[sessionID]) return false
    emitMcodeSessionStream(
      serverId,
      sessionID,
      [{ dataJson: JSON.stringify({ type: 'session_status', session_status: { type: 'finished' } }) }],
      sessionDirectory(serverId, sessionID),
    )
    return true
  } catch {
    // 保底失败不影响下一轮重连/刷新；返回 true 结束当前读取循环
    return true
  }
}

// ============================================
// 会话观察流（/resume 无 cursor）
// ============================================
//
// mcode 的正文与工具进度只走「发起消息的那条 POST /message SSE」，
// 全局 /events 只有 session.start/finish 等元事件。于是刷新页面、切到
// 另一个标签页/设备，或由其它客户端发起一轮时，本端只能靠手动刷新看到
// 新内容。`POST /session/:id/resume` 带空 body 会作为纯观察者接入当前
// 正在运行的流（不重放历史），只接收后续帧。
//
// 同一个会话同时只保留一个本地流：本端发起的 /message 流优先；观察流
// 在本端发送时主动让位，避免同一帧被两条流各应用一次（正文 delta 会翻倍）。

interface McodeStreamSlot {
  subscribers: number
  localStreams: number
  observerAbort?: AbortController
  observerRunning?: boolean
}

const mcodeStreamSlots = new Map<string, McodeStreamSlot>()
const mcodeLocalStreamActivityAt = new Map<string, number>()
const mcodeStreamTerminalAt = new Map<string, number>()

function streamSlotKey(serverId: string, sessionID: string): string {
  return `${serverId}::${sessionID}`
}

function getStreamSlot(serverId: string, sessionID: string): McodeStreamSlot {
  const key = streamSlotKey(serverId, sessionID)
  let slot = mcodeStreamSlots.get(key)
  if (!slot) {
    slot = { subscribers: 0, localStreams: 0 }
    mcodeStreamSlots.set(key, slot)
  }
  return slot
}

function cleanupStreamSlot(serverId: string, sessionID: string): void {
  const key = streamSlotKey(serverId, sessionID)
  const slot = mcodeStreamSlots.get(key)
  if (!slot) return
  if (slot.subscribers <= 0 && slot.localStreams <= 0 && !slot.observerRunning) {
    mcodeStreamSlots.delete(key)
  }
}

function stopMcodeObserver(slot: McodeStreamSlot): void {
  const abort = slot.observerAbort
  slot.observerAbort = undefined
  if (abort) {
    try {
      abort.abort()
    } catch {
      // ignore
    }
  }
}

function maybeStartMcodeObserver(serverId: string, sessionID: string, slot: McodeStreamSlot): void {
  if (slot.observerRunning || slot.localStreams > 0 || slot.subscribers <= 0) return
  slot.observerRunning = true
  void runMcodeObserver(serverId, sessionID, slot).finally(() => {
    slot.observerRunning = false
    cleanupStreamSlot(serverId, sessionID)
  })
}

async function runMcodeObserver(serverId: string, sessionID: string, slot: McodeStreamSlot): Promise<void> {
  const generation = getApiRequestGeneration()
  const base = serverStore.getServerBaseUrl(serverId).replace(/\/+$/, '')
  const headers = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    ...buildHeaders(serverId),
  }
  let lastCursor: string | undefined
  let failures = 0
  while (!slot.observerAbort?.signal.aborted && slot.subscribers > 0 && slot.localStreams === 0) {
    if (generation !== getApiRequestGeneration()) return
    const controller = new AbortController()
    slot.observerAbort = controller
    const url = `${base}${withMcodeStreamScope(mcodeApi(`/session/${encodeURIComponent(sessionID)}/resume`))}`
    const payload = lastCursor ? { after_cursor: lastCursor } : {}
    let finished = false
    let ok = false
    try {
      const response = await trackedFetch(
        url,
        { method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal },
        generation,
      )
      if (response.ok && response.body) {
        ok = true
        failures = 0
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        const emitData = (data: string) => {
          const trimmed = data.trim()
          if (!trimmed) return
          if (trimmed === '[DONE]') {
            finished = true
            markMcodeStreamTerminal(serverId, sessionID)
            return
          }
          const frames = parseMcodeSessionStreamChunk(trimmed)
          if (frames.length === 0) return
          let terminalSeen = false
          for (const frame of frames) {
            if (frame.cursor) lastCursor = frame.cursor
            if (isMcodeStreamTerminalFrame(frame)) {
              finished = true
              terminalSeen = true
            }
          }
          if (terminalSeen) markMcodeStreamTerminal(serverId, sessionID)
          // 观察流同样可靠收到了这一帧：idle 时据此信任本地完整度，避免多余快照回拉拖慢最终回复显示
          markMcodeLocalStreamActivity(serverId, sessionID)
          try {
            emitMcodeSessionStream(serverId, sessionID, frames, sessionDirectory(serverId, sessionID))
          } catch {
            // 单帧回调异常不能打断观察流
          }
        }
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, '')
            buffer = buffer.slice(idx + 1)
            if (line.startsWith(':')) continue
            if (line.startsWith('data:')) emitData(line.slice(5).trim())
          }
          // 收到终态帧后立即结束读取，避免服务端保持连接时 observer 卡在 read() 上
          if (finished) {
            void reader.cancel().catch(() => {})
            break
          }
        }
        if (!finished && buffer.startsWith('data:')) emitData(buffer.slice(5).trim())
      } else {
        // 会话已结束或不存在时 resume 不会给流，直接退出等待下次订阅。
        if (response.status === 404) return
      }
    } catch {
      if (controller.signal.aborted || generation !== getApiRequestGeneration()) return
    } finally {
      if (slot.observerAbort === controller) slot.observerAbort = undefined
    }
    if (finished) return
    if (slot.observerAbort?.signal.aborted || slot.subscribers <= 0 || slot.localStreams > 0) return
    failures += 1
    if (!ok && failures > MCODE_STREAM_RESUME_LIMIT) {
      // 仍有订阅者时不永久放弃：网络恢复/应用回到前台后继续尝试续传。
      await mcodeStreamSleep(3000)
      continue
    }
    const delay = ok ? 250 : Math.min(500 * failures, 3000)
    await mcodeStreamSleep(delay)
  }
}

/**
 * 订阅 mcode 会话的实时流（供当前打开的会话在非本端发送/刷新续看时使用）。
 * 返回取消订阅函数。
 */
/**
 * 本端是否正在跑该会话的 POST /message 本地流。
 *
 * 本端发起的轮次由本地流可靠接收终态，结束时可跳过强制回拉；
 * 其它端发起的轮次没有本地流，必须在状态变化时回拉服务端快照对齐。
 */
function markMcodeStreamTerminal(serverId: string, sessionID: string): void {
  const key = streamSlotKey(serverId, sessionID)
  mcodeStreamTerminalAt.set(key, Date.now())
  while (mcodeStreamTerminalAt.size > 200) {
    const oldest = mcodeStreamTerminalAt.keys().next().value
    if (oldest === undefined) break
    mcodeStreamTerminalAt.delete(oldest)
  }
}

/**
 * 本端（或观察流）最近是否收到过正常的终态帧（turn-terminal / session_status terminal / [DONE]）。
 * 用于区分「流正常收尾但最终消息缺 finish 标记」与「流被断开、仍需回拉快照」。
 */
export function wasMcodeLocalStreamTerminalRecently(
  serverId: string,
  sessionID: string,
  withinMs = 15_000,
): boolean {
  const at = mcodeStreamTerminalAt.get(streamSlotKey(serverId, sessionID))
  return at != null && Date.now() - at <= withinMs
}

export function isMcodeLocalStreamActive(serverId: string, sessionID: string): boolean {
  return (mcodeStreamSlots.get(streamSlotKey(serverId, sessionID))?.localStreams ?? 0) > 0
}

/**
 * 本端本地流最近是否仍在该会话上活动过（含刚结束的一小段时间）。
 *
 * idle 事件往往晚于流终态帧到达：此时 `isMcodeLocalStreamActive` 已经是 false，
 * 但这一轮确实由本端本地流完整接收（最终回复帧已落地）。如果仅凭「流不活跃」
 * 就强制回拉快照，会在收尾瞬间用可能滞后的快照覆盖刚显示的最终回复，表现为
 * 「最终回复先正常显示、随即丢失、过一会儿又出现」。
 */
export function wasMcodeLocalStreamActiveRecently(
  serverId: string,
  sessionID: string,
  withinMs = 15_000,
): boolean {
  const at = mcodeLocalStreamActivityAt.get(streamSlotKey(serverId, sessionID))
  return at != null && Date.now() - at <= withinMs
}

function markMcodeLocalStreamActivity(serverId: string, sessionID: string): void {
  const key = streamSlotKey(serverId, sessionID)
  mcodeLocalStreamActivityAt.set(key, Date.now())
  while (mcodeLocalStreamActivityAt.size > 200) {
    const oldest = mcodeLocalStreamActivityAt.keys().next().value
    if (oldest === undefined) break
    mcodeLocalStreamActivityAt.delete(oldest)
  }
}

export function ensureMcodeSessionObserver(serverId: string, sessionID: string): () => void {
  const slot = getStreamSlot(serverId, sessionID)
  slot.subscribers += 1
  maybeStartMcodeObserver(serverId, sessionID, slot)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    slot.subscribers -= 1
    if (slot.subscribers <= 0) {
      stopMcodeObserver(slot)
      cleanupStreamSlot(serverId, sessionID)
    }
  }
}

async function readMcodeMessageStream(
  serverId: string,
  sessionID: string,
  body: Record<string, unknown>,
  onFirstResponse?: (error?: Error) => void,
): Promise<void> {
  const slot = getStreamSlot(serverId, sessionID)
  slot.localStreams += 1
  // 本端发送流与观察流二选一，避免同一帧被应用两次（正文 delta 翻倍）。
  stopMcodeObserver(slot)
  try {
    await readMcodeMessageStreamLoop(serverId, sessionID, body, onFirstResponse)
  } catch (error) {
    onFirstResponse?.(error instanceof Error ? error : new Error(String(error)))
  } finally {
    markMcodeLocalStreamActivity(serverId, sessionID)
    slot.localStreams = Math.max(0, slot.localStreams - 1)
    if (slot.localStreams === 0 && slot.subscribers > 0) {
      maybeStartMcodeObserver(serverId, sessionID, slot)
    }
    cleanupStreamSlot(serverId, sessionID)
  }
}

async function readMcodeMessageStreamLoop(
  serverId: string,
  sessionID: string,
  body: Record<string, unknown>,
  onFirstResponse?: (error?: Error) => void,
): Promise<void> {
  const generation = getApiRequestGeneration()
  const base = serverStore.getServerBaseUrl(serverId).replace(/\/+$/, '')
  const headers = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    ...buildHeaders(serverId),
  }
  let lastCursor: string | undefined
  let finished = false
  let first = true
  let transportFailures = 0
  let noProgress = 0

  while (!finished) {
    if (generation !== getApiRequestGeneration()) return
    const action = first ? 'message' : 'resume'
    const url = `${base}${withMcodeStreamScope(
      mcodeApi(`/session/${encodeURIComponent(sessionID)}/${action}`),
    )}`
    const payload = first ? body : { after_cursor: lastCursor }
    let streamOk = false
    let advanced = false
    let emittedAny = false
    let forceResume = false
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
    const streamController = new AbortController()
    // 移动端切后台 / 断网时 fetch 流可能被冻结或静默半开，回到前台/联网后
    // 主动断开旧流并用 cursor 走 resume 续传，而不是停在旧快照等用户刷新。
    const requestResume = () => {
      if (finished || forceResume) return
      // 首次请求尚未拿到响应头时不能打断发送，等 reader 建立后再走续传。
      if (first && !activeReader) return
      forceResume = true
      streamController.abort()
      void activeReader?.cancel().catch(() => {})
    }
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') requestResume()
    }
    const onOnline = () => requestResume()
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
    if (typeof window !== 'undefined') window.addEventListener('online', onOnline)
    try {
      const response = await trackedFetch(
        url,
        { method: 'POST', headers, body: JSON.stringify(payload), signal: streamController.signal },
        generation,
      )
      if (first) {
        if (!response.ok) {
          const text = await response.text().catch(() => '')
          let detail = ''
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>
            detail =
              (typeof parsed.error === 'string' && parsed.error) ||
              (typeof parsed.message === 'string' && parsed.message) ||
              ''
          } catch {
            detail = text.slice(0, 200)
          }
          onFirstResponse?.(
            new Error(detail || `mcode message request failed: HTTP ${response.status}`),
          )
          return
        }
        onFirstResponse?.()
      }
      if (response.ok && response.body) {
        streamOk = true
        const reader = response.body.getReader()
        activeReader = reader
        const decoder = new TextDecoder()
        let buffer = ''
        const emitData = (data: string) => {
          const trimmed = data.trim()
          if (!trimmed) return
          if (trimmed === '[DONE]') {
            finished = true
            markMcodeStreamTerminal(serverId, sessionID)
            return
          }
          const frames = parseMcodeSessionStreamChunk(trimmed)
          if (frames.length === 0) return
          let terminalSeen = false
          for (const frame of frames) {
            if (frame.cursor) {
              if (frame.cursor !== lastCursor) advanced = true
              lastCursor = frame.cursor
            }
            if (isMcodeStreamTerminalFrame(frame)) {
              finished = true
              terminalSeen = true
            }
          }
          if (terminalSeen) markMcodeStreamTerminal(serverId, sessionID)
          markMcodeLocalStreamActivity(serverId, sessionID)
          try {
            emitMcodeSessionStream(serverId, sessionID, frames, sessionDirectory(serverId, sessionID))
          } catch {
            // 单帧回调异常不能让整条消息流停读
          }
          emittedAny = true
        }
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, '')
            buffer = buffer.slice(idx + 1)
            if (line.startsWith(':')) continue
            if (line.startsWith('data:')) emitData(line.slice(5).trim())
          }
          // 终态已在当前批帧里应用；主动结束读取，不再等服务端关闭连接
          if (finished) {
            void reader.cancel().catch(() => {})
            break
          }
        }
        if (!finished && buffer.startsWith('data:')) emitData(buffer.slice(5).trim())
      }
    } catch (error) {
      if (generation !== getApiRequestGeneration()) {
        onFirstResponse?.(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (isAbortError(error) && !forceResume) {
        onFirstResponse?.(error instanceof Error ? error : new Error(String(error)))
        return
      }
    } finally {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline)
      activeReader = null
    }
    if (finished) return
    // 流在收到终态前结束/报错：没有 cursor 无法续传，保持旧行为直接退出
    if (!lastCursor) return
    first = false
    if (streamOk) {
      transportFailures = 0
    } else {
      transportFailures += 1
      if (transportFailures > MCODE_STREAM_RESUME_LIMIT) {
        const settled = await settleMcodeStreamIfIdle(serverId, sessionID, generation)
        if (settled) return
        transportFailures = 0
        await mcodeStreamSleep(3000)
        continue
      }
    }
    if (advanced || emittedAny) noProgress = 0
    else noProgress += 1
    if (noProgress >= 3) {
      // 连续空 resume 时先确认会话是否仍在运行：仍在运行就继续重试，
      // 不能直接退出把界面永久停在旧快照（刷新才恢复正常）。
      const settled = await settleMcodeStreamIfIdle(serverId, sessionID, generation)
      if (settled) return
      noProgress = 0
      await mcodeStreamSleep(1000)
      continue
    }
    const delay = transportFailures > 0 ? Math.min(250 * transportFailures, 3000) : 150
    await mcodeStreamSleep(delay)
  }
}

function sessionDirectory(_serverId: string, _sessionID: string): string | undefined {
  return undefined
}

export async function nativeListMessages(
  serverId: string | undefined,
  input: {
    sessionID: string
    limit?: number
    cursor?: string
    order?: 'desc'
    headers?: Record<string, string>
    timeoutMs?: number
  },
): Promise<{
  messages: ApiMessageWithParts[]
  nextCursor?: string
  prevCursor?: string
  compactedAt?: number
  compaction?: unknown
  compactions: unknown[]
  idle?: unknown
  config: { model?: unknown; agent?: unknown }
}> {
  const params = new URLSearchParams()
  params.set('limit', String(input.limit ?? 50))
  if (input.cursor) params.set('before', input.cursor)
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let signal: AbortSignal | undefined
  if (input.timeoutMs != null && input.timeoutMs > 0) {
    const controller = new AbortController()
    timeoutId = setTimeout(() => controller.abort(new Error('mcode message request timed out')), input.timeoutMs)
    signal = controller.signal
  }
  let res: Record<string, unknown>
  try {
    res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/message?${params.toString()}`),
      {
        ...(signal ? { signal } : {}),
        ...(input.headers ? { headers: input.headers } : {}),
      },
    )
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId)
  }
  const rawMessages = list(res.messages)
  const isCompaction = (item: unknown): boolean => {
    const m = rec(item)
    const id = str(m.msg_id) ?? str(m.msgId) ?? ''
    return str(m.kind) === 'compaction' || str(m.type) === 'compaction' || id.startsWith('compaction-')
  }
  const compactions: CompactionRow[] = rawMessages.flatMap(item => {
    if (!isCompaction(item)) return []
    const m = rec(item)
    const id = str(m.msg_id) ?? str(m.msgId) ?? ''
    const at = num(m.timestamp) ?? num(m.created_at) ?? 0
    if (!id || at <= 0) return []
    return [
      {
        id,
        at,
        status: 'completed' as const,
        summaryChars: 0,
      },
    ]
  })
  compactions.sort((a, b) => a.at - b.at)
  const messages = rawMessages.flatMap(item => {
    if (isCompaction(item)) return []
    const adapted = adaptMcodeMessage(item, input.sessionID)
    if (!adapted) return []
    return [adapted]
  })
  const hasMore = res.has_more === true || res.hasMore === true
  const lastCompaction = compactions[compactions.length - 1]
  // live 实测：next_cursor = 本页最老消息 id（下一页的 before 游标），
  // last_msg_id = 本页最新消息 id。绝不能拿 last_msg_id 当游标，否则下一页原地死循环。
  const nextCursor =
    str(res.next_cursor) ??
    str(res.nextCursor) ??
    (hasMore
      ? str(rec(rawMessages[0]).msg_id) ??
        str(rec(rawMessages[0]).msgId) ??
        rawMessages.length > 0
          ? messages[0]?.info.id
          : undefined
      : undefined)
  return {
    messages,
    nextCursor,
    ...(lastCompaction
      ? {
          compactedAt: lastCompaction.at,
          compaction: {
            at: lastCompaction.at,
            id: lastCompaction.id,
            summaryChars: lastCompaction.summaryChars,
            recentChars: 0,
          },
        }
      : {}),
    compactions,
    config: {},
  }
}

// ============================================
// Agent / Models / Config
// ============================================

export async function nativeListAgentsRaw(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent'))
}

export async function nativeListAgents(serverId: string | undefined): Promise<ApiAgent[]> {
  const res = await nativeListAgentsRaw(serverId)
  const agents = list(res.agents ?? res.data)
  return agents.map(raw => {
    const a = rec(raw)
    return {
      name: str(a.name) ?? '',
      description: str(a.display_name) ?? str(a.displayName),
      mode: 'all',
      hidden: a.show_in_agent_list === false,
      permission: [],
      options: {},
    } as unknown as ApiAgent
  })
}

export async function nativeGetProviders(serverId: string | undefined): Promise<ProvidersResponse> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/models/list'))
  return adaptMcodeProviders(res) as unknown as ProvidersResponse
}

export function adaptMcodeModelsForClient(serverId: string | undefined): Promise<ProvidersResponse> {
  return nativeGetProviders(serverId)
}

export { adaptMcodeModels }

// ============================================
// 扩展能力：文件 / Git / 权限 / 提问 / 项目 / 扩展
// ============================================

import {
  adaptMcodeFileEntries,
  adaptMcodeDiffs,
  adaptMcodeFileStatus,
  adaptMcodePermissionRequests,
  adaptMcodeQuestionRequests,
  adaptMcodeSkills,
  adaptMcodePlugins,
  adaptMcodeMcpStatus,
  adaptMcodeProjects,
  adaptMcodeProjectSessions,
} from './adapt'

function workspaceOfInput(directory?: string): string {
  return directory || ''
}

export async function nativeSessionDiff(
  serverId: string | undefined,
  input: { sessionID: string; directory?: string },
): Promise<ReturnType<typeof adaptMcodeDiffs>> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/diff`),
  )
  return adaptMcodeDiffs(res)
}

export async function nativeTurnDiff(
  serverId: string | undefined,
  input: { sessionID: string; directory?: string },
): Promise<ReturnType<typeof adaptMcodeDiffs>> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/turn-diff`),
  )
  return adaptMcodeDiffs(res)
}

export async function nativeSessionQueue(
  serverId: string | undefined,
  input: {
    sessionID: string
    action: 'list' | 'enqueue' | 'cancel' | 'reorder' | 'steer'
    body?: Record<string, unknown>
    itemID?: string
  },
): Promise<unknown> {
  const base = `/session/${encodeURIComponent(input.sessionID)}/queue`
  switch (input.action) {
    case 'list':
      return mcodeRequest(serverId, mcodeApi(base))
    case 'enqueue':
      return mcodeRequest(serverId, mcodeApi(base), { method: 'POST', body: input.body ?? {} })
    case 'cancel':
      if (!input.itemID) return undefined
      return mcodeRequest(serverId, mcodeApi(`${base}/${encodeURIComponent(input.itemID)}`), {
        method: 'DELETE',
      })
    case 'reorder':
      return mcodeRequest(serverId, mcodeApi(`${base}/reorder`), { method: 'POST', body: input.body ?? {} })
    case 'steer':
      return mcodeRequest(serverId, mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/steer`), {
        method: 'POST',
        body: input.body ?? {},
      })
  }
}

export async function nativeListWorkspaceFiles(
  serverId: string | undefined,
  input: { directory?: string; path?: string },
): Promise<ReturnType<typeof adaptMcodeFileEntries>> {
  const params = new URLSearchParams()
  params.set('workspace', workspaceOfInput(input.directory))
  if (input.path) params.set('path', input.path)
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/tree?${params.toString()}`))
  return adaptMcodeFileEntries(res.entries, workspaceOfInput(input.directory), input.path ?? '')
}

export async function nativeReadWorkspaceFile(
  serverId: string | undefined,
  input: { directory?: string; path: string },
): Promise<unknown> {
  const params = new URLSearchParams()
  params.set('workspace', workspaceOfInput(input.directory))
  params.set('path', input.path)
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/content?${params.toString()}`))
  const type = str(res.type) === 'binary' ? 'binary' : 'text'
  return {
    type,
    content: str(res.content) ?? '',
    ...(str(res.encoding) ? { encoding: str(res.encoding) } : {}),
    ...(str(res.mimeType) ?? str(res.mime_type)
      ? { mimeType: str(res.mimeType) ?? str(res.mime_type) }
      : {}),
  }
}

export async function nativeSaveWorkspaceFile(
  serverId: string | undefined,
  input: { directory?: string; path: string; content: string },
): Promise<void> {
  await mcodeRequest(serverId, mcodeApi('/file/save'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory), path: input.path, content: input.content },
  })
}

export async function nativeSearchWorkspaceFiles(
  serverId: string | undefined,
  input: { directory?: string; query: string; limit?: number },
): Promise<string[]> {
  const params = new URLSearchParams()
  params.set('workspace', workspaceOfInput(input.directory))
  params.set('query', input.query)
  if (input.limit) params.set('limit', String(input.limit))
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/search?${params.toString()}`))
  const paths = res.paths ?? res.files ?? res.results
  return Array.isArray(paths)
    ? paths.flatMap(item =>
        typeof item === 'string' ? [item] : [str(rec(item).path) ?? str(rec(item).file) ?? ''],
      ).filter(Boolean)
    : []
}

export async function nativeGetWorkspaceFileStatus(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<ReturnType<typeof adaptMcodeFileStatus>> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/status?${params.toString()}`))
  return adaptMcodeFileStatus(res)
}

export async function nativeGetWorkspaceFileDiffs(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<ReturnType<typeof adaptMcodeDiffs>> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/diffs?${params.toString()}`))
  return adaptMcodeDiffs(res)
}

export async function nativeGetGitInfo(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  const workspace = workspaceOfInput(input.directory)
  const params = new URLSearchParams({ workspace })
  // 请求失败必须向上抛：以前 catch 后返回 provider undefined，与「目录不是 git 仓库」不可区分。
  const meta = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/file/git/metadata?${params.toString()}`),
  )
  const branch = str(meta.branch) ?? str(meta.current) ?? ''
  return {
    provider: meta.is_git_repo !== false ? 'git' : undefined,
    branch,
    default_branch: str(meta.default_branch) ?? str(meta.defaultBranch) ?? branch,
    ahead: num(meta.ahead) ?? 0,
    behind: num(meta.behind) ?? 0,
    has_upstream: meta.has_upstream ?? false,
    has_remote: meta.has_remote ?? false,
    is_worktree: meta.is_worktree ?? false,
  }
}

export async function nativeGetGitDiff(
  serverId: string | undefined,
  input: { mode: string; directory?: string },
): Promise<ReturnType<typeof adaptMcodeDiffs>> {
  const workspace = workspaceOfInput(input.directory)
  const params = new URLSearchParams({ workspace, scope: 'all' })
  // mcode 只提供工作区 diff（HEAD → 工作树）；没有 branch/committed 基线 diff 端点。
  // 其它 mode 只能降级为工作区 diff，但要打出明确警告，别让上层误以为拿到了 branch diff。
  const normalizedMode = (input.mode ?? '').toLowerCase()
  if (normalizedMode && !['worktree', 'working', 'all', 'workspace'].includes(normalizedMode)) {
    console.warn(`[mcode] git diff mode "${input.mode}" unsupported; falling back to workspace diff`)
  }
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/file/diffs?${params.toString()}`),
  )
  return adaptMcodeDiffs(res)
}

export async function nativeGetGitBranches(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/git/branches?${params.toString()}`))
  const branches = res.branches ?? res.local ?? []
  return Array.isArray(branches) ? branches : []
}

export async function nativeGetGitWorktrees(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/git/worktrees?${params.toString()}`))
  return list(res.worktrees)
}

export async function nativeCreateWorktree(
  serverId: string | undefined,
  input: { directory?: string; from?: string; branch?: string; directoryPath?: string; name?: string },
): Promise<Record<string, unknown> | null> {
  const workspace = workspaceOfInput(input.directory)
  const options: Record<string, unknown> = {}
  const dirName = input.name ?? (input.directoryPath ? baseNameOfMcodePath(input.directoryPath) || undefined : undefined)
  if (dirName) options.dir_name = dirName
  if (input.branch) options.branch = input.branch
  if (input.from) options.base = input.from
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/worktrees'), {
    method: 'POST',
    body: { workspace, ...(Object.keys(options).length > 0 ? { options } : {}) },
  })
  if (res.success === false) throw new Error(str(res.error) ?? 'create worktree failed')
  const directory = str(res.worktree_dir) ?? str(res.worktreeDir) ?? input.directoryPath ?? ''
  const branch = str(res.branch) ?? input.branch ?? ''
  if (!directory) return null
  return {
    name: input.name ?? (baseNameOfMcodePath(directory) || branch || directory),
    ...(branch ? { branch } : {}),
    directory,
  }
}

export async function nativeGetGitGraph(serverId: string | undefined, input: { directory?: string }): Promise<unknown> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  return mcodeRequest(serverId, mcodeApi(`/file/git/graph?${params.toString()}`))
}

/** 解析目录对应的 mcode 项目（/projects 按路径语义匹配）；未命中时用 workspace:<canonical> 兜底。 */
export async function nativeResolveMcodeProject(
  serverId: string | undefined,
  directory?: string,
): Promise<{ id: string; directory: string; name: string }> {
  let workspace = workspaceOfInput(directory)
  if (!workspace) {
    try {
      const info = await mcodeRequest<Record<string, unknown>>(serverId, '/api/info')
      workspace = str(info.workspaceDir) ?? str(info.workspace_dir) ?? ''
    } catch {
      // ignore: 使用空目录兜底
    }
  }
  if (workspace) {
    try {
      const projects = adaptMcodeProjects(await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/projects')))
      const matched = projects.find(project => project.worktree && isSameDirectory(project.worktree, workspace))
      if (matched) {
        const projectDirectory = canonicalMcodeWorkspacePath(matched.worktree || workspace)
        return {
          id: matched.id,
          directory: projectDirectory,
          name: matched.name || baseNameOfMcodePath(projectDirectory) || 'mcode',
        }
      }
    } catch {
      // /projects 不可用时退回由目录推导 key
    }
  }
  const canonical = canonicalMcodeWorkspacePath(workspace)
  return {
    id: mcodeWorkspaceProjectKey(workspace),
    directory: canonical || workspace,
    name: baseNameOfMcodePath(canonical || workspace) || 'mcode',
  }
}

export async function nativeGetProjectsList(
  serverId: string | undefined,
  _input: { directory?: string } = {},
): Promise<ReturnType<typeof adaptMcodeProjects>> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/projects'))
  return adaptMcodeProjects(res)
}

export async function nativeGetRecentProjects(serverId: string | undefined): Promise<unknown[]> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/project/recents'))
  return list(res.projects)
}

export async function nativeGetProjectSessions(
  serverId: string | undefined,
  input: { directory?: string } = {},
): Promise<ApiSession[]> {
  // mcode 按 workspace_dir 原始字符串精确匹配；历史会话混用正反斜杠，两种写法都要查并去重。
  const variants = new Set<string>()
  if (input.directory) {
    variants.add(input.directory)
    variants.add(input.directory.replace(/\\/g, '/'))
    variants.add(input.directory.replace(/\//g, '\\'))
    variants.add(canonicalMcWorkspaceDir(input.directory))
  }
  const byId = new Map<string, ApiSession>()
  for (const directoryVariant of variants.size > 0 ? variants : new Set([''])) {
    const params = new URLSearchParams()
    if (directoryVariant) params.set('workspace_dir', directoryVariant)
    const query = params.toString()
    const res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/project/sessions${query ? `?${query}` : ''}`),
    )
    for (const session of adaptMcodeProjectSessions(res)) {
      if (session.id && !byId.has(session.id)) byId.set(session.id, session)
    }
    if (variants.size === 0) break
  }
  return [...byId.values()]
}

interface CachedPermissionAgent {
  agentName: string
  at: number
}

const permissionAgentByRequest = new Map<string, CachedPermissionAgent>()
const PERMISSION_AGENT_TTL_MS = 30 * 60_000
const PERMISSION_AGENT_MAX = 200

function scopedRequestKey(serverId: string | undefined, requestId: string): string {
  return `${serverId ?? ''}\0${requestId}`
}

function rememberPermissionAgent(serverId: string | undefined, requestId: string, agentName: string): void {
  if (!requestId || !agentName) return
  const key = scopedRequestKey(serverId, requestId)
  if (permissionAgentByRequest.has(key)) permissionAgentByRequest.delete(key)
  permissionAgentByRequest.set(key, { agentName, at: Date.now() })
  while (permissionAgentByRequest.size > PERMISSION_AGENT_MAX) {
    const oldest = permissionAgentByRequest.keys().next().value
    if (oldest === undefined) break
    permissionAgentByRequest.delete(oldest)
  }
}

function lookupPermissionAgent(serverId: string | undefined, requestId: string): string {
  const key = scopedRequestKey(serverId, requestId)
  const cached = permissionAgentByRequest.get(key)
  if (!cached) return ''
  if (Date.now() - cached.at > PERMISSION_AGENT_TTL_MS) {
    permissionAgentByRequest.delete(key)
    return ''
  }
  return cached.agentName
}

export async function nativeGetPermissionRequests(serverId: string | undefined): Promise<ReturnType<typeof adaptMcodePermissionRequests>> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/permission/requests'))
  const adapted = adaptMcodePermissionRequests(res)
  for (const request of adapted) {
    const agentName = str(rec(request.metadata).agentName) ?? ''
    if (agentName) rememberPermissionAgent(serverId, request.id, agentName)
  }
  return adapted
}

export async function nativeReplyPermissionRequest(
  serverId: string | undefined,
  input: { requestId: string; reply: 'allowOnce' | 'allowAlways' | 'deny'; message?: string; agentName?: string; sessionID?: string },
): Promise<boolean> {
  let agent = input.agentName || lookupPermissionAgent(serverId, input.requestId)
  if (!agent && input.sessionID) {
    agent = await resolveAgentForSession(serverId, input.sessionID)
  }
  if (!agent) {
    try {
      const pending = await nativeGetPermissionRequests(serverId)
      const found = pending.find(p => p.id === input.requestId)
      agent = str(rec(found?.metadata).agentName) ?? ''
    } catch {
      // ignore
    }
  }
  if (!agent) throw new Error(`mcode permission request agent not found: ${input.requestId}`)
  // mcode 的 PermissionReply 是数字枚举：AllowOnce=0 / AllowAlways=1 / Deny=2。
  const replyCode = input.reply === 'allowAlways' ? 1 : input.reply === 'deny' ? 2 : 0
  await mcodeRequest(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(agent)}/permission/${encodeURIComponent(input.requestId)}/reply`),
    {
      method: 'POST',
      body: { reply: replyCode, ...(input.message ? { message: input.message } : {}) },
    },
  )
  return true
}

export async function nativeBatchReplyPermissions(
  serverId: string | undefined,
  input: { requestIds: string[]; reply: 'allowOnce' | 'allowAlways' | 'deny' },
): Promise<boolean> {
  const decision = input.reply === 'allowAlways' ? 1 : input.reply === 'deny' ? 2 : 0
  await mcodeRequest(serverId, mcodeApi('/permission/batch-reply'), {
    method: 'POST',
    body: { request_ids: input.requestIds, decision },
  })
  return true
}

export async function nativeDismissPermission(serverId: string | undefined, requestId: string): Promise<boolean> {
  await mcodeRequest(serverId, mcodeApi(`/permission/requests/${encodeURIComponent(requestId)}`), {
    method: 'DELETE',
  })
  return true
}

export async function nativeGetPermissionMode(serverId: string | undefined): Promise<unknown> {
  return mcodeRequest(serverId, mcodeApi('/permission/mode'))
}

export async function nativeSetPermissionMode(serverId: string | undefined, mode: unknown): Promise<unknown> {
  return mcodeRequest(serverId, mcodeApi('/permission/mode'), { method: 'PUT', body: { mode } })
}

const MCODE_PATH_ACTIONS = ['read', 'write', 'delete', 'execute', 'network']
const MCODE_MODE_TO_CANONICAL: Record<string, string> = {
  default: 'ask',
  auto: 'auto',
  acceptEdits: 'acceptEdits',
  bypassPermissions: 'allowAll',
  off: 'off',
}
const CANONICAL_MODE_TO_MCODE: Record<string, string> = {
  ask: 'default',
  auto: 'auto',
  acceptEdits: 'acceptEdits',
  allowAll: 'bypassPermissions',
  off: 'off',
}

function inferMcodeMatcherKind(pattern: string): 'command' | 'path' {
  return /^(\/|~\/|\.\/|\.\.\/|[A-Za-z]:[\\/]|\\\\)/.test(pattern) ? 'path' : 'command'
}

function buildMcodeMatcher(
  matcherKind?: string,
  pattern?: string,
  actions?: string[],
): Record<string, unknown> {
  const trimmed = (pattern ?? '').trim()
  if (!trimmed || matcherKind === 'tool') return { kind: 'tool' }
  const kind = matcherKind === 'path' || matcherKind === 'command' ? matcherKind : inferMcodeMatcherKind(trimmed)
  if (kind === 'path') {
    const normalizedActions =
      Array.isArray(actions) && actions.length > 0 ? actions : [...MCODE_PATH_ACTIONS]
    return { kind: 'path', pattern: trimmed, actions: normalizedActions }
  }
  return { kind: 'command', pattern: trimmed }
}

function adaptMcodePermissionRules(raw: unknown): HarnessPermissionRule[] {
  const root = rec(raw)
  const rows = list(root.rules)
  return rows.flatMap(item => {
    const r = rec(item)
    const action = (str(r.behavior) ?? str(r.ruleBehavior) ?? str(r.rule_behavior) ?? '') as HarnessPermissionAction
    if (action !== 'allow' && action !== 'deny' && action !== 'ask') return []
    const tool = str(r.toolName) ?? str(r.tool_name) ?? str(r.tool) ?? ''
    if (!tool) return []
    const matcher = rec(r.matcher)
    const matcherKind = str(matcher.kind) ?? 'tool'
    const pattern =
      str(matcher.pattern) ??
      str(r.ruleContent) ??
      str(r.rule_content) ??
      undefined
    const actions = Array.isArray(matcher.actions)
      ? matcher.actions.map(value => (typeof value === 'string' ? value : '')).filter(Boolean)
      : undefined
    const scope: 'global' | 'project' =
      str(r.source) === 'project' || str(r.destination) === 'project' ? 'project' : 'global'
    const id = JSON.stringify({ action, tool, matcherKind, pattern: pattern ?? '', actions: actions ?? [], scope })
    return [
      {
        id,
        action,
        tool,
        ...(pattern ? { pattern } : {}),
        matcherKind,
        ...(actions && actions.length > 0 ? { actions } : {}),
        ...(scope === 'project' ? { scope } : {}),
      },
    ]
  })
}

export async function nativeGetPermissionPolicy(serverId: string | undefined): Promise<HarnessPermissionPolicy> {
  const [rulesRes, modeRes] = await Promise.all([
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/permission/rules')),
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/permission/mode')).catch(
      (): Record<string, unknown> => ({}),
    ),
  ])
  const rawMode = str(rec(modeRes).mode) ?? str(rec(modeRes).permission_mode) ?? ''
  const mode = rawMode ? (MCODE_MODE_TO_CANONICAL[rawMode] ?? rawMode) : undefined
  return {
    ...(mode ? { mode } : {}),
    modeEditable: true,
    // app-server 的 SetPermissionMode 只接受 default / auto / bypassPermissions
    modes: ['ask', 'auto', 'allowAll'],
    rules: adaptMcodePermissionRules(rulesRes),
  }
}

export async function nativeSetPermissionPolicyMode(serverId: string | undefined, mode: string): Promise<void> {
  const nativeMode = CANONICAL_MODE_TO_MCODE[mode] ?? mode
  await nativeSetPermissionMode(serverId, nativeMode)
}

export async function nativeAddPermissionRule(
  serverId: string | undefined,
  input: HarnessPermissionRuleInput,
): Promise<void> {
  const tool = input.tool.trim()
  if (!tool) throw new Error('Permission rule requires a tool name')
  const matcher = buildMcodeMatcher(input.matcherKind, input.pattern, input.actions)
  const scope = input.scope === 'project' ? 'project' : 'global'
  await mcodeRequest(serverId, mcodeApi('/permission/update'), {
    method: 'POST',
    body: {
      type: 'addRules',
      source: scope,
      destination: scope,
      behavior: input.action,
      rules: [{ tool_name: tool, matcher }],
    },
  })
}

export async function nativeRemovePermissionRule(
  serverId: string | undefined,
  rule: HarnessPermissionRule,
): Promise<void> {
  const matcher = buildMcodeMatcher(rule.matcherKind, rule.pattern, rule.actions)
  const scope = rule.scope === 'project' ? 'project' : 'global'
  await mcodeRequest(serverId, mcodeApi('/permission/update'), {
    method: 'POST',
    body: {
      type: 'removeRules',
      source: scope,
      destination: scope,
      behavior: rule.action,
      rules: [{ tool_name: rule.tool, matcher }],
    },
  })
}

interface CachedQuestionnaire {
  raw: Record<string, unknown>
  at: number
}

const pendingQuestionnaireRaw = new Map<string, CachedQuestionnaire>()
const QUESTIONNAIRE_CACHE_TTL_MS = 30 * 60_000
const QUESTIONNAIRE_CACHE_MAX = 200

function rememberQuestionnaire(serverId: string | undefined, requestId: string, raw: Record<string, unknown>): void {
  if (!requestId) return
  const key = scopedRequestKey(serverId, requestId)
  if (pendingQuestionnaireRaw.has(key)) pendingQuestionnaireRaw.delete(key)
  pendingQuestionnaireRaw.set(key, { raw, at: Date.now() })
  while (pendingQuestionnaireRaw.size > QUESTIONNAIRE_CACHE_MAX) {
    const oldest = pendingQuestionnaireRaw.keys().next().value
    if (oldest === undefined) break
    pendingQuestionnaireRaw.delete(oldest)
  }
}

function lookupQuestionnaire(serverId: string | undefined, requestId: string): Record<string, unknown> | undefined {
  const key = scopedRequestKey(serverId, requestId)
  const cached = pendingQuestionnaireRaw.get(key)
  if (!cached) return undefined
  if (Date.now() - cached.at > QUESTIONNAIRE_CACHE_TTL_MS) {
    pendingQuestionnaireRaw.delete(key)
    return undefined
  }
  return cached.raw
}

function forgetQuestionnaire(serverId: string | undefined, requestId: string): void {
  pendingQuestionnaireRaw.delete(scopedRequestKey(serverId, requestId))
}

export async function nativeListQuestionnaires(serverId: string | undefined): Promise<ReturnType<typeof adaptMcodeQuestionRequests>> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/questionnaire/pending'))
  const adapted = adaptMcodeQuestionRequests(res)
  for (const request of adapted) rememberQuestionnaire(serverId, request.id, request.mcode)
  return adapted
}

async function resolveAgentForSession(serverId: string | undefined, sessionID: string, requestId?: string): Promise<string> {
  if (requestId) {
    const cached = lookupQuestionnaire(serverId, requestId)
    const requester = rec(cached?.requester)
    const fromCache = str(requester.agentName) ?? str(requester.agent_name) ?? str(cached?.agentName) ?? str(cached?.agent_name)
    if (fromCache) return fromCache
  }
  if (sessionID) {
    try {
      const info = await mcodeRequest<Record<string, unknown>>(
        serverId,
        mcodeApi(`/session/${encodeURIComponent(sessionID)}`),
      )
      const session = rec(info.session ?? info)
      const agent = str(session.agent_name) ?? str(session.agentName)
      if (agent) return agent
    } catch {
      // ignore
    }
  }
  return ''
}

export async function nativeReplyQuestionnaire(
  serverId: string | undefined,
  input: {
    requestId: string
    sessionID: string
    answers: Array<Array<string>>
    fields: Array<{ key: string; type: string }>
  },
): Promise<boolean> {
  let raw = lookupQuestionnaire(serverId, input.requestId)
  if (!raw) {
    await nativeListQuestionnaires(serverId).catch(() => [])
    raw = lookupQuestionnaire(serverId, input.requestId)
  }
  if (!raw) throw new Error(`mcode questionnaire not found: ${input.requestId}`)
  const steps = list(raw.steps)
  const questionnaireAnswers = steps.map((stepRaw, idx) => {
    const step = rec(stepRaw)
    const stepId = str(step.id) ?? input.fields[idx]?.key ?? ''
    const values = input.answers[idx] ?? []
    const options = list(step.options).map(rec)
    const selectedOptionIds: string[] = []
    const otherParts: string[] = []
    for (const value of values) {
      const byId = options.find(opt => (str(opt.id) ?? '') === value)
      const byLabel = options.find(opt => (str(opt.label) ?? '') === value)
      const match = byId ?? byLabel
      if (match) selectedOptionIds.push(str(match.id) ?? str(match.label) ?? value)
      else if (value) otherParts.push(value)
    }
    const hasOther = otherParts.length > 0
    return {
      step_id: stepId,
      selected_option_ids: selectedOptionIds,
      selected_other: hasOther,
      ...(hasOther ? { other_text: otherParts.join('\n') } : {}),
      skipped: values.length === 0,
      context_images: [],
    }
  })
  const agent = await resolveAgentForSession(serverId, input.sessionID, input.requestId)
  if (!agent) throw new Error(`mcode questionnaire agent not found: ${input.requestId}`)
  const schemaVersion = num(raw.schemaVersion) ?? num(raw.schema_version) ?? 2
  await mcodeRequest(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(agent)}/questionnaire/${encodeURIComponent(input.requestId)}/reply`),
    {
      method: 'POST',
      body: { schema_version: schemaVersion, answers: questionnaireAnswers },
    },
  )
  forgetQuestionnaire(serverId, input.requestId)
  return true
}

export async function nativeDismissQuestionnaire(
  serverId: string | undefined,
  input: { requestId: string; sessionID?: string },
): Promise<boolean> {
  const agent = await resolveAgentForSession(serverId, input.sessionID ?? '', input.requestId)
  if (!agent) throw new Error(`mcode questionnaire agent not found: ${input.requestId}`)
  await mcodeRequest(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(agent)}/questionnaire/${encodeURIComponent(input.requestId)}/dismiss`),
    { method: 'POST', body: {} },
  )
  forgetQuestionnaire(serverId, input.requestId)
  return true
}

export async function nativeGetSkills(serverId: string | undefined): Promise<ReturnType<typeof adaptMcodeSkills>> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skills'))
  return adaptMcodeSkills(res)
}

export async function nativeGetRuntimeSkills(serverId: string | undefined): Promise<ReturnType<typeof adaptMcodeSkills>> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/runtime/skills'))
  return adaptMcodeSkills(res)
}

export async function nativeGetPlugins(
  serverId: string | undefined,
): Promise<{ installed: unknown[]; enabled: unknown[] }> {
  const [installed, enabled] = await Promise.all([
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugins/installed')),
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugins/enabled')),
  ])
  return { installed: list(installed.plugins), enabled: list(enabled.plugins) }
}

export async function nativeSetPluginEnabled(
  serverId: string | undefined,
  input: { name: string; enabled: boolean },
): Promise<void> {
  await mcodeRequest(
    serverId,
    mcodeApi(`/plugins/${encodeURIComponent(input.name)}/${input.enabled ? 'enable' : 'disable'}`),
    { method: 'POST', body: {} },
  )
}

export async function nativeRefreshPlugins(serverId: string | undefined): Promise<void> {
  await mcodeRequest(serverId, mcodeApi('/plugins/refresh'), { method: 'POST', body: {} })
}

export async function nativeGetMcpServers(
  serverId: string | undefined,
): Promise<{ servers: unknown[]; runtime: unknown[] }> {
  const [serversRes, runtimeRes] = await Promise.all([
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/servers')),
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/runtime/servers')).catch((): Record<string, unknown> => ({})),
  ])
  return { servers: list(serversRes.servers), runtime: list(runtimeRes.servers) }
}

export async function nativeCreateMcpServer(
  serverId: string | undefined,
  input: { name: string; config: McpServerConfig; directory?: string },
): Promise<void> {
  const config = input.config as unknown as {
    type?: string
    command?: string[]
    environment?: Record<string, string>
    url?: string
    headers?: Record<string, string>
    timeout?: number
    enabled?: boolean
    oauth?: { clientId?: string; clientSecret?: string; scope?: string; callbackPort?: number; redirectUri?: string } | false
  }
  const isLocal = config.type === 'local'
  const [command, ...args] = Array.isArray(config.command) ? config.command : []
  const keyValues = (value?: Record<string, string>) =>
    Object.entries(value ?? {}).map(([key, val]) => ({ key, value: String(val) }))
  const mcodeConfig: Record<string, unknown> = isLocal
    ? {
        transport: 'stdio',
        command: command ?? '',
        ...(args.length > 0 ? { args } : {}),
        ...(config.environment && Object.keys(config.environment).length > 0
          ? { env: keyValues(config.environment) }
          : {}),
      }
    : {
        transport: 'http',
        url: config.url ?? '',
        ...(config.headers && Object.keys(config.headers).length > 0
          ? { headers: keyValues(config.headers) }
          : {}),
      }
  if (typeof config.timeout === 'number' && config.timeout > 0) {
    mcodeConfig.timeout_ms = config.timeout
  }
  const oauth = config.oauth
  if (oauth && typeof oauth === 'object') {
    mcodeConfig.oauth = {
      ...(oauth.clientId ? { client_id: oauth.clientId } : {}),
      ...(oauth.scope ? { scopes: String(oauth.scope).split(/\s+/).filter(Boolean) } : {}),
      ...(typeof oauth.callbackPort === 'number' ? { callback_port: oauth.callbackPort } : {}),
    }
  }
  await mcodeRequest(serverId, mcodeApi('/mcp/servers'), {
    method: 'POST',
    body: {
      name: input.name,
      config: mcodeConfig,
      ...(typeof config.enabled === 'boolean' ? { enabled: config.enabled } : {}),
    },
  })
  // LocalMcpOAuthConfig 不接收 client_secret，需走独立端点写入。
  const clientSecret = oauth && typeof oauth === 'object' ? oauth.clientSecret : undefined
  if (clientSecret) {
    await mcodeRequest(
      serverId,
      mcodeApi(`/mcp/servers/${encodeURIComponent(input.name)}/oauth/client-secret`),
      { method: 'PUT', body: { client_secret: clientSecret } },
    )
  }
}

export async function nativeSetMcpServerEnabled(
  serverId: string | undefined,
  input: { name: string; enabled: boolean },
): Promise<void> {
  try {
    await mcodeRequest(serverId, mcodeApi(`/mcp/servers/${encodeURIComponent(input.name)}/enabled`), {
      method: 'PATCH',
      body: { enabled: input.enabled },
    })
  } catch (error) {
    // 运行时/内置 server 不在已配置列表里，PATCH 会 404；禁用时走 runtime disable 兜底。
    if (!input.enabled && (error as { status?: number } | null)?.status === 404) {
      await mcodeRequest(
        serverId,
        mcodeApi(`/mcp/runtime/servers/${encodeURIComponent(input.name)}/disable`),
        { method: 'POST', body: {} },
      )
      return
    }
    throw error
  }
}

export async function nativeStartMcpAuth(serverId: string | undefined, name: string): Promise<{ url: string }> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/auth/start'), {
    method: 'POST',
    body: { target: { kind: 'user', server_name: name } },
  })
  const url = str(res.auth_url) ?? str(res.authUrl) ?? str(res.url)
  if (!url) throw new Error(str(res.error) ?? str(res.errorCode) ?? 'mcode MCP auth did not return an auth URL')
  return { url }
}

export async function nativeAuthenticateMcp(serverId: string | undefined, name: string): Promise<void> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/mcp/runtime/servers/${encodeURIComponent(name)}/auth`),
    { method: 'POST', body: {} },
  )
  // 返回 auth_url 时必须由调用方打开浏览器；抛错让 McpPanel 走到 startMcpAuth 分支。
  if (res.ok === false) throw new Error(str(res.error) ?? str(res.status) ?? 'mcode MCP auth failed')
  if (str(res.auth_url) ?? str(res.authUrl)) {
    throw new Error('mcode MCP auth requires browser authorization')
  }
}

export async function nativeGetConfigBundle(serverId: string | undefined): Promise<Record<string, unknown>> {
  const [instructions, permissionMode, models] = await Promise.all([
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/preferences/global-instructions')).catch((): Record<string, unknown> => ({})),
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/permission/mode')).catch((): Record<string, unknown> => ({})),
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/models/list')).catch((): Record<string, unknown> => ({})),
  ])
  const config: Record<string, unknown> = {}
  const content = str(instructions.content)
  if (content) config.instructions = content
  if (permissionMode.mode !== undefined) config.permission = permissionMode.mode
  const selected = list(models.models).map(rec).find(m => m.selected === true)
  if (selected) {
    const providerId = str(selected.provider_id) ?? str(selected.providerId) ?? ''
    const modelId = str(selected.model_id) ?? str(selected.modelId) ?? ''
    if (providerId && modelId) config.model = `${providerId}/${modelId}`
  }
  return config
}


export async function nativeGetPluginStatus(serverId: string | undefined): Promise<ReturnType<typeof adaptMcodePlugins>> {
  const { installed, enabled } = await nativeGetPlugins(serverId)
  return adaptMcodePlugins({ plugins: installed }, { plugins: enabled })
}

export async function nativeGetMcpStatus(serverId: string | undefined): Promise<Record<string, unknown>> {
  const { servers, runtime } = await nativeGetMcpServers(serverId)
  return adaptMcodeMcpStatus({ servers }, { servers: runtime })
}


// ============================================
// Session 扩展端点：输入摘要 / 上下文预览 / 来源 / 文件
// ============================================

export async function nativeListSessionInputSummaries(
  serverId: string | undefined,
  input: { sessionID: string; limit?: number; before?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.before) params.set('before', input.before)
  const query = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/session/${encodeURIComponent(input.sessionID)}/input-summaries${query ? `?${query}` : ''}`,
    ),
  )
}

export async function nativeGetSessionPeekContext(
  serverId: string | undefined,
  sessionID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/peek-context`),
  )
}

export async function nativeListSessionSources(
  serverId: string | undefined,
  input: { sessionID: string; limit?: number; before?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.before) params.set('before', input.before)
  const query = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/sources${query ? `?${query}` : ''}`),
  )
}

export async function nativeGetSessionSourceDetail(
  serverId: string | undefined,
  input: { sessionID: string; messageID: string; toolCallID: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  params.set('msg_id', input.messageID)
  params.set('tool_call_id', input.toolCallID)
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/sources/detail?${params.toString()}`),
  )
}

export async function nativeListSessionFiles(
  serverId: string | undefined,
  input: { sessionID: string; limit?: number; cursor?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.cursor) params.set('cursor', input.cursor)
  const query = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/files${query ? `?${query}` : ''}`),
  )
}

// ============================================
// Prompt / Task 建议
// ============================================

export async function nativeGetPromptSuggestion(
  serverId: string | undefined,
  input: { sessionID: string; turnID: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ turn_id: input.turnID })
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/prompt-suggestion?${params.toString()}`),
  )
}

export async function nativeCancelPromptSuggestion(
  serverId: string | undefined,
  input: { sessionID: string; turnID: string },
): Promise<boolean> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/prompt-suggestion/cancel`),
    { method: 'POST', body: { turn_id: input.turnID } },
  )
  return res.cancelled !== false
}

export async function nativeListTaskSuggestions(
  serverId: string | undefined,
  sessionID: string,
): Promise<unknown[]> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/task-suggestions`),
  )
  return list(res.suggestions ?? res.items ?? res.task_suggestions)
}

export async function nativeUpdateTaskSuggestion(
  serverId: string | undefined,
  input: {
    sessionID: string
    id: string
    revision: number
    action: string
    title?: string
    summary?: string
    context?: unknown
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/session/${encodeURIComponent(input.sessionID)}/task-suggestions/${encodeURIComponent(input.id)}`,
    ),
    {
      method: 'POST',
      body: {
        revision: input.revision,
        action: input.action,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.context !== undefined ? { context: input.context } : {}),
      },
    },
  )
}

// ============================================
// Rewind 预览 / Turn Diff 回滚与重放
// ============================================

export async function nativePreviewSessionRewind(
  serverId: string | undefined,
  input: { sessionID: string; userMessageID: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ user_message_id: input.userMessageID })
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/rewind/preview?${params.toString()}`),
  )
}

export async function nativeRevertTurnDiff(
  serverId: string | undefined,
  input: { sessionID: string; changeSetID?: string; assistantMessageID?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/turn-diff/revert`),
    {
      method: 'POST',
      body: {
        ...(input.changeSetID ? { change_set_id: input.changeSetID } : {}),
        ...(input.assistantMessageID ? { assistant_message_id: input.assistantMessageID } : {}),
      },
    },
  )
}

export async function nativeReapplyTurnDiff(
  serverId: string | undefined,
  input: {
    sessionID: string
    changeSetID?: string
    assistantMessageID?: string
    turnID?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/turn-diff/reapply`),
    {
      method: 'POST',
      body: {
        ...(input.changeSetID ? { change_set_id: input.changeSetID } : {}),
        ...(input.assistantMessageID ? { assistant_message_id: input.assistantMessageID } : {}),
        ...(input.turnID ? { turn_id: input.turnID } : {}),
      },
    },
  )
}

// ============================================
// 队列项更新 / 后台任务删除 / MCP runtime / 文件扩展
// ============================================

export async function nativeUpdateMcodeQueueItem(
  serverId: string | undefined,
  input: {
    sessionID: string
    itemID: string
    content?: string
    model?: Record<string, unknown>
    attachments?: unknown[]
    expiresAt?: number
  },
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {}
  if (input.content !== undefined) body.content = input.content
  if (input.model !== undefined) body.model = input.model
  if (input.attachments !== undefined) body.attachments = input.attachments
  if (input.expiresAt !== undefined) body.expires_at = input.expiresAt
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/session/${encodeURIComponent(input.sessionID)}/queue/${encodeURIComponent(input.itemID)}`,
    ),
    { method: 'PATCH', body },
  )
}

export async function nativeDeleteMcodeBackgroundTask(
  serverId: string | undefined,
  sessionID: string,
  taskID: string,
): Promise<boolean> {
  await mcodeRequest(
    serverId,
    mcodeApi(
      `/session/${encodeURIComponent(sessionID)}/background-tasks/${encodeURIComponent(taskID)}`,
    ),
    { method: 'DELETE' },
  )
  return true
}

export async function nativeSyncMcpRuntimeServers(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/runtime/sync'), {
    method: 'POST',
    body: {},
  })
}

export async function nativeGetMcpRuntimeSyncStatus(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/runtime/sync'))
}

export async function nativeTestMcpServer(
  serverId: string | undefined,
  name: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/mcp/servers/${encodeURIComponent(name)}/test`),
    { method: 'POST', body: {} },
  )
}

export async function nativeCallMcpRuntimeTool(
  serverId: string | undefined,
  input: { server: string; tool: string; argumentsJSON?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/runtime/call'), {
    method: 'POST',
    body: {
      server: input.server,
      tool: input.tool,
      ...(input.argumentsJSON !== undefined ? { arguments_json: input.argumentsJSON } : {}),
    },
  })
}

export async function nativeGetWorkspaceFileMetadata(
  serverId: string | undefined,
  input: { directory?: string; path: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  params.set('workspace', workspaceOfInput(input.directory))
  params.set('path', input.path)
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/metadata?${params.toString()}`))
}

export async function nativePreviewWorkspaceFile(
  serverId: string | undefined,
  path: string,
): Promise<{
  contentBase64?: string
  mimeType?: string
  sizeBytes?: number
  url?: string
  error?: string
}> {
  const params = new URLSearchParams({ path })
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/preview?${params.toString()}`))
  return {
    contentBase64: str(res.content_base64) ?? str(res.contentBase64),
    mimeType: str(res.mime_type) ?? str(res.mimeType),
    sizeBytes: num(res.size_bytes) ?? num(res.sizeBytes),
    url: str(res.url),
    error: str(res.error),
  }
}

export async function nativeBeginWorkspaceFileUpload(
  serverId: string | undefined,
  input: { directory?: string; path: string; sizeBytes: number; expectedRevision?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/upload/begin'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      path: input.path,
      size_bytes: input.sizeBytes,
      ...(input.expectedRevision ? { expected_revision: input.expectedRevision } : {}),
    },
  })
}

export async function nativeAppendWorkspaceFileUpload(
  serverId: string | undefined,
  input: { uploadID: string; offset: number; contentBase64: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/upload/append'), {
    method: 'POST',
    body: {
      upload_id: input.uploadID,
      offset: input.offset,
      content_base64: input.contentBase64,
    },
  })
}

export async function nativeCommitWorkspaceFileUpload(
  serverId: string | undefined,
  uploadID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/upload/commit'), {
    method: 'POST',
    body: { upload_id: uploadID },
  })
}

export async function nativeAbortWorkspaceFileUpload(
  serverId: string | undefined,
  uploadID: string,
): Promise<void> {
  await mcodeRequest(serverId, mcodeApi('/file/upload/abort'), {
    method: 'POST',
    body: { upload_id: uploadID },
  })
}

// ============================================
// Model Access / Memory 核心读取
// ============================================

export async function nativeListModelAccess(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-access/list'))
}

export async function nativeGetModelAccessFailover(
  serverId: string | undefined,
  providerID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-access/failover/get'), {
    method: 'POST',
    body: { provider_id: providerID },
  })
}

export async function nativeSetModelAccessFailover(
  serverId: string | undefined,
  input: { providerID: string; enabled: boolean; backups: string[]; members?: string[] },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-access/failover/set'), {
    method: 'POST',
    body: {
      provider_id: input.providerID,
      enabled: input.enabled,
      backups: input.backups,
      ...(input.members !== undefined ? { members: input.members } : {}),
    },
  })
}

export async function nativeSetModelAccessGlobalPolicy(
  serverId: string | undefined,
  input: { capability: string; enabled: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-access/policy/global'), {
    method: 'POST',
    body: { capability: input.capability, enabled: input.enabled },
  })
}

export async function nativeSetModelAccessTargetPolicy(
  serverId: string | undefined,
  input: {
    installationID: string
    sourceID: string
    capability: string
    entryID: string
    target: string
    enabled: boolean
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-access/policy/target'), {
    method: 'POST',
    body: {
      installation_id: input.installationID,
      source_id: input.sourceID,
      capability: input.capability,
      entry_id: input.entryID,
      target: input.target,
      enabled: input.enabled,
    },
  })
}

export async function nativeQueryModelAccessUsage(
  serverId: string | undefined,
  providerID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-access/usage/query'), {
    method: 'POST',
    body: { provider_id: providerID },
  })
}

export async function nativeGetMemoryV2Status(
  serverId: string | undefined,
  sessionID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/memory/v2/status'), {
    method: 'POST',
    body: { session_id: sessionID },
  })
}

export async function nativeListMemoryV2Sessions(
  serverId: string | undefined,
  input: { sessionID: string; cursor?: string; limit?: number },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/memory/v2/sessions/list'), {
    method: 'POST',
    body: {
      session_id: input.sessionID,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    },
  })
}

export async function nativeGetMemoryV2SessionDoc(
  serverId: string | undefined,
  input: { sessionID: string; sourceSessionID: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/memory/v2/sessions/doc'), {
    method: 'POST',
    body: { session_id: input.sessionID, source_session_id: input.sourceSessionID },
  })
}

function assertSafeEndpoint(endpoint: string, label: string): void {
  if (!endpoint || /[?#\\]/.test(endpoint) || endpoint.includes('..') || endpoint.includes('//')) {
    throw new Error(`invalid ${label} endpoint: ${endpoint}`)
  }
}

/** 通用 memory 端点转发，覆盖除已命名读取外的 daily/topics/archive/tracking/cleanup/v2 写操作。 */
export async function nativeCallMemoryEndpoint(
  serverId: string | undefined,
  endpoint: string,
  body: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  assertSafeEndpoint(endpoint, 'memory')
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/memory/${endpoint}`), {
    method: 'POST',
    body,
  })
}

/** 通用 model-access 端点转发，覆盖 login/packages/import/scan/borrow/delivery 等剩余路由。 */
export async function nativeCallModelAccessEndpoint(
  serverId: string | undefined,
  endpoint: string,
  body: Record<string, unknown> = {},
  method: 'POST' | 'GET' = 'POST',
): Promise<Record<string, unknown>> {
  assertSafeEndpoint(endpoint, 'model-access')
  if (method === 'GET') {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined && value !== null) params.set(key, String(value))
    }
    const qs = params.toString()
    return mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/model-access/${endpoint}${qs ? `?${qs}` : ''}`),
    )
  }
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/model-access/${endpoint}`), {
    method: 'POST',
    body,
  })
}

export async function nativeSearchMemory(
  serverId: string | undefined,
  input: { agentID: number; query: string; sessionID?: string; agentName?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/memory/search'), {
    method: 'POST',
    body: {
      agent_id: input.agentID,
      query: input.query,
      ...(input.sessionID ? { session_id: input.sessionID } : {}),
      ...(input.agentName ? { agent_name: input.agentName } : {}),
    },
  })
}

// ============================================
// Git Review / Sidechat / Turn Continuation
// ============================================

export async function nativeListWorkspaceReviewCommits(
  serverId: string | undefined,
  input: { directory?: string; baseRef: string; query?: string; limit?: number },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/review/commits/list'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      base_ref: input.baseRef,
      ...(input.query !== undefined ? { query: input.query } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    },
  })
}

export async function nativeGetWorkspaceReviewContent(
  serverId: string | undefined,
  input: {
    directory?: string
    source: unknown
    reviewSnapshotID: string
    fileID: string
    side: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/review/content'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      source: input.source,
      review_snapshot_id: input.reviewSnapshotID,
      file_id: input.fileID,
      side: input.side,
    },
  })
}

export async function nativeListWorkspaceReviewDiffs(
  serverId: string | undefined,
  input: { directory?: string; source: unknown; reviewSnapshotID: string; fileIDs?: string[] },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/review/diffs/list'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      source: input.source,
      review_snapshot_id: input.reviewSnapshotID,
      ...(input.fileIDs !== undefined ? { file_ids: input.fileIDs } : {}),
    },
  })
}

export async function nativeSearchWorkspaceReview(
  serverId: string | undefined,
  input: {
    directory?: string
    source: unknown
    reviewSnapshotID: string
    query: string
    includeUntrackedFiles?: boolean
    pageIndex?: number
    pageSize?: number
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/review/search'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      source: input.source,
      review_snapshot_id: input.reviewSnapshotID,
      query: input.query,
      ...(input.includeUntrackedFiles !== undefined
        ? { include_untracked_files: input.includeUntrackedFiles }
        : {}),
      ...(input.pageIndex !== undefined ? { page_index: input.pageIndex } : {}),
      ...(input.pageSize !== undefined ? { page_size: input.pageSize } : {}),
    },
  })
}

export async function nativeGetWorkspaceReviewSummary(
  serverId: string | undefined,
  input: { directory?: string; source: unknown },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/review/summary'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory), source: input.source },
  })
}

export async function nativeCreateSideChat(
  serverId: string | undefined,
  input: {
    sessionID: string
    content?: string
    model?: Record<string, unknown>
    attachments?: unknown[]
    turnID?: string
    clientIntent?: string
    enableTeam?: boolean
    reviewRequest?: Record<string, unknown>
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/sidechat`),
    {
      method: 'POST',
      body: {
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.attachments !== undefined ? { attachments: input.attachments } : {}),
        ...(input.turnID !== undefined ? { turn_id: input.turnID } : {}),
        ...(input.clientIntent !== undefined ? { client_intent: input.clientIntent } : {}),
        ...(input.enableTeam !== undefined ? { enable_team: input.enableTeam } : {}),
        ...(input.reviewRequest !== undefined ? { review_request: input.reviewRequest } : {}),
      },
    },
  )
}

export async function nativeCreateSideChatFromQueue(
  serverId: string | undefined,
  input: { sessionID: string; itemID: string; clientRequestID?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/session/${encodeURIComponent(input.sessionID)}/queue/${encodeURIComponent(input.itemID)}/sidechat`,
    ),
    {
      method: 'POST',
      body: input.clientRequestID ? { client_request_id: input.clientRequestID } : {},
    },
  )
}

export async function nativeInspectTurnContinuation(
  serverId: string | undefined,
  sessionID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/turn-continuation`),
  )
}

export async function nativeContinueTurn(
  serverId: string | undefined,
  input: { sessionID: string; toolResultInlineBytes?: number; model?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/turn-continuation`),
    {
      method: 'POST',
      body: {
        ...(input.toolResultInlineBytes !== undefined
          ? { tool_result_inline_bytes: input.toolResultInlineBytes }
          : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
      },
    },
  )
}

export async function nativeCreateHook(
  serverId: string | undefined,
  input: {
    scope: string
    expectedRevision: string
    definition: Record<string, unknown>
    projectDir?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/hooks'), {
    method: 'POST',
    body: {
      scope: input.scope,
      ...(input.projectDir ? { project_dir: input.projectDir } : {}),
      expected_revision: input.expectedRevision,
      definition: input.definition,
    },
  })
}

export async function nativeDeleteHook(
  serverId: string | undefined,
  input: { hookID: string; scope: string; projectDir?: string; expectedRevision?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ scope: input.scope })
  if (input.projectDir) params.set('project_dir', input.projectDir)
  if (input.expectedRevision) params.set('expected_revision', input.expectedRevision)
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/hooks/${encodeURIComponent(input.hookID)}?${params.toString()}`),
    { method: 'DELETE' },
  )
}

export async function nativeSetHookScopeEnabled(
  serverId: string | undefined,
  input: { scope: string; enabled: boolean; projectDir?: string; expectedRevision?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/hook-scopes/enabled'), {
    method: 'PATCH',
    body: {
      scope: input.scope,
      ...(input.projectDir ? { project_dir: input.projectDir } : {}),
      enabled: input.enabled,
      ...(input.expectedRevision ? { expected_revision: input.expectedRevision } : {}),
    },
  })
}

export async function nativeAddPluginMarketplace(
  serverId: string | undefined,
  input: { source: string; ref?: string; sparsePaths?: string[]; autoUpdate?: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugin-marketplaces'), {
    method: 'POST',
    body: {
      source: input.source,
      ...(input.ref !== undefined ? { ref: input.ref } : {}),
      ...(input.sparsePaths !== undefined ? { sparse_paths: input.sparsePaths } : {}),
      ...(input.autoUpdate !== undefined ? { auto_update: input.autoUpdate } : {}),
    },
  })
}

export async function nativeListMarketplacePlugins(
  serverId: string | undefined,
  input: {
    cursor?: string
    limit?: number
    keyword?: string
    category?: string
    marketplace?: string
    source?: string
    includeDesktopOnly?: boolean
  } = {},
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.cursor) params.set('cursor', input.cursor)
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.keyword) params.set('keyword', input.keyword)
  if (input.category) params.set('category', input.category)
  if (input.marketplace) params.set('marketplace', input.marketplace)
  if (input.source) params.set('source', input.source)
  if (input.includeDesktopOnly !== undefined)
    params.set('include_desktop_only', String(input.includeDesktopOnly))
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/marketplace/plugins${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeGetMarketplacePlugin(
  serverId: string | undefined,
  input: { name: string; source?: string; marketplace?: string; includeDesktopOnly?: boolean },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.source) params.set('source', input.source)
  if (input.marketplace) params.set('marketplace', input.marketplace)
  if (input.includeDesktopOnly !== undefined)
    params.set('include_desktop_only', String(input.includeDesktopOnly))
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/marketplace/plugins/${encodeURIComponent(input.name)}${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeGetMcpRuntimeTool(
  serverId: string | undefined,
  serverName: string,
  toolName: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/mcp/runtime/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}`,
    ),
  )
}

export async function nativeListMcpRuntimeNativeTools(serverId: string | undefined): Promise<unknown[]> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/runtime/native-tools'))
  return list(res.tools)
}

// ============================================
// Skill Evolve / Agent 创建与 Assignments
// ============================================

export async function nativeListSkillEvolveHistory(
  serverId: string | undefined,
  input: { skill?: string; agent?: string; limit?: number } = {},
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.skill) params.set('skill', input.skill)
  if (input.agent) params.set('agent', input.agent)
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill-evolve/history${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeRunSkillEvolveLifecycle(
  serverId: string | undefined,
  action: string,
  body: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill-evolve/lifecycle/${encodeURIComponent(action)}`),
    { method: 'POST', body },
  )
}

export async function nativeListSkillEvolveProposals(
  serverId: string | undefined,
  input: {
    verdict?: string
    skillRef?: string
    attribution?: string
    agentName?: string
    channel?: string
    limit?: number
    offset?: number
  } = {},
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.verdict) params.set('verdict', input.verdict)
  if (input.skillRef) params.set('skill_ref', input.skillRef)
  if (input.attribution) params.set('attribution', input.attribution)
  if (input.agentName) params.set('agent_name', input.agentName)
  if (input.channel) params.set('channel', input.channel)
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.offset !== undefined) params.set('offset', String(input.offset))
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill-evolve/proposals${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeGetSkillEvolveProposal(
  serverId: string | undefined,
  proposalID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill-evolve/proposal/${encodeURIComponent(proposalID)}`),
  )
}

export async function nativeCancelSkillEvolveProposal(
  serverId: string | undefined,
  input: { proposalID: string; reason?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill-evolve/proposal/cancel'), {
    method: 'POST',
    body: { proposal_id: input.proposalID, ...(input.reason ? { reason: input.reason } : {}) },
  })
}

export async function nativeMarkSkillEvolveProposalActed(
  serverId: string | undefined,
  input: { proposalID: string; skillRef?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill-evolve/proposal/mark-acted'), {
    method: 'POST',
    body: { proposal_id: input.proposalID, ...(input.skillRef ? { skill_ref: input.skillRef } : {}) },
  })
}

export async function nativeCreateSkillEvolveProposal(
  serverId: string | undefined,
  bodyJSON: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill-evolve/proposal'), {
    method: 'POST',
    body: { body_json: bodyJSON },
  })
}

export async function nativeListSkillEvolveSignals(
  serverId: string | undefined,
  input: {
    verdict?: string
    skillRef?: string
    attribution?: string
    agentName?: string
    channel?: string
    limit?: number
    offset?: number
  } = {},
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.verdict) params.set('verdict', input.verdict)
  if (input.skillRef) params.set('skill_ref', input.skillRef)
  if (input.attribution) params.set('attribution', input.attribution)
  if (input.agentName) params.set('agent_name', input.agentName)
  if (input.channel) params.set('channel', input.channel)
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.offset !== undefined) params.set('offset', String(input.offset))
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill-evolve/signals${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeCancelSkillEvolveSignal(
  serverId: string | undefined,
  input: { signalID: string; reason?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill-evolve/signal/cancel'), {
    method: 'POST',
    body: { signal_id: input.signalID, ...(input.reason ? { reason: input.reason } : {}) },
  })
}

export async function nativePostSkillEvolveBodyJSON(
  serverId: string | undefined,
  endpoint: 'signal' | 'revert' | 'scan-request' | 'trigger',
  bodyJSON: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/skill-evolve/${endpoint}`), {
    method: 'POST',
    body: { body_json: bodyJSON },
  })
}

export async function nativeGetSkillEvolveUsage(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill-evolve/usage'))
}

export async function nativeCreateAgent(
  serverId: string | undefined,
  input: {
    name?: string
    displayName?: string
    persona?: string
    systemPrompt?: string
    description?: string
    avatar?: string
    defaultWorkspaceDir?: string
    avatarObjectKey?: string
    definitionOnly?: boolean
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent'), {
    method: 'POST',
    body: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
      ...(input.persona !== undefined ? { persona: input.persona } : {}),
      ...(input.systemPrompt !== undefined ? { system_prompt: input.systemPrompt } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
      ...(input.defaultWorkspaceDir !== undefined ? { default_workspace_dir: input.defaultWorkspaceDir } : {}),
      ...(input.avatarObjectKey !== undefined ? { avatar_object_key: input.avatarObjectKey } : {}),
      ...(input.definitionOnly !== undefined ? { definition_only: input.definitionOnly } : {}),
    },
  })
}

export async function nativeUpdateAgent(
  serverId: string | undefined,
  input: {
    name: string
    displayName?: string
    persona?: string
    systemPrompt?: string
    description?: string
    avatar?: string
    avatarObjectKey?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent'), {
    method: 'PATCH',
    body: {
      name: input.name,
      ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
      ...(input.persona !== undefined ? { persona: input.persona } : {}),
      ...(input.systemPrompt !== undefined ? { system_prompt: input.systemPrompt } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
      ...(input.avatarObjectKey !== undefined ? { avatar_object_key: input.avatarObjectKey } : {}),
    },
  })
}

export async function nativeListAgentAssignments(
  serverId: string | undefined,
  input: { name: string; limit?: number; worklineID?: string; cursor?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.worklineID) params.set('workline_id', input.worklineID)
  if (input.cursor) params.set('cursor', input.cursor)
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/agent/${encodeURIComponent(input.name)}/assignments${qs ? `?${qs}` : ''}`),
  )
}

// ============================================
// Hooks / Project 管理 / Agent 详情 / 插件市场
// ============================================

export async function nativeListHooks(
  serverId: string | undefined,
  input: { scope: string; projectDir?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ scope: input.scope })
  if (input.projectDir) params.set('project_dir', input.projectDir)
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/hooks?${params.toString()}`))
}

export async function nativeUpdateHook(
  serverId: string | undefined,
  input: {
    hookID: string
    scope: string
    expectedRevision: string
    definition: Record<string, unknown>
    projectDir?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/hooks/${encodeURIComponent(input.hookID)}`), {
    method: 'PUT',
    body: {
      scope: input.scope,
      ...(input.projectDir ? { project_dir: input.projectDir } : {}),
      expected_revision: input.expectedRevision,
      definition: input.definition,
    },
  })
}

export async function nativeSetHookEnabled(
  serverId: string | undefined,
  input: {
    hookID: string
    scope: string
    enabled: boolean
    projectDir?: string
    expectedRevision?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/hooks/${encodeURIComponent(input.hookID)}/enabled`),
    {
      method: 'PATCH',
      body: {
        scope: input.scope,
        ...(input.projectDir ? { project_dir: input.projectDir } : {}),
        enabled: input.enabled,
        ...(input.expectedRevision ? { expected_revision: input.expectedRevision } : {}),
      },
    },
  )
}

export async function nativeCreateProject(
  serverId: string | undefined,
  input: { displayName: string; workspaceDir?: string; workspaceRoots?: string[]; extraDataJSON?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/project'), {
    method: 'POST',
    body: {
      display_name: input.displayName,
      ...(input.workspaceDir ? { workspace_dir: input.workspaceDir } : {}),
      ...(input.workspaceRoots ? { workspace_roots: input.workspaceRoots } : {}),
      ...(input.extraDataJSON ? { extra_data_json: input.extraDataJSON } : {}),
    },
  })
}

export async function nativeSetProjectFlag(
  serverId: string | undefined,
  input: { project: Record<string, unknown>; flag: 'pin' | 'hide'; value: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/project/${input.flag}`), {
    method: 'POST',
    body: { project: input.project, [input.flag === 'pin' ? 'pinned' : 'hidden']: input.value },
  })
}

export async function nativeSetProjectsOrder(
  serverId: string | undefined,
  projects: Array<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/projects/order'), {
    method: 'PUT',
    body: { projects },
  })
}

export async function nativeQueryProjectSidebar(
  serverId: string | undefined,
  input: {
    filter?: Record<string, unknown>
    scope?: Record<string, unknown>
    limit?: number
    sessionLimit?: number
    cursor?: string
  } = {},
): Promise<Record<string, unknown>> {
  try {
    return await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/project/sidebar/query'), {
      method: 'POST',
      body: {
        ...(input.filter ? { filter: input.filter } : {}),
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.sessionLimit !== undefined ? { session_limit: input.sessionLimit } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
      },
    })
  } catch (error) {
    // 本地运行时没有实现 sidebar/query（404/501），退回 /projects 读取，并用
    // fallback 标记让调用方知道排序/移动能力不可用。
    const status = (error as { status?: number } | null)?.status
    const message = error instanceof Error ? error.message : String(error)
    if (status !== 404 && status !== 501 && !/route not found|not implemented/i.test(message)) throw error
    const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/projects'))
    return { projects: adaptMcodeProjects(res), fallback: true }
  }
}

export async function nativeMoveProjectSidebar(
  serverId: string | undefined,
  input: { project: Record<string, unknown>; after?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/project/sidebar/move'), {
    method: 'POST',
    body: { project: input.project, ...(input.after ? { after: input.after } : {}) },
  })
}

export async function nativeGetAgentDetail(
  serverId: string | undefined,
  input: { name: string; include?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent/get'), {
    method: 'POST',
    body: { name: input.name, ...(input.include !== undefined ? { include: input.include } : {}) },
  })
}

export async function nativeDeleteAgent(serverId: string | undefined, name: string): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent/delete'), {
    method: 'POST',
    body: { name },
  })
}

export async function nativeGetAgentConfig(
  serverId: string | undefined,
  name: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent/config/get'), {
    method: 'POST',
    body: { name },
  })
}

export async function nativeSaveAgentConfig(
  serverId: string | undefined,
  input: {
    name: string
    content: string
    expectedRevision: string
    expectedOwnerInstanceID?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/agent/config'), {
    method: 'PUT',
    body: {
      name: input.name,
      content: input.content,
      expected_revision: input.expectedRevision,
      ...(input.expectedOwnerInstanceID ? { expected_owner_instance_id: input.expectedOwnerInstanceID } : {}),
    },
  })
}

export async function nativeListPluginMarketplaces(serverId: string | undefined): Promise<unknown[]> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugin-marketplaces'))
  return list(res.marketplaces)
}

export async function nativeSetMarketplaceAutoUpdate(
  serverId: string | undefined,
  input: { name: string; autoUpdate: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/plugin-marketplaces/${encodeURIComponent(input.name)}/auto-update`),
    { method: 'POST', body: { auto_update: input.autoUpdate } },
  )
}

export async function nativeRemovePluginMarketplace(
  serverId: string | undefined,
  name: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/plugin-marketplaces/${encodeURIComponent(name)}/remove`),
    { method: 'POST', body: {} },
  )
}

export async function nativeRefreshPluginMarketplaces(
  serverId: string | undefined,
  marketplaceName?: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugin-marketplaces/refresh'), {
    method: 'POST',
    body: marketplaceName ? { marketplace_name: marketplaceName } : {},
  })
}

// ============================================
// Skills 管理（详情 / 文件 / 启用 / 创建 / 安装）
// ============================================

function skillQuery(input: { agentName?: string; locationUri?: string } = {}): URLSearchParams {
  const params = new URLSearchParams()
  if (input.agentName) params.set('agent_name', input.agentName)
  if (input.locationUri) params.set('location_uri', input.locationUri)
  return params
}

export async function nativeGetSkill(
  serverId: string | undefined,
  input: { skillName: string; agentName?: string; locationUri?: string; includeBody?: boolean },
): Promise<Record<string, unknown>> {
  const params = skillQuery(input)
  if (input.includeBody !== undefined) params.set('include_body', String(input.includeBody))
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill/${encodeURIComponent(input.skillName)}${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeGetSkillFiles(
  serverId: string | undefined,
  input: { skillName: string; agentName?: string; locationUri?: string },
): Promise<Record<string, unknown>> {
  const qs = skillQuery(input).toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill/${encodeURIComponent(input.skillName)}/files${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeGetSkillFile(
  serverId: string | undefined,
  input: { skillName: string; path: string; agentName?: string; locationUri?: string },
): Promise<Record<string, unknown>> {
  const params = skillQuery(input)
  params.set('path', input.path)
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill/${encodeURIComponent(input.skillName)}/file?${params.toString()}`),
  )
}

export async function nativeSetSkillEnabled(
  serverId: string | undefined,
  input: { skillName: string; enabled: boolean; agentName?: string; locationUri?: string },
): Promise<Record<string, unknown>> {
  const qs = skillQuery(input).toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/skill/${encodeURIComponent(input.skillName)}/enabled${qs ? `?${qs}` : ''}`),
    { method: 'PATCH', body: { enabled: input.enabled } },
  )
}

export async function nativeCreateSkill(
  serverId: string | undefined,
  input: { name: string; description: string; content: string; agentName?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill'), {
    method: 'POST',
    body: {
      name: input.name,
      description: input.description,
      content: input.content,
      ...(input.agentName !== undefined ? { agent_name: input.agentName } : {}),
    },
  })
}

export async function nativePreviewSkill(
  serverId: string | undefined,
  input: { url: string; ref?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill/preview'), {
    method: 'POST',
    body: { url: input.url, ...(input.ref !== undefined ? { ref: input.ref } : {}) },
  })
}

export async function nativeInstallSkill(
  serverId: string | undefined,
  input: {
    url: string
    agentName?: string
    isFromGit?: boolean
    displayName?: string
    publisherSourceType?: string
    objectKey?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/skill/install'), {
    method: 'POST',
    body: {
      url: input.url,
      ...(input.agentName !== undefined ? { agent_name: input.agentName } : {}),
      ...(input.isFromGit !== undefined ? { is_from_git: input.isFromGit } : {}),
      ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
      ...(input.publisherSourceType !== undefined ? { publisher_source_type: input.publisherSourceType } : {}),
      ...(input.objectKey !== undefined ? { object_key: input.objectKey } : {}),
    },
  })
}

// ============================================
// MCP 项目级审批 / Runtime 工具
// ============================================

export async function nativeInspectProjectMcp(
  serverId: string | undefined,
  input: { workspaceRoot: string; sessionId?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ workspace_root: input.workspaceRoot })
  if (input.sessionId) params.set('session_id', input.sessionId)
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/mcp/project?${params.toString()}`))
}

export async function nativeApproveProjectMcpServer(
  serverId: string | undefined,
  input: {
    workspaceRoot: string
    serverName: string
    sessionId?: string
    expectedEntryDigest?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/project/approve'), {
    method: 'POST',
    body: {
      workspace_root: input.workspaceRoot,
      server_name: input.serverName,
      ...(input.sessionId ? { session_id: input.sessionId } : {}),
      ...(input.expectedEntryDigest ? { expected_entry_digest: input.expectedEntryDigest } : {}),
    },
  })
}

export async function nativeRevokeProjectMcpServer(
  serverId: string | undefined,
  input: { workspaceRoot: string; serverName: string; sessionId?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/project/revoke'), {
    method: 'POST',
    body: {
      workspace_root: input.workspaceRoot,
      server_name: input.serverName,
      ...(input.sessionId ? { session_id: input.sessionId } : {}),
    },
  })
}

export async function nativeGetMcpRuntimeServer(
  serverId: string | undefined,
  name: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/mcp/runtime/servers/${encodeURIComponent(name)}`),
  )
}

export async function nativeListMcpRuntimeTools(
  serverId: string | undefined,
  name: string,
): Promise<unknown[]> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/mcp/runtime/servers/${encodeURIComponent(name)}/tools`),
  )
  return list(res.tools)
}

export async function nativeGetMcpRuntimeAuthStatus(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/mcp/runtime/auth/status'))
}

// ============================================
// Plugins 安装 / 更新 / 卸载
// ============================================

function pluginSourceQuery(input: { source?: string; marketplace?: string }): string {
  const params = new URLSearchParams()
  if (input.source) params.set('source', input.source)
  if (input.marketplace) params.set('marketplace', input.marketplace)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

export async function nativeMutatePlugin(
  serverId: string | undefined,
  input: { name: string; action: 'install' | 'update' | 'uninstall'; source?: string; marketplace?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/plugins/${encodeURIComponent(input.name)}/${input.action}${pluginSourceQuery(input)}`),
    { method: 'POST', body: {} },
  )
}

export async function nativePreviewGithubPlugin(
  serverId: string | undefined,
  input: { url: string; readmeLocale?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugins/github/preview'), {
    method: 'POST',
    body: {
      url: input.url,
      ...(input.readmeLocale !== undefined ? { readme_locale: input.readmeLocale } : {}),
    },
  })
}

export async function nativeImportGithubPlugin(
  serverId: string | undefined,
  source: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/plugins/github/import'), {
    method: 'POST',
    body: { source },
  })
}

// ============================================
// Model Providers 管理 / 测试
// ============================================

export async function nativeListModelProviders(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/list'))
}

export async function nativeListUserModelProviders(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/user/list'))
}

export async function nativeListModelProviderPresets(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/presets'))
}

export async function nativeGetMiniMaxApiKeyStatus(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/minimax-api-key/status'))
}

export async function nativeUpsertMiniMaxApiKey(
  serverId: string | undefined,
  input: { apiKey: string; saveAndUse?: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/minimax-api-key/upsert'), {
    method: 'POST',
    body: {
      api_key: input.apiKey,
      ...(input.saveAndUse !== undefined ? { save_and_use: input.saveAndUse } : {}),
    },
  })
}

export async function nativeGetMinimaxModelSource(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/minimax-source'))
}

export async function nativeSetMinimaxModelSource(
  serverId: string | undefined,
  source: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/minimax-source'), {
    method: 'POST',
    body: { source },
  })
}

export async function nativeRevealModelProviderApiKey(
  serverId: string | undefined,
  input: { providerID: string; keyID?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/reveal-api-key'), {
    method: 'POST',
    body: {
      provider_id: input.providerID,
      ...(input.keyID ? { key_id: input.keyID } : {}),
    },
  })
}

export async function nativeCreateUserModelProvider(
  serverId: string | undefined,
  input: {
    name?: string
    baseURL: string
    apiKey: string
    apiFormat?: string
    models?: unknown[]
    saveAndUse?: boolean
    headers?: Record<string, string>
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/model-providers/user/create'), {
    method: 'POST',
    body: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      base_url: input.baseURL,
      api_key: input.apiKey,
      ...(input.apiFormat !== undefined ? { api_format: input.apiFormat } : {}),
      ...(input.models !== undefined ? { models: input.models } : {}),
      ...(input.saveAndUse !== undefined ? { save_and_use: input.saveAndUse } : {}),
      ...(input.headers !== undefined ? { headers: input.headers } : {}),
    },
  })
}

export async function nativeUpdateUserModelProvider(
  serverId: string | undefined,
  input: {
    providerID: string
    name?: string
    baseURL?: string
    apiKey?: string
    apiFormat?: string
    enabled?: boolean
    models?: unknown[]
    saveAndUse?: boolean
    headers?: Record<string, string>
    removeHeaders?: string[]
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/model-providers/user/${encodeURIComponent(input.providerID)}/update`),
    {
      method: 'POST',
      body: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.baseURL !== undefined ? { base_url: input.baseURL } : {}),
        ...(input.apiKey !== undefined ? { api_key: input.apiKey } : {}),
        ...(input.apiFormat !== undefined ? { api_format: input.apiFormat } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.models !== undefined ? { models: input.models } : {}),
        ...(input.saveAndUse !== undefined ? { save_and_use: input.saveAndUse } : {}),
        ...(input.headers !== undefined ? { headers: input.headers } : {}),
        ...(input.removeHeaders !== undefined ? { remove_headers: input.removeHeaders } : {}),
      },
    },
  )
}

export async function nativeDeleteUserModelProvider(
  serverId: string | undefined,
  providerID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/model-providers/user/${encodeURIComponent(providerID)}/delete`),
    { method: 'POST', body: {} },
  )
}

export async function nativeDuplicateUserModelProvider(
  serverId: string | undefined,
  input: { providerID: string; name?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/model-providers/user/${encodeURIComponent(input.providerID)}/duplicate`),
    { method: 'POST', body: input.name !== undefined ? { name: input.name } : {} },
  )
}

export async function nativeTestUserModelProvider(
  serverId: string | undefined,
  input: { providerID: string; apiKey?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/model-providers/user/${encodeURIComponent(input.providerID)}/test`),
    { method: 'POST', body: input.apiKey !== undefined ? { api_key: input.apiKey } : {} },
  )
}

export async function nativeTestUserModel(
  serverId: string | undefined,
  input: { providerID: string; modelID: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/model-providers/user/${encodeURIComponent(input.providerID)}/models/${encodeURIComponent(input.modelID)}/test`,
    ),
    { method: 'POST', body: {} },
  )
}

export async function nativeDiscoverUserModels(
  serverId: string | undefined,
  providerID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/model-providers/user/${encodeURIComponent(providerID)}/models/discover`),
  )
}

export async function nativeUpdateUserModelParameters(
  serverId: string | undefined,
  input: {
    providerID: string
    modelID: string
    contextLimit: number
    maxOutputTokens: number
    expectedContextLimit: number
    expectedMaxOutputTokens: number
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/model-providers/user/${encodeURIComponent(input.providerID)}/models/${encodeURIComponent(input.modelID)}/parameters/update`,
    ),
    {
      method: 'POST',
      body: {
        context_limit: input.contextLimit,
        max_output_tokens: input.maxOutputTokens,
        expected_context_limit: input.expectedContextLimit,
        expected_max_output_tokens: input.expectedMaxOutputTokens,
      },
    },
  )
}

export async function nativeUpdateMinimaxModelContext(
  serverId: string | undefined,
  input: { modelID: string; contextLimit: number; expectedContextLimit: number },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/model-providers/minimax/models/${encodeURIComponent(input.modelID)}/context/update`),
    {
      method: 'POST',
      body: {
        context_limit: input.contextLimit,
        expected_context_limit: input.expectedContextLimit,
      },
    },
  )
}

export async function nativeUnrestUserModelApiKey(
  serverId: string | undefined,
  input: { providerID: string; keyID: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/model-providers/user/${encodeURIComponent(input.providerID)}/api-keys/${encodeURIComponent(input.keyID)}/unrest`,
    ),
    { method: 'POST', body: {} },
  )
}

// ============================================
// Git 写操作与变更查询
// ============================================

export async function nativeGetWorkspaceGitChanges(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/git/changes?${params.toString()}`))
}

export async function nativeGetWorkspaceGitBranchPicker(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/git/branch-picker?${params.toString()}`))
}

export async function nativeGetWorkspaceGitDefaultBranch(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/git/default-branch?${params.toString()}`))
}

export async function nativeProbeWorkspaceGit(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ workspace: workspaceOfInput(input.directory) })
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/file/git/probe?${params.toString()}`))
}

export async function nativeApplyWorkspaceGitChangeAction(
  serverId: string | undefined,
  input: {
    directory?: string
    action: string
    scope?: string
    path?: string
    paths?: string[]
    originalPath?: string
  },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/change-action'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      action: input.action,
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.paths !== undefined ? { paths: input.paths } : {}),
      ...(input.originalPath !== undefined ? { original_path: input.originalPath } : {}),
    },
  })
}

export async function nativeCommitWorkspaceGit(
  serverId: string | undefined,
  input: { directory?: string; message: string; includeUnstaged?: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/commit'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      message: input.message,
      ...(input.includeUnstaged !== undefined ? { include_unstaged: input.includeUnstaged } : {}),
    },
  })
}

export async function nativeCommitAndPushWorkspaceGit(
  serverId: string | undefined,
  input: { directory?: string; message: string; includeUnstaged?: boolean },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/commit-and-push'), {
    method: 'POST',
    body: {
      workspace: workspaceOfInput(input.directory),
      message: input.message,
      ...(input.includeUnstaged !== undefined ? { include_unstaged: input.includeUnstaged } : {}),
    },
  })
}

export async function nativePushWorkspaceGit(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/push'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory) },
  })
}

export async function nativeCreateWorkspaceGitBranch(
  serverId: string | undefined,
  input: { directory?: string; branch: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/create-branch'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory), branch: input.branch },
  })
}

export async function nativeCheckoutWorkspaceGitBranch(
  serverId: string | undefined,
  input: { directory?: string; branch: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/checkout'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory), branch: input.branch },
  })
}

export async function nativeSuggestCommitMessage(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/commit-message'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory) },
  })
}

export async function nativeInvalidateWorkspaceGitSnapshots(
  serverId: string | undefined,
  input: { directory?: string } = {},
): Promise<Record<string, unknown>> {
  if (input.directory) {
    return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/invalidate'), {
      method: 'POST',
      body: { workspace: workspaceOfInput(input.directory) },
    })
  }
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/git/invalidate-all'), {
    method: 'POST',
    body: {},
  })
}



// ============================================
// IDE / 系统打开（mcode /file/ide-apps 等）
// ============================================

export interface McodeIdeApp {
  id: string
  name: string
  family?: string
  available?: boolean
}

function adaptIdeApps(raw: unknown): McodeIdeApp[] {
  const root = rec(raw)
  const rows = Array.isArray(raw) ? raw : list(root.apps ?? root.items)
  return rows.flatMap(item => {
    const app = rec(item)
    const id = str(app.id) ?? str(app.app_id) ?? str(app.appId) ?? ''
    if (!id) return []
    return [
      {
        id,
        name: str(app.name) ?? id,
        ...(str(app.family) ? { family: str(app.family) } : {}),
        ...(app.available !== undefined ? { available: app.available !== false } : {}),
      },
    ]
  })
}

export async function nativeListIdeApps(serverId: string | undefined): Promise<McodeIdeApp[]> {
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/file/ide-apps'))
  return adaptIdeApps(res)
}

export async function nativeOpenWorkspaceFileInIde(
  serverId: string | undefined,
  input: { ideID: string; directory?: string; path?: string },
): Promise<void> {
  const body: Record<string, unknown> = { ide_id: input.ideID }
  if (input.directory) body.workspace = workspaceOfInput(input.directory)
  if (input.path) body.path = input.path
  await mcodeRequest(serverId, mcodeApi('/file/open-in-ide'), { method: 'POST', body })
}

export async function nativeRevealWorkspaceFile(
  serverId: string | undefined,
  input: { directory?: string; path: string },
): Promise<void> {
  await mcodeRequest(serverId, mcodeApi('/file/reveal'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory), path: input.path },
  })
}

export async function nativeOpenWorkspaceFile(
  serverId: string | undefined,
  input: { directory?: string; path: string },
): Promise<void> {
  await mcodeRequest(serverId, mcodeApi('/file/open'), {
    method: 'POST',
    body: { workspace: workspaceOfInput(input.directory), path: input.path },
  })
}


// ============================================
// LLM 上下文检查器（app-server 调试路由）
// ============================================

export async function nativeGetLlmContextCapture(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/debug/llm-context/capture'))
}

export async function nativeSetLlmContextCapture(
  serverId: string | undefined,
  enabled: boolean,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/debug/llm-context/capture'), {
    method: 'PUT',
    body: { enabled },
  })
}

export async function nativeListLlmContextSessions(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/debug/llm-context/sessions'))
}

export async function nativeGetSessionLlmContextOverview(
  serverId: string | undefined,
  input: { sessionID: string; knownRevision?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.knownRevision) params.set('known_revision', input.knownRevision)
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/debug/llm-context${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeGetSessionLlmContextCall(
  serverId: string | undefined,
  input: { sessionID: string; callID: string },
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(
      `/session/${encodeURIComponent(input.sessionID)}/debug/llm-context/calls/${encodeURIComponent(input.callID)}`,
    ),
  )
}

export async function nativeClearSessionLlmContextHistory(
  serverId: string | undefined,
  sessionID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/debug/llm-context`),
    { method: 'DELETE' },
  )
}


// ============================================
// Cron 自动化（v2 definitions）
// ============================================

export async function nativeListCronDefinitions(
  serverId: string | undefined,
  input: { limit?: number; cursor?: string; includeDeleted?: boolean; agentName?: string } = {},
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams()
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.cursor) params.set('cursor', input.cursor)
  if (input.includeDeleted !== undefined) params.set('include_deleted', String(input.includeDeleted))
  if (input.agentName) params.set('agent_name', input.agentName)
  const qs = params.toString()
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/cron/definitions${qs ? `?${qs}` : ''}`),
  )
}

export async function nativeCreateCronDefinition(
  serverId: string | undefined,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/cron/definitions'), {
    method: 'POST',
    body,
  })
}

export async function nativeUpdateCronDefinition(
  serverId: string | undefined,
  cronID: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/cron/definitions/${encodeURIComponent(cronID)}`),
    { method: 'PATCH', body },
  )
}

export async function nativeDeleteCronDefinition(
  serverId: string | undefined,
  cronID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/cron/definitions/${encodeURIComponent(cronID)}`),
    { method: 'DELETE' },
  )
}

export async function nativeTriggerCronRun(
  serverId: string | undefined,
  cronID: string,
): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/cron/definitions/${encodeURIComponent(cronID)}/runs`),
    { method: 'POST', body: {} },
  )
}

// ============================================
// OCC bridge 扩展：mcode 运行时配置
// ============================================

export interface McodeRuntimeConfigValues {
  configPath?: string
  exists?: boolean
  subagentMaxConcurrentPerSession: number | null
  effectiveSubagentMaxConcurrentPerSession: number
  compactionTriggerAt: number | null
}

export async function nativeGetMcodeRuntimeConfig(
  serverId: string | undefined,
): Promise<McodeRuntimeConfigValues> {
  return mcodeRequest<McodeRuntimeConfigValues>(serverId, mcodeApi('/occ/runtime-config'))
}

export async function nativeSetMcodeRuntimeConfig(
  serverId: string | undefined,
  input: {
    subagentMaxConcurrentPerSession?: number | null
    compactionTriggerAt?: number | null
  },
): Promise<McodeRuntimeConfigValues> {
  const body: Record<string, unknown> = {}
  if (Object.prototype.hasOwnProperty.call(input, 'subagentMaxConcurrentPerSession')) {
    body.subagentMaxConcurrentPerSession = input.subagentMaxConcurrentPerSession
  }
  if (Object.prototype.hasOwnProperty.call(input, 'compactionTriggerAt')) {
    body.compactionTriggerAt = input.compactionTriggerAt
  }
  return mcodeRequest<McodeRuntimeConfigValues>(serverId, mcodeApi('/occ/runtime-config'), {
    method: 'PUT',
    body,
  })
}

export async function nativeGenerateText(
  serverId: string | undefined,
  input: { prompt: string; model?: { providerID: string; id: string } },
): Promise<string> {
  let workspace = ''
  try {
    const info = await mcodeRequest<Record<string, unknown>>(serverId, '/api/info')
    workspace = str(info.workspaceDir) ?? str(info.workspace_dir) ?? ''
  } catch {
    // /api/info 不可用时使用默认工作区
  }
  const requestedModel = input.model
  const model =
    requestedModel?.providerID && requestedModel.id
      ? { provider_id: requestedModel.providerID, model_id: requestedModel.id }
      : undefined
  return generateWithTempSession(serverId, { prompt: input.prompt, workspace, model })
}
