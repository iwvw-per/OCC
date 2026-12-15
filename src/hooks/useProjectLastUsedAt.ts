// ============================================
// useProjectLastUsedAt - 项目行「最后使用时间」
//
// git worktree 的会话按目录存储，不在全局会话列表（GET /session 无 directory）里。
// 对每个目录单独 getSessions({ directory }) 取最大 time.updated，作为该项目的最后使用时间。
// 结果按 serverId 缓存 60s，避免侧栏折叠/切换时重复打远程接口；单个目录失败自动跳过，
// 由上层（本地 recentProjects 记录）兜底。
//
// 实时性：订阅该服务器的 session.created/updated 事件，一旦某目录有会话活动就
// 就地抬高该目录的 lastUsed，无需等待缓存过期或刷新页面。
// ============================================

import { useEffect, useMemo, useState } from 'react'
import { getSessions, type ApiSession } from '../api'
import { subscribeToServerEvents } from '../api/events'
import { sessionListIndexStore } from '../store/sessionListIndexStore'
import { normalizeToForwardSlash } from '../utils'

const CACHE_TTL_MS = 60_000
const cache = new Map<string, { at: number; updated?: number }>()

/**
 * 并发上限：项目多时逐个目录 getSessions 会同时打满浏览器同源连接额度
 * （约 6 条），把正在切换的会话消息请求挤到队列后面。限制为 3 条并发，
 * 让出连接给更关键的会话加载；每目录有 60s 缓存，慢一点不影响体验。
 *
 * ⚠️ 但「按目录逐个查」本身是个大坑：实测生产日志里每次网关请求平均 274ms，
 * 15 个目录 ÷ 3 并发 = 5 轮 × 274ms ≈ 1.4 秒，全部串在首屏关键路径上。
 * 因此改为**优先一次取全量**（见 fetchAllDirectoryLastUsed），只有全量失败
 * 时才退回按目录查。这条路径在项目多时能省掉绝大部分往返。
 */
const MAX_CONCURRENT_FETCHES = 2

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await worker(items[index])
    }
  })
  await Promise.all(runners)
}

/** 一次取全量会话、在本地按目录分组求最大时间 */
const ALL_SESSIONS_CACHE_TTL_MS = 60_000
const allSessionsCache = new Map<string, { at: number; sessions: Map<string, number> }>()

/**
 * 会话的「最后活动时间」，用于项目排序。
 *
 * 与 `getSessionAnchorTime` 同口径：优先服务端 `time.idle`（每轮结束的权威
 * 时间，一轮内不变，多端读到同一个值），缺失才退回 `updated` / `created`。
 *
 * ⚠️ 不要优先用 `updated`：它被 assistant 的每次流式输出持续抬高，两端在不同
 * 时刻拉到就有不同数值 → 同一份数据在多端排出不同顺序（用户明确要求完全一致）。
 */
function sessionLastActivity(session: { time?: { idle?: number; updated?: number; created?: number } }): number {
  const time = session.time
  return time?.idle ?? time?.updated ?? time?.created ?? 0
}

async function fetchAllDirectoryLastUsed(
  serverId: string,
  worktrees: string[],
): Promise<Map<string, LastUsedResult> | null> {
  const cacheKey = `${serverId}\x00all`
  const cached = allSessionsCache.get(cacheKey)
  let byDirectory: Map<string, number>

  if (cached && Date.now() - cached.at < ALL_SESSIONS_CACHE_TTL_MS) {
    byDirectory = cached.sessions
  } else {
    try {
      // 不传 directory：服务端返回该实例下所有目录的会话（一次往返）。
      // limit 取一个足够覆盖近期活动的值——这里只需要「每个目录的最大更新时间」，
      // 不需要全量历史。
      const sessions = await getSessions({ roots: true, limit: 200 }, serverId)
      byDirectory = new Map()
      const grouped = new Map<string, ApiSession[]>()
      for (const session of sessions) {
        const dir = normalizeToForwardSlash(session.directory ?? '')
        if (!dir) continue
        if (!session.time?.archived && !session.parentID) {
          let bucketList = grouped.get(dir)
          if (!bucketList) {
            bucketList = []
            grouped.set(dir, bucketList)
          }
          bucketList.push(session)
        }
        const time = sessionLastActivity(session)
        if (!time) continue
        if (time > (byDirectory.get(dir) ?? 0)) byDirectory.set(dir, time)
      }
      // 顺手把这 200 条完整会话按目录预填进侧栏索引：展开/点击任意项目时 0ms 直接出标题，
      // 避免把已拉回的标题丢弃后又让每个项目再发一条按目录请求。
      for (const [dir, list] of grouped) {
        sessionListIndexStore.seed(
          { serverId, directory: dir, view: 'active', scope: 'sidebar' },
          list,
          { limit: 5, hasMore: list.length > 5, fresh: false },
        )
      }
      allSessionsCache.set(cacheKey, { at: Date.now(), sessions: byDirectory })
    } catch {
      return null
    }
  }

  const out = new Map<string, LastUsedResult>()
  for (const worktree of worktrees) {
    const dir = normalizeToForwardSlash(worktree)
    const updated = byDirectory.get(dir)
    /**
     * 全量列表是**截断**的（limit 200），不能把「没出现在里面」当成「该目录没有会话」。
     *
     * 实测：150 条会话、20 个目录时，只要某个目录近期没有活动，它的会话就会
     * 掉出这 200 条窗口。此时若直接回 undefined，上层会退回到本地的
     * `recentProjects`（点击记录）—— 而另一台设备可能刚好加载过它、用的是真实
     * 锚点，于是**同一份数据在两端排出不同顺序**，破坏「多端顺序完全一致」的要求。
     *
     * 这里对缺失目录单独补查一次（返回 ok:false 时上层保留旧值并退避重试）。
     */
    if (updated === undefined) {
      out.set(worktree, { ok: false })
      continue
    }
    out.set(worktree, { ok: true, updated })
  }
  return out
}

