// ============================================
// Server-scoped Event Subscription (SSE) - Connection Manager
//
// 每个服务器一条独立 SSE 连接，各自维护心跳 / 重连 / 连接状态 / 事件代次。
// 缺省 serverId 的 API 均作用于"活动服务器"，保持向后兼容：
//   subscribeToEvents(cb)           == subscribeToServerEvents(activeServerId, cb)
//   reconnectSSE()                  == reconnectServerSSE(activeServerId)
//   getConnectionInfo()             == getServerConnectionInfo(activeServerId)
// ============================================

import { getV2Client } from './sdkV2'
import { getHarness } from './harness/registry'
import { parseMcodeGlobalEventSse, parseMcodeGlobalEvent, mcodeGlobalEventToGlobalEvent, mcodeStreamFrameToGlobalEvents } from './harness/mcode/events'
import { parseMcodeBackgroundTaskUpdate, nativeGetMcodeBackgroundTask, mcodeBackgroundTaskToGlobalEvent } from './harness/mcode/backgroundTasks'
import {
  parseMcodeQueueUpdate,
  nativeGetMcodeQueueItem,
  rememberMcodeQueueInboxID,
  resolveMcodeQueueInboxID,
  forgetMcodeQueueInboxID,
} from './harness/mcode/queue'
import { onMcodeSessionStream } from './harness/mcode/streamBus'
import { withMcodeStreamScope } from './harness/mcode/streamScope'
import { buildHeaders, getApiRequestGeneration, trackedFetch } from './sdk'
import { v2EventToGlobalEvent } from './v2/events'
import { toolResultMetadata } from './v2/adapt'
import { SeqGapTracker, durableOf } from './seqGap'
import { isTauri } from '../utils/tauri'
import { logger } from '../utils/logger'
import { serverStore } from '../store/serverStore'
import type {
  ApiMessage,
  EventCallbacks,
  GlobalEvent,
  NextToolSettledPayload,
  NextToolProgressPayload,
  ServerConnectedPayload,
  SessionErrorPayload,
  SessionCompactedPayload,
  JobUpdatedPayload,
  GoalStatePayload,
} from './types'
import type {
  PartDeltaPayload,
  PartRemovedPayload,
  SessionUsagePayload,
  SessionViewedPayload,
  InboxEnqueuedPayload,
  PromptSuggestionPayload,
} from '../types/api/event'
import { EventTypes } from '../types/api/event'

// ============================================
// Connection State
// ============================================

export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error'

export interface ConnectionInfo {
  state: ConnectionState
  lastEventTime: number
  reconnectAttempt: number
  error?: string
}

interface ServerConnection {
  serverId: string
  info: ConnectionInfo
  subscribers: Set<EventCallbacks>
  controller: AbortController | null
  heartbeatTimer: ReturnType<typeof setTimeout> | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  /** 建连阶段首包超时定时器（防止移动端切回瞬间 TCP 握手挂死却长时间无感知） */
  connectTimer: ReturnType<typeof setTimeout> | null
  /** 最近一次发起建连的时间戳（用于合并紧挨触发的 visibilitychange / pageshow / online） */
  connectStartedAt: number
  isConnecting: boolean
  /** 连接代次，每次 reconnect 递增，旧代次的事件会被丢弃 */
  generation: number
  /** 上一次 onReconnected 广播的时间戳（cooldown） */
  lastReconnectedBroadcast: number
  /**
   * 最近一次**任何传输层活动**的时间戳（含不带 data 的注释心跳帧）。
   *
   * 与 `info.lastEventTime` 的区别：后者只在真正收到事件时更新，是「有没有新
   * 数据」；这里是「连接是否还活着」。两者必须分开，否则空闲会话会被误判为断连
   * （见 touchConnection 的说明）。
   *
   * 刻意放在 ConnectionInfo 之外：它每秒可能变多次，若进入 info 就会触发
   * 订阅者重渲染，而它只服务于内部的存活判定。
   */
  lastActivityAt: number
}

/** serverId -> connection */
const connections = new Map<string, ServerConnection>()
/** serverId -> connection 状态监听者 */
const connectionListeners = new Map<string, Set<(info: ConnectionInfo) => void>>()

/** 是否因为切换服务器而触发的重连（按 serverId） */
const serverSwitchFlags = new Map<string, boolean>()

let lifecycleListenersRegistered = false
/** 当前是否在后台 */
let isInBackground = false
let keepaliveTimer: ReturnType<typeof setInterval> | null = null

// ============================================
// Connection helpers
// ============================================

function bridgeIdFor(serverId: string): string {
  return `sse:${serverId}`
}

function getOrCreateConnection(serverId: string): ServerConnection {
  let conn = connections.get(serverId)
  if (!conn) {
    conn = {
      serverId,
      info: { state: 'disconnected', lastEventTime: 0, reconnectAttempt: 0 },
      subscribers: new Set(),
      controller: null,
      heartbeatTimer: null,
      reconnectTimer: null,
      connectTimer: null,
      connectStartedAt: 0,
      isConnecting: false,
      generation: 0,
      lastReconnectedBroadcast: 0,
      lastActivityAt: 0,
    }
    connections.set(serverId, conn)
  }
  return conn
}

function updateConnectionState(serverId: string, update: Partial<ConnectionInfo>) {
  // 不隐式创建连接：无连接时直接返回（避免断开后残留空壳连接）
  const conn = connections.get(serverId)
  if (!conn) return
  conn.info = { ...conn.info, ...update }
  connectionListeners.get(serverId)?.forEach(fn => {
    fn(conn.info)
  })
}

// ============================================
// 常量
// ============================================

const RECONNECT_DELAYS = [1000, 2000, 3000, 5000, 10000, 30000]
/** 后台时使用更激进的重连延迟，确保尽快恢复连接 */
const BACKGROUND_RECONNECT_DELAYS = [500, 1000, 2000, 3000, 5000, 10000]
/** 前台心跳超时：服务端空闲期约每 15s 发一次 `: heartbeat`，35s 覆盖两个心跳周期 + 抖动 */
const HEARTBEAT_TIMEOUT = 35_000
/** 建连首包超时：移动端回前台瞬间握手若卡住，15s 内无首包即中止重连 */
const CONNECT_TIMEOUT_MS = 15_000
/** 回前台时的老化重连阈值：超过 25s 无任何传输活动即判定已死并立即重连 */
const RESUME_STALE_RECONNECT_MS = 25_000
/** 回前台探活最短等待窗口：未达 25s 时收紧下一次心跳超时，避免僵尸连接继续等满额周期 */
const RESUME_PROBE_MIN_MS = 5_000
/** 近期活动 / 刚建连宽限期：合并紧挨触发的恢复事件，避免重复打断正常连接 */
const FRESH_ACTIVITY_GRACE_MS = 2_000
/** 后台时的心跳超时（更宽松，因为后台 timer 可能不准） */
const BACKGROUND_HEARTBEAT_TIMEOUT = 120000
/** 后台 keepalive 间隔：定期检查连接是否还活着 */
const BACKGROUND_KEEPALIVE_INTERVAL = 30000
/** onReconnected 广播 cooldown */
const RECONNECTED_COOLDOWN = 2000

/**
 * 「长连接最近是否仍在收数据」的判定窗口(供健康检查佐证使用)。
 *
 * 服务端空闲期约每 15s 发一次 `: heartbeat` 注释帧,窗口取其两倍以内即可
 * 认为连接仍活着。刻意比 HEARTBEAT_TIMEOUT(60s)窄:进程死后 lastActivityAt
 * 不再推进,约 25s 后本判据即为假,不会长期把已死的主机撑成在线。
 */
const CONNECTION_LIVENESS_WINDOW_MS = 25_000

/** 稳定引用：未连接的服务器默认状态（避免 getSnapshot 每次新建对象导致无限循环） */
const DEFAULT_CONNECTION_INFO: ConnectionInfo = {
  state: 'disconnected',
  lastEventTime: 0,
  reconnectAttempt: 0,
}

function finalizeConnectionAttempt(conn: ServerConnection, generation: number): boolean {
  if (generation !== conn.generation) {
    return false
  }
  conn.isConnecting = false
  return true
}

/**
 * 广播 onReconnected，带 cooldown 防止 SSE 快速重连时密集触发数据拉取
 */
function broadcastReconnected(conn: ServerConnection, reason: 'network' | 'server-switch') {
  const now = Date.now()
  if (reason !== 'server-switch' && now - conn.lastReconnectedBroadcast < RECONNECTED_COOLDOWN) {
    if (import.meta.env.DEV) {
      logger.log('[SSE] onReconnected skipped (cooldown)')
    }
    return
  }
  conn.lastReconnectedBroadcast = now
  conn.subscribers.forEach(cb => {
    cb.onReconnected?.(reason)
  })
}

// ============================================
// Tauri SSE Bridge (via Rust reqwest + Channel)
// 每个服务器一个独立 bridgeId（Rust 侧 BridgeKey=(window, bridgeId) 天然支持多连接）
// ============================================

/** 上一次 bridge_disconnect 的 Promise，用于串行化 Tauri 侧 disconnect → connect */
const pendingDisconnects = new Map<string, Promise<void>>()

function disconnectTauri(bridgeId: string): Promise<void> {
  if (!isTauri()) return Promise.resolve()

  const p = (pendingDisconnects.get(bridgeId) ?? Promise.resolve()).then(() =>
    import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('bridge_disconnect', { args: { bridgeId } }).then(() => undefined))
      .catch(() => {}),
  )
  pendingDisconnects.set(bridgeId, p)
  return p
}

