import { useSyncExternalStore, useCallback, useEffect } from 'react'
import { getActiveModels, subscribeToServerConnectionState, type ModelInfo } from '../api'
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
// 空列表且没有在途请求/定时器的「静默卡死」兜底：定时器被系统冻结丢弃后
// 退避链会断，靠这个间隔重新拉起，避免选择器长期停在「未找到模型」。
const IDLE_EMPTY_WATCHDOG_MS = 10_000
// 上游偶发短暂返回残缺列表（少一个渠道/模型）时，先保留旧模型并在短暂延迟后复验，
// 宽限期内持续缺失才确认是真的下线/移除。首次拉取也做一次复验，避免启动瞬间的残缺
// 响应被当成完整列表并一直停在内存里，直到用户手动刷新界面。
const INITIAL_REVALIDATE_DELAY_MS = 2_000
const SHRINK_VERIFY_DELAY_MS = 1_000
// 已显示过的模型至少要连续缺失这么久才确认已下线/移除，期间保留展示并自动复验，
// 覆盖上游配置重载/渠道短暂不可用持续数秒的情况。
const MODEL_REMOVAL_GRACE_MS = 8_000
const MODELS_CACHE_STORAGE_KEY = 'occ:models-cache:v1'
const MAX_CACHED_MODEL_SERVERS = 10
// 页面可见时对已挂载服务器做低频兜底轮询：本地 30s，远端隧道 60s
const MODELS_POLL_LOCAL_MS = 30_000
const MODELS_POLL_REMOTE_MS = 60_000
// 回到前台 / SSE 重连 / 网络恢复时，已加载列表超过该时长才后台复验
const FOCUS_REFRESH_STALE_MS = 10_000
// 上述复验的最小触发间隔，避免来回切窗口产生请求风暴
const REFRESH_THROTTLE_MS = 4_000
// 配置热重载等事件刷新模型列表的去抖窗口
const CONFIG_REFRESH_DEBOUNCE_MS = 500

function _readCachedModels(serverId: string): ModelInfo[] | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(MODELS_CACHE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, ModelInfo[]> | null
    const list = parsed && typeof parsed === 'object' ? parsed[serverId] : undefined
    return Array.isArray(list) && list.length > 0 ? list : null
  } catch {
    return null
  }
}

