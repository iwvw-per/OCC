// ============================================
// mcode 后台任务适配
// ============================================
//
// mcode 的任务状态是 queued / running / stopping / succeeded / failed / canceled / lost，
// 且 `background_task.updated` 事件只带 { sessionId, taskId }，不带状态。
// 这里统一做状态映射与详情拉取，避免把 succeeded 误判成 running 或把事件
// 当成「无标题、无状态」的伪任务写入面板。

import { mcodeRequest, mcodeApi } from '../../mcodeClient'
import { rec, str, num, list } from '../../v2/adapt'
import { EventTypes, type GlobalEvent } from '../../../types/api/event'

export type McodeBackgroundJobStatus = 'running' | 'completed' | 'error' | 'cancelled'

export function mapMcodeBackgroundTaskStatus(raw: unknown): McodeBackgroundJobStatus | null {
  // DesktopService 的 background-tasks 列表把状态序列化成数字：
  // 0=queued, 1=running, 2=stopping, 3=succeeded, 4=failed, 5=canceled, 6=lost。
  if (typeof raw === 'number') {
    if (raw === 0 || raw === 1 || raw === 2) return 'running'
    if (raw === 3) return 'completed'
    if (raw === 4 || raw === 6) return 'error'
    if (raw === 5) return 'cancelled'
    return null
  }
  const status = (str(raw) ?? '').toLowerCase()
  if (!status) return null
  if (status === 'succeeded' || status === 'success' || status === 'completed' || status === 'done') {
    return 'completed'
  }
  if (status === 'failed' || status === 'error' || status === 'lost') return 'error'
  if (status === 'canceled' || status === 'cancelled') return 'cancelled'
  if (status === 'queued' || status === 'running' || status === 'stopping' || status === 'pending') {
    return 'running'
  }
  return null
}

export interface McodeBackgroundJob {
  kind: 'shell'
  id: string
  sessionID: string
  status: McodeBackgroundJobStatus
  title: string
  time: { started: number; completed?: number }
}

export function adaptMcodeBackgroundTask(
  raw: Record<string, unknown>,
  fallbackSessionID = '',
): McodeBackgroundJob | null {
  if (raw.is_deleted === true || raw.isDeleted === true) return null
  const id = str(raw.task_id) ?? str(raw.taskId) ?? ''
  if (!id) return null
  const status = mapMcodeBackgroundTaskStatus(raw.status)
  if (!status) return null
  const sessionID =
    str(raw.owner_session_id) ?? str(raw.ownerSessionId) ?? str(raw.session_id) ?? str(raw.sessionId) ?? fallbackSessionID
  const created = num(raw.created_at) ?? num(raw.createdAt) ?? Date.now()
  const started = num(raw.started_at) ?? num(raw.startedAt) ?? created
  const ended = num(raw.ended_at) ?? num(raw.endedAt)
  const displayName = str(raw.display_name) ?? str(raw.displayName) ?? ''
  const command = str(raw.command) ?? ''
  const title = (displayName.trim() || command.trim() || id).slice(0, 120)
  return {
    kind: 'shell',
    id,
    sessionID,
    status,
    title,
    time: { started, ...(ended != null ? { completed: ended } : {}) },
  }
}

function normalizeMcodeBackgroundJob(
  rawTask: unknown,
  fallbackSessionID: string,
): McodeBackgroundJob | null {
  const raw = rec(rawTask)
  // 调用方可能传入已适配的 McodeBackgroundJob（nativeGetMcodeBackgroundTask
  // 的返回值），再走一次 adaptMcodeBackgroundTask 会因缺少 task_id 被丢弃。
  if (str(raw.id) && !str(raw.task_id) && !str(raw.taskId) && raw.time && typeof raw.time === 'object') {
    const status = mapMcodeBackgroundTaskStatus(raw.status)
    if (!status) return null
    const time = rec(raw.time)
    const started = num(time.started) ?? Date.now()
    const completed = num(time.completed)
    return {
      kind: 'shell',
      id: str(raw.id) ?? '',
      sessionID: str(raw.sessionID) ?? fallbackSessionID,
      status,
      title: str(raw.title) ?? str(raw.id) ?? '',
      time: { started, ...(completed != null ? { completed } : {}) },
    }
  }
  return adaptMcodeBackgroundTask(raw, fallbackSessionID)
}

