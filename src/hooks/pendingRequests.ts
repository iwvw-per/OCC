/**
 * 待处理请求缓存(permission / question)。
 *
 * 从 `useGlobalEvents` 抽出的纯状态与纯操作:处理「permission/question 事件
 * 先于 session.created 到达」的时序问题。这里不碰 React,也不订阅事件,
 * 便于单独测试过期/去重/上限等边界。
 */
import type { ApiPermissionRequest, ApiQuestionRequest } from '../api/types'

export interface PendingRequest<T> {
  request: T
  timestamp: number
}

/** 同一 session 可能有多个 pending 请求,所以用数组。 */
export const pendingPermissions = new Map<string, PendingRequest<ApiPermissionRequest>[]>()
export const pendingQuestions = new Map<string, PendingRequest<ApiQuestionRequest>[]>()

/** 5 秒后过期,防止内存泄漏 */
export const PENDING_TIMEOUT = 5000

/** late pending 请求(权限/问答)的驻留上限与过期时间。断连窗口内 replied 事件可能永久丢失,必须靠 TTL 兜底清理。 */
export const LATE_PENDING_TIMEOUT = 5 * 60 * 1000
export const LATE_PENDING_MAX = 200

export interface LatePendingRequest {
  requestId: string
  sessionId: string
  type: 'permission' | 'question'
  description?: string
  scopeKey: string
  directory?: string
  timestamp: number
}

export function pruneLatePendingRequests(map: Map<string, LatePendingRequest>) {
  const now = Date.now()
  for (const [key, entry] of map) {
    if (now - (entry.timestamp ?? 0) > LATE_PENDING_TIMEOUT) {
      map.delete(key)
    }
  }
  // Map 保持插入顺序,超容量时从最旧的条目开始淘汰
  while (map.size > LATE_PENDING_MAX) {
    const oldest = map.keys().next()
    if (oldest.done) break
    map.delete(oldest.value)
  }
}

export function cleanupExpired<T>(map: Map<string, PendingRequest<T>[]>) {
  const now = Date.now()
  for (const [key, arr] of map) {
    const filtered = arr.filter(item => now - item.timestamp <= PENDING_TIMEOUT)
    if (filtered.length === 0) {
      map.delete(key)
    } else if (filtered.length !== arr.length) {
      map.set(key, filtered)
    }
  }
}

export function addPending<T>(map: Map<string, PendingRequest<T>[]>, sessionID: string, request: T) {
  const arr = map.get(sessionID) || []
  arr.push({ request, timestamp: Date.now() })
  map.set(sessionID, arr)
}

export function drainPending<T>(map: Map<string, PendingRequest<T>[]>, sessionID: string): T[] {
  const arr = map.get(sessionID)
  if (!arr || arr.length === 0) return []
  map.delete(sessionID)
  return arr.map(item => item.request)
}

export function getScopeKey(directories?: readonly string[]) {
  if (!directories || directories.length === 0) return '__global__'
  return directories.join('|')
}

export function removePendingByRequestId<T extends { id: string }>(
  map: Map<string, PendingRequest<T>[]>,
  sessionID: string,
  requestID: string,
) {
  const arr = map.get(sessionID)
  if (!arr || arr.length === 0) return

  const filtered = arr.filter(item => item.request.id !== requestID)
  if (filtered.length === 0) {
    map.delete(sessionID)
  } else if (filtered.length !== arr.length) {
    map.set(sessionID, filtered)
  }
}
