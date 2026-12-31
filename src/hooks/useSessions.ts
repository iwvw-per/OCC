import { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } from 'react'
import {
  getSessions,
  createSession,
  deleteSession,
  subscribeToEvents,
  subscribeToServerEvents,
  type ApiSession,
  type SessionListParams,
} from '../api'
import { serverStore } from '../store/serverStore'
import { pinnedSessionsStore } from '../store/pinnedSessionsStore'
import {
  sessionListIndexStore,
  isIndexableQuery,
  type SessionListBucketKey,
} from '../store/sessionListIndexStore'
import { autoDetectPathStyle } from '../utils'
import { normalizeForComparison } from '../utils/directoryUtils'
import { isEphemeralSession } from '../utils/ephemeralSessions'
import { enqueueLowPriority } from '../utils/lowPriorityQueue'
import { sortSessionsByAnchor } from '../store/sessionActivityStore'
import i18n from '../i18n'

interface UseSessionsOptions {
  /** 每页数量 */
  pageSize?: number
  /** 初始搜索词 */
  initialSearch?: string
  /** 只加载根会话 */
  rootsOnly?: boolean
  /** 按目录过滤 */
  directory?: string
  /**
   * 多目录聚合：传入时把这些目录（如同一 git 项目的多个 worktree）的会话合并成
   * 一个列表，不再区分分支/子目录层级。与 directory 二选一，优先本项。
   */
  directories?: string[]
  /** 延迟启用，用于懒加载 */
  enabled?: boolean
  /** 指定服务器（缺省用活动服务器）。多服务器模式下每个服务器一个实例 */
  serverId?: string
  /** 同一主机下的多个 harness 实例：合并它们的会话，每条结果带 serverId 标明归属 */
  serverIds?: string[]
}

interface UseSessionsResult {
  sessions: ApiSession[]
  isLoading: boolean
  isLoadingMore: boolean
  error: Error | null
  hasMore: boolean
  /** 搜索词 */
  search: string
  setSearch: (search: string) => void
  /** 加载更多 */
  loadMore: () => Promise<void>
  /** 收起：重置回初始分页并重新拉取 */
  collapse: () => Promise<void>
  /** 刷新列表 */
  refresh: () => Promise<void>
  /** 创建新会话 */
  create: (title?: string) => Promise<ApiSession>
  /** 删除会话 */
  remove: (sessionId: string, targetServerId?: string) => Promise<void>
  /** 本地更新会话 */
  patchLocalSession: (sessionId: string, patch: Partial<ApiSession>) => void
  /** 本地移除会话 */
  removeLocalSession: (sessionId: string) => void
}

/** 搜索态的结果保存在组件内：搜索是瞬态高基数查询，不入索引 */
type SearchState = {
  sessions: ApiSession[]
  isLoading: boolean
  error: Error | null
  /** D25：服务端是否还有更多。此前靠 `sessions.length >= limit` 推断，条数正好等于
   *  limit 时会误判「还有更多」，点击后返回同样条数、按钮无反应。 */
  hasMore: boolean
}

const EMPTY_SESSIONS: ApiSession[] = []