/** 断开并清理连接的传输层（Tauri bridge / browser fetch / 定时器），不更新状态 */
function teardownConnectionTransport(conn: ServerConnection): void {
  if (conn.connectTimer) {
    clearTimeout(conn.connectTimer)
    conn.connectTimer = null
  }
  if (conn.heartbeatTimer) {
    clearTimeout(conn.heartbeatTimer)
    conn.heartbeatTimer = null
  }
  void disconnectTauri(bridgeIdFor(conn.serverId))
  if (conn.controller) {
    conn.controller.abort()
    conn.controller = null
  }
  conn.isConnecting = false
}

/**
 * 记录一次传输层活动（含注释心跳帧），并顺延心跳超时。
 *
 * 为什么必须单独有这个入口：服务端空闲期只发 `: heartbeat` 注释帧（实测约
 * 15s 一次），而 SDK 的 SSE 解析器**只在 data 非空时才 yield** —— 注释帧
 * 不会进入 for-await 循环。旧实现只在收到真实事件时 resetHeartbeat，于是
 * 一个长时间没新消息的会话（等用户输入、长任务无输出）会在超时后误判为
 * 断连并重连，白白打断连接、触发一轮全量对账。
 *
 * SDK 提供了 `onActivity`：每读到一个网络 chunk 就回调一次，注释帧也算。
 * 用它把「连接还活着」与「有没有新事件」解耦。
 */
function touchConnection(conn: ServerConnection) {
  conn.lastActivityAt = Date.now()
  resetHeartbeat(conn, true)
}

/**
 * 顺延心跳超时。
 *
 * @param activityOnly 仅由传输层活动或前后台切换触发（不代表收到真实事件）。
 *   此时不更新 `info.lastEventTime` —— 那个字段的语义是「最后一次收到真实事件」，
 *   被注释帧或切后台刷新会让「多久没数据」失真，进而掩盖半开僵尸连接。
 * @param customTimeoutMs 可选覆盖超时时长（如回前台时的短窗口探活）。
 */
function resetHeartbeat(conn: ServerConnection, activityOnly = false, customTimeoutMs?: number) {
  if (conn.heartbeatTimer) clearTimeout(conn.heartbeatTimer)

  if (!activityOnly) updateConnectionState(conn.serverId, { lastEventTime: Date.now() })

  // 后台时使用更宽松的超时，因为移动端后台 timer 可能被冻结/延迟
  const timeout = customTimeoutMs ?? (isInBackground ? BACKGROUND_HEARTBEAT_TIMEOUT : HEARTBEAT_TIMEOUT)

  conn.heartbeatTimer = setTimeout(() => {
    logger.warn(`[SSE] No events received for ${timeout / 1000}s, reconnecting...`)
    // 超时后立即撕掉半开僵尸传输，避免在重连退避期间残留旧流
    conn.generation++
    teardownConnectionTransport(conn)
    updateConnectionState(conn.serverId, { state: 'disconnected', error: 'Heartbeat timeout' })
    scheduleReconnect(conn)
  }, timeout)
}

/**
 * 是否是 SDK 的背压溢出错误（subscriber 队列满）。
 *
 * SDK 抛的是 `Event subscriber exceeded its 4096-event capacity`。
 * 用消息匹配而非错误类：SDK 内部抛的是普通 `Error`，没有可识别的类型标识。
 */
function isBackpressureError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /exceeded its \d+-event capacity/i.test(message)
}

/**
 * 连接看起来还活着吗？
 *
 * 判据取「最后一次传输层活动」与「最后一次真实事件」中较晚的那个：
 * 空闲会话只有注释心跳帧，`lastEventTime` 会一直很旧，但连接其实是好的。
 */
function isConnectionFresh(conn: ServerConnection, now = Date.now()): boolean {
  const staleTimeout = isInBackground ? BACKGROUND_HEARTBEAT_TIMEOUT : HEARTBEAT_TIMEOUT
  const lastSeen = Math.max(conn.info.lastEventTime, conn.lastActivityAt)
  return now - lastSeen <= staleTimeout
}

function scheduleReconnect(conn: ServerConnection) {
  if (conn.reconnectTimer) {
    clearTimeout(conn.reconnectTimer)
    conn.reconnectTimer = null
  }
  if (conn.subscribers.size === 0) return // 没有订阅者就不重连

  const attempt = conn.info.reconnectAttempt
  // 后台时使用更激进的重连策略
  const delays = isInBackground ? BACKGROUND_RECONNECT_DELAYS : RECONNECT_DELAYS
  const delay = delays[Math.min(attempt, delays.length - 1)]

  if (import.meta.env.DEV) {
    logger.log(
      `[SSE] Reconnecting ${conn.serverId} in ${delay}ms (attempt ${attempt + 1}, background: ${isInBackground})...`,
    )
  }

  conn.reconnectTimer = setTimeout(() => {
    // 必须清零，否则 startBackgroundKeepalive 的 `!conn.reconnectTimer` 永远为 false
    conn.reconnectTimer = null
    updateConnectionState(conn.serverId, { reconnectAttempt: attempt + 1 })
    connectServer(conn.serverId)
  }, delay)
}

function connectServer(serverId: string) {
  const conn = getOrCreateConnection(serverId)
  if (conn.isConnecting || conn.subscribers.size === 0) return

  // 如果状态声称 connected，验证连接是否真的活着
  if (conn.info.state === 'connected') {
    if (isConnectionFresh(conn)) {
      return // 连接确实还活着
    }
    // 太久没有任何活动，连接可能已死，强制断开再重连
    if (import.meta.env.DEV) {
      const staleSec = Math.round((Date.now() - Math.max(conn.info.lastEventTime, conn.lastActivityAt)) / 1000)
      logger.log(`[SSE] connectServer: ${serverId} state=connected but stale (${staleSec}s), forcing disconnect`)
    }
    updateConnectionState(serverId, { state: 'disconnected' })
  }

  // 建立新传输前，务必彻底终止上一条流：递增代次让旧的 for-await / reader 循环
  // 在下一次迭代退出，并 abort 旧 controller 触发其 AbortError 提前结束。
  // 若漏掉这一步，心跳超时经 scheduleReconnect 重连时（该路径不改代次）会留下
  // 两条并发流，同一条 text.delta 被两条流各追加一次 → 正文成倍重复。
  conn.generation++
  teardownConnectionTransport(conn)

  conn.isConnecting = true

  updateConnectionState(serverId, { state: 'connecting' })
  if (import.meta.env.DEV) {
    logger.log(`[SSE] Connecting ${serverId}...`)
  }

  // 注册生命周期监听器（首次连接时）
  registerLifecycleListeners()

  if (getHarness(serverId).events.transport === 'mcode') {
    connectViaMcode(conn)
    return
  }

  // 事件流走 @opencode/client 的 event.subscribe()（AsyncIterable）。
  // 事件流：v2 是唯一受支持的协议。
  connectViaV2(conn)
}


// ============================================
// v2 event stream (via @opencode/client event.subscribe)
// ============================================