function cacheKey(serverId: string, worktree: string): string {
  return `${serverId}\x00${normalizeToForwardSlash(worktree)}`
}

/** 目录最后使用时间查询结果：区分「查到了（可能为空）」与「查询失败」 */
type LastUsedResult = { ok: true; updated?: number } | { ok: false }

async function fetchDirectoryLastUsed(serverId: string, worktree: string): Promise<LastUsedResult> {
  const key = cacheKey(serverId, worktree)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return { ok: true, updated: cached.updated }

  try {
    const sessions = await getSessions({ directory: worktree, limit: 50 }, serverId)
    const activeRoots = sessions.filter(s => !s.time?.archived && !s.parentID)
    // 注意：此处查询未带 roots:true，子代理/已归档会话会占掉 limit=50 额度，结果可能不完整。
    // 仅在非空时作为陈旧种子（fresh:false）写入供首帧预览，展开后由 useSessions 后台拉取权威 roots 列表。
    if (activeRoots.length > 0) {
      sessionListIndexStore.seed(
        { serverId, directory: worktree, view: 'active', scope: 'sidebar' },
        activeRoots,
        { limit: 5, hasMore: activeRoots.length > 5, fresh: false },
      )
    }
    let max = 0
    for (const session of sessions) {
      const time = sessionLastActivity(session)
      if (time && time > max) max = time
    }
    const updated = max || undefined
    cache.set(key, { at: Date.now(), updated })
    return { ok: true, updated }
  } catch {
    // 失败不写缓存：否则会被当成「该目录没有会话」，在 TTL（60s）内一直不显示
    // 时间戳，且没有任何重试入口（移动端冷启动/弱网时表现为部分项目时间戳丢失）。
    return { ok: false }
  }
}

/**
 * 请求给定目录列表各自会话的最大更新时间，返回 worktree → 时间戳 映射。
 */