function _writeCachedModels(serverId: string, models: ModelInfo[]): void {
  if (models.length === 0) return
  try {
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(MODELS_CACHE_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, ModelInfo[]>) : {}
    const next: Record<string, ModelInfo[]> = parsed && typeof parsed === 'object' ? { ...parsed } : {}
    next[serverId] = models
    const keys = Object.keys(next)
    if (keys.length > MAX_CACHED_MODEL_SERVERS) {
      for (const k of keys.slice(0, keys.length - MAX_CACHED_MODEL_SERVERS)) delete next[k]
    }
    localStorage.setItem(MODELS_CACHE_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 隐私模式或配额满时静默忽略
  }
}

const _states = new Map<string, ModelsState>()
const _fetchedServers = new Set<string>()
const _fetchPromises = new Map<string, Promise<void> | null>()
const _fetchGenerations = new Map<string, number>()
const _fetchStartedAt = new Map<string, number>()
const _lastHealthStatus = new Map<string, string>()
const _lastHealthCheckAt = new Map<string, number>()
const _lastFetchedAt = new Map<string, number>()
const _lastAttemptAt = new Map<string, number>()
const _pollTimers = new Map<string, ReturnType<typeof setTimeout>>()
const _pollSubscribers = new Map<string, number>()
const _debouncedRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const _pendingOnlineWake = new Set<string>()
// 本次会话里每个服务器是否已经完成过首拉后的复验
const _initialFetchSeen = new Set<string>()
const _initialVerifyDone = new Set<string>()
// 全新安装（known 集合为空）时，等连续两次列表一致后再落基线，避免残缺首拉锁死基线
const _freshBaselineSignatures = new Map<string, string>()
// 上一次残缺响应里暂未确认移除的模型键；宽限期内持续缺失才真正从列表移除
const _pendingMissingKeys = new Map<string, Set<string>>()
const _missingSince = new Map<string, number>()
const _verifyTimers = new Map<string, ReturnType<typeof setTimeout>>()
const _listeners = new Set<Listener>()

function _getState(serverId: string): ModelsState {
  const existing = _states.get(serverId)
  if (existing) return existing
  const cached = _readCachedModels(serverId)
  if (cached) {
    const hydrated: ModelsState = { models: cached, isLoading: false, error: null }
    _states.set(serverId, hydrated)
    return hydrated
  }
  return INITIAL_MODELS_STATE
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
const _lastFailedAt = new Map<string, number>()
const MOUNT_BREAK_BACKOFF_MIN_AGE_MS = 800
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000]
// 重试不设「次数上限」。服务端/隧道可能长时间不可用（本地 serve 刚起、后台被
// 回收、网络切换），之前 5 次（约 30s）后就永久放弃，之后回到前台也不再拉，
// 模型选择器便一直空着——用户报的「很多情况下拉取模型失败」正是这里。
// 超过上面的退避表后固定用这个间隔继续重试，直到拿到非空列表或页面隐藏。
// 当列表为空（界面显示占位「模型」按钮）时，上限收紧到 8s，避免长时间空窗。
const RETRY_EMPTY_MAX_DELAY_MS = 8_000
const RETRY_MAX_DELAY_MS = 30_000

function _clearRetryTimer(serverId: string) {
  const timer = _retryTimers.get(serverId)
  if (timer) {
    clearTimeout(timer)
    _retryTimers.delete(serverId)
  }
}

function _clearVerifyTimer(serverId: string) {
  const timer = _verifyTimers.get(serverId)
  if (timer) {
    clearTimeout(timer)
    _verifyTimers.delete(serverId)
  }
}

/** 短暂延迟后强制重拉一次，用于确认残缺列表或全新安装的首拉基线。 */
function _scheduleVerify(serverId: string, delayMs: number) {
  if (_verifyTimers.has(serverId)) return
  const timer = setTimeout(() => {
    _verifyTimers.delete(serverId)
    // 后台不轮询；待确认标记保留，回前台时由 _refetchStaleServers 补拉
    if (typeof document !== 'undefined' && document.hidden) return
    void _fetchModels(serverId, true)
  }, delayMs)
  _verifyTimers.set(serverId, timer)
}

function _mergeModels(primary: ModelInfo[], extra: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>()
  const merged: ModelInfo[] = []
  for (const model of [...primary, ...extra]) {
    const key = `${model.providerId}:${model.id}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(model)
  }
  return merged
}

function _modelKey(model: ModelInfo): string {
  return `${model.providerId}:${model.id}`
}

function _modelMetaSignature(model: ModelInfo): string {
  return JSON.stringify([
    model.id,
    model.name,
    model.providerId,
    model.providerName,
    model.family,
    model.contextLimit,
    model.inputLimit,
    model.outputLimit,
    model.supportsReasoning,
    model.supportsImages,
    model.supportsPdf,
    model.supportsAudio,
    model.supportsVideo,
    model.supportsToolcall,
    model.variants,
  ])
}

/**
 * 模型列表签名：包含模型标识与元数据（名称、上下文/输出上限、能力、变体）。
 * 仅 key 集变化不足以识别后端对已有模型的配置修改（如图片能力、上下文窗口）。
 */
function _modelListSignature(models: ModelInfo[]): string {
  return models
    .map(model => `${_modelKey(model)}|${_modelMetaSignature(model)}`)
    .sort()
    .join('\n')
}

/**
 * 将新结果与当前列表合并，保护已有模型不被瞬时残缺响应删掉。
 *
 * - 新旧完全没有交集：视为用户改配置导致的整组替换，直接采用新列表。
 * - 新结果缺少部分旧模型：未超过宽限期的缺失键继续保留旧模型并待复验；
 *   只有确认移除的键才从列表去掉，同时保留原有顺序与新响应里的模型元数据。
 */
function _resolveFetchedModels(
  current: ModelInfo[],
  fresh: ModelInfo[],
  confirmedRemovable: Set<string> | undefined,
): { models: ModelInfo[]; preservedMissingKeys: string[] } {
  if (current.length === 0) return { models: fresh, preservedMissingKeys: [] }
  const freshKeys = new Set(fresh.map(_modelKey))
  const hasOverlap = current.some(model => freshKeys.has(_modelKey(model)))
  if (!hasOverlap) return { models: fresh, preservedMissingKeys: [] }

  const preservedKeys = new Set<string>()
  const preservedMissingKeys: string[] = []
  for (const model of current) {
    const key = _modelKey(model)
    if (freshKeys.has(key)) continue
    if (confirmedRemovable?.has(key)) continue
    preservedKeys.add(key)
    preservedMissingKeys.push(key)
  }
  if (preservedMissingKeys.length === 0) return { models: fresh, preservedMissingKeys: [] }

  const freshByKey = new Map(fresh.map(model => [_modelKey(model), model]))
  const result: ModelInfo[] = []
  const used = new Set<string>()
  for (const model of current) {
    const key = _modelKey(model)
    const updated = freshByKey.get(key)
    if (updated) {
      result.push(updated)
      used.add(key)
    } else if (preservedKeys.has(key)) {
      result.push(model)
      used.add(key)
    }
  }
  for (const model of fresh) {
    const key = _modelKey(model)
    if (used.has(key)) continue
    result.push(model)
    used.add(key)
  }
  return { models: result, preservedMissingKeys }
}

/** 已有模型且距上次成功拉取超过陈旧阈值、距上次尝试超过节流窗口时才允许静默复验。 */
function _shouldRefreshStale(serverId: string): boolean {
  const state = _getState(serverId)
  if (state.models.length === 0 || state.error) return false
  const now = Date.now()
  const lastFetched = _lastFetchedAt.get(serverId) ?? 0
  const lastAttempt = _lastAttemptAt.get(serverId) ?? 0
  return now - lastFetched >= FOCUS_REFRESH_STALE_MS && now - lastAttempt >= REFRESH_THROTTLE_MS
}

const _sessionDirFetched = new Map<string, string>()
const _sessionDirPromises = new Map<string, Promise<void>>()

async function _fetchSessionDirectoryModels(serverId: string, directory?: string): Promise<void> {
  if (!directory || _sessionDirFetched.get(serverId) === directory) return
  const pendingKey = `${serverId}::${directory}`
  const inflight = _sessionDirPromises.get(pendingKey)
  if (inflight) return inflight

  const task = (async () => {
    try {
      const extra = await getActiveModels(directory, serverId)
      if (extra.length === 0) return
      _sessionDirFetched.set(serverId, directory)
      const current = _getState(serverId).models
      const merged = _mergeModels(extra, current)
      if (merged.length !== current.length) {
        _setState(serverId, { models: merged, isLoading: false, error: null })
      }
    } catch {
      // 目录级模型补拉失败时保留默认目录已拉到的模型列表，不阻塞主流程
    }
  })().finally(() => {
    _sessionDirPromises.delete(pendingKey)
  })
  _sessionDirPromises.set(pendingKey, task)
  return task
}

async function _fetchModels(serverId: string, force = false) {
  const existing = _fetchPromises.get(serverId)
  if (existing && !force) return existing

  _fetchedServers.add(serverId)
  _clearRetryTimer(serverId)
  _clearIdleWatchdog(serverId)
  _clearVerifyTimer(serverId)

  const generation = (_fetchGenerations.get(serverId) ?? 0) + 1
  _fetchGenerations.set(serverId, generation)
  const now = Date.now()
  _fetchStartedAt.set(serverId, now)
  _lastAttemptAt.set(serverId, now)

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
          const current = _getState(serverId).models
          const pendingMissing = _pendingMissingKeys.get(serverId)
          const pendingSince = _missingSince.get(serverId)
          const confirmedRemovable = new Set<string>()
          if (pendingMissing && pendingMissing.size > 0 && pendingSince != null) {
            if (Date.now() - pendingSince >= MODEL_REMOVAL_GRACE_MS) {
              for (const key of pendingMissing) confirmedRemovable.add(key)
            }
          }
          const resolved = _resolveFetchedModels(current, data, confirmedRemovable)
          _lastFetchedAt.set(serverId, Date.now())
          const latestState = _getState(serverId)
          const modelsChanged = _modelListSignature(resolved.models) !== _modelListSignature(current)
          // 签名包含元数据：轮询返回完全相同的结果时不更新状态、不通知订阅者、不写缓存
          if (modelsChanged || latestState.isLoading || latestState.error !== null) {
            _setState(serverId, { models: resolved.models, isLoading: false, error: null })
          }
          if (modelsChanged) {
            _writeCachedModels(serverId, resolved.models)
          }

          if (resolved.preservedMissingKeys.length > 0) {
            const stillSameMissing = pendingMissing
              ? resolved.preservedMissingKeys.some(key => pendingMissing.has(key))
              : false
            _pendingMissingKeys.set(serverId, new Set(resolved.preservedMissingKeys))
            if (!stillSameMissing || pendingSince == null) _missingSince.set(serverId, Date.now())
          } else {
            _pendingMissingKeys.delete(serverId)
            _missingSince.delete(serverId)
          }

          const isFollowUpFetch = _initialFetchSeen.has(serverId)
          if (isFollowUpFetch) _initialVerifyDone.add(serverId)
          else _initialFetchSeen.add(serverId)

          const knownEmpty = !modelVisibilityStore.hasKnownModels(serverId)
          if (knownEmpty) {
            // 全新安装已知基线为空：等连续两次列表一致再落基线，
            // 避免启动瞬间拿到残缺列表后，后续完整列表被当成新增模型全部隐藏。
            const signature = _modelListSignature(resolved.models)
            if (_freshBaselineSignatures.get(serverId) === signature) {
              modelVisibilityStore.syncKnownModels(resolved.models, serverId)
              _freshBaselineSignatures.delete(serverId)
            } else {
              _freshBaselineSignatures.set(serverId, signature)
            }
          } else {
            _freshBaselineSignatures.delete(serverId)
            // 上游新出现的模型默认关闭。这条规则必须对每个服务器都生效：
            // 只对活动服务器执行的话，切到另一个服务器时它从未记录过已知集合，
            // 首次同步就会把所有模型都当成「新的」而整批隐藏（选择器显示空）。
            modelVisibilityStore.syncKnownModels(resolved.models, serverId)
          }

          _failureCount.delete(serverId)
          _lastFailedAt.delete(serverId)
          _pendingOnlineWake.delete(serverId)
          _clearRetryTimer(serverId)

          const needsVerify =
            resolved.preservedMissingKeys.length > 0 ||
            !_initialVerifyDone.has(serverId) ||
            _freshBaselineSignatures.has(serverId)
          if (needsVerify) {
            _scheduleVerify(
              serverId,
              resolved.preservedMissingKeys.length > 0 ? SHRINK_VERIFY_DELAY_MS : INITIAL_REVALIDATE_DELAY_MS,
            )
          }
        } else {
          // 空列表不覆盖已有可用模型；同时调度重试以应对服务端短暂未就绪
          const hasModels = _getState(serverId).models.length > 0
          if (hasModels) {
            _setState(serverId, { isLoading: false })
          } else {
            _setState(serverId, { models: [], isLoading: false, error: null })
          }
          if (!hasModels && _pendingOnlineWake.delete(serverId)) {
            _failureCount.delete(serverId)
            queueMicrotask(() => {
              void _fetchModels(serverId, true)
            })
          } else {
            _scheduleRetry(serverId)
            _scheduleIdleWatchdog(serverId)
          }
        }
      }
    } catch (e) {
      if (generation === _fetchGenerations.get(serverId)) {
        _setState(serverId, {
          error: e instanceof Error ? e : new Error(i18n.t('chat:errors.fetchModels')),
          isLoading: false,
        })
        if (_getState(serverId).models.length === 0 && _pendingOnlineWake.delete(serverId)) {
          _failureCount.delete(serverId)
          queueMicrotask(() => {
            void _fetchModels(serverId, true)
          })
        } else {
          _scheduleRetry(serverId)
          _scheduleIdleWatchdog(serverId)
        }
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
  _lastFailedAt.set(serverId, Date.now())
  const attempt = _failureCount.get(serverId) ?? 0
  _failureCount.set(serverId, attempt + 1)
  const maxDelay = _getState(serverId).models.length === 0 ? RETRY_EMPTY_MAX_DELAY_MS : RETRY_MAX_DELAY_MS
  const delay = Math.min(attempt < RETRY_DELAYS_MS.length ? RETRY_DELAYS_MS[attempt] : maxDelay, maxDelay)
  const timer = setTimeout(() => {
    _retryTimers.delete(serverId)
    // 后台不继续轮询：移动端定时器会被冻结，回到前台由 _refetchStaleServers 补拉。
    if (typeof document !== 'undefined' && document.hidden) {
      _scheduleIdleWatchdog(serverId)
      return
    }
    void _fetchModels(serverId, true)
  }, delay)
  _retryTimers.set(serverId, timer)
}

const _watchdogTimers = new Map<string, ReturnType<typeof setTimeout>>()

function _clearIdleWatchdog(serverId: string) {
  const timer = _watchdogTimers.get(serverId)
  if (timer) {
    clearTimeout(timer)
    _watchdogTimers.delete(serverId)
  }
}

/**
 * 空列表静默卡死兜底。
 *
 * 正常路径有退避重试、回前台补拉、SSE 连通唤醒三层；但系统冻结后台定时器后
 * 退避链会直接断掉，而 focus/visibilitychange 在窗口常驻、只切会话时并不触发，
 * 于是状态会停在「空列表 + 不在加载中」，选择器一直显示「未找到模型」。
 * 只要列表仍为空、没有在途请求、也没有待执行的退避定时器，就再拉一次。
 */
function _scheduleIdleWatchdog(serverId: string) {
  if (_watchdogTimers.has(serverId)) return
  const timer = setTimeout(() => {
    _watchdogTimers.delete(serverId)
    const state = _getState(serverId)
    if (state.models.length > 0) return
    if (_fetchPromises.get(serverId)) {
      _scheduleIdleWatchdog(serverId)
      return
    }
    if (_retryTimers.has(serverId)) return
    _failureCount.delete(serverId)
    void _fetchModels(serverId, true)
  }, IDLE_EMPTY_WATCHDOG_MS)
  _watchdogTimers.set(serverId, timer)
}

/**
 * 回到前台 / 网络恢复时，把所有「空列表或出错」的服务器立刻补拉一次并重置退避。
 *
 * 移动端最常见的空模型场景就是 App 在后台待久了：定时器被冻结、SSE 断掉，
 * 甚至旧请求卡在半开 socket 上长期处于 isLoading=true；回前台/联网时打破死锁重拉。
 */
function _refetchStaleServers(forceHung = false) {
  const serverIds = new Set<string>([..._states.keys(), ..._fetchedServers])
  serverIds.add(serverStore.getActiveServerId())
  for (const serverId of serverIds) {
    const state = _getState(serverId)
    const hasPendingVerifyFlags =
      _pendingMissingKeys.has(serverId) ||
      _freshBaselineSignatures.has(serverId) ||
      (_fetchedServers.has(serverId) && !_initialVerifyDone.has(serverId))
    // 复验定时器仍在时交给定时器处理；只有定时器因后台冻结丢失后才在回前台时立即补拉。
    const pendingVerify = hasPendingVerifyFlags && !_verifyTimers.has(serverId) && !_fetchPromises.get(serverId)
    if (state.models.length > 0 && !state.error && !pendingVerify) {
      // 只对仍有界面订阅的服务器做元数据复验，避免切窗口时给后台缓存服务器发请求
      const mounted = (_pollSubscribers.get(serverId) ?? 0) > 0
      if (!mounted || !_shouldRefreshStale(serverId)) continue
      if (_fetchPromises.get(serverId)) continue
      _failureCount.delete(serverId)
      _clearRetryTimer(serverId)
      _clearIdleWatchdog(serverId)
      _clearVerifyTimer(serverId)
      void _fetchModels(serverId, true)
      continue
    }
    if (state.isLoading && state.models.length === 0) {
      // 在途请求可能卡在半开 socket 上：超时就重新拉起（generation 机制会作废旧结果）。
      const startedAt = _fetchStartedAt.get(serverId) ?? 0
      if (!forceHung && Date.now() - startedAt < STALE_INFLIGHT_MS) {
        _scheduleIdleWatchdog(serverId)
        continue
      }
    }
    _failureCount.delete(serverId)
    _clearRetryTimer(serverId)
    _clearIdleWatchdog(serverId)
    _clearVerifyTimer(serverId)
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
  window.addEventListener('focus', () => {
    if (typeof document === 'undefined' || !document.hidden) _refetchStaleServers(false)
  })
  window.addEventListener('pageshow', () => {
    if (typeof document === 'undefined' || !document.hidden) _refetchStaleServers(false)
  })
}

/** 强制刷新指定服务器（缺省 = 活动服务器）的模型列表 */
export function refreshModels(serverId?: string) {
  const sid = serverId ?? serverStore.getActiveServerId()
  return _fetchModels(sid, true)
}

/** 配置热重载等事件场景的合并刷新：同一服务器在延迟窗口内只触发一次。 */
export function refreshModelsDebounced(serverId?: string, delayMs = CONFIG_REFRESH_DEBOUNCE_MS): void {
  const sid = serverId ?? serverStore.getActiveServerId()
  const existing = _debouncedRefreshTimers.get(sid)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    _debouncedRefreshTimers.delete(sid)
    void _fetchModels(sid, true)
  }, delayMs)
  _debouncedRefreshTimers.set(sid, timer)
}

export function ensureModelsLoaded(serverId?: string, directory?: string) {
  const sid = serverId ?? serverStore.getActiveServerId()
  const state = _getState(sid)
  if (state.models.length > 0 && !state.error) {
    return _fetchSessionDirectoryModels(sid, directory)
  }
  const startedAt = _fetchStartedAt.get(sid) ?? 0
  const inflight = _fetchPromises.get(sid)
  if (
    state.isLoading &&
    state.models.length === 0 &&
    inflight &&
    startedAt > 0 &&
    Date.now() - startedAt < STALE_INFLIGHT_MS
  ) {
    return inflight
  }
  _failureCount.delete(sid)
  _clearRetryTimer(sid)
  _clearIdleWatchdog(sid)
  return _fetchModels(sid, true).then(() => _fetchSessionDirectoryModels(sid, directory))
}

// 预取活动服务器的模型 — 组件挂载前模型就已就绪
_fetchModels(serverStore.getActiveServerId())

serverStore.onServerChange(newServerId => {
  _failureCount.delete(newServerId)
  _clearRetryTimer(newServerId)
  _clearIdleWatchdog(newServerId)
  // 延后到微任务：确保 main.tsx 中后注册的 abortInFlightApiRequests 先完成代次递增，
  // 避免新发起的模型拉取在同一 tick 内被误中断。
  // 除活动服务器外，把其他已经拉过（有状态缓存）的服务器一并刷新：
  // 分屏 pane 绑定的服务器不在活动列表中，切服务器时它们同样可能是空列表。
  queueMicrotask(() => {
    void refreshModels(newServerId)
    for (const sid of _states.keys()) {
      if (sid === newServerId) continue
      if (_getState(sid).models.length > 0) continue
      void _fetchModels(sid, true)
    }
  })
})

serverStore.subscribe(() => {
  const serverIds = new Set<string>(_states.keys())
  serverIds.add(serverStore.getActiveServerId())
  for (const sid of serverIds) {
    const health = serverStore.getHealth(sid)
    const status = health?.status
    if (!status) continue
    const prevStatus = _lastHealthStatus.get(sid)
    _lastHealthStatus.set(sid, status)
    if (status === 'online') {
      const state = _getState(sid)
      if (state.models.length === 0) {
        const becameOnline = prevStatus !== 'online'
        const freshCheckAfterFailure =
          typeof health.lastCheck === 'number' &&
          health.lastCheck > (_lastFailedAt.get(sid) ?? 0) &&
          health.lastCheck > (_lastHealthCheckAt.get(sid) ?? 0)
        if (becameOnline || freshCheckAfterFailure) {
          if (typeof health.lastCheck === 'number') _lastHealthCheckAt.set(sid, health.lastCheck)
          if (!state.isLoading || state.error !== null) {
            _failureCount.delete(sid)
            _clearRetryTimer(sid)
            _clearIdleWatchdog(sid)
            void _fetchModels(sid, true)
          } else {
            // 首拉仍在途时收到 online：记下待唤醒标记，若该在途请求随后失败或返回空列表则立即重试
            _pendingOnlineWake.add(sid)
            _scheduleIdleWatchdog(sid)
          }
        }
      }
    }
  }
})

function _pollIntervalFor(serverId: string): number {
  try {
    const getServer = (
      serverStore as unknown as { getServer?: (id: string) => { url?: string } | null }
    ).getServer
    const url = (typeof getServer === 'function' ? getServer.call(serverStore, serverId)?.url : '') ?? ''
    if (url && !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(url)) {
      return MODELS_POLL_REMOTE_MS
    }
  } catch {
    // 读不到服务器配置时按本地间隔兜底
  }
  return MODELS_POLL_LOCAL_MS
}

function _clearPollTimer(serverId: string) {
  const timer = _pollTimers.get(serverId)
  if (timer) {
    clearTimeout(timer)
    _pollTimers.delete(serverId)
  }
}

/** 页面可见时按间隔静默刷新已加载列表；空列表/错误仍由既有退避与 watchdog 处理。 */
function _schedulePoll(serverId: string) {
  if (_pollTimers.has(serverId)) return
  const interval = _pollIntervalFor(serverId)
  const timer = setTimeout(() => {
    _pollTimers.delete(serverId)
    if ((_pollSubscribers.get(serverId) ?? 0) <= 0) return
    if (typeof document !== 'undefined' && document.hidden) {
      _schedulePoll(serverId)
      return
    }
    const latest = _getState(serverId)
    const lastAttempt = _lastAttemptAt.get(serverId) ?? 0
    if (
      latest.models.length > 0 &&
      !latest.error &&
      !_fetchPromises.get(serverId) &&
      Date.now() - lastAttempt >= interval
    ) {
      void _fetchModels(serverId, true)
    }
    _schedulePoll(serverId)
  }, interval)
  _pollTimers.set(serverId, timer)
}

function _subscribe(serverId: string, listener: Listener) {
  _listeners.add(listener)
  _pollSubscribers.set(serverId, (_pollSubscribers.get(serverId) ?? 0) + 1)
  _schedulePoll(serverId)
  return () => {
    _listeners.delete(listener)
    const remaining = (_pollSubscribers.get(serverId) ?? 1) - 1
    if (remaining <= 0) {
      _pollSubscribers.delete(serverId)
      _clearPollTimer(serverId)
    } else {
      _pollSubscribers.set(serverId, remaining)
    }
  }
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

  const subscribe = useCallback(
    (listener: Listener) => _subscribe(resolvedServerId, listener),
    [resolvedServerId],
  )

  const state = useSyncExternalStore(
    subscribe,
    () => _getState(resolvedServerId),
    () => _getState(resolvedServerId),
  )

  // 首次挂载或模型为空/出错时主动拉取：
  // - 若正处于退避等待（_retryTimers）或旧请求已卡住超过 STALE_INFLIGHT_MS，直接打破等待立刻重拉，
  //   避免进入新对话或冷启动时模型选择器一直空着、必须手动点开下拉框才触发拉取。
  // - 同时订阅该服务器的 SSE 连接状态：SSE 一旦连通/重连且当前列表为空，立即唤醒拉取。
  useEffect(() => {
    const current = _getState(resolvedServerId)
    if (!_states.has(resolvedServerId) || !_fetchedServers.has(resolvedServerId)) {
      void _fetchModels(resolvedServerId)
    } else if (current.models.length === 0) {
      const startedAt = _fetchStartedAt.get(resolvedServerId) ?? 0
      const isHung = current.isLoading && startedAt > 0 && Date.now() - startedAt >= STALE_INFLIGHT_MS
      const inBackoff = _retryTimers.has(resolvedServerId)
      const backoffAged = Date.now() - (_lastFailedAt.get(resolvedServerId) ?? 0) >= MOUNT_BREAK_BACKOFF_MIN_AGE_MS
      if ((!current.isLoading && (!inBackoff || backoffAged)) || isHung) {
        _failureCount.delete(resolvedServerId)
        _clearRetryTimer(resolvedServerId)
        _clearIdleWatchdog(resolvedServerId)
        void _fetchModels(resolvedServerId, true)
      } else {
        _scheduleIdleWatchdog(resolvedServerId)
      }
    } else if (!current.isLoading && !_retryTimers.has(resolvedServerId) && current.error !== null) {
      void _fetchModels(resolvedServerId)
    }

    let prevConnState: string | null = null
    const unsubscribeConn = subscribeToServerConnectionState?.(resolvedServerId, info => {
      const wasConnected = prevConnState === 'connected'
      const isInitial = prevConnState === null
      prevConnState = info.state
      if (isInitial || info.state !== 'connected' || wasConnected) return

      const latest = _getState(resolvedServerId)
      if (latest.models.length > 0 && !latest.error) {
        if (_shouldRefreshStale(resolvedServerId) && !_fetchPromises.get(resolvedServerId)) {
          void _fetchModels(resolvedServerId, true)
        }
        return
      }
      if (latest.isLoading) {
        const startedAt = _fetchStartedAt.get(resolvedServerId) ?? 0
        if (Date.now() - startedAt < STALE_INFLIGHT_MS) {
          _pendingOnlineWake.add(resolvedServerId)
          _scheduleIdleWatchdog(resolvedServerId)
          return
        }
      }
      _failureCount.delete(resolvedServerId)
      _clearRetryTimer(resolvedServerId)
      _clearIdleWatchdog(resolvedServerId)
      void _fetchModels(resolvedServerId, true)
    })

    return () => {
      unsubscribeConn?.()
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