function connectViaV2(conn: ServerConnection) {
  conn.controller = new AbortController()
  conn.connectStartedAt = Date.now()
  const myGeneration = conn.generation
  const serverId = conn.serverId
  const client = getV2Client(serverId)
  let connected = false

  const clearConnectTimer = () => {
    if (conn.connectTimer) {
      clearTimeout(conn.connectTimer)
      conn.connectTimer = null
    }
  }

  /**
   * 真正收到首个传输 chunk（`onActivity`）或首条事件时才标记 `connected`。
   *
   * `client.event.subscribe()` 返回惰性 `AsyncIterable`，真正发起 fetch 是在
   * `for await` 之后。此前在进入循环前就乐观标为 `connected`，会导致移动端回前台
   * 瞬间握手挂死时状态点显示在线且必须干等整段心跳超时。
   */
  const markConnected = (hasEvent: boolean) => {
    if (connected || myGeneration !== conn.generation) return
    connected = true
    clearConnectTimer()
    finalizeConnectionAttempt(conn, myGeneration)
    conn.lastActivityAt = Date.now()
    updateConnectionState(serverId, { state: 'connected', reconnectAttempt: 0, error: undefined })
    resetHeartbeat(conn, !hasEvent)
    if (import.meta.env.DEV) logger.log(`[SSE/v2] ${serverId} connected`)

    const reason = serverSwitchFlags.get(serverId) ? ('server-switch' as const) : ('network' as const)
    serverSwitchFlags.delete(serverId)
    broadcastReconnected(conn, reason)
  }

  // 建连首包超时：15s 内未收到任何响应数据，主动中止并走重连，防止握手永久挂起
  conn.connectTimer = setTimeout(() => {
    if (connected || myGeneration !== conn.generation) return
    logger.warn(`[SSE/v2] ${serverId} connect timeout (${CONNECT_TIMEOUT_MS / 1000}s), reconnecting...`)
    conn.generation++
    teardownConnectionTransport(conn)
    updateConnectionState(serverId, { state: 'disconnected', error: 'Connect timeout' })
    scheduleReconnect(conn)
  }, CONNECT_TIMEOUT_MS)

  ;(async () => {
    try {
      /**
       * `onActivity` 在每个网络 chunk 到达时回调，**包括不带 data 的注释心跳帧**。
       *
       * 这是「连接还活着」的唯一可靠信号：SDK 的 SSE 解析器只在 data 非空时
       * yield，所以注释帧不会进入下面的 for-await。只靠事件重置心跳的话，
       * 空闲会话会在超时后被误判断连（实测服务端心跳间隔约 15s）。
       */
      const stream = client.event.subscribe({
        signal: conn.controller?.signal,
        onActivity: () => {
          if (myGeneration !== conn.generation) return
          if (!connected) {
            markConnected(false)
            return
          }
          touchConnection(conn)
        },
      })

      for await (const event of stream) {
        if (myGeneration !== conn.generation) break
        if (!connected) {
          markConnected(true)
        } else {
          resetHeartbeat(conn)
        }
        // 缺口检测必须在映射之前：seq 只在原始事件上，映射后就丢了。
        // (缺口事件照常应用,只通知观察者去重拉快照。)
        // 返回 true 只代表「重复投递」→ 丢弃;缺口本身不走这里(见 checkSeqGap),
        if (checkSeqGap(conn, event)) continue
        const globalEvent = v2EventToGlobalEvent(event)
        if (globalEvent) broadcastEvent(conn, globalEvent)
      }

      // 流正常结束：按断连处理并重连（清理心跳与建连定时器，避免旧定时器误打断下一条流）。
      if (myGeneration === conn.generation) {
        clearConnectTimer()
        if (conn.heartbeatTimer) {
          clearTimeout(conn.heartbeatTimer)
          conn.heartbeatTimer = null
        }
        finalizeConnectionAttempt(conn, myGeneration)
        updateConnectionState(serverId, { state: 'disconnected' })
        scheduleReconnect(conn)
      }
    } catch (error) {
      if (myGeneration === conn.generation) {
        clearConnectTimer()
        if (conn.heartbeatTimer) {
          clearTimeout(conn.heartbeatTimer)
          conn.heartbeatTimer = null
        }
      }
      if (!finalizeConnectionAttempt(conn, myGeneration)) return
      if (error instanceof Error && error.name === 'AbortError') return
      const errorMsg = error instanceof Error ? error.message : String(error)

      /**
       * 背压溢出：SDK 的 subscriber 队列满（默认 4096 条）时会抛
       * `Event subscriber exceeded its N-event capacity` 并**停掉整条连接**。
       *
       * 这既不是网络故障也不是服务端故障，而是「本地消费不过来」——通常是主线程
       * 被渲染或大 delta 风暴占满。它与断线的处理方式应当不同：
       *   - 断线：指数退避，避免服务端故障时高频重连；
       *   - 背压：**立即重连**（退避只会让积压更久），并把已消费的 seq 水位
       *     作废，让重连后的第一条事件按「首次见到」放行（否则会被判成缺口
       *     而反复触发快照重拉）。
       *
       * 另外必须让该服务器所有会话都失效：溢出期间丢的事件是**跨会话**的，
       * 无法知道具体丢了哪些，只能整台重拉一次。
       */
      if (isBackpressureError(error)) {
        logger.warn(`[SSE/v2] ${serverId} backpressure overflow, reconnecting immediately:`, errorMsg)
        // 水位作废：重连后按首次见到处理，避免误判缺口
        seqTrackers.get(serverId)?.clear()
        /**
         * 溢出期间丢的事件是**跨会话**的，无法知道具体丢了哪些，只能整台重拉。
         * 传输层不直接碰 store（避免 api → store 的反向依赖），交给上层处理。
         */
        conn.subscribers.forEach(cb => cb.onBackpressure?.(errorMsg))
        updateConnectionState(serverId, { state: 'connecting', error: errorMsg })
        // 立即重连，不走退避
        conn.generation++
        teardownConnectionTransport(conn)
        connectServer(serverId)
        return
      }

      if (import.meta.env.DEV) logger.warn(`[SSE/v2] ${serverId} error:`, errorMsg)
      updateConnectionState(serverId, { state: 'error', error: errorMsg })
      conn.subscribers.forEach(cb => cb.onError?.(error instanceof Error ? error : new Error(errorMsg)))
      scheduleReconnect(conn)
    }
  })()
}

// ============================================
// mcode event stream (via fetch + SSE `/minimax-desktop/api/v1/events`)
// ============================================

async function* readSseEvents(response: Response, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = response.body?.getReader()
  if (!reader) return
  const cancelReader = () => {
    void reader.cancel().catch(() => {})
  }
  if (signal?.aborted) {
    cancelReader()
    return
  }
  signal?.addEventListener('abort', cancelReader, { once: true })
  const decoder = new TextDecoder()
  let buffer = ''
  let dataLines: string[] = []
  const flush = (): string | null => {
    if (dataLines.length === 0) return null
    const data = dataLines.join('\n')
    dataLines = []
    return data
  }
  try {
    while (true) {
      if (signal?.aborted) break
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx
      // SSE 事件以空行分隔
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '')
        buffer = buffer.slice(idx + 1)
        if (line === '') {
          const data = flush()
          if (data != null) yield data
          continue
        }
        if (line.startsWith(':')) continue
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''))
        }
      }
    }
    const tail = flush()
    if (tail != null) yield tail
  } finally {
    signal?.removeEventListener('abort', cancelReader)
    try {
      await reader.cancel()
    } catch {
      // ignore
    }
  }
}

async function fetchMcodeSse(
  serverId: string,
  path: string,
  signal: AbortSignal,
): Promise<Response> {
  const generation = getApiRequestGeneration()
  const base = serverStore.getServerBaseUrl(serverId).replace(/\/+$/, '')
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    ...buildHeaders(serverId),
  }
  // 每次连接使用独立 stream scope，避免与 API Monitor / 桌面端 / 其它标签页的
  // `/events` 订阅互相 supersede（同一个 scope 下新连接会 abort 旧连接）。
  const scopedPath = withMcodeStreamScope(path)
  return trackedFetch(`${base}${scopedPath}`, { method: 'GET', headers, signal }, generation)
}