export function useProjectLastUsedAt(
  serverId: string,
  worktrees: string[],
  enabled = true,
): Record<string, number> {
  // 依赖 string 化的稳定 key，避免每次渲染的数组新引用触发重拉
  const key = useMemo(
    () => [...new Set(worktrees.map(worktree => normalizeToForwardSlash(worktree)))].sort().join('\x00'),
    [worktrees],
  )
  const [lastUsedMap, setLastUsedMap] = useState<Record<string, number>>({})
  // 重连补拉触发器：onReconnected 时递增，作为加载 effect 的依赖。
  const [reconnectNonce, setReconnectNonce] = useState(0)

  useEffect(() => {
    if (!enabled || key === '') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 禁用或空 key 时清空缓存
      setLastUsedMap({})
      return
    }
    let cancelled = false
    const directories = key.split('\x00')
    let retryTimer: number | null = null
    let retryAttempt = 0
    // 重试上限：单次 effect 内最多补拉 3 次（间隔递增），避免某目录长期失败
    // 时无限轮询。超过上限后交给下次 key/服务器变化或用户刷新。
    const MAX_RETRIES = 3

    const load = async () => {
      const results: Array<readonly [string, LastUsedResult]> = []

      // 优先：一次全量请求（1 个往返代替 N 个）。
      const bulk = await fetchAllDirectoryLastUsed(serverId, directories)
      if (cancelled) return

      if (bulk) {
        /**
         * 全量列表是截断的（limit 200），某些项目的最新会话可能不在窗口里。
         * 这些目录会被标记 ok:false，这里按目录精确补查一次 —— 否则它们会退回
         * 本地的 recentProjects，导致同一份数据在不同设备上排出不同顺序。
         */
        const missing: string[] = []
        for (const [worktree, result] of bulk) {
          results.push([worktree, result] as const)
          if (!result.ok) missing.push(worktree)
        }
        if (missing.length > 0) {
          await runWithConcurrency(missing, MAX_CONCURRENT_FETCHES, async worktree => {
            if (cancelled) return
            const result = await fetchDirectoryLastUsed(serverId, worktree)
            if (cancelled || !result.ok) return // 补查也失败：保留 ok:false，交给上层重试
            const index = results.findIndex(entry => entry[0] === worktree)
            if (index !== -1) results[index] = [worktree, result] as const
          })
          if (cancelled) return
        }
      } else {
        // 全量失败才退回按目录查（并发 2）
        await runWithConcurrency(directories, MAX_CONCURRENT_FETCHES, async worktree => {
          if (cancelled) return
          const result = await fetchDirectoryLastUsed(serverId, worktree)
          if (cancelled) return
          results.push([worktree, result] as const)
        })
        if (cancelled) return
      }

      // 与已有值合并，而不是整表替换：某目录本次查询失败（弱网/网关抖动）时，
      // 保留上次已知的时间戳，避免项目行时间戳突然消失、排序跳变。
      // 只抬高不降低，与 sessionActivityStore 的单调锚点语义一致。
      setLastUsedMap(prev => {
        const next: Record<string, number> = { ...prev }
        for (const [worktree, result] of results) {
          if (!result.ok) continue // 失败：保留旧值
          if (result.updated !== undefined) {
            if (result.updated > (next[worktree] ?? 0)) next[worktree] = result.updated
          } else {
            delete next[worktree] // 查到确实无会话：清掉
          }
        }
        return next
      })

      // 有目录查询失败则退避重试（失败不写缓存，重试成本可控），
      // 否则弱网下会一直缺时间戳直到用户手动刷新。
      if (!cancelled && retryAttempt < MAX_RETRIES && results.some(([, result]) => !result.ok)) {
        retryAttempt += 1
        const delay = 3000 * retryAttempt
        retryTimer = window.setTimeout(() => {
          if (!cancelled) void load()
        }, delay)
      }
    }

    void load()

    return () => {
      cancelled = true
      if (retryTimer !== null) window.clearTimeout(retryTimer)
    }
  }, [serverId, key, enabled, reconnectNonce])

  // 会话活动 → 就地抬高对应目录的最后使用时间，无需刷新页面。
  // 归档会话不计入（列表不显示，也不该影响项目排序）。
  useEffect(() => {
    if (!enabled || key === '') return

    const tracked = new Set(key.split('\x00'))

    const bump = (directory: string | undefined, updatedAt: number | undefined) => {
      if (!directory || !updatedAt) return
      const normalized = normalizeToForwardSlash(directory)
      if (!tracked.has(normalized)) return
      // 同步更新模块缓存，避免重挂后又被 60s 内的旧缓存盖回。
      // D12：只抬高不降低，与 setLastUsedMap 的单调语义一致；否则迟到的小值会把
      // 缓存写小，重挂后项目时间戳回退。
      const cacheKeyValue = cacheKey(serverId, normalized)
      const cached = cache.get(cacheKeyValue)
      if (!cached || updatedAt > (cached.updated ?? 0)) {
        cache.set(cacheKeyValue, { at: Date.now(), updated: updatedAt })
      }
      setLastUsedMap(prev => {
        const current = prev[normalized] ?? 0
        if (updatedAt <= current) return prev
        return { ...prev, [normalized]: updatedAt }
      })
    }

    return subscribeToServerEvents(serverId, {
      onSessionCreated: session => {
        if (session.parentID || session.time?.archived) return
        bump(session.directory, sessionLastActivity(session))
      },
      onSessionUpdated: session => {
        if (session.parentID || session.time?.archived) return
        bump(session.directory, sessionLastActivity(session))
      },
      // 网络重连/回前台：若此前有目录查询失败（弱网），借这次重连补拉，
      // 不必等用户手动刷新。server-switch 由 key 变化自然触发，这里跳过。
      onReconnected: reason => {
        if (reason !== 'server-switch') setReconnectNonce(n => n + 1)
      },
    })
  }, [serverId, key, enabled])

  return lastUsedMap
}