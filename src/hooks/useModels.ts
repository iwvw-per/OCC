import { useSyncExternalStore, useCallback, useEffect } from 'react'
import { getActiveModels, type ModelInfo } from '../api'
import { serverStore } from '../store/serverStore'
import { modelVisibilityStore } from '../store/modelVisibilityStore'
import i18n from '../i18n'

// ============================================
// Per-server models cache — 每个服务器独立维护模型列表。
//
// 多服务器模式：每个 pane 绑定自己的服务器，模型选择器必须显示
// 该 pane 服务器的模型（而不是活动服务器的）。
// 单例缓存避免重复 API 请求与"后挂载 pane 看到空列表"的竞态。
// ============================================

interface ModelsState {
  models: ModelInfo[]
  isLoading: boolean
  error: Error | null
}

type Listener = () => void

const INITIAL_MODELS_STATE: ModelsState = { models: [], isLoading: true, error: null }
const STALE_INFLIGHT_MS = 5_000

const _states = new Map<string, ModelsState>()
const _fetchPromises = new Map<string, Promise<void> | null>()
const _fetchGenerations = new Map<string, number>()
const _fetchStartedAt = new Map<string, number>()
const _lastHealthStatus = new Map<string, string>()
const _listeners = new Set<Listener>()

function _getState(serverId: string): ModelsState {
  return _states.get(serverId) ?? INITIAL_MODELS_STATE
}

function _notify() {
  for (const fn of _listeners) fn()
}

function _setState(serverId: string, patch: Partial<ModelsState>) {
  const next = { ..._getState(serverId), ...patch }
  _states.set(serverId, next)
  _notify()
}

const _retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const _failureCount = new Map<string, number>()
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000]
// 重试不设「次数上限」。服务端/隧道可能长时间不可用（本地 serve 刚起、后台被
// 回收、网络切换），之前 5 次（约 30s）后就永久放弃，之后回到前台也不再拉，
// 模型选择器便一直空着——用户报的「很多情况下拉取模型失败」正是这里。
// 超过上面的退避表后固定用这个间隔继续重试，直到拿到非空列表或页面隐藏。
const RETRY_MAX_DELAY_MS = 30_000

function _clearRetryTimer(serverId: string) {
  const timer = _retryTimers.get(serverId)
  if (timer) {
    clearTimeout(timer)
    _retryTimers.delete(serverId)
  }
}

async function _fetchModels(serverId: string, force = false) {
  const existing = _fetchPromises.get(serverId)
  if (existing && !force) return existing

  _clearRetryTimer(serverId)

  const generation = (_fetchGenerations.get(serverId) ?? 0) + 1
  _fetchGenerations.set(serverId, generation)
  _fetchStartedAt.set(serverId, Date.now())

  const promise = (async () => {
    const prev = _getState(serverId)
    const hadModels = prev.models.length > 0
    // 已有可用模型时静默后台刷新，不把 isLoading 翻回 true，避免选择器闪烁/锁死
    if (!hadModels) {
      _setState(serverId, { isLoading: true, error: null })
    } else if (prev.error) {
      _setState(serverId, { error: null })
    }

    try {
      const data = await getActiveModels(undefined, serverId, { force })
      if (generation === _fetchGenerations.get(serverId)) {
        if (data.length > 0) {
          _setState(serverId, { models: data, isLoading: false, error: null })
          // 上游新出现的模型默认关闭(仅活动服务器的可见性列表生效)
          if (serverId === serverStore.getActiveServerId()) {
            modelVisibilityStore.syncKnownModels(data)
          }
          _failureCount.delete(serverId)
          _clearRetryTimer(serverId)
        } else {
          // 空列表不覆盖已有可用模型；同时调度重试以应对服务端短暂未就绪
          if (_getState(serverId).models.length > 0) {
            _setState(serverId, { isLoading: false })
          } else {
            _setState(serverId, { models: [], isLoading: false, error: null })
          }
          _scheduleRetry(serverId)
        }
      }
    } catch (e) {
      if (generation === _fetchGenerations.get(serverId)) {
        _setState(serverId, {
          error: e instanceof Error ? e : new Error(i18n.t('chat:errors.fetchModels')),
          isLoading: false,
        })
        _scheduleRetry(serverId)
      }
    } finally {
      if (generation === _fetchGenerations.get(serverId)) {
        _fetchPromises.set(serverId, null)
        _fetchStartedAt.delete(serverId)
      }
    }
  })()

  _fetchPromises.set(serverId, promise)
  return promise
}