function connectViaMcode(conn: ServerConnection) {
  conn.controller = new AbortController()
  conn.connectStartedAt = Date.now()
  const myGeneration = conn.generation
  const serverId = conn.serverId
  let connected = false
  const deliveredQueueItems = new Set<string>()
  const queueItemKey = (sessionID: string, itemID: string) => `${sessionID}\0${itemID}`

  const clearConnectTimer = () => {
    if (conn.connectTimer) {
      clearTimeout(conn.connectTimer)
      conn.connectTimer = null
    }
  }

  const markConnected = (hasEvent: boolean) => {
    if (connected || myGeneration !== conn.generation) return
    connected = true
    clearConnectTimer()
    finalizeConnectionAttempt(conn, myGeneration)
    conn.lastActivityAt = Date.now()
    updateConnectionState(serverId, { state: 'connected', reconnectAttempt: 0, error: undefined })
    resetHeartbeat(conn, !hasEvent)
    const reason = serverSwitchFlags.get(serverId) ? ('server-switch' as const) : ('network' as const)
    serverSwitchFlags.delete(serverId)
    broadcastReconnected(conn, reason)
  }

  conn.connectTimer = setTimeout(() => {
    if (connected || myGeneration !== conn.generation) return
    logger.warn(`[SSE/mcode] ${serverId} connect timeout (${CONNECT_TIMEOUT_MS / 1000}s), reconnecting...`)
    conn.generation++
    teardownConnectionTransport(conn)
    updateConnectionState(serverId, { state: 'disconnected', error: 'Connect timeout' })
    scheduleReconnect(conn)
  }, CONNECT_TIMEOUT_MS)

  ;(async () => {
    try {
      const response = await fetchMcodeSse(
        serverId,
        '/minimax-desktop/api/v1/events',
        conn.controller!.signal,
      )
      if (!response.ok) throw new Error(`mcode events failed: HTTP ${response.status}`)
      markConnected(false)
      for await (const data of readSseEvents(response, conn.controller?.signal)) {
        if (myGeneration !== conn.generation) break
        touchConnection(conn)
        const raw = parseMcodeGlobalEventSse(data)
        if (!raw) continue
        if (raw.kind === 'heartbeat') continue
        resetHeartbeat(conn)
        const taskUpdate = parseMcodeBackgroundTaskUpdate(raw, serverId)
        if (taskUpdate) {
          const generation = myGeneration
          void (async () => {
            try {
              const task = await nativeGetMcodeBackgroundTask(serverId, taskUpdate.sessionID, taskUpdate.taskID)
              if (!task || generation !== myGeneration || myGeneration !== conn.generation) return
              const evt = mcodeBackgroundTaskToGlobalEvent(task, taskUpdate.sessionID)
              if (evt) broadcastEvent(conn, evt)
            } catch {
              // 任务详情回查失败不影响主事件流
            }
          })()
          continue
        }
        const queueUpdate = parseMcodeQueueUpdate(raw)
        if (queueUpdate) {
          const generation = myGeneration
          const queueKey = queueItemKey(queueUpdate.sessionID, queueUpdate.itemID)
          const inboxID = queueUpdate.clientRequestID ?? resolveMcodeQueueInboxID(serverId, queueUpdate.sessionID, queueUpdate.itemID)
          if (queueUpdate.status === 'queued') {
            if (queueUpdate.clientRequestID) {
              rememberMcodeQueueInboxID(serverId, queueUpdate.sessionID, queueUpdate.itemID, queueUpdate.clientRequestID)
            }
            if (deliveredQueueItems.has(queueKey)) continue
            void (async () => {
              try {
                const item = await nativeGetMcodeQueueItem(serverId, queueUpdate.sessionID, queueUpdate.itemID)
                if (!item || deliveredQueueItems.has(queueKey)) return
                if (generation !== myGeneration || myGeneration !== conn.generation) return
                broadcastEvent(conn, {
                  directory: '',
                  payload: {
                    type: EventTypes.SESSION_INBOX_ENQUEUED,
                    properties: {
                      sessionID: queueUpdate.sessionID,
                      inboxID,
                      created: item.createdAt,
                      text: item.content,
                      delivery: 'queue',
                    },
                  },
                } as unknown as GlobalEvent)
              } catch {
                // 队列项已被消费或回查失败时忽略，避免写入空消息
              }
            })()
            continue
          }
          if (queueUpdate.status === 'accepted' || queueUpdate.status === 'injected' || queueUpdate.status === 'claimed' || queueUpdate.status === 'delivered') {
            deliveredQueueItems.add(queueKey)
            // 保留 itemID → clientRequestId 映射：投递后的 canonical 用户消息会带
            // source_message_id=itemID，messageStore 需据此认领乐观占位（同文案多条时
            // 不能只靠文本匹配）。消费后再由 messageStore 清理映射。
            broadcastEvent(conn, {
              directory: '',
              payload: {
                type: EventTypes.SESSION_INBOX_DELIVERED,
                properties: {
                  sessionID: queueUpdate.sessionID,
                  inboxID,
                  materialize: true,
                  // mcode 投递后生成的是新的服务端消息 id：本地先补一条带乐观标记的
                  // 用户消息，等 canonical 消息到达时按文本认领替换，避免消息空窗/重复。
                  optimistic: true,
                },
              },
            } as unknown as GlobalEvent)
            continue
          }
          const removedStatuses = new Set(['cancelled', 'canceled', 'failed', 'rejected', 'expired', 'removed', 'aborted'])
          if (!removedStatuses.has(queueUpdate.status)) continue
          deliveredQueueItems.add(queueKey)
          forgetMcodeQueueInboxID(serverId, queueUpdate.sessionID, queueUpdate.itemID)
          broadcastEvent(conn, {
            directory: '',
            payload: {
              type: EventTypes.MESSAGE_REMOVED,
              properties: { sessionID: queueUpdate.sessionID, messageID: inboxID },
            },
          } as unknown as GlobalEvent)
          continue
        }
        const parsedEvent = parseMcodeGlobalEvent(raw)
        if (
          parsedEvent &&
          (parsedEvent.type === 'session.created' ||
            parsedEvent.type === 'session.model_updated' ||
            parsedEvent.type === 'session.workspace_updated' ||
            parsedEvent.type === 'session.visibility_updated')
        ) {
          const sid =
            typeof parsedEvent.payload.sessionId === 'string'
              ? parsedEvent.payload.sessionId
              : typeof parsedEvent.payload.session_id === 'string'
                ? parsedEvent.payload.session_id
                : ''
          if (sid) {
            const generation = myGeneration
            const isCreated = parsedEvent.type === 'session.created'
            void (async () => {
              try {
                const { nativeGetSession } = await import('./harness/mcode/native')
                const session = await nativeGetSession(serverId, sid)
                if (generation !== myGeneration || myGeneration !== conn.generation) return
                const visibility = (session.metadata as { mcode?: { visibility?: unknown } } | undefined)?.mcode
                  ?.visibility
                if (!session.parentID && visibility === 'hidden') {
                  if (parsedEvent.type === 'session.visibility_updated') {
                    broadcastEvent(conn, {
                      directory: session.directory ?? '',
                      payload: { type: EventTypes.SESSION_DELETED, properties: { sessionID: sid } },
                    } as unknown as GlobalEvent)
                  }
                  return
                }
                broadcastEvent(conn, {
                  directory: session.directory ?? '',
                  payload: {
                    type: isCreated ? EventTypes.SESSION_CREATED : EventTypes.SESSION_UPDATED,
                    properties: { info: session },
                  },
                } as unknown as GlobalEvent)
              } catch {
                if (generation !== myGeneration || myGeneration !== conn.generation) return
                const fallback = mcodeGlobalEventToGlobalEvent(raw, serverId)
                if (fallback) broadcastEvent(conn, fallback)
              }
            })()
            continue
          }
        }
        const globalEvent = mcodeGlobalEventToGlobalEvent(raw, serverId)
        if (globalEvent) broadcastEvent(conn, globalEvent)
      }
      if (myGeneration === conn.generation) {
        clearConnectTimer()
        if (conn.heartbeatTimer) {
          clearTimeout(conn.heartbeatTimer)
          conn.heartbeatTimer = null
        }
        finalizeConnectionAttempt(conn, myGeneration)
        updateConnectionState(serverId, { state: 'disconnected' })
        scheduleReconnect(conn)
      }
    } catch (error) {
      if (myGeneration === conn.generation) {
        clearConnectTimer()
        if (conn.heartbeatTimer) {
          clearTimeout(conn.heartbeatTimer)
          conn.heartbeatTimer = null
        }
      }
      if (!finalizeConnectionAttempt(conn, myGeneration)) return
      if (error instanceof Error && error.name === 'AbortError') return
      const errorMsg = error instanceof Error ? error.message : String(error)
      if (import.meta.env.DEV) logger.warn(`[SSE/mcode] ${serverId} error:`, errorMsg)
      updateConnectionState(serverId, { state: 'error', error: errorMsg })
      conn.subscribers.forEach(cb => cb.onError?.(error instanceof Error ? error : new Error(errorMsg)))
      scheduleReconnect(conn)
    }
  })()
}

// ============================================
// Browser SSE (via fetch + ReadableStream)
// ============================================


function getMessageInfo(properties: unknown): ApiMessage | undefined {
  if (!isRecord(properties)) return undefined
  const message = properties.info ?? properties.message
  return isRecord(message) ? (message as ApiMessage) : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

// ============================================
// Background Keepalive
// ============================================

/**
 * 后台 keepalive：定期检查所有连接是否还活着
 * 移动端后台时 SSE 连接可能静默断开，timer 也可能被冻结
 * 这个轮询机制可以在 timer 恢复执行时及时发现连接已死
 */
function startBackgroundKeepalive() {
  stopBackgroundKeepalive()

  keepaliveTimer = setInterval(() => {
    const now = Date.now()

    for (const conn of connections.values()) {
      const serverId = conn.serverId
      // 存活判定要算上注释心跳帧（lastActivityAt），否则空闲会话在后台会被
      // 反复判死并重连 —— 每次重连都要重拉一遍状态，既费流量又打断订阅。
      const timeSinceActivity = now - Math.max(conn.info.lastEventTime, conn.lastActivityAt)

      if (import.meta.env.DEV) {
        logger.log(
          `[SSE] Background keepalive check ${serverId}: last activity ${Math.round(timeSinceActivity / 1000)}s ago, state=${conn.info.state}`,
        )
      }

      if (conn.info.state === 'connected' && timeSinceActivity > BACKGROUND_HEARTBEAT_TIMEOUT) {
        // 连接声称是 connected，但已经太久没有任何传输层活动 — 大概率已静默断开
        logger.warn(`[SSE] Background keepalive: ${serverId} appears dead, forcing reconnect`)

        // 断开旧连接
        conn.generation++
        teardownConnectionTransport(conn)

        updateConnectionState(serverId, { state: 'disconnected', error: 'Background keepalive timeout' })
        scheduleReconnect(conn)
      } else if (
        conn.info.state === 'connecting' &&
        conn.subscribers.size > 0 &&
        now - conn.connectStartedAt > CONNECT_TIMEOUT_MS
      ) {
        // 后台 timer 被冻结可能导致 connectTimer 未触发，连接长期卡在 connecting — 主动重置
        logger.warn(`[SSE] Background keepalive: ${serverId} stuck in connecting, forcing reconnect`)
        conn.generation++
        teardownConnectionTransport(conn)
        updateConnectionState(serverId, { state: 'disconnected', error: 'Background connect timeout' })
        scheduleReconnect(conn)
      } else if ((conn.info.state === 'disconnected' || conn.info.state === 'error') && conn.subscribers.size > 0) {
        // 已知断连状态，但可能 reconnectTimer 被后台冻结了 — 主动触发重连
        if (!conn.reconnectTimer && !conn.isConnecting) {
          logger.warn(`[SSE] Background keepalive: ${serverId} stale disconnect, forcing reconnect`)
          updateConnectionState(serverId, { reconnectAttempt: 0 })
          connectServer(serverId)
        }
      }
    }
  }, BACKGROUND_KEEPALIVE_INTERVAL)
}

function stopBackgroundKeepalive() {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer)
    keepaliveTimer = null
  }
}

/**
 * 断开并移除一个服务器连接（无订阅者时调用）
 */
function disconnectServerConnection(conn: ServerConnection) {
  const serverId = conn.serverId
  if (conn.heartbeatTimer) clearTimeout(conn.heartbeatTimer)
  if (conn.reconnectTimer) clearTimeout(conn.reconnectTimer)

  // 断开传输层（Tauri bridge / browser fetch）
  conn.generation++
  teardownConnectionTransport(conn)
  connections.delete(serverId)
  /**
   * 不要在这里删 `connectionListeners`。
   *
   * 事件订阅（`subscribeToServerEvents`）与连接状态订阅
   * （`subscribeToServerConnectionState`）是两套独立计数。此处只代表「没有事件订阅者」，
   * 状态监听者可能仍然挂着（`hostStatus` / `useModels` 用 useSyncExternalStore 订阅）。
   * 一并删除会把它们所在的 Set 从 Map 上摘掉，此后 `updateConnectionState` 不再通知、
   * 订阅也不会自动重建，状态点与「重连后刷新」永久停在旧值。Map 条目改由状态订阅者
   * 自己的退订清理。
   */
  if (connections.size === 0) {
    // keepalive 的生命周期与「存在任意活跃连接」绑定：
    // 只有最后一个连接被移除时才能停掉全局保活巡检
    stopBackgroundKeepalive()
    unregisterLifecycleListeners()
  }
}