export function mcodeBackgroundTaskToGlobalEvent(
  rawTask: unknown,
  fallbackSessionID: string,
  directory = '',
): GlobalEvent | null {
  const adapted = normalizeMcodeBackgroundJob(rawTask, fallbackSessionID)
  if (!adapted) return null
  return {
    directory,
    payload: {
      type: EventTypes.JOB_UPDATED,
      properties: {
        kind: adapted.kind,
        id: adapted.id,
        sessionID: adapted.sessionID || fallbackSessionID,
        status: adapted.status,
        title: adapted.title,
        time: adapted.time,
      },
    },
  } as unknown as GlobalEvent
}

/** 解析 `background_task.updated` 事件里真正携带的 sessionId / taskId。 */
export function parseMcodeBackgroundTaskUpdate(
  raw: unknown,
  serverId?: string,
): { sessionID: string; taskID: string } | null {
  const e = rec(raw)
  if (str(e.type) !== 'background_task.updated') return null
  let payload = rec(e.payload)
  const payloadJson = str(e.payload_json)
  if (payloadJson) {
    try {
      payload = rec(JSON.parse(payloadJson))
    } catch {
      payload = {}
    }
  }
  const taskID = str(payload.taskId) ?? str(payload.task_id) ?? ''
  if (!taskID) return null
  const explicitSessionID =
    str(payload.sessionId) ?? str(payload.session_id) ?? str(payload.ownerSessionId) ?? ''
  const sessionID = explicitSessionID || lookupMcodeBackgroundTaskSession(serverId, taskID) || ''
  if (!sessionID) return null
  return { sessionID, taskID }
}

const taskSessionByKey = new Map<string, string>()
const TASK_SESSION_MAP_MAX = 500

function taskSessionKey(serverId: string | undefined, taskID: string): string {
  return `${serverId ?? ''}\0${taskID}`
}

/** 记住后台任务所属会话，取消任务时无需扫描整张会话列表。 */
export function rememberMcodeBackgroundTaskSession(
  serverId: string | undefined,
  sessionID: string,
  taskID: string,
): void {
  if (!sessionID || !taskID) return
  const key = taskSessionKey(serverId, taskID)
  if (taskSessionByKey.has(key)) taskSessionByKey.delete(key)
  taskSessionByKey.set(key, sessionID)
  while (taskSessionByKey.size > TASK_SESSION_MAP_MAX) {
    const oldest = taskSessionByKey.keys().next().value
    if (oldest == null) break
    taskSessionByKey.delete(oldest)
  }
}

export function lookupMcodeBackgroundTaskSession(
  serverId: string | undefined,
  taskID: string,
): string | null {
  return taskSessionByKey.get(taskSessionKey(serverId, taskID)) ?? null
}

export async function nativeListMcodeBackgroundTasks(
  serverId: string | undefined,
  sessionID: string,
): Promise<McodeBackgroundJob[]> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/background-tasks`),
  )
  const jobs = list(res.items)
    .map(item => adaptMcodeBackgroundTask(rec(item), sessionID))
    .filter((job): job is McodeBackgroundJob => job != null)
  for (const job of jobs) rememberMcodeBackgroundTaskSession(serverId, job.sessionID || sessionID, job.id)
  return jobs
}

export async function nativeGetMcodeBackgroundTask(
  serverId: string | undefined,
  sessionID: string,
  taskID: string,
): Promise<McodeBackgroundJob | null> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/session/${encodeURIComponent(sessionID)}/background-tasks/${encodeURIComponent(taskID)}`),
  )
  const job = adaptMcodeBackgroundTask(rec(res.task ?? res), sessionID)
  if (job) rememberMcodeBackgroundTaskSession(serverId, job.sessionID || sessionID, job.id)
  return job
}