function _scheduleRetry(serverId: string) {
  if (_retryTimers.has(serverId)) return
  const attempt = _failureCount.get(serverId) ?? 0
  _failureCount.set(serverId, attempt + 1)
  const delay = attempt < RETRY_DELAYS_MS.length ? RETRY_DELAYS_MS[attempt] : RETRY_MAX_DELAY_MS
  const timer = setTimeout(() => {
    _retryTimers.delete(serverId)
    // 后台不继续轮询：移动端定时器会被冻结，回到前台由 _refetchStaleServers 补拉。
    if (typeof document !== 'undefined' && document.hidden) return
    void _fetchModels(serverId, true)
  }, delay)
  _retryTimers.set(serverId, timer)
}

/**
 * 回到前台 / 网络恢复时，把所有「空列表或出错」的服务器立刻补拉一次并重置退避。
 *
 * 移动端最常见的空模型场景就是 App 在后台待久了：定时器被冻结、SSE 断掉，
 * 甚至旧请求卡在半开 socket 上长期处于 isLoading=true；回前台/联网时打破死锁重拉。
 */
function _refetchStaleServers(forceHung = false) {
  for (const [serverId, state] of _states) {
    if (state.models.length > 0 && !state.error) continue
    if (state.isLoading) {
      if (state.models.length > 0) continue
      const startedAt = _fetchStartedAt.get(serverId) ?? 0
      if (!forceHung && Date.now() - startedAt < STALE_INFLIGHT_MS) continue
    }
    _failureCount.delete(serverId)
    _clearRetryTimer(serverId)
    void _fetchModels(serverId, true)
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') _refetchStaleServers(false)
  })
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => _refetchStaleServers(true))
}

/** 强制刷新指定服务器（缺省 = 活动服务器）的模型列表 */
export function refreshModels(serverId?: string) {
  const sid = serverId ?? serverStore.getActiveServerId()
  return _fetchModels(sid, true)
}

// 预取活动服务器的模型 — 组件挂载前模型就已就绪
_fetchModels(serverStore.getActiveServerId())

serverStore.onServerChange(newServerId => {
  _failureCount.delete(newServerId)
  _clearRetryTimer(newServerId)
  // 延后到微任务：确保 main.tsx 中后注册的 abortInFlightApiRequests 先完成代次递增，
  // 避免新发起的模型拉取在同一 tick 内被误中断。
  queueMicrotask(() => {
    void refreshModels(newServerId)
  })
})

serverStore.subscribe?.(() => {
  const serverIds = new Set<string>(_states.keys())
  serverIds.add(serverStore.getActiveServerId())
  for (const sid of serverIds) {
    const status = serverStore.getHealth?.(sid)?.status
    if (!status) continue
    const prevStatus = _lastHealthStatus.get(sid)
    _lastHealthStatus.set(sid, status)
    if (status === 'online' && prevStatus !== 'online') {
      const state = _getState(sid)
      if (state.models.length === 0 && (!state.isLoading || state.error !== null)) {
        _failureCount.delete(sid)
        _clearRetryTimer(sid)
        void _fetchModels(sid, true)
      }
    }
  }
})

function _subscribe(listener: Listener) {
  _listeners.add(listener)
  return () => _listeners.delete(listener)
}

// ============================================
// Hook — 指定服务器（缺省跟随活动服务器）
// ============================================

interface UseModelsResult {
  models: ModelInfo[]
  isLoading: boolean
  error: Error | null
  refetch: () => Promise<void>
}

export function useModels(serverId?: string): UseModelsResult {
  const activeServerId = useSyncExternalStore(
    cb => serverStore.subscribe(cb),
    () => serverStore.getActiveServerId(),
    () => serverStore.getActiveServerId(),
  )
  const resolvedServerId = serverId ?? activeServerId

  const state = useSyncExternalStore(
    _subscribe,
    () => _getState(resolvedServerId),
    () => _getState(resolvedServerId),
  )

  // 首次挂载或模型未就绪/出错且当前没有排队重试时触发拉取；已就绪列表不重复发请求
  useEffect(() => {
    const current = _getState(resolvedServerId)
    if (
      !_states.has(resolvedServerId) ||
      (!current.isLoading && !_retryTimers.has(resolvedServerId) && (current.models.length === 0 || current.error !== null))
    ) {
      void _fetchModels(resolvedServerId)
    }
  }, [resolvedServerId])

  const refetch = useCallback(() => refreshModels(resolvedServerId), [resolvedServerId])

  return {
    models: state.models,
    isLoading: state.isLoading,
    error: state.error,
    refetch,
  }
}