// ============================================
// Lifecycle Listeners (Visibility + Network)
// ============================================

function handleForegroundResume() {
  // 页面恢复前台
  isInBackground = false
  // 回到前台后不再需要后台轮询，keepalive 只服务于「存在活跃连接」的后台场景
  stopBackgroundKeepalive()

  const now = Date.now()

  for (const conn of connections.values()) {
    if (conn.subscribers.size === 0) continue

    if (conn.info.state === 'connecting') {
      // 刚发起的建连（例如 visibilitychange 与 pageshow / online 紧挨触发）不重复打断；
      // 后台期间挂起较久的建连直接重置重来。
      if (now - conn.connectStartedAt < FRESH_ACTIVITY_GRACE_MS) continue
      forceReconnectNow(conn)
      continue
    }

    if (conn.info.state !== 'connected') {
      // 明确断连，立即重连
      if (import.meta.env.DEV) {
        logger.log(`[SSE] Page visible: ${conn.serverId} not connected, forcing reconnect...`)
      }
      forceReconnectNow(conn)
    } else {
      // 状态是 connected，但连接可能已经在后台静默断开。
      // 判据用「最后一次传输层活动」：后台冻结期间连注释心跳也收不到，
      // 所以这里的老化程度才是可信的断连信号。
      const staleFor = now - Math.max(conn.info.lastEventTime, conn.lastActivityAt)
      if (staleFor >= RESUME_STALE_RECONNECT_MS) {
        // 超过服务端心跳宽限窗口（25s）没有任何活动，连接大概率已死
        logger.warn(
          `[SSE] Page visible: ${conn.serverId} may be stale (last activity ${Math.round(staleFor / 1000)}s ago), forcing reconnect`,
        )
        forceReconnectNow(conn)
      } else {
        // 连接看起来可能还活着：收紧下一次心跳探活窗口，且绝不刷新 lastEventTime
        // （否则每次切后台再回来都会给半开僵尸连接续命）。
        const remainingProbeMs = Math.max(RESUME_PROBE_MIN_MS, RESUME_STALE_RECONNECT_MS - staleFor)
        resetHeartbeat(conn, true, remainingProbeMs)
      }
    }
  }
}

function handleVisibilityChange() {
  if (document.visibilityState === 'visible') {
    handleForegroundResume()
  } else {
    // 页面进入后台
    isInBackground = true

    if (import.meta.env.DEV) {
      logger.log('[SSE] Page entering background, switching to background mode')
    }

    // 保持心跳运行，但切换为后台模式（更长超时）。
    // 必须传 activityOnly=true：切后台不是传输活动，绝不能刷新 lastEventTime。
    for (const conn of connections.values()) {
      if (conn.info.state === 'connected') {
        resetHeartbeat(conn, true)
      }
    }

    // 启动后台 keepalive 轮询
    if (connections.size > 0) {
      startBackgroundKeepalive()
    }
  }
}

function handlePageShow(event: PageTransitionEvent) {
  if (event.persisted) {
    handleForegroundResume()
  }
}

/**
 * 强制立即重连：断开旧连接、重置状态与计数器、立即发起新连接
 */
function forceReconnectNow(conn: ServerConnection) {
  if (conn.heartbeatTimer) {
    clearTimeout(conn.heartbeatTimer)
    conn.heartbeatTimer = null
  }
  if (conn.reconnectTimer) {
    clearTimeout(conn.reconnectTimer)
    conn.reconnectTimer = null
  }

  // 断开旧连接（内部会清 connectTimer 与 controller）
  conn.generation++
  teardownConnectionTransport(conn)

  // 必须把 state 置为 disconnected：否则 connectServer 会按 state==='connected' && isConnectionFresh 短路返回
  updateConnectionState(conn.serverId, { state: 'disconnected', reconnectAttempt: 0 })

  connectServer(conn.serverId)
}

function handleOnline() {
  if (import.meta.env.DEV) {
    logger.log('[SSE] Network online, forcing reconnect...')
  }
  const now = Date.now()
  for (const conn of connections.values()) {
    if (conn.subscribers.size === 0) continue
    if (conn.info.state === 'connecting' && now - conn.connectStartedAt < FRESH_ACTIVITY_GRACE_MS) continue
    const lastSeen = Math.max(conn.info.lastEventTime, conn.lastActivityAt)
    if (conn.info.state !== 'connected' || now - lastSeen >= FRESH_ACTIVITY_GRACE_MS) {
      forceReconnectNow(conn)
    }
  }
}

function handleOffline() {
  if (import.meta.env.DEV) {
    logger.log('[SSE] Network offline')
  }
  // 标记为断连，但不尝试重连（没网重连也没用）
  for (const conn of connections.values()) {
    if (conn.info.state === 'connected' || conn.info.state === 'connecting') {
      conn.generation++
      teardownConnectionTransport(conn)
      if (conn.reconnectTimer) {
        clearTimeout(conn.reconnectTimer)
        conn.reconnectTimer = null
      }
      updateConnectionState(conn.serverId, { state: 'disconnected', error: 'Network offline' })
    }
  }
  // 网络离线后所有连接都已断连，keepalive 已无服务对象，此时停止是安全的
  stopBackgroundKeepalive()
}

function registerLifecycleListeners() {
  if (lifecycleListenersRegistered) return
  lifecycleListenersRegistered = true

  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('pageshow', handlePageShow)
  window.addEventListener('occ:native-resume', handleForegroundResume)
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
}

function unregisterLifecycleListeners() {
  if (!lifecycleListenersRegistered) return
  lifecycleListenersRegistered = false

  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('pageshow', handlePageShow)
  window.removeEventListener('occ:native-resume', handleForegroundResume)
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
}

// ============================================
// Event broadcast（只发给对应服务器的订阅者）
// ============================================

/**
 * 每个服务器的 durable 事件序号跟踪器。
 *
 * 用途见 `seqGap.ts`：seq 是 per-aggregate 的，跳号说明断连/背压期间丢了事件，
 * 该会话数据不可信，需要重拉快照。检测到缺口时不在这里修复（传输层不该知道
 * 业务如何重拉），而是通过 `onGap` 回调交给上层。
 */
const seqTrackers = new Map<string, SeqGapTracker>()

function getSeqTracker(serverId: string): SeqGapTracker {
  let tracker = seqTrackers.get(serverId)
  if (!tracker) {
    tracker = new SeqGapTracker()
    seqTrackers.set(serverId, tracker)
  }
  return tracker
}

/** 缺口回调：serverId + 裸 aggregateID（会话） */
export type SeqGapHandler = (serverId: string, aggregateID: string) => void
const seqGapHandlers = new Set<SeqGapHandler>()

/**
 * 订阅「检测到 seq 跳号」事件。
 *
 * ⚠️ 跳号不再意味着事件丢失（见 api/seqGap.ts 文件头）。上层收到后只需做一次
 * 轻量元数据对账，然后调用 `ackSeqGap(serverId, aggregateID)` 收尾。
 * **不要**因此把会话缓存作废或强制重载 —— 每轮自动命名都会产生跳号。
 */
export function onSeqGap(handler: SeqGapHandler): () => void {
  seqGapHandlers.add(handler)
  return () => seqGapHandlers.delete(handler)
}

/**
 * 声明某会话的跳号已处理完毕。
 *
 * 调用后该会话的 seq 水位被清空，下一条事件按「首次见到」放行。
 * 注意水位在 accept 里已经推进过，这里主要用于重置（例如快照对账后要求
 * 重新建立基线）。
 */
export function ackSeqGap(serverId: string, aggregateID: string): void {
  seqTrackers.get(serverId)?.reset(serverId, aggregateID)
}

/**
/**
 * 检查事件是否构成 seq 跳号或重复投递：跳号照常应用（只通知上层做快照对账），重复丢弃。
 *
 * ⚠️ 旧实现跳号时 return true（丢弃该事件），且水位不推进 —— 于是该会话此后
 * 每一条事件都被连环判为跳号、全部丢弃。而实测证明跳号是服务端正常行为
 * （缺的 seq 是内部不广播的事件，如生成标题的用量记录），当前事件本身是完整的。
 * 丢弃它会直接造成「标题不更新」「完成后仍显示进行中」等只有刷新才好的故障，
 * 详见 seqGap.ts 文件头的实测记录。
 *
 * 现在的语义：跳号 = 「可能有事件没广播」，照常应用当前事件，另外让上层做一次
 * HTTP 快照对账兜底（覆盖断连/背压这类真的丢事件）。
 *
 * 重复（duplicate，`seq <= 水位`）：**丢弃**。`SeqGapTracker.accept` 已把这类判为
 * duplicate 并注明「重复投递 / 乱序旧事件：丢弃」，但此前传输层只处理 gap、对
 * duplicate 放行，判定形同虚设。重连缓冲回放、或同一后端被两条前缀同时接入时，
 * 同一 durable 事件会再次投递；照常应用会让非幂等消费者重复生效（错误通知 push、
 * 待处理权限 addPending）—— 表现为重复的错误 toast、重复堆叠的权限条目。
 * 只丢「重复」，跳号仍照常应用，不会退回当年「缺口连环丢」的老 bug。
 *
 * @returns true 表示该事件应被传输层丢弃（仅 duplicate）；gap 与正常事件返回 false
 */
