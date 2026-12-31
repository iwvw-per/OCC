// ============================================
// mcode 主机用量统计聚合
// ============================================
//
// OpenCode 有主机级聚合端点 /api/experimental/session/stats；mcode 只有
// 单会话 /session/:id/usage（按模型调用逐行记录）与会话列表。这里把同一台
// OCC 主机的会话 usage 行聚合成 UsageStatsSurface 需要的 UsageStatsInfo，
// 让用量统计页在 mcode 主机上也能用；结果按查询条件短缓存，避免热图与
// 主卡片两个并发请求重复扫一遍所有会话。

import { mcodeRequest, mcodeApi } from '../../mcodeClient'
import { rec, str, num, list } from '../../v2/adapt'
import type {
  UsageStatsInfo,
  UsageStatsModelUsage,
  UsageStatsQuery,
  UsageStatsToolTotals,
  UsageStatsToolUsage,
  UsageStatsTokenUsage,
} from '../../usageStats'

interface RawMcodeSession {
  id: string
  workspace: string
  parentID: string
  created: number
  updated: number
}

interface RawUsageRow {
  ts: number
  model: string
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  cost: number
  turnID: string
}

interface ProjectKeyIndex {
  exact: Map<string, string>
  roots: Array<{ root: string; key: string }>
  fallback: string
}

function adaptRawSession(raw: unknown): RawMcodeSession | null {
  const s = rec(raw)
  const id = str(s.session_id) ?? str(s.sessionId) ?? str(s.id) ?? ''
  if (!id) return null
  return {
    id,
    workspace: str(s.workspace_dir) ?? str(s.workspaceDir) ?? '',
    parentID: str(s.parent_session_id) ?? str(s.parentSessionId) ?? '',
    created: num(s.created_at) ?? num(s.createdAt) ?? 0,
    updated: num(s.updated_at) ?? num(s.updatedAt) ?? num(s.last_active_at) ?? 0,
  }
}

function buildProjectIndex(raw: unknown): ProjectKeyIndex {
  const exact = new Map<string, string>()
  const roots: Array<{ root: string; key: string }> = []
  let fallback = 'default'
  for (const item of list(rec(raw).projects)) {
    const project = rec(rec(item).project ?? item)
    const key = str(project.key) ?? str(project.project_id) ?? str(project.projectId) ?? ''
    if (!key) continue
    if (key === 'default') fallback = key
    const workspace = str(project.workspace_dir) ?? str(project.workspaceDir)
    if (workspace) exact.set(workspace.replace(/\/+$/, ''), key)
    for (const rootRaw of list(project.workspace_roots ?? project.workspaceRoots)) {
      const root = str(rootRaw)
      if (root) roots.push({ root: root.replace(/\/+$/, ''), key })
    }
  }
  roots.sort((a, b) => b.root.length - a.root.length)
  return { exact, roots, fallback }
}

function projectKeyOfWorkspace(workspace: string, index: ProjectKeyIndex): string {
  const normalized = workspace.replace(/\/+$/, '')
  if (!normalized) return index.fallback
  const exact = index.exact.get(normalized)
  if (exact) return exact
  for (const { root, key } of index.roots) {
    if (normalized === root || normalized.startsWith(`${root}/`)) return key
  }
  return index.fallback
}

function adaptUsageRows(raw: unknown): RawUsageRow[] {
  const rows = list(rec(raw).rows)
  return rows.flatMap(rowRaw => {
    const row = rec(rowRaw)
    const ts = num(row.ts) ?? num(row.timestamp) ?? num(row.created_at)
    if (ts == null) return []
    return [
      {
        ts,
        model: str(row.model) ?? '',
        input: num(row.input_tokens) ?? num(row.inputTokens) ?? 0,
        output: num(row.output_tokens) ?? num(row.outputTokens) ?? 0,
        reasoning: num(row.reasoning_tokens) ?? num(row.reasoningTokens) ?? 0,
        cacheRead: num(row.cache_read_tokens) ?? num(row.cacheReadTokens) ?? 0,
        cacheWrite: num(row.cache_write_tokens) ?? num(row.cacheWriteTokens) ?? 0,
        cost: num(row.cost_usd) ?? num(row.costUsd) ?? 0,
        turnID: str(row.turn_id) ?? str(row.turnId) ?? '',
      },
    ]
  })
}