export function useSessions(options: UseSessionsOptions = {}): UseSessionsResult {
  const {
    pageSize = 20,
    initialSearch = '',
    rootsOnly = true,
    directory,
    directories,
    enabled = true,
    serverId,
    serverIds,
  } = options

  // 标准化 directory 路径 (移除末尾斜杠，统一正斜杠)
  const normalizedDirectory = directory ? directory.replace(/\\/g, '/').replace(/\/$/, '') : undefined

  // 多目录聚合：先规范化 + 去重 + 稳定排序得到原始字符串键，再按字符串键派生稳定数组引用，
  // 避免调用方每次渲染传入新数组实例时重建 normalizedDirectories / fetchSessions 导致重复拉取或死循环。
  const directoriesKey =
    directories && directories.length > 0
      ? Array.from(new Set(directories.map(dir => dir.replace(/\\/g, '/').replace(/\/$/, '')))).sort().join('\u0001')
      : ''
  const normalizedDirectories = useMemo(
    () => (directoriesKey ? directoriesKey.split('\u0001') : null),
    [directoriesKey],
  )
  const serverIdsKey =
    serverIds && serverIds.length > 0
      ? Array.from(new Set(serverIds.filter(Boolean))).join('\u0001')
      : ''

  const [search, setSearch] = useState(initialSearch)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [searchState, setSearchState] = useState<SearchState>({ sessions: EMPTY_SESSIONS, isLoading: false, error: null, hasMore: false })
  // 非搜索态（索引桶）的加载失败：重试耗尽后置位，供列表区展示错误态
  const [listError, setListError] = useState<Error | null>(null)

  // 缺省跟随活动服务器时要响应切换：用订阅而非一次性读取
  const activeServerId = useSyncExternalStore(
    cb => serverStore.subscribe(cb),
    () => serverStore.getActiveServerId(),
    () => serverStore.getActiveServerId(),
  )
  const resolvedServerId = serverId ?? activeServerId
  const resolvedServerIds = useMemo(
    () => (serverIdsKey ? serverIdsKey.split('\u0001') : [resolvedServerId]),
    [serverIdsKey, resolvedServerId],
  )
  const multiServer = resolvedServerIds.length > 1
  const searching = search !== ''
  // 搜索态不进索引：索引用「无 search」的桶
  const indexable = enabled && !searching && isIndexableQuery({ search })

  const targetDirectories = useMemo(
    () => normalizedDirectories ?? [normalizedDirectory],
    [normalizedDirectories, normalizedDirectory],
  )
  type SessionScopeSpec = { serverId: string; directory: string | undefined; bucket: SessionListBucketKey }
  const scopeSpecs = useMemo<SessionScopeSpec[]>(
    () =>
      resolvedServerIds.flatMap(sid =>
        targetDirectories.map(dir => ({
          serverId: sid,
          directory: dir,
          bucket: { serverId: sid, directory: dir, view: 'active' as const, scope: 'sidebar' as const },
        })),
      ),
    [resolvedServerIds, targetDirectories],
  )
  const isAggregate = scopeSpecs.length > 1
  const bucket = scopeSpecs[0]?.bucket ?? {
    serverId: resolvedServerId,
    directory: normalizedDirectory,
    view: 'active',
    scope: 'sidebar',
  }
  const bucketIdKey = `${resolvedServerIds.join(',')}\u0000${
    isAggregate ? [...targetDirectories].sort().join('\u0001') : (normalizedDirectory ?? '')
  }\u0000${targetDirectories.length}`

  // 全局版本订阅：任何桶变化都触发重算（聚合需要感知所有目录/服务器桶）。
  const bucketRevision = useCallback(() => {
    if (!isAggregate) return sessionListIndexStore.getRevision(bucket)
    return scopeSpecs.map(spec => sessionListIndexStore.getRevision(spec.bucket)).join(':')
    // scopeSpecs 每帧新建，用稳定键代替
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAggregate, scopeSpecs, bucketIdKey])

  const indexVersion = useSyncExternalStore(
    cb => sessionListIndexStore.subscribe(cb),
    bucketRevision,
    bucketRevision,
  )

  // 索引快照（同步、引用稳定）：这是「切回旧主机首帧即有内容」的关键。
  // 搜索态返回空，由 searchState 接管。
  // 聚合模式：合并各作用域桶（按 loadedLimit 切片）去重后按锚点排序。
  const indexSessions = useMemo(() => {
    if (!indexable) return EMPTY_SESSIONS
    if (!isAggregate) return sessionListIndexStore.getSnapshot(bucket)
    const seen = new Set<string>()
    const merged: ApiSession[] = []
    for (const spec of scopeSpecs) {
      const limit = sessionListIndexStore.getLoadedLimit(spec.bucket) || pageSize
      for (const session of sessionListIndexStore.getSnapshot(spec.bucket).slice(0, limit)) {
        const key = multiServer ? `${spec.serverId}::${session.id}` : session.id
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(
          multiServer
            ? ({ ...session, serverId: spec.serverId } as ApiSession & { serverId?: string })
            : session,
        )
      }
    }
    return sortSessionsByAnchor(merged)
    // bucket 每帧新建，用 bucketIdKey 代替；indexVersion 覆盖内容变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexable, isAggregate, scopeSpecs, bucketIdKey, indexVersion, pageSize, multiServer])

  const hasIndexContent = useMemo(() => {
    if (!indexable) return false
    if (!isAggregate) return sessionListIndexStore.has(bucket)
    return scopeSpecs.some(spec => sessionListIndexStore.has(spec.bucket))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexable, isAggregate, scopeSpecs, bucketIdKey, indexVersion])
  const hasIndexContentRef = useRef(hasIndexContent)
  hasIndexContentRef.current = hasIndexContent

  const [isLoading, setIsLoading] = useState(enabled && !hasIndexContent)

  // 用于跟踪最后一次请求，避免竞态条件
  const requestIdRef = useRef(0)
  const searchTimerRef = useRef<number | null>(null)
  const currentLimitRef = useRef(pageSize)
  const searchRef = useRef(search)
  // 防止 onReconnected 密集触发时重复请求
  const isFetchingRef = useRef(false)
  const queuedReconnectRefreshRef = useRef(false)
  const retryTimerRef = useRef<number | null>(null)

  useEffect(() => {
    searchRef.current = search
  }, [search])

  const fetchSessionsRef = useRef<
    (
      params?: SessionListParams & { append?: boolean; retryAttempt?: number; skipCache?: boolean; silent?: boolean },
    ) => Promise<void>
  >(() => Promise.resolve())

  // 获取会话列表
  // append 仅用于控制 loading 状态：true 时用 isLoadingMore，false 时用 isLoading
  // 数据始终全量替换（递增 limit 策略）
  const fetchSessions = useCallback(
    async (
      params: SessionListParams & { append?: boolean; retryAttempt?: number; skipCache?: boolean; silent?: boolean } = {},
    ) => {
      if (!enabled) return

      const { append = false, retryAttempt = 0, silent = false, ...queryParams } = params
      const requestId = ++requestIdRef.current
      isFetchingRef.current = true

      const isSearch = Boolean(queryParams.search ?? searchRef.current)
      // 搜索态的结果落在组件 state；常规列表落索引。
      // 静默刷新（回前台/重连）不动 loading，也不清已有内容。
      if (append) {
        setIsLoadingMore(true)
      } else if (!silent && (!isSearch || !hasIndexContentRef.current)) {
        if (isSearch) setSearchState(prev => ({ ...prev, isLoading: true, error: null }))
        else if (!hasIndexContentRef.current) setIsLoading(true)
      }

try {
          // 多取一条用于判断是否还有更多：仅凭 data.length >= limit 无法区分
          // 「刚好这么多」和「还有更多」——会话数正好等于 pageSize 时会多出一个
          // 点了没反应的「展开更多会话」按钮（取回同样条数后 hasMore 立刻变 false）。
          const requestedLimit = currentLimitRef.current
          // D2：记录请求发出前的成员版本。回包时若桶成员已变（期间 SSE 新增/删除
          // 会话），说明这份响应已过时，直接丢弃，避免抹掉期间到达的增量。
          const expectedMemberships = scopeSpecs.map(spec =>
            sessionListIndexStore.getMembershipRevision(spec.bucket),
          )
          const perScope = await Promise.all(
            scopeSpecs.map((spec, i) =>
              getSessions(
                {
                  roots: rootsOnly,
                  limit: requestedLimit + 1,
                  directory: spec.directory,
                  ...queryParams,
                },
                spec.serverId,
              )
                .then(list => {
                  if (list.length > 0 && list[0].directory) {
                    autoDetectPathStyle(list[0].directory, spec.serverId)
                  }
                  if (!isSearch && requestId === requestIdRef.current) {
                    sessionListIndexStore.replace(spec.bucket, list, {
                      limit: requestedLimit,
                      hasMore: list.length > requestedLimit,
                      expectedMembershipRevision: expectedMemberships[i],
                    })
                  }
                  return { spec, list }
                })
                .catch(err => {
                  if (scopeSpecs.length === 1) throw err
                  return { spec, list: [] as ApiSession[] }
                }),
            ),
          )
          const seen = new Set<string>()
          const merged: ApiSession[] = []
          let anyHasMore = false
          for (const { spec, list } of perScope) {
            if (list.length > requestedLimit) anyHasMore = true
            for (const session of list) {
              const key = multiServer ? `${spec.serverId}::${session.id}` : session.id
              if (seen.has(key)) continue
              seen.add(key)
              merged.push(
                multiServer
                  ? ({ ...session, serverId: spec.serverId } as ApiSession & { serverId?: string })
                  : session,
              )
            }
          }
          const data = merged
          const hasMore = anyHasMore

          // 检查是否是最新的请求
          if (requestId !== requestIdRef.current) return

          if (isSearch) {
            setSearchState({ sessions: sortSessionsByAnchor(data.slice(0, requestedLimit)), isLoading: false, error: null, hasMore })
          } else {
            // 各作用域桶已在各自返回时写入 sessionListIndexStore
            setListError(null)
          }
        } catch (e) {
          if (requestId !== requestIdRef.current) return
          const error = e instanceof Error ? e : new Error(i18n.t('chat:errors.fetchSessions'))
          if (!append) {
            if (retryAttempt < 3) {
              if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
              retryTimerRef.current = window.setTimeout(() => {
                if (requestId !== requestIdRef.current) return
                void fetchSessions({ ...queryParams, silent, retryAttempt: retryAttempt + 1 })
              }, [500, 1500, 3000][retryAttempt])
            } else if (isSearch) {
              setSearchState({ sessions: EMPTY_SESSIONS, isLoading: false, error, hasMore: false })
            } else if (!silent) {
              // 非静默且索引为空才留下空列表；索引有内容时保留旧数据
              for (const spec of scopeSpecs) {
                sessionListIndexStore.replace(spec.bucket, [], { limit: 0, hasMore: false })
              }
              setListError(error)
            }
          }
        } finally {
        if (requestId === requestIdRef.current) {
          isFetchingRef.current = false
          setIsLoading(false)
          setIsLoadingMore(false)
          setSearchState(prev => (prev.isLoading ? { ...prev, isLoading: false } : prev))
          if (queuedReconnectRefreshRef.current) {
            queuedReconnectRefreshRef.current = false
            void fetchSessionsRef.current({ search: searchRef.current || undefined, skipCache: true, silent: true })
          }
        }
      }
    },
    // bucket 是每帧新建对象，用它做依赖会无限重跑；用稳定的 id 字符串代替。
    // hasIndexContent 走 ref 读取：避免流式回包或 seed() 把 hasIndexContent 从 false 翻成 true
    // 时重建 fetchSessions、重触发初始化 effect 并取消其它 worktree 的在途请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootsOnly, normalizedDirectory, normalizedDirectories, enabled, serverId, serverIdsKey, bucketIdKey],
  )

  fetchSessionsRef.current = fetchSessions

  // 初始加载和搜索变化时重新加载。
  // 关键差异：索引已有内容时首帧不显示 loading（同步读到旧数据），
  // 只在过旧（超过 TTL）时才后台静默刷新。
  useEffect(() => {
    if (!enabled) {
      setIsLoading(false)
      setIsLoadingMore(false)
      return
    }

    // 搜索或 enabled 变化时重置 limit
    currentLimitRef.current = pageSize

    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current)
    }

    const run = () => {
      if (searching) {
        void fetchSessionsRef.current({ search: search || undefined })
        return
      }
      // 索引有内容：先上屏，再按需后台刷新（陈旧才拉）。
      // 直接读 store（而非闭包里的 memo），避免 setTimeout 期间内容已到达却仍判空。
      const buckets = scopeSpecs.map(spec => spec.bucket)
      const hasContent = buckets.some(b => sessionListIndexStore.has(b))
      if (hasContent) {
        setIsLoading(false)
        let oldest = Number.POSITIVE_INFINITY
        for (const b of buckets) {
          const at = sessionListIndexStore.getFetchedAt(b)
          if (at === 0) {
            oldest = 0
            break
          }
          if (at < oldest) oldest = at
        }
        if (oldest === 0 || Date.now() - oldest > SESSION_LIST_TTL_MS) {
          void fetchSessionsRef.current({ search: undefined, skipCache: true, silent: true })
        }
        return
      }
      void fetchSessionsRef.current({ search: undefined })
    }

    if (searching) {
      searchTimerRef.current = window.setTimeout(run, 300) // 有搜索词时防抖 300ms
    } else {
      run()
    }

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, searching, fetchSessions, enabled, pageSize, bucketIdKey])

  // 订阅 SSE 事件，实时更新列表。
  // 非搜索态：索引由 useGlobalEvents 统一增量维护，这里不再自维护一份，
  // 避免同一事件两处写入产生分歧。搜索态仍在此就地过滤。
  useEffect(() => {
    if (!enabled) return

    // 聚合模式下会话可能来自任一目录，搜索态过滤要按目录集合判断
    const dirMatch = (session: ApiSession) =>
      normalizedDirectories
        ? normalizedDirectories.some(dir => matchesDirectory(session, dir))
        : matchesDirectory(session, normalizedDirectory)

    const callbacks: Parameters<typeof subscribeToEvents>[0] = {
      onSessionCreated: session => {
        if (isEphemeralSession(session.id)) return
        if (session.parentID) return
        if (!searchRef.current) return // 索引路径由 useGlobalEvents 维护
        if (!dirMatch(session)) return
        void fetchSessionsRef.current({ search: searchRef.current || undefined })
      },
      onSessionUpdated: session => {
        if (isEphemeralSession(session.id)) return
        if (session.parentID) return
        if (!searchRef.current) return
        if (session.time?.archived) {
          setSearchState(prev => ({ ...prev, sessions: prev.sessions.filter(item => item.id !== session.id) }))
          return
        }
        if (dirMatch(session)) {
          void fetchSessionsRef.current({ search: searchRef.current || undefined })
        } else {
          setSearchState(prev => ({ ...prev, sessions: prev.sessions.filter(item => item.id !== session.id) }))
        }
      },
      onSessionDeleted: sessionId => {
        if (isEphemeralSession(sessionId)) return
        if (!searchRef.current) return
        setSearchState(prev => ({ ...prev, sessions: prev.sessions.filter(item => item.id !== sessionId) }))
      },
      onReconnected: reason => {
        if (reason === 'server-switch') return
        if (isFetchingRef.current) {
          queuedReconnectRefreshRef.current = true
          return
        }
        // 网络重连/回前台：保留屏上旧列表，收进低优先级队列静默刷新（stale-while-revalidate），
        // 避免侧栏 N 个已展开项目在重连第 0ms 并发打满连接池、挤占当前主对话 loadSession。
        enqueueLowPriority(() =>
          fetchSessionsRef.current({ search: searchRef.current || undefined, skipCache: true, silent: true }),
        )
      },
    }

    if (serverId || serverIdsKey) {
      const unsubscribes = resolvedServerIds.map(id => subscribeToServerEvents(id, callbacks))
      return () => unsubscribes.forEach(unsubscribe => unsubscribe())
    }
    return subscribeToEvents(callbacks)
  }, [enabled, normalizedDirectory, normalizedDirectories, pageSize, serverId, serverIdsKey, resolvedServerIds])

  // 切服务器：不在此清索引。索引按 serverId 分桶，新服务器的桶要么有内容
  // （切回旧主机即时出）要么为空（走上面的初始加载）。旧服务器的桶保留复用。

  // 读取侧：按 loadedLimit 切片。排序由 index store 负责（就地更新语义，
  // 避免流式期间并行会话交替更新导致列表来回跳）。
  // 聚合模式：indexSessions 已按各桶 loadedLimit 合并，无需再切。
  const sessions = useMemo(() => {
    if (searching) return searchState.sessions
    if (!indexable) return EMPTY_SESSIONS
    if (isAggregate) return indexSessions
    const limit = sessionListIndexStore.getLoadedLimit(bucket) || pageSize
    return indexSessions.slice(0, limit)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, searchState.sessions, indexable, isAggregate, indexSessions, bucketIdKey, indexVersion, pageSize])

  const hasMore = searching
    ? searchState.hasMore
    : scopeSpecs.some(spec => sessionListIndexStore.getHasMore(spec.bucket))

  // 加载更多：递增 limit 重新拉取完整列表
  const loadMore = useCallback(async () => {
    if (!enabled || isLoadingMore || !hasMore || sessions.length === 0) return

    currentLimitRef.current += pageSize
    await fetchSessions({ search: search || undefined, append: true })
  }, [enabled, isLoadingMore, hasMore, sessions.length, pageSize, search, fetchSessions])

  // 收起：把 limit 重置回初始 pageSize，重新拉取（对应「展开更多会话」的收起入口）
  const collapse = useCallback(async () => {
    if (!enabled || isLoadingMore || currentLimitRef.current <= pageSize) return

    currentLimitRef.current = pageSize
    await fetchSessions({ search: search || undefined, append: true })
  }, [enabled, isLoadingMore, pageSize, search, fetchSessions])

  // 刷新：显式下拉/重新拉取时绕过列表缓存，保证拿到最新数据
  const refresh = useCallback(async () => {
    if (!enabled) return
    await fetchSessions({ search: search || undefined, skipCache: true })
  }, [search, fetchSessions, enabled])

  // 创建新会话
  const create = useCallback(
    async (title?: string) => {
      const createdServerId = serverId ?? resolvedServerIds[0]
      const newSession = await createSession(
        {
          title,
          directory: normalizedDirectory,
        },
        createdServerId,
      )

      if (searchRef.current) {
        void fetchSessionsRef.current({ search: searchRef.current || undefined })
      } else if (isAggregate) {
        // 聚合模式：新会话落到它自身目录与服务器的桶（服务端可能把它归到任一 worktree）。
        const targetDir = normalizeForComparison(newSession.directory)
        const targetSpec =
          scopeSpecs.find(
            spec => spec.serverId === createdServerId && normalizeForComparison(spec.directory) === targetDir,
          ) ??
          scopeSpecs.find(spec => spec.serverId === createdServerId) ??
          (scopeSpecs.length === 1 ? scopeSpecs[0] : undefined)
        if (targetSpec) {
          sessionListIndexStore.upsert(targetSpec.bucket, newSession)
        } else {
          // 目录不在聚合集合内：刷新列表，避免新会话不可见
          void fetchSessionsRef.current({ search: undefined, skipCache: true, silent: true })
        }
      } else {
        sessionListIndexStore.upsert(bucket, newSession)
      }

      return newSession
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normalizedDirectory, normalizedDirectories, isAggregate, scopeSpecs, resolvedServerIds, serverId, bucketIdKey],
  )

  // 删除会话
  const remove = useCallback(
    async (sessionId: string, targetServerId?: string) => {
      await deleteSession(sessionId, normalizedDirectory, targetServerId ?? serverId ?? resolvedServerIds[0])
      pinnedSessionsStore.unpin(sessionId)
      if (searchRef.current) {
        setSearchState(prev => ({ ...prev, sessions: prev.sessions.filter(s => s.id !== sessionId) }))
      } else if (isAggregate) {
        // 聚合模式会话可能落在任一个目录/服务器桶，逐个移除并记墓碑
        for (const spec of scopeSpecs) sessionListIndexStore.remove(spec.bucket, sessionId)
      } else {
        sessionListIndexStore.remove(bucket, sessionId)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normalizedDirectory, isAggregate, scopeSpecs, resolvedServerIds, serverId, bucketIdKey],
  )

  const patchLocalSession = useCallback(
    (sessionId: string, patch: Partial<ApiSession>) => {
      if (searchRef.current) {
        setSearchState(prev => ({
          ...prev,
          sessions: prev.sessions.map(session => (session.id === sessionId ? { ...session, ...patch } : session)),
        }))
        return
      }
      // 聚合模式：会话可能落在任一个目录/服务器桶，逐个尝试（命中即改）
      if (isAggregate) {
        for (const spec of scopeSpecs) sessionListIndexStore.patch(spec.bucket, sessionId, patch)
        return
      }
      sessionListIndexStore.patch(bucket, sessionId, patch)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bucketIdKey, isAggregate, scopeSpecs],
  )

  const removeLocalSession = useCallback(
    (sessionId: string) => {
      if (searchRef.current) {
        setSearchState(prev => ({ ...prev, sessions: prev.sessions.filter(session => session.id !== sessionId) }))
        return
      }
      if (isAggregate) {
        for (const spec of scopeSpecs) sessionListIndexStore.remove(spec.bucket, sessionId)
        return
      }
      sessionListIndexStore.remove(bucket, sessionId)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bucketIdKey, isAggregate, scopeSpecs],
  )

  return {
    sessions,
    isLoading: searching ? searchState.isLoading : isLoading,
    isLoadingMore,
    error: searching ? searchState.error : listError,
    hasMore,
    search,
    setSearch,
    loadMore,
    collapse,
    refresh,
    create,
    remove,
    patchLocalSession,
    removeLocalSession,
  }
}

/** 索引 TTL：超过此时长再次挂载会触发一次后台静默刷新 */
const SESSION_LIST_TTL_MS = 30_000

/** 目录匹配（与索引分桶语义一致：正斜杠 + 去尾斜杠 + 小写） */
function matchesDirectory(session: ApiSession, directory: string | undefined): boolean {
  if (!directory) return true
  const normalize = (value: string | undefined) => (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return normalize(session.directory) === normalize(directory)
}