function checkSeqGap(conn: ServerConnection, raw: unknown): boolean {
  const durable = durableOf(raw)
  if (!durable) return false // ephemeral 事件不参与

  const verdict = getSeqTracker(conn.serverId).accept(conn.serverId, durable.aggregateID, durable.seq)
  // 重复投递 / 乱序旧事件:丢弃,避免非幂等 handler 二次生效(见本函数上方注释)
  if (verdict.kind === 'duplicate') return true
  if (verdict.kind !== 'gap') return false

  if (import.meta.env.DEV) {
    logger.warn(
      `[SSE] seq jump on ${conn.serverId}/${durable.aggregateID}: expected ${verdict.expected}, got ${verdict.received} (applied anyway)`,
    )
  }
  seqGapHandlers.forEach(fn => {
    try {
      fn(conn.serverId, durable.aggregateID)
    } catch {
      // 观察者异常不能打断事件流
    }
  })
  // 事件照常应用：跳号不代表当前事件不可信
  return false
}

function broadcastEvent(conn: ServerConnection, globalEvent: GlobalEvent) {
  conn.subscribers.forEach(callbacks => {
    try {
      handleEventForSubscriber(globalEvent.payload, callbacks)
    } catch (error) {
      // 单个订阅者异常不能打断事件流（mcode 消息流靠广播把帧送进 store）
      logger.warn('[SSE] subscriber handler failed:', error)
    }
  })
}

// ============================================
// mcode 流帧：连接缺失时有界缓存，订阅建立后补发
// ============================================

interface PendingMcodeStreamEvent {
  event: GlobalEvent
  at: number
}

const pendingMcodeStreamEvents = new Map<string, PendingMcodeStreamEvent[]>()
const MCODE_PENDING_STREAM_MAX = 500
const MCODE_PENDING_STREAM_TTL_MS = 10_000

function prunePendingMcodeStreamEvents(serverId: string, now = Date.now()): PendingMcodeStreamEvent[] {
  const queue = pendingMcodeStreamEvents.get(serverId)
  if (!queue) return []
  while (queue.length > 0 && now - queue[0].at > MCODE_PENDING_STREAM_TTL_MS) queue.shift()
  while (queue.length > MCODE_PENDING_STREAM_MAX) queue.shift()
  if (queue.length === 0) pendingMcodeStreamEvents.delete(serverId)
  return queue
}

function flushPendingMcodeStreamEvents(serverId: string, conn: ServerConnection): void {
  const queue = prunePendingMcodeStreamEvents(serverId)
  if (queue.length === 0) return
  pendingMcodeStreamEvents.delete(serverId)
  for (const item of queue) broadcastEvent(conn, item.event)
}

// mcode 单会话消息流帧 → 广播给全局事件订阅者（无连接时先缓存，避免丢最终帧/实时增量）
onMcodeSessionStream((serverId, sessionID, frames, directory) => {
  const conn = connections.get(serverId)
  for (const frame of frames) {
    try {
      const events = mcodeStreamFrameToGlobalEvents(frame, sessionID, directory ?? '', serverId)
      for (const evt of events) {
        if (conn) {
          broadcastEvent(conn, evt)
        } else {
          const queue = pendingMcodeStreamEvents.get(serverId) ?? []
          queue.push({ event: evt, at: Date.now() })
          pendingMcodeStreamEvents.set(serverId, queue)
          prunePendingMcodeStreamEvents(serverId)
        }
      }
    } catch (error) {
      logger.warn('[SSE/mcode] frame mapping failed:', error)
    }
  }
})