function emptyTokens(): Required<Pick<UsageStatsTokenUsage, 'input' | 'output' | 'reasoning'>> & {
  cache: { read: number; write: number }
} {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function addTokens(target: ReturnType<typeof emptyTokens>, row: RawUsageRow): void {
  target.input += row.input
  target.output += row.output
  target.reasoning += row.reasoning
  target.cache.read += row.cacheRead
  target.cache.write += row.cacheWrite
}

function parseModel(raw: string): { providerID: string; id: string } {
  const value = raw.trim()
  if (!value) return { providerID: 'unknown', id: 'unknown' }
  const slash = value.indexOf('/')
  if (slash <= 0) return { providerID: 'unknown', id: value }
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) || 'unknown' }
}

function makeDateFormatter(timezone: string | undefined): (ts: number) => string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    return ts => formatter.format(new Date(ts))
  } catch {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    return ts => formatter.format(new Date(ts))
  }
}

function computeStreak(activity: Array<{ date: string; steps: number }>): number {
  if (activity.length === 0) return 0
  const dayNumbers = activity
    .map(item => Math.floor(Date.parse(`${item.date}T00:00:00Z`) / 86_400_000))
    .filter(n => Number.isFinite(n))
    .sort((a, b) => a - b)
  if (dayNumbers.length === 0) return 0
  let streak = 1
  for (let i = dayNumbers.length - 1; i > 0; i--) {
    if (dayNumbers[i] - dayNumbers[i - 1] === 1) streak += 1
    else break
  }
  return streak
}

