import type { ApiMessageWithParts } from './types'
import type { SkeletonTurnRecord } from './turnSkeleton'
import type { CompactionMarker, CompactionRow } from './v2/message'

export interface PrefetchedHistoryPage {
  fromCursor: string
  messages: ApiMessageWithParts[]
  turns?: Map<string, SkeletonTurnRecord>
  nextCursor?: string
  compactedAt?: number
  compaction?: CompactionMarker
  compactions?: CompactionRow[]
}

const MAX_PREFETCH_SESSIONS = 64
const pagesBySession = new Map<string, PrefetchedHistoryPage[]>()

function trimSessions(): void {
  while (pagesBySession.size > MAX_PREFETCH_SESSIONS) {
    const oldest = pagesBySession.keys().next().value
    if (oldest === undefined) return
    pagesBySession.delete(oldest)
  }
}

export function pushHistoryPrefetch(sessionId: string, page: PrefetchedHistoryPage): void {
  const queue = pagesBySession.get(sessionId) ?? []
  pagesBySession.delete(sessionId)
  queue.push(page)
  pagesBySession.set(sessionId, queue)
  trimSessions()
}

export function takeHistoryPrefetch(sessionId: string, cursor: string): PrefetchedHistoryPage | undefined {
  const queue = pagesBySession.get(sessionId)
  if (!queue) return undefined
  while (queue.length > 0) {
    const page = queue.shift()
    if (!page) break
    if (page.fromCursor !== cursor) continue
    if (queue.length === 0) pagesBySession.delete(sessionId)
    return page
  }
  pagesBySession.delete(sessionId)
  return undefined
}

export function clearHistoryPrefetch(sessionId: string): void {
  pagesBySession.delete(sessionId)
}

export function resetHistoryPrefetch(): void {
  pagesBySession.clear()
}