function handleEventForSubscriber(payload: GlobalEvent['payload'], callbacks: EventCallbacks) {
  const eventType = payload.type as string
  // 流式期间 message.part.delta / message.part.updated 是最高频事件，
  // 放在最前面直接命中，避免每个订阅者每个 token 都先过十几条扩展事件判断。
  if (eventType === EventTypes.MESSAGE_PART_DELTA) {
    callbacks.onPartDelta?.((payload as { properties?: unknown }).properties as PartDeltaPayload)
    return
  }
  if (eventType === EventTypes.MESSAGE_PART_UPDATED) {
    const part = (payload as { properties?: { part?: Parameters<NonNullable<EventCallbacks['onPartUpdated']>>[0] } }).properties?.part
    if (part) callbacks.onPartUpdated?.(part)
    return
  }
  // mcode 子代理执行事实不在 SDK 2.0.28 事件联合里，与 rpc.* 一样提前处理。
  if ((payload.type as string) === EventTypes.SUBAGENT_EXECUTION) {
    const props = (payload as { properties?: unknown }).properties
    if (props && typeof props === 'object') {
      callbacks.onSubagentExecution?.(
        props as Parameters<NonNullable<EventCallbacks['onSubagentExecution']>>[0],
      )
    }
    return
  }
  // 扩展事件：session.renamed 不带完整 session，先于 switch 单独处理。
  if ((payload.type as string) === EventTypes.SESSION_RENAMED) {
    const props = (payload as { properties?: { sessionID?: unknown; title?: unknown } }).properties
    const sessionID = typeof props?.sessionID === 'string' ? props.sessionID : ''
    const title = typeof props?.title === 'string' ? props.title : ''
    if (sessionID) callbacks.onSessionRenamed?.({ sessionID, title })
    return
  }
  // plugin.updated 不在 SDK 2.0.28 的事件联合类型里,与 session.renamed 同样用
  // 字符串比较提前处理(服务端 schema 有该事件)。
  if ((payload.type as string) === EventTypes.PLUGIN_UPDATED) {
    callbacks.onPluginUpdated?.()
    return
  }
  if ((payload.type as string) === EventTypes.CONFIG_UPDATED) {
    callbacks.onConfigUpdated?.()
    return
  }
  // 插件 RPC 事件(`rpc.*`)不在 SDK 2.0.28 联合里;goal 变更靠它推送。
  if ((payload.type as string) === EventTypes.GOAL_CHANGED) {
    const props = (payload as { properties?: { sessionID?: unknown; goal?: unknown } }).properties
    const sessionID = typeof props?.sessionID === 'string' ? props.sessionID : ''
    if (sessionID) {
      callbacks.onGoalChanged?.({
        sessionID,
        goal: (props?.goal ?? null) as GoalStatePayload | null,
      })
    }
    return
  }
  // 插件 RPC 事件(`rpc.*`)不在 SDK 2.0.28 联合里;任务树变更同样靠它推送。
  if ((payload.type as string) === EventTypes.TIMELINE_CHANGED) {
    const props = (payload as {
      properties?: {
        sessionID?: unknown
        trees?: unknown
        selected?: unknown
        annotations?: unknown
        reports?: unknown
      }
    }).properties
    const sessionID = typeof props?.sessionID === 'string' ? props.sessionID : ''
    if (sessionID) {
      callbacks.onTimelineChanged?.({
        sessionID,
        trees: Array.isArray(props?.trees) ? props.trees : [],
        selected: typeof props?.selected === 'string' && props.selected ? props.selected : null,
        annotations: Array.isArray(props?.annotations) ? props.annotations : [],
        reports: Array.isArray(props?.reports) ? props.reports : [],
      })
    }
    return
  }
  // experimental.job.updated 同样不在 SDK 2.0.28 的事件联合里(服务端 schema 有该事件)。
  if ((payload.type as string) === EventTypes.JOB_UPDATED) {
    const job = (payload as { properties?: JobUpdatedPayload }).properties
    // 必须带完整任务载荷:下游会读 `info.time.completed`,缺失时直接抛错。
    // 不能把 {} 强转成 JobUpdatedPayload 混过去(旧实现就是这么写的)。
    if (job && typeof job.id === 'string' && typeof job.status === 'string' && job.time) {
      callbacks.onJobUpdated?.(job)
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_RETRY_SCHEDULED) {
    const props = (payload as {
      properties?: {
        sessionID?: unknown
        assistantMessageID?: unknown
        attempt?: unknown
        at?: unknown
        error?: unknown
      }
    }).properties
    const sessionID = typeof props?.sessionID === 'string' ? props.sessionID : ''
    const assistantMessageID = typeof props?.assistantMessageID === 'string' ? props.assistantMessageID : ''
    if (sessionID && assistantMessageID) {
      callbacks.onSessionRetryScheduled?.({
        sessionID,
        assistantMessageID,
        ...(typeof props?.attempt === 'number' ? { attempt: props.attempt } : {}),
        ...(typeof props?.at === 'number' ? { at: props.at } : {}),
        ...(props?.error && typeof props.error === 'object'
          ? { error: props.error as Record<string, unknown> }
          : {}),
      })
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_USAGE_UPDATED) {
    const props = (payload as { properties?: SessionUsagePayload }).properties
    if (props && typeof props.sessionID === 'string' && props.tokens) {
      callbacks.onSessionUsageUpdated?.(props)
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_VIEWED) {
    const props = (payload as { properties?: SessionViewedPayload }).properties
    if (props && typeof props.sessionID === 'string' && typeof props.idle === 'number') {
      callbacks.onSessionViewed?.(props)
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_PROMPT_SUGGESTION) {
    const props = (payload as { properties?: PromptSuggestionPayload }).properties
    if (props && typeof props.sessionID === 'string' && typeof props.suggestion === 'string' && props.suggestion.trim()) {
      callbacks.onPromptSuggestion?.(props)
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_INBOX_DELIVERED) {
    const props = (
      payload as {
        properties?: { sessionID?: unknown; inboxID?: unknown; materialize?: unknown; optimistic?: unknown }
      }
    ).properties
    if (props && typeof props.sessionID === 'string' && typeof props.inboxID === 'string') {
      callbacks.onInboxDelivered?.({
        sessionID: props.sessionID,
        inboxID: props.inboxID,
        ...(props.materialize === true ? { materialize: true } : {}),
        ...(props.optimistic === true ? { optimistic: true } : {}),
      })
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_COMPACTION_DELTA) {
    const props = (payload as { properties?: { sessionID?: unknown; text?: unknown } }).properties
    if (props && typeof props.sessionID === 'string' && typeof props.text === 'string') {
      callbacks.onSessionCompactionDelta?.({ sessionID: props.sessionID, text: props.text })
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_COMPACTION_USAGE) {
    const props = (payload as {
      properties?: { sessionID?: unknown; tokens?: unknown; cost?: unknown; at?: unknown }
    }).properties
    if (props && typeof props.sessionID === 'string' && props.tokens) {
      callbacks.onSessionCompactionUsage?.({
        sessionID: props.sessionID,
        tokens: props.tokens as never,
        cost: typeof props.cost === 'number' ? props.cost : 0,
        at: typeof props.at === 'number' ? props.at : Date.now(),
      })
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_INBOX_ENQUEUED) {
    const props = (payload as { properties?: InboxEnqueuedPayload }).properties
    if (props && typeof props.sessionID === 'string' && typeof props.inboxID === 'string') {
      callbacks.onInboxEnqueued?.(props)
    }
    return
  }
  if ((payload.type as string) === EventTypes.SESSION_SYNTHETIC) {
    const props = (payload as {
      properties?: {
        sessionID?: unknown
        text?: unknown
        description?: unknown
        metadata?: unknown
        eventID?: unknown
        createdAt?: unknown
      }
    }).properties
    if (props && typeof props.sessionID === 'string' && typeof props.text === 'string') {
      const metadata =
        props.metadata && typeof props.metadata === 'object' && !Array.isArray(props.metadata)
          ? (props.metadata as Record<string, unknown>)
          : undefined
      callbacks.onSessionSynthetic?.({
        sessionID: props.sessionID,
        text: props.text,
        ...(typeof props.description === 'string' ? { description: props.description } : {}),
        ...(metadata ? { metadata } : {}),
        ...(typeof props.eventID === 'string' ? { eventID: props.eventID } : {}),
        ...(typeof props.createdAt === 'number' ? { createdAt: props.createdAt } : {}),
      })
    }
    return
  }
  if ((payload.type as string) === EventTypes.SHELL_CREATED) {
    const props = (payload as {
      properties?: {
        id?: unknown
        status?: unknown
        command?: unknown
        cwd?: unknown
        sessionID?: unknown
        startedAt?: unknown
      }
    }).properties
    if (props && typeof props.id === 'string') {
      callbacks.onShellCreated?.({
        id: props.id,
        status: typeof props.status === 'string' ? props.status : 'running',
        command: typeof props.command === 'string' ? props.command : '',
        cwd: typeof props.cwd === 'string' ? props.cwd : '',
        ...(typeof props.sessionID === 'string' ? { sessionID: props.sessionID } : {}),
        startedAt: typeof props.startedAt === 'number' ? props.startedAt : Date.now(),
      })
    }
    return
  }
  if ((payload.type as string) === EventTypes.SHELL_EXITED) {
    const props = (payload as {
      properties?: { id?: unknown; status?: unknown; exit?: unknown; endedAt?: unknown }
    }).properties
    if (props && typeof props.id === 'string') {
      callbacks.onShellExited?.({
        id: props.id,
        status: typeof props.status === 'string' ? props.status : 'exited',
        ...(typeof props.exit === 'number' ? { exit: props.exit } : {}),
        endedAt: typeof props.endedAt === 'number' ? props.endedAt : Date.now(),
      })
    }
    return
  }
  switch (payload.type) {
    case EventTypes.MESSAGE_UPDATED: {
      const message = getMessageInfo(payload.properties)
      if (message) callbacks.onMessageUpdated?.(message)
      break
    }
    case EventTypes.MESSAGE_PART_UPDATED: {
      callbacks.onPartUpdated?.(payload.properties.part)
      break
    }
    case EventTypes.MESSAGE_PART_DELTA: {
      callbacks.onPartDelta?.(payload.properties as unknown as PartDeltaPayload)
      break
    }
    case EventTypes.MESSAGE_PART_REMOVED:
      callbacks.onPartRemoved?.(payload.properties as unknown as PartRemovedPayload)
      break
    case EventTypes.MESSAGE_REMOVED: {
      // v2 用它撤销一条已入队但未处理的用户消息（session.inbox.cancelled）。
      // 不处理会留下一条永远不会被 agent 处理的用户消息，且刷新后消失，
      // 表现为「这条消息发出去了但一直没回应」。
      const props = payload.properties as { sessionID?: unknown; messageID?: unknown; messageId?: unknown }
      const sessionID = typeof props?.sessionID === 'string' ? props.sessionID : ''
      const messageID =
        typeof props?.messageID === 'string' ? props.messageID : typeof props?.messageId === 'string' ? props.messageId : ''
      if (sessionID && messageID) callbacks.onMessageRemoved?.({ sessionID, messageID })
      break
    }
    case EventTypes.SESSION_UPDATED: {
      callbacks.onSessionUpdated?.(payload.properties.info)
      break
    }
    case EventTypes.SESSION_CREATED: {
      callbacks.onSessionCreated?.(payload.properties.info)
      break
    }
    case EventTypes.SESSION_DELETED: {
      callbacks.onSessionDeleted?.(payload.properties.sessionID)
      break
    }
    case EventTypes.PROJECT_UPDATED: {
      callbacks.onProjectUpdated?.(payload.properties)
      break
    }
    case EventTypes.SESSION_ERROR:
      callbacks.onSessionError?.(normalizeSessionError(payload.properties))
      break
    case EventTypes.SESSION_IDLE:
      callbacks.onSessionIdle?.(payload.properties)
      break
    case EventTypes.SESSION_COMPACTED:
      callbacks.onSessionCompacted?.(payload.properties as unknown as SessionCompactedPayload)
      break
    case EventTypes.SESSION_STATUS:
      callbacks.onSessionStatus?.(payload.properties)
      break
    case EventTypes.PERMISSION_ASKED:
      callbacks.onPermissionAsked?.(payload.properties)
      break
    case EventTypes.PERMISSION_REPLIED:
      callbacks.onPermissionReplied?.(payload.properties)
      break
    case EventTypes.QUESTION_ASKED:
      callbacks.onQuestionAsked?.(payload.properties)
      break
    case EventTypes.QUESTION_REPLIED:
      callbacks.onQuestionReplied?.(payload.properties)
      break
    case EventTypes.QUESTION_REJECTED:
      callbacks.onQuestionRejected?.(payload.properties)
      break
    case EventTypes.WORKTREE_READY:
      callbacks.onWorktreeReady?.(payload.properties)
      break
    case EventTypes.WORKTREE_FAILED:
      callbacks.onWorktreeFailed?.(payload.properties)
      break
    case EventTypes.VCS_BRANCH_UPDATED:
      callbacks.onVcsBranchUpdated?.(payload.properties)
      break
    case EventTypes.SERVER_CONNECTED:
      callbacks.onServerConnected?.(normalizeServerConnected(payload.properties))
      break
    case EventTypes.SESSION_NEXT_TOOL_PROGRESS: {
      const props = payload.properties as Partial<NextToolProgressPayload> | undefined
      const sessionID = typeof props?.sessionID === 'string' ? props.sessionID : ''
      const callID = typeof props?.callID === 'string' ? props.callID : ''
      if (sessionID && callID) {
        callbacks.onNextToolProgress?.({
          sessionID,
          callID,
          ...(props?.metadata && typeof props.metadata === 'object' ? { metadata: props.metadata } : {}),
        })
      }
      break
    }
    case EventTypes.SESSION_NEXT_TOOL_SUCCESS: {
      const settled = normalizeNextToolSettled(payload.properties, 'completed')
      if (settled) callbacks.onNextToolSettled?.(settled)
      break
    }
    case EventTypes.SESSION_NEXT_SHELL_ENDED: {
      const settled = normalizeNextToolSettled(payload.properties, 'completed')
      if (settled) callbacks.onNextToolSettled?.(settled)
      break
    }
    case EventTypes.SESSION_NEXT_TOOL_FAILED: {
      const settled = normalizeNextToolSettled(payload.properties, 'error')
      if (settled) callbacks.onNextToolSettled?.(settled)
      break
    }
    default:
      // 忽略其他事件类型
      break
  }
}

/**
 * 归一 session.next.tool.success/failed / shell.ended 的 properties。
 * 只需要 sessionID + callID + 终态；content/output 仅作兜底文本。
 */
function normalizeNextToolSettled(
  properties: unknown,
  status: 'completed' | 'error',
): NextToolSettledPayload | null {
  if (!isRecord(properties)) return null
  const sessionID = typeof properties.sessionID === 'string' ? properties.sessionID : ''
  const callID = typeof properties.callID === 'string' ? properties.callID : ''
  if (!sessionID || !callID) return null

  if (status === 'error') {
    // 适配层已把错误归一成字符串；这里兼容 Error 对象（{name,message}）与纯字符串。
    const error = isRecord(properties.error)
      ? typeof properties.error.message === 'string'
        ? properties.error.message
        : typeof properties.error.name === 'string'
          ? properties.error.name
          : typeof properties.error.type === 'string'
            ? properties.error.type
            : undefined
      : typeof properties.error === 'string'
        ? properties.error
        : undefined
    return { sessionID, callID, status, error, metadata: settledMetadata(properties) }
  }

  // shell.ended 的 output 是字符串；tool.success 的 content 是文本块数组。
  let output: string | undefined
  if (typeof properties.output === 'string') {
    output = properties.output
  } else if (Array.isArray(properties.content)) {
    const texts = properties.content
      .filter((item): item is { type: 'text'; text: string } => isRecord(item) && item.type === 'text' && typeof item.text === 'string')
      .map(item => item.text)
    if (texts.length > 0) output = texts.join('\n')
  }

  return { sessionID, callID, status, output, metadata: settledMetadata(properties) }
}

/**
 * 从工具结束事件里取工具结果 metadata。
 * 与 v2 事件适配层共用同一个 helper（候选字段 metadata / structured / result），
 * 供前端把 task 行识别成「子代理」而非普通工具。
 */
const settledMetadata = toolResultMetadata

function normalizeServerConnected(properties: unknown): ServerConnectedPayload {
  if (!isRecord(properties)) return {}
  return {
    timestamp: properties.timestamp,
  }
}

function normalizeSessionError(properties: unknown): SessionErrorPayload {
  if (!isRecord(properties)) {
    return { sessionID: '', name: 'UnknownError', data: properties }
  }

  const sessionID = typeof properties.sessionID === 'string' ? properties.sessionID : ''

  if (typeof properties.name === 'string') {
    return {
      sessionID,
      name: properties.name,
      data: properties.data,
    }
  }

  const sdkError = properties.error
  if (isRecord(sdkError)) {
    return {
      sessionID,
      name: typeof sdkError.name === 'string' ? sdkError.name : 'UnknownError',
      data: 'data' in sdkError ? sdkError.data : sdkError,
    }
  }

  return {
    sessionID,
    name: 'UnknownError',
    data: sdkError,
  }
}

// ============================================
// Public API
// ============================================

/**
 * 强制重连指定服务器 SSE（用于切换服务器等场景）
 * 断开当前连接 → 重置状态 → 立即重连（新 URL 由 getApiBaseUrl(serverId) 动态解析）
 */
export function reconnectServerSSE(serverId: string) {
  const conn = connections.get(serverId)
  if (!conn || conn.subscribers.size === 0) return // 没有订阅者不需要重连

  if (import.meta.env.DEV) {
    logger.log(`[SSE] reconnectServerSSE(${serverId}) called, forcing reconnect...`)
  }

  // 断开现有连接
  if (conn.heartbeatTimer) clearTimeout(conn.heartbeatTimer)
  if (conn.reconnectTimer) clearTimeout(conn.reconnectTimer)
  conn.reconnectTimer = null
  // 这是单个 server 的重连，连接仍然存在（马上会重连），
  // 因此不能停全局 keepalive，否则其余服务器会失去后台兜底

  // 标记为服务器切换，重连成功时 onReconnected 会携带 'server-switch' reason
  serverSwitchFlags.set(serverId, true)

  // 递增连接代次，使旧连接的事件回调自动失效
  conn.generation++
  teardownConnectionTransport(conn)

  // 重置重连计数
  updateConnectionState(serverId, {
    state: 'disconnected',
    reconnectAttempt: 0,
    error: undefined,
  })

  // 立即重连
  connectServer(serverId)
}

/**
 * 确保指定服务器已建立 SSE 连接（幂等）。
 *
 * 与 reconnectServerSSE 的区别：不主动断开已有连接。
 * connectServer 内部判断「已 connected 且心跳未超时」时直接返回，
 * 因此已连着的服务器不会被打断，状态点不会闪 disconnected/connecting。
 *
 * 用于切换活动服务器：多服务器模式下每台服务器本来就各有一条常驻连接，
 * 切换只是改「看哪一台」，无需重连。
 */
export function ensureServerSSE(serverId: string) {
  connectServer(serverId)
}

/**
 * 主动确认指定服务器的 SSE 连接处于活跃状态（供流式会话回前台时联动调用）。
 *
 * 场景：用户离开后回到正在流式输出的会话。此时 `refreshOnResume` 会拉取一次快照，
 * 但如果底层 TCP 已成半开僵尸态，快照之后的增量仍会卡死。
 * - 若刚在 2s 内发起建连或收到真实传输活动 → 跳过（避免重复打断正常流）；
 * - 否则立即强制重连，让流式增量零等待接上。
 */
export function ensureFreshServerSSE(serverId: string): void {
  const conn = connections.get(serverId)
  if (!conn || conn.subscribers.size === 0) return

  const now = Date.now()
  if (conn.info.state === 'connecting' && now - conn.connectStartedAt < FRESH_ACTIVITY_GRACE_MS) return
  if (conn.info.state === 'connected') {
    const lastSeen = Math.max(conn.info.lastEventTime, conn.lastActivityAt)
    if (now - lastSeen < FRESH_ACTIVITY_GRACE_MS) return
  }

  forceReconnectNow(conn)
}

/**
 * 强制重连活动服务器 SSE（兼容旧 API）
 */
export function reconnectSSE() {
  reconnectServerSSE(serverStore.getActiveServerId())
}

/**
 * 断开指定服务器 SSE
 */
/**
 * 获取指定服务器连接状态（返回稳定引用，供 useSyncExternalStore 使用）
 */
export function getServerConnectionInfo(serverId: string): ConnectionInfo {
  return connections.get(serverId)?.info ?? DEFAULT_CONNECTION_INFO
}

/**
 * 长连接最近是否仍在收数据(含心跳注释帧)。
 *
 * 作为健康探测的佐证:HTTP 探测失败但长连接仍活跃时,说明主机可达、进程存活,
 * 不应把状态点判成离线。窗口见 CONNECTION_LIVENESS_WINDOW_MS。
 */
export function isServerConnectionLive(serverId: string, now = Date.now()): boolean {
  const conn = connections.get(serverId)
  if (!conn || conn.info.state !== 'connected') return false
  const lastSeen = Math.max(conn.info.lastEventTime, conn.lastActivityAt)
  return now - lastSeen <= CONNECTION_LIVENESS_WINDOW_MS
}

// serverStore 不依赖本模块(会形成循环),改为在加载时注入可达性佐证。
// 用 typeof 守卫:单测常以「部分桩」模拟 serverStore,缺少该方法时跳过注入即可
// (此时健康检查退化为「连续失败达阈值才判离线」)。
if (typeof serverStore.setConnectionLivenessProbe === 'function') {
  serverStore.setConnectionLivenessProbe(isServerConnectionLive)
}

/**
 * 获取活动服务器连接状态（兼容旧 API）
 */
export function getConnectionInfo(): ConnectionInfo {
  return getServerConnectionInfo(serverStore.getActiveServerId())
}

/**
 * 订阅指定服务器连接状态
 */
export function subscribeToServerConnectionState(serverId: string, fn: (info: ConnectionInfo) => void): () => void {
  let listeners = connectionListeners.get(serverId)
  if (!listeners) {
    listeners = new Set()
    connectionListeners.set(serverId, listeners)
  }
  listeners.add(fn)
  // 立即发送当前状态
  fn(getServerConnectionInfo(serverId))
  return () => {
    listeners.delete(fn)
    // 只有最后一个状态订阅者退订时才清理 Map 条目：SSE 事件连接断开不代表
    // 状态订阅结束（两者计数独立），不能在别处顺手删除这里的监听者。
    if (listeners.size === 0) connectionListeners.delete(serverId)
  }
}

/**
 * 订阅指定服务器的 SSE 事件（每服务器独立连接）
 */
export function subscribeToServerEvents(serverId: string, callbacks: EventCallbacks): () => void {
  const conn = getOrCreateConnection(serverId)
  conn.subscribers.add(callbacks)
  flushPendingMcodeStreamEvents(serverId, conn)

  // 如果是第一个订阅者，启动连接
  if (conn.subscribers.size === 1) {
    // 第一个订阅者：建立 v2 事件流订阅。
    connectServer(serverId)
  }

  // 返回取消订阅函数
  return () => {
    conn.subscribers.delete(callbacks)

    // 如果没有订阅者了，断开连接
    if (conn.subscribers.size === 0) {
      disconnectServerConnection(conn)
    }
  }
}

/**
 * 订阅活动服务器 SSE 事件（兼容旧 API）。
 * 订阅跟随 active server：切换服务器时自动迁移订阅（恢复改动前的单例语义）。
 */
export function subscribeToEvents(callbacks: EventCallbacks): () => void {
  let currentServerId = serverStore.getActiveServerId()
  let unsubscribe = subscribeToServerEvents(currentServerId, callbacks)

  const offServerChange = serverStore.onServerChange(newServerId => {
    if (newServerId === currentServerId) return
    unsubscribe()
    currentServerId = newServerId
    unsubscribe = subscribeToServerEvents(currentServerId, callbacks)
  })

  return () => {
    offServerChange()
    unsubscribe()
  }
}