function percentile50(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

interface ToolAccumulator {
  calls: number
  succeeded: number
  failed: number
  unfinished: number
  durations: number[]
}

function collectToolUsage(
  sessions: RawMcodeSession[],
  messagesBySession: Map<string, unknown[]>,
  from: number,
  to: number,
): Record<string, ToolAccumulator> {
  const byTool: Record<string, ToolAccumulator> = {}
  for (const session of sessions) {
    for (const rawMessage of messagesBySession.get(session.id) ?? []) {
      const message = rec(rawMessage)
      const ts = num(message.timestamp) ?? num(message.created_at) ?? 0
      if (ts > 0 && (ts < from || ts >= to)) continue
      for (const rawCall of list(message.tool_calls ?? message.toolCalls)) {
        const call = rec(rawCall)
        const name = str(call.tool_name) ?? str(call.toolName) ?? 'unknown'
        const status = num(call.tool_call_status) ?? num(call.toolCallStatus)
        const bucket = (byTool[name] ??= { calls: 0, succeeded: 0, failed: 0, unfinished: 0, durations: [] })
        bucket.calls += 1
        if (status === 2) bucket.succeeded += 1
        else if (status === 3) bucket.failed += 1
        else bucket.unfinished += 1
        const duration = num(call.tool_call_duration_ms) ?? num(call.toolCallDurationMs)
        if (duration != null && duration >= 0) bucket.durations.push(duration)
      }
    }
  }
  return byTool
}

export interface McodeUsageStatsRaw {
  sessions: unknown[]
  projects: unknown
  usageBySession: Map<string, unknown>
  messagesBySession?: Map<string, unknown[]>
}

/** 纯聚合入口，便于单测；真实数据由 fetchMcodeUsageStats 采集。 */
export function aggregateMcodeUsageStats(raw: McodeUsageStatsRaw, query: UsageStatsQuery): UsageStatsInfo {
  const projectIndex = buildProjectIndex(raw.projects)
  const sessions = raw.sessions
    .map(adaptRawSession)
    .filter((s): s is RawMcodeSession => s != null)
    .filter(session => {
      if (query.project && projectKeyOfWorkspace(session.workspace, projectIndex) !== query.project) return false
      if (query.from != null && session.updated > 0 && session.updated < query.from) return false
      if (query.to != null && session.created > query.to) return false
      return true
    })

  const from = query.from ?? 0
  const to = query.to ?? Number.MAX_SAFE_INTEGER
  const dateOf = makeDateFormatter(query.timezone)
  const tokens = emptyTokens()
  const activityByDate = new Map<string, number>()
  const modelById = new Map<string, UsageStatsModelUsage>()
  const promptKeys = new Set<string>()
  let cost = 0
  let steps = 0
  let rootSessions = 0
  let subagents = 0
  let minTs: number | undefined
  let maxTs: number | undefined

  for (const session of sessions) {
    const rawUsage = raw.usageBySession.get(session.id)
    if (rawUsage == null) continue
    const rows = adaptUsageRows(rawUsage).filter(row => row.ts >= from && row.ts < to)
    if (rows.length === 0) continue
    if (session.parentID) subagents += 1
    else rootSessions += 1
    steps += rows.length
    for (const row of rows) {
      addTokens(tokens, row)
      cost += row.cost
      if (minTs == null || row.ts < minTs) minTs = row.ts
      if (maxTs == null || row.ts > maxTs) maxTs = row.ts
      if (row.turnID) promptKeys.add(`${session.id}:${row.turnID}`)
      const date = dateOf(row.ts)
      activityByDate.set(date, (activityByDate.get(date) ?? 0) + 1)
      const model = parseModel(row.model)
      const key = `${model.providerID}/${model.id}`
      let entry = modelById.get(key)
      if (!entry) {
        entry = { model, steps: 0, tokens: emptyTokens(), cost: 0 }
        modelById.set(key, entry)
      }
      entry.steps += 1
      addTokens(entry.tokens as ReturnType<typeof emptyTokens>, row)
      entry.cost += row.cost
    }
  }

  const activity = Array.from(activityByDate.entries())
    .map(([date, stepCount]) => ({ date, steps: stepCount }))
    .sort((a, b) => a.date.localeCompare(b.date))

  let tools: UsageStatsInfo['tools'] = { mode: 'none' }
  if (query.tools && query.tools !== 'none' && raw.messagesBySession) {
    const byTool = collectToolUsage(sessions, raw.messagesBySession, from, to)
    const totals: UsageStatsToolTotals = { calls: 0, succeeded: 0, failed: 0, unfinished: 0 }
    const usage: UsageStatsToolUsage[] = []
    for (const [name, bucket] of Object.entries(byTool)) {
      totals.calls += bucket.calls
      totals.succeeded += bucket.succeeded
      totals.failed += bucket.failed
      totals.unfinished += bucket.unfinished
      const p50 = percentile50(bucket.durations)
      usage.push({
        name,
        calls: bucket.calls,
        succeeded: bucket.succeeded,
        failed: bucket.failed,
        unfinished: bucket.unfinished,
        ...(p50 != null ? { durationP50: p50 } : {}),
      })
    }
    usage.sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    tools = query.tools === 'detail' ? { mode: 'detail', totals, usage } : { mode: 'summary', totals }
  }

  return {
    range: {
      from: query.from ?? minTs ?? 0,
      to: query.to ?? (maxTs != null ? maxTs + 1 : Date.now()),
    },
    sessions: rootSessions,
    subagents,
    prompts: promptKeys.size,
    steps,
    tokens,
    cost,
    tools,
    activeDays: activity.length,
    streak: computeStreak(activity),
    activity,
    models: Array.from(modelById.values()).sort((a, b) => b.steps - a.steps || b.cost - a.cost),
  }
}

interface CachedUsageStats {
  expiresAt: number
  value: UsageStatsInfo
}

const usageCache = new Map<string, CachedUsageStats>()
const inflightUsage = new Map<string, Promise<UsageStatsInfo>>()
const USAGE_CACHE_TTL_MS = 15_000

function usageCacheKey(serverId: string | undefined, query: UsageStatsQuery): string {
  return JSON.stringify([
    serverId ?? '',
    query.from ?? null,
    query.to ?? null,
    query.project ?? '',
    query.timezone ?? '',
    query.tools ?? '',
  ])
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await fn(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

async function fetchSessionMessagesForTools(
  serverId: string | undefined,
  sessionID: string,
  from: number,
): Promise<unknown[]> {
  const out: unknown[] = []
  let cursor: string | undefined
  const maxMessages = 1000
  for (let page = 0; page < 6 && out.length < maxMessages; page++) {
    const params = new URLSearchParams()
    params.set('limit', '200')
    if (cursor) params.set('before', cursor)
    const res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(sessionID)}/message?${params.toString()}`),
    )
    const batch = list(res.messages)
    if (batch.length === 0) break
    out.push(...batch)
    let oldestTs: number | undefined
    for (const raw of batch) {
      const ts = num(rec(raw).timestamp) ?? num(rec(raw).created_at) ?? 0
      if (ts > 0 && (oldestTs == null || ts < oldestTs)) oldestTs = ts
    }
    if (from > 0 && oldestTs != null && oldestTs < from) break
    if (res.has_more !== true && res.hasMore !== true) break
    cursor =
      str(res.next_cursor) ??
      str(res.nextCursor) ??
      str(res.last_msg_id) ??
      str(res.lastMsgId) ??
      str(rec(batch[0]).msg_id) ??
      str(rec(batch[0]).msgId)
    if (!cursor) break
  }
  return out
}

const rawUsageCache = new Map<string, { expiresAt: number; value: Record<string, unknown> }>()
const rawUsageInflight = new Map<string, Promise<Record<string, unknown>>>()
const RAW_USAGE_TTL_MS = 30_000

async function fetchSessionUsageRaw(
  serverId: string | undefined,
  sessionID: string,
): Promise<Record<string, unknown>> {
  const key = `${serverId ?? ''}\0${sessionID}`
  const cached = rawUsageCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const inflight = rawUsageInflight.get(key)
  if (inflight) return inflight
  const request = mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/usage`),
  )
    .then(value => {
      if (rawUsageCache.size >= 64) {
        const oldest = rawUsageCache.keys().next().value
        if (oldest != null) rawUsageCache.delete(oldest)
      }
      rawUsageCache.set(key, { value, expiresAt: Date.now() + RAW_USAGE_TTL_MS })
      return value
    })
    .finally(() => {
      rawUsageInflight.delete(key)
    })
  rawUsageInflight.set(key, request)
  return request
}

const sessionsSnapshotCache = new Map<
  string,
  { expiresAt: number; sessions: unknown[]; projects: unknown }
>()
const sessionsSnapshotInflight = new Map<string, Promise<{ sessions: unknown[]; projects: unknown }>>()
const SESSIONS_SNAPSHOT_TTL_MS = 5_000

async function fetchSessionsSnapshot(
  serverId: string | undefined,
): Promise<{ sessions: unknown[]; projects: unknown }> {
  const key = serverId ?? ''
  const cached = sessionsSnapshotCache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return { sessions: cached.sessions, projects: cached.projects }
  }
  const inflight = sessionsSnapshotInflight.get(key)
  if (inflight) return inflight
  const request = Promise.all([
    mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/projects')).catch(
      (): Record<string, unknown> => ({ projects: [] }),
    ),
    mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi('/session/search?limit=500&include_archived=true'),
    ),
  ])
    .then(([projects, search]) => {
      const snapshot = { sessions: list(search.sessions), projects }
      sessionsSnapshotCache.set(key, {
        ...snapshot,
        expiresAt: Date.now() + SESSIONS_SNAPSHOT_TTL_MS,
      })
      return snapshot
    })
    .finally(() => {
      sessionsSnapshotInflight.delete(key)
    })
  sessionsSnapshotInflight.set(key, request)
  return request
}

