// ============================================
// 摘要 / 展开明细加载器（阶段 3）
// ============================================
// 串联：能力协商策略 → 摘要缓存（内存 + IndexedDB）→ 服务端拉取 → inflight 合并。
// 约束：
// - 同一会话/轮次并发请求合并成一次远端调用（inflight map）；
// - 缓存 revision/updatedAt 落后于当前会话时失效重拉；
// - 远端失败但本地有旧摘要时返回 stale 结果，不阻塞界面；
// - 远端返回空但本地有缓存时回退缓存。

import type { TurnSummary } from './canonical'
import type { SummaryStrategy } from './summaryStrategy'
import { shouldInvalidateSummaryCache } from './summaryStrategy'
import { conversationSummaryCache, turnDetailCache } from '../../store/conversationCache'

export interface SummaryLoadResult {
  summaries: TurnSummary[]
  fromCache: boolean
  /** 远端刷新失败/未返回时回退到的本地旧缓存 */
  stale?: boolean
  source?: SummaryStrategy['source']
  revision?: number
  updatedAt?: number
}

export interface LoadSummariesOptions {
  sessionKey: string
  revision?: number
  updatedAt?: number
  strategy?: SummaryStrategy
  forceRefresh?: boolean
  /** 远端摘要获取（服务端 skeleton / bridge occ_summary / 客户端小页聚合） */
  fetchSummary: () => Promise<{ summaries: TurnSummary[]; revision?: number; updatedAt?: number } | null>
}

const summaryInflight = new Map<string, Promise<SummaryLoadResult>>()
const detailInflight = new Map<string, Promise<unknown | null>>()

export async function loadTurnSummaries(options: LoadSummariesOptions): Promise<SummaryLoadResult> {
  const { sessionKey, revision, updatedAt, strategy, forceRefresh } = options
  const inflightKey = sessionKey
  const existing = summaryInflight.get(inflightKey)
  if (existing && !forceRefresh) return existing

  const task = (async (): Promise<SummaryLoadResult> => {
    const cached = forceRefresh ? null : conversationSummaryCache.get(sessionKey)
    if (cached) {
      const meta = conversationSummaryCache.getMeta(sessionKey)
      if (
        !shouldInvalidateSummaryCache({
          cachedRevision: meta?.revision,
          currentRevision: revision,
          cachedUpdatedAt: meta?.updatedAt,
          currentUpdatedAt: updatedAt,
        })
      ) {
        return {
          summaries: cached,
          fromCache: true,
          ...(strategy ? { source: strategy.source } : {}),
          ...(meta?.revision != null ? { revision: meta.revision } : {}),
          ...(meta ? { updatedAt: meta.updatedAt } : {}),
        }
      }
    }

    let remote: { summaries: TurnSummary[]; revision?: number; updatedAt?: number } | null = null
    try {
      remote = await options.fetchSummary()
    } catch {
      remote = null
    }

    if (!remote || remote.summaries.length === 0) {
      if (cached) {
        const meta = conversationSummaryCache.getMeta(sessionKey)
        return {
          summaries: cached,
          fromCache: true,
          stale: true,
          ...(strategy ? { source: strategy.source } : {}),
          ...(meta?.revision != null ? { revision: meta.revision } : {}),
          ...(meta ? { updatedAt: meta.updatedAt } : {}),
        }
      }
      return { summaries: [], fromCache: false, ...(strategy ? { source: strategy.source } : {}) }
    }

    const savedRevision = remote.revision ?? revision
    const savedUpdatedAt = remote.updatedAt ?? updatedAt ?? Date.now()
    await conversationSummaryCache.put(sessionKey, remote.summaries, {
      ...(savedRevision != null ? { revision: savedRevision } : {}),
      now: savedUpdatedAt,
    })
    return {
      summaries: remote.summaries,
      fromCache: false,
      ...(strategy ? { source: strategy.source } : {}),
      ...(savedRevision != null ? { revision: savedRevision } : {}),
      updatedAt: savedUpdatedAt,
    }
  })()

  summaryInflight.set(inflightKey, task)
  try {
    return await task
  } finally {
    if (summaryInflight.get(inflightKey) === task) summaryInflight.delete(inflightKey)
  }
}

export interface LoadTurnDetailOptions {
  sessionKey: string
  turnId: string
  segmentId?: string
  forceRefresh?: boolean
  fetchDetail: () => Promise<unknown | null>
}

/** 按轮/按段展开明细加载：缓存 + inflight 合并。 */
export async function loadTurnDetail(options: LoadTurnDetailOptions): Promise<unknown | null> {
  const { sessionKey, turnId, segmentId, forceRefresh } = options
  const inflightKey = turnDetailCache.keyOf(sessionKey, turnId, segmentId)
  const existing = detailInflight.get(inflightKey)
  if (existing && !forceRefresh) return existing

  const task = (async (): Promise<unknown | null> => {
    if (!forceRefresh) {
      const cached = turnDetailCache.get(sessionKey, turnId, segmentId)
      if (cached != null) return cached
    }
    let remote: unknown | null = null
    try {
      remote = await options.fetchDetail()
    } catch {
      remote = null
    }
    if (remote != null) {
      await turnDetailCache.put(sessionKey, turnId, remote, { segmentId })
      return remote
    }
    // 失败时回退旧缓存（即使 forceRefresh）
    return turnDetailCache.get(sessionKey, turnId, segmentId)
  })()

  detailInflight.set(inflightKey, task)
  try {
    return await task
  } finally {
    if (detailInflight.get(inflightKey) === task) detailInflight.delete(inflightKey)
  }
}

export function clearSummaryLoaderInflightForTest(): void {
  summaryInflight.clear()
  detailInflight.clear()
}