async function fetchMcodeUsageStats(serverId: string | undefined, query: UsageStatsQuery): Promise<UsageStatsInfo> {
  const { projects, sessions: rawSessions } = await fetchSessionsSnapshot(serverId)
  const projectIndex = buildProjectIndex(projects)
  const sessions = rawSessions
    .map(adaptRawSession)
    .filter((s): s is RawMcodeSession => s != null)
    .filter(session => {
      if (query.project && projectKeyOfWorkspace(session.workspace, projectIndex) !== query.project) return false
      if (query.from != null && session.updated > 0 && session.updated < query.from) return false
      if (query.to != null && session.created > query.to) return false
      return true
    })

  const usageResults = await mapWithConcurrency(sessions, 6, async session => {
    try {
      const usage = await fetchSessionUsageRaw(serverId, session.id)
      return [session.id, usage] as const
    } catch {
      return null
    }
  })
  const usageBySession = new Map<string, unknown>()
  for (const entry of usageResults) {
    if (entry) usageBySession.set(entry[0], entry[1])
  }

  let messagesBySession: Map<string, unknown[]> | undefined
  if (query.tools && query.tools !== 'none') {
    const from = query.from ?? 0
    const messageResults = await mapWithConcurrency(sessions, 6, async session => {
      try {
        return [session.id, await fetchSessionMessagesForTools(serverId, session.id, from)] as const
      } catch {
        return null
      }
    })
    messagesBySession = new Map<string, unknown[]>()
    for (const entry of messageResults) {
      if (entry) messagesBySession.set(entry[0], entry[1])
    }
  }

  return aggregateMcodeUsageStats(
    { sessions: rawSessions, projects, usageBySession, messagesBySession },
    query,
  )
}

export async function getMcodeUsageStats(serverId: string | undefined, query: UsageStatsQuery): Promise<UsageStatsInfo> {
  const key = usageCacheKey(serverId, query)
  const cached = usageCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const inflight = inflightUsage.get(key)
  if (inflight) return inflight
  const request = fetchMcodeUsageStats(serverId, query)
    .then(value => {
      if (usageCache.size >= 24) {
        const oldest = usageCache.keys().next().value
        if (oldest != null) usageCache.delete(oldest)
      }
      usageCache.set(key, { value, expiresAt: Date.now() + USAGE_CACHE_TTL_MS })
      return value
    })
    .finally(() => {
      inflightUsage.delete(key)
    })
  inflightUsage.set(key, request)
  return request
}

/** 测试用：清空缓存。 */
export function clearMcodeUsageStatsCacheForTest(): void {
  usageCache.clear()
  inflightUsage.clear()
  rawUsageCache.clear()
  rawUsageInflight.clear()
  sessionsSnapshotCache.clear()
  sessionsSnapshotInflight.clear()
}
