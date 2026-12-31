// ============================================
// Server Store - 多后端服务器配置管理
// ============================================

import { API_BASE_URL } from '../constants'
import { isTauri } from '../utils/tauri'
import { isRecord } from '../utils/typeGuards'
import { makeAuthHeader, type ServerAuth } from '../utils/serverAuth'
import { forgetHostCredential, handOffCredential, hostCredentialsAvailable, loadHostCredentials } from '../api/hostCredential'
import i18n from '../i18n'

export { makeAuthHeader, type ServerAuth } from '../utils/serverAuth'

// Tauri plugin-http fetch 缓存（避免重复 dynamic import）
let _tauriFetch: typeof globalThis.fetch | null = null
let _tauriFetchLoading: Promise<typeof globalThis.fetch> | null = null

export async function getUnifiedFetch(): Promise<typeof globalThis.fetch> {
  if (!isTauri()) return globalThis.fetch
  if (_tauriFetch) return _tauriFetch
  if (_tauriFetchLoading) return _tauriFetchLoading
  _tauriFetchLoading = import('@tauri-apps/plugin-http').then(mod => {
    _tauriFetch = mod.fetch as unknown as typeof globalThis.fetch
    return _tauriFetch
  })
  return _tauriFetchLoading
}

/**
 * 服务器配置
 */
export interface ServerConfig {
  id: string // 唯一标识
  name: string // 显示名称
  url: string // 服务器 URL (不含尾部斜杠)
  isDefault?: boolean // 是否为默认服务器
  /**
   * 是否启用。停用后不建立连接、不参与事件订阅，也不出现在侧栏会话分组里，
   * 但保留配置（区别于「删除」）。缺省视为启用，兼容旧数据。
   */
  enabled?: boolean
  auth?: ServerAuth // 认证信息 (可选)
  /**
   * 后端类型：缺省为 OpenCode 2.x；`mcode` 表示经 mcode-bridge 转发的
   * MiniMax Code app-server（见 src/api/mcodeClient.ts）。
   */
  backend?: 'opencode' | 'mcode'
  /**
   * 由 AI Agent 面板托管的实例来源信息。
   * 同一台主机（hostId）可以对应多个不同 harness 的实例，用于连接列表按主机聚合。
   */
  aiagent?: {
    instanceId: string
    hostId?: string
    hostName?: string
    label?: string
    provider?: string
    providerLabel?: string
  }
  /** mcode 桌面本地桥启动参数（dataDir / workspace / profile / bin / port）。 */
  mcode?: {
    dataDir?: string
    workspace?: string
    profile?: string
    bin?: string
    port?: number
  }
}

/**
 * 服务器健康状态
 */
export interface ServerHealth {
  status: 'checking' | 'online' | 'offline' | 'error' | 'unauthorized'
  latency?: number // 响应延迟 (ms)
  lastCheck?: number // 上次检查时间戳
  error?: string // 错误信息
  details?: string // 原始诊断信息
  version?: string // 服务器版本
}

export interface ServerSettingsBackup {
  servers: ServerConfig[]
  activeServerId: string | null
}

interface ServerClockCalibration {
  serverTimestamp: number
  calibratedAtMonotonic: number
}

type Listener = () => void
export type ServerChangeReason = 'server-switch' | 'local-runtime-url'

function normalizeConnectionError(err: unknown): string {
  if (err instanceof DOMException && err.name === 'AbortError') return i18n.t('settings:servers.connectionTimedOut')
  if (!(err instanceof Error)) return i18n.t('settings:servers.connectionFailed')

  const message = err.message || i18n.t('settings:servers.connectionFailed')
  if (/certificate|cert|tls|ssl/i.test(message)) {
    return i18n.t('settings:servers.tlsError', { message })
  }
  return message
}

function redactHeaderValue(key: string, value: string): string {
  return /set-cookie|authorization|proxy-authorization/i.test(key) ? '<redacted>' : value
}

function headersToRecord(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key] = redactHeaderValue(key, value)
  })
  return result
}

function truncateForDiagnostics(value: string, maxLength = 5000): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength)}\n...[truncated ${value.length - maxLength} chars]`
}

function formatResponseDiagnostics(options: {
  url: string
  response: Response
  latency: number
  body: string
}): string {
  const contentType = options.response.headers.get('content-type') ?? ''
  return [
    `Request: GET ${options.url}`,
    `Status: ${options.response.status}${options.response.statusText ? ` ${options.response.statusText}` : ''}`,
    `Latency: ${options.latency}ms`,
    `Content-Type: ${contentType || '(none)'}`,
    `Headers:\n${JSON.stringify(headersToRecord(options.response.headers), null, 2)}`,
    `Body (${options.body.length} chars):\n${truncateForDiagnostics(options.body)}`,
  ].join('\n\n')
}

function formatExceptionDiagnostics(url: string, err: unknown): string {
  if (!(err instanceof Error)) return `Request: GET ${url}\n\nError: ${String(err)}`

  const cause = 'cause' in err && err.cause !== undefined ? `\n\nCause:\n${String(err.cause)}` : ''
  return [
    `Request: GET ${url}`,
    `Error name: ${err.name}`,
    `Message: ${err.message}`,
    err.stack ? `Stack:\n${err.stack}` : '',
  ]
    .filter(Boolean)
    .join('\n\n') + cause
}

const STORAGE_KEY = 'opencode-servers'
const ACTIVE_SERVER_KEY = 'opencode-active-server'
const HOST_SELECTION_KEY = 'opencode-host-selected-servers'
export const SERVER_ORDER_KEY = 'opencode-server-order'
export const LOCAL_SERVER_ID = 'local'

/** 同一台物理主机上的多个 AI Agent 实例（不同 harness）归到同一个主机键。 */
export function serverHostKey(server: ServerConfig): string {
  const meta = server.aiagent
  if (meta) {
    const hostIdentity = meta.hostId || meta.hostName || meta.instanceId || server.id
    return `aiagent-host:${hostIdentity}`
  }
  // 手动配置的 OC / mcode 实例通常共用同一 URL 主机名（例如本机的
  // 127.0.0.1:4096 与 127.0.0.1:4097），按 URL 主机名归并，避免切换 harness
  // 后项目列表落到不同的本地存储桶。AI Agent 网关路径按实例区分，不能仅按
  // 域名归并；缺少 aiagent 元数据的旧网关配置仍退回按 server.id 隔离。
  try {
    const url = new URL(server.url)
    const pathname = url.pathname.replace(/\/+$/, '')
    if (!pathname.startsWith('/api/aiagent/gw/')) {
      let host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1') host = 'loopback'
      // 仅本机合并多 harness；远程主机不同端口可能是不同实例，保留端口区分。
      if (host) return host === 'loopback' ? `manual-host:${host}` : `manual-host:${host}${url.port ? `:${url.port}` : ''}`
    }
  } catch {
    // 非 URL 配置（如测试里的裸主机名）继续按 server.id 隔离
  }
  return `server:${server.id}`
}

function readHostSelections(): Record<string, string> {
  try {
    const raw = localStorage.getItem(HOST_SELECTION_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value) result[key] = value
    }
    return result
  } catch {
    return {}
  }
}

function writeHostSelection(hostKey: string, serverId: string): void {
  try {
    const selections = readHostSelections()
    if (selections[hostKey] === serverId) return
    selections[hostKey] = serverId
    localStorage.setItem(HOST_SELECTION_KEY, JSON.stringify(selections))
  } catch {
    // ignore
  }
}

function normalizeServerOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result
}

function readStoredServerOrder(): string[] {
  try {
    const raw = localStorage.getItem(SERVER_ORDER_KEY)
    if (!raw) return []
    return normalizeServerOrder(JSON.parse(raw))
  } catch {
    return []
  }
}

function writeStoredServerOrder(order: string[]): void {
  try {
    localStorage.setItem(SERVER_ORDER_KEY, JSON.stringify(order))
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function applyServerOrder(servers: ServerConfig[], order: readonly string[]): ServerConfig[] {
  if (order.length === 0 || servers.length <= 1) return servers
  const rank = new Map<string, number>()
  order.forEach((id, idx) => {
    if (!rank.has(id)) rank.set(id, idx)
  })
  const ordered: ServerConfig[] = []
  const rest: ServerConfig[] = []
  for (const server of servers) {
    if (rank.has(server.id)) ordered.push(server)
    else rest.push(server)
  }
  ordered.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  return [...ordered, ...rest]
}

function mergeServerOrder(existingOrder: readonly string[], currentIds: readonly string[]): string[] {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const id of currentIds) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  for (const id of existingOrder) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  return merged
}

function sameServerIdOrder(a: readonly ServerConfig[], b: readonly ServerConfig[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id) return false
  }
  return true
}

/**
 * 网络层失败需要连续出现多少次才判离线。
 *
 * 设为 2(即「一次失败先保留上一次结论,第二次仍失败才翻红」):15s 轮询下,
 * 真实离线最迟约 15~30s 内被识别,而单次抖动不会再让状态点闪红。
 */
const OFFLINE_CONFIRMATIONS = 2

/**
 * Server Store
 * 管理多个 OpenCode 后端服务器配置
 */
class ServerStore {
  private servers: ServerConfig[] = []
  private activeServerId: string | null = null
  private healthMap = new Map<string, ServerHealth>()
  private healthCheckSeqMap = new Map<string, number>()
  /** 每台服务器的在途健康检查：并发触发只发一次网络 */
  private healthInflight = new Map<string, Promise<ServerHealth>>()
  /**
   * 每台服务器连续网络失败的次数。
   *
   * 单次探测失败(隧道瞬断、移动网络切换、后台被冻结后回前台)并不等于主机
   * 真的下线,立刻翻红会让状态点在 15s 轮询下周期性闪烁。连续失败达到阈值
   * 才判离线;只要拿到任何响应(含 4xx/5xx)就说明主机可达,计数清零。
   */
  private healthFailureStreakMap = new Map<string, number>()
  /**
   * 「长连接最近仍在收数据」的判据(由 SSE 层注入,见 setConnectionLivenessProbe)。
   * null 表示尚未注入,此时健康检查退化为「连续失败达阈值才判离线」。
   */
  private connectionLivenessProbe: ((serverId: string) => boolean) | null = null
  private clockCalibrationMap = new Map<string, ServerClockCalibration>()
  private hostAuthHeaders = new Map<string, string>()
  private listeners: Set<Listener> = new Set()
  private localServerUrlOverride: string | null = null

  // server 切换监听器（用于触发 SSE 重连等副作用，避免循环依赖）
  private serverChangeListeners: Set<(newServerId: string, reason: ServerChangeReason) => void> = new Set()

  // 快照缓存 (用于 useSyncExternalStore)
  private _serversSnapshot: ServerConfig[] = []
  private _activeServerSnapshot: ServerConfig | null = null
  private _healthMapSnapshot: Map<string, ServerHealth> = new Map()

  // 默认本地服务器 ID
  private readonly DEFAULT_SERVER_ID = LOCAL_SERVER_ID

  constructor() {
    this.loadFromStorage()
    this.updateSnapshots()
  }

  // ============================================
  // Storage
  // ============================================

  private loadFromStorage(): void {
    try {
      // 加载服务器列表
      const stored = localStorage.getItem(STORAGE_KEY)
      if (stored) {
        const parsed: unknown = JSON.parse(stored)
        // 存储可能被写坏（对象、null、字符串等），非数组一律回退到默认服务器。
        // 逐项过滤缺少必要字段的条目，避免 .find()/.map() 在损坏数据上抛错后无法自愈。
        // 与 normalizeServerBackup 共用 isValidServerConfig，保证两条路径校验一致。
        this.servers = Array.isArray(parsed) ? parsed.filter(isValidServerConfig) : []
      }

      // 如果没有服务器，添加默认的本地服务器
      if (this.servers.length === 0) {
        this.servers = [
          {
            id: this.DEFAULT_SERVER_ID,
            name: 'Local',
            url: API_BASE_URL,
            isDefault: true,
          },
        ]
      } else {
        this.servers = applyServerOrder(this.servers, readStoredServerOrder())
      }

      // 加载当前选中的服务器
      // 优先从 sessionStorage 读取（per-window 隔离，刷新保持）
      // 回退到 localStorage（新窗口首次打开时继承上次默认）
      const activeId = sessionStorage.getItem(ACTIVE_SERVER_KEY) ?? localStorage.getItem(ACTIVE_SERVER_KEY)
      if (activeId && this.servers.some(s => s.id === activeId)) {
        this.activeServerId = activeId
      } else {
        // 默认选中第一个
        this.activeServerId = this.servers[0]?.id ?? null
      }
      // Local 只作为无 AI Agent 连接时的内部回退，不再作为可选主机；
      // 已接入 AI Agent 主机时自动切到首选主机实例。
      if (this.activeServerId === LOCAL_SERVER_ID) {
        const aiagentServer = this.servers.find(server => server.enabled !== false && server.aiagent)
        if (aiagentServer) {
          this.activeServerId = this.getPreferredServerForHost(aiagentServer.id)
        }
      }
    } catch {
      // 初始化默认值
      this.servers = [
        {
          id: this.DEFAULT_SERVER_ID,
          name: 'Local',
          url: API_BASE_URL,
          isDefault: true,
        },
      ]
      this.activeServerId = this.DEFAULT_SERVER_ID
    }
  }

  private syncHostCredential(server: ServerConfig): void {
    if (!hostCredentialsAvailable()) return
    if (!server.auth) return
    if (server.auth.token || server.auth.password) {
      const header = makeAuthHeader(server.auth)
      void handOffCredential(server.id, server.auth).then(ok => {
        if (!ok) return
        this.hostAuthHeaders.set(server.id, header)
        this.saveToStorage()
      })
    } else {
      this.hostAuthHeaders.delete(server.id)
      void forgetHostCredential(server.id)
    }
  }

  async hydrateHostCredentials(): Promise<void> {
    if (!hostCredentialsAvailable()) return
    const headers = await loadHostCredentials()
    let changed = false
    for (const server of this.servers) {
      const header = headers[server.id]
      if (header) {
        this.hostAuthHeaders.set(server.id, header)
        if (server.auth) changed = true
      } else if (server.auth && (server.auth.token || server.auth.password)) {
        const ok = await handOffCredential(server.id, server.auth)
        if (ok) {
          this.hostAuthHeaders.set(server.id, makeAuthHeader(server.auth))
          changed = true
        }
      }
    }
    if (changed) this.saveToStorage()
  }

  private saveToStorage(): void {
    try {
      const hosted = hostCredentialsAvailable()
      const persisted = hosted
        ? this.servers.map(server => {
            if (!this.hostAuthHeaders.has(server.id) || !server.auth) return server
            const { auth: _auth, ...rest } = server
            return rest
          })
        : this.servers
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted))
      if (this.activeServerId) {
        // 写入 sessionStorage（当前窗口刷新保持）+ localStorage（新窗口默认值）
        sessionStorage.setItem(ACTIVE_SERVER_KEY, this.activeServerId)
        localStorage.setItem(ACTIVE_SERVER_KEY, this.activeServerId)
      }
    } catch {
      // ignore
    }
  }

  // ============================================
  // Subscription
  // ============================================

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * 注册 active server 入口变化监听器（server id 切换或 active local runtime URL 变化）。
   * 返回取消注册函数。
   */
  onServerChange(fn: (newServerId: string, reason: ServerChangeReason) => void): () => void {
    this.serverChangeListeners.add(fn)
    return () => this.serverChangeListeners.delete(fn)
  }

  private notifyServerChange(serverId: string, reason: ServerChangeReason): void {
    this.serverChangeListeners.forEach(fn => {
      fn(serverId, reason)
    })
  }

  private notify(): void {
    this.updateSnapshots()
    this.listeners.forEach(l => {
      l()
    })
  }

  /**
   * 更新快照缓存
   */
  private updateSnapshots(): void {
    this._serversSnapshot = this.servers.map(server => this.withRuntimeServerUrl(server))
    this._activeServerSnapshot = this._serversSnapshot.find(s => s.id === this.activeServerId) ?? null
    this._healthMapSnapshot = new Map(this.healthMap)
  }

  private withRuntimeServerUrl(server: ServerConfig): ServerConfig {
    if (server.id === this.DEFAULT_SERVER_ID && this.localServerUrlOverride) {
      return { ...server, url: this.localServerUrlOverride }
    }
    return server
  }

  // ============================================
  // Getters
  // ============================================

  /**
   * 获取所有服务器配置 (返回缓存快照)
   */
  getServers(): ServerConfig[] {
    return this._serversSnapshot
  }

  getStoredServers(): ServerConfig[] {
    return [...this.servers]
  }

  /**
   * 服务器是否启用。
   * 缺省（undefined）视为启用，兼容未写入该字段的旧数据。
   */
  isServerEnabled(serverId: string): boolean {
    const server = this.servers.find(s => s.id === serverId)
    return server ? server.enabled !== false : false
  }

  /** 获取所有启用的服务器（建立连接、事件订阅、侧栏分组的依据） */
  getEnabledServers(): ServerConfig[] {
    return this.servers.filter(s => s.enabled !== false)
  }

  /**
   * 启用/停用一台服务器。
   *
   * 停用的若是当前活动服务器，必须同时切到另一台已启用的：
   * getActiveServerId() 有 `?? DEFAULT_SERVER_ID` 的兜底，会一直返回被停用的 id，
   * 而连接集合已把它排除 —— 不切走就会出现「活动服务器没连接」的空转状态。
   *
   * @returns 成功返回 true；无其它已启用服务器可切换时返回 false（不改动）
   */
  setServerEnabled(id: string, enabled: boolean): boolean {
    const index = this.servers.findIndex(s => s.id === id)
    if (index === -1) return false
    const server = this.servers[index]
    if ((server.enabled !== false) === enabled) return true

    let nextActiveId: string | null = null
    if (!enabled && this.getActiveServerId() === id) {
      const fallback = this.servers.find(s => s.id !== id && s.enabled !== false)
      // 没有可切换的目标时拒绝停用，避免把面板置于无后端可用
      if (!fallback) return false
      nextActiveId = fallback.id
    }

    this.servers[index] = { ...server, enabled }
    if (nextActiveId) {
      this.activeServerId = nextActiveId
      this.saveToStorage()
      this.notify()
      this.notifyServerChange(nextActiveId, 'server-switch')
      return true
    }
    this.saveToStorage()
    this.notify()
    return true
  }

  /**
   * 整体替换服务器列表并同步内存状态。
   *
   * 与 layoutStore.replaceState / updateStore.applyImportedSettings 等保持一致：
   * 只写 localStorage 会让 UI 与再次导出继续读到旧值。
   */
  replaceServers(servers: ServerConfig[], activeServerId: string | null): void {
    this.servers = applyServerOrder(servers, readStoredServerOrder())
    this.activeServerId = activeServerId
    this.notify()
  }

  /**
   * 按指定 ID 顺序重排服务器并持久化排序键（opencode-server-order），供多端同步。
   * 未出现在 orderedIds 中的服务器顺延保留在末尾；远端排序表里本机尚未连接的 ID 也会保留。
   */
  reorderServers(orderedIds: string[]): boolean {
    const normalized = normalizeServerOrder(orderedIds)
    const nextServers = applyServerOrder(this.servers, normalized)
    if (sameServerIdOrder(this.servers, nextServers)) return false

    this.servers = nextServers
    writeStoredServerOrder(mergeServerOrder(readStoredServerOrder(), this.servers.map(s => s.id)))
    this.saveToStorage()
    this.notify()
    return true
  }

  /**
   * 将指定服务器在列表中上移或下移一位。
   */
  moveServer(id: string, direction: 'up' | 'down'): boolean {
    const index = this.servers.findIndex(s => s.id === id)
    if (index === -1) return false
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= this.servers.length) return false

    const nextIds = this.servers.map(s => s.id)
    const [moved] = nextIds.splice(index, 1)
    nextIds.splice(targetIndex, 0, moved)
    return this.reorderServers(nextIds)
  }

  /**
   * 从 localStorage 重新读取 opencode-server-order 并应用到当前列表。
   * 供偏好同步拉取远端顺序后立即刷新 UI。
   */
  reloadOrderFromStorage(): boolean {
    const nextServers = applyServerOrder(this.servers, readStoredServerOrder())
    if (sameServerIdOrder(this.servers, nextServers)) return false

    this.servers = nextServers
    this.saveToStorage()
    this.notify()
    return true
  }

  /**
   * 获取当前活动服务器 (返回缓存快照)
   */
  getActiveServer(): ServerConfig | null {
    return this._activeServerSnapshot
  }

  getLocalServer(): ServerConfig | null {
    return this._serversSnapshot.find(s => s.id === this.DEFAULT_SERVER_ID) ?? null
  }

  getLocalServerUrl(): string {
    return this.getLocalServer()?.url ?? API_BASE_URL
  }

  /**
   * 获取指定服务器（含 runtime URL override）的 base URL
   */
  getServerBaseUrl(serverId: string): string {
    const server = this.servers.find(s => s.id === serverId)
    return server ? this.withRuntimeServerUrl(server).url : API_BASE_URL
  }

  /**
   * 获取指定服务器（含 runtime URL override）
   */
  getServer(serverId: string): ServerConfig | null {
    const server = this.servers.find(s => s.id === serverId)
    return server ? this.withRuntimeServerUrl(server) : null
  }

  /** 获取指定服务器的后端类型（缺省 opencode）。 */
  getServerBackend(serverId?: string): 'opencode' | 'mcode' {
    const sid = serverId ?? this.getActiveServerId()
    const server = this.servers.find(s => s.id === sid)
    return server?.backend === 'mcode' ? 'mcode' : 'opencode'
  }

  /** 主机分组键：同一主机的多个 harness 实例共享同一个主机键。 */
  getHostKey(serverId?: string): string {
    const sid = serverId ?? this.getActiveServerId()
    const server = this.servers.find(s => s.id === sid)
    return server ? serverHostKey(server) : `server:${sid}`
  }

  /** 同一主机下的全部实例（不论启用状态）。 */
  getHostServers(serverId?: string): ServerConfig[] {
    const key = this.getHostKey(serverId)
    return this.servers.filter(server => serverHostKey(server) === key)
  }

  /** 同一主机下已启用的实例 id 列表。 */
  getHostServerIds(serverId?: string, options?: { enabledOnly?: boolean }): string[] {
    const sid = serverId ?? this.getActiveServerId()
    const servers = this.getHostServers(sid)
    const enabledOnly = options?.enabledOnly !== false
    return servers.filter(s => !enabledOnly || s.enabled !== false).map(s => s.id)
  }

  /** 主机展示名：优先面板上报的 hostName，不把 harness 名称带进主机名。 */
  getHostDisplayName(serverId?: string): string {
    const sid = serverId ?? this.getActiveServerId()
    const servers = this.getHostServers(sid)
    const meta = servers.find(s => s.aiagent)?.aiagent
    const server = this.servers.find(s => s.id === sid)
    return meta?.hostName?.trim() || meta?.label?.trim() || server?.name || sid
  }

  /**
   * 主机共享数据（项目目录、展开状态等）的稳定存储 id。
   * 同一主机下优先用 opencode 实例，避免切换 harness 后项目列表分桶变化；
   * 手动配置的同主机 OC / mcode 实例也共用同一个桶。
   */
  getHostStorageServerId(serverId?: string): string {
    const sid = serverId ?? this.getActiveServerId()
    const servers = this.getHostServers(sid)
    if (!this.servers.some(s => s.id === sid)) return sid
    if (servers.length <= 1) return sid
    const enabled = servers.filter(s => s.enabled !== false)
    const pool = enabled.length > 0 ? enabled : servers
    const opencode = pool.find(s => s.backend !== 'mcode')
    return (opencode ?? pool[0])?.id ?? sid
  }

  /** 该主机上次选过的 harness 实例；缺失时回退到 opencode 实例或首个启用实例。 */
  getPreferredServerForHost(serverId?: string): string {
    const sid = serverId ?? this.getActiveServerId()
    const key = this.getHostKey(sid)
    const servers = this.getHostServers(sid)
    if (servers.length === 0) return sid
    const stored = readHostSelections()[key]
    const storedServer = stored ? servers.find(s => s.id === stored) : undefined
    if (storedServer && storedServer.enabled !== false) return storedServer.id
    if (this.activeServerId && servers.some(s => s.id === this.activeServerId && s.enabled !== false)) {
      return this.activeServerId
    }
    const candidates = servers.filter(s => s.enabled !== false)
    const pool = candidates.length > 0 ? candidates : servers
    return (pool.find(s => s.backend !== 'mcode') ?? pool[0]).id
  }

  getPreferredServerForHostKey(hostKey: string): string {
    const server = this.servers.find(s => serverHostKey(s) === hostKey)
    return server ? this.getPreferredServerForHost(server.id) : this.getActiveServerId()
  }

  isActiveLocalServer(): boolean {
    return this.getActiveServerId() === this.DEFAULT_SERVER_ID
  }

  /**
   * 获取当前活动服务器 ID（用于 per-server storage 等场景）
   * 返回 'local' 作为默认值，保证永远有值
   */
  getActiveServerId(): string {
    return this.activeServerId ?? this.DEFAULT_SERVER_ID
  }

  /**
   * 获取当前 API Base URL
   */
  getActiveBaseUrl(): string {
    const server = this.getActiveServer()
    return server?.url ?? API_BASE_URL
  }

  /**
   * 获取当前活动服务器的认证信息
   */
  getActiveAuth(): ServerAuth | null {
    const server = this.getActiveServer()
    return server?.auth ?? null
  }

  /**
   * 获取指定服务器的认证信息
   */
  getServerAuth(serverId: string): ServerAuth | null {
    const server = this.servers.find(s => s.id === serverId)
    return server?.auth ?? null
  }

  getAuthorizationHeader(serverId?: string): string | null {
    const sid = serverId ?? this.activeServerId
    if (!sid) return null
    const hosted = this.hostAuthHeaders.get(sid)
    if (hosted) return hosted
    const auth = this.getServerAuth(sid)
    if (auth?.token || auth?.password) return makeAuthHeader(auth)
    return null
  }

  /**
   * 获取服务器健康状态
   */
  getHealth(serverId: string): ServerHealth | null {
    return this.healthMap.get(serverId) ?? null
  }

  /**
   * 获取所有服务器的健康状态 (返回缓存快照)
   */
  getAllHealth(): Map<string, ServerHealth> {
    return this._healthMapSnapshot
  }

  /**
   * 注入「长连接最近仍在收数据」的判据(由 SSE 层调用)。
   *
   * serverStore 不直接依赖 events(会形成循环),改用注入口。健康探测失败时
   * 用它佐证可达性:长连接最近仍活跃说明主机在线,不该翻红。
   */
  setConnectionLivenessProbe(probe: ((serverId: string) => boolean) | null): void {
    this.connectionLivenessProbe = probe
  }

  getActiveCalibratedNow(): number | undefined {
    return this.getCalibratedNow(this.getActiveServerId())
  }

  /**
   * 指定服务器的校准时钟。
   *
   * 只提供「活动服务器」的版本会让跨主机的比较错位：同一会话的通知在 A 端用
   * A 的时钟打戳、B 端用 B 的时钟打戳，而两台机器的时钟并不相同。已读水位要
   * 跨端比较，就必须统一到「会话所属主机」的时钟上。
   */
  getCalibratedNow(serverId: string): number | undefined {
    const calibration = this.clockCalibrationMap.get(serverId)
    if (!calibration) return undefined
    return calibration.serverTimestamp + (performance.now() - calibration.calibratedAtMonotonic)
  }

  // ============================================
  // Mutations
  // ============================================

  /**
   * 添加服务器
   */
  addServer(config: Omit<ServerConfig, 'id'>): ServerConfig {
    const id = `server-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return this.addServerWithId(id, config)
  }

  /**
   * 以指定 ID 添加（或覆盖）服务器。
   * 供外部集成（如 AI Agent 账号）使用稳定的服务器 ID，便于跨会话同步与移除。
   */
  addServerWithId(id: string, config: Omit<ServerConfig, 'id'>): ServerConfig {
    const normalizedUrl = config.url.replace(/\/+$/, '')
    const existingIndex = this.servers.findIndex(server => server.id === id)
    if (existingIndex !== -1) {
      this.servers[existingIndex] = { ...this.servers[existingIndex], ...config, id, url: normalizedUrl }
      this.saveToStorage()
      this.syncHostCredential(this.servers[existingIndex])
      this.notify()
      return this.servers[existingIndex]
    }
    const server: ServerConfig = {
      ...config,
      id,
      url: normalizedUrl, // 移除尾部斜杠
    }
    this.servers = applyServerOrder([...this.servers, server], readStoredServerOrder())
    this.saveToStorage()
    this.syncHostCredential(server)
    this.notify()
    return server
  }

  /**
   * 更新服务器配置
   */
  updateServer(id: string, updates: Partial<Omit<ServerConfig, 'id'>>): boolean {
    const index = this.servers.findIndex(s => s.id === id)
    if (index === -1) return false

    const server = this.servers[index]
    this.servers[index] = {
      ...server,
      ...updates,
      id: server.id, // 确保 id 不被覆盖
      url: updates.url ? updates.url.replace(/\/+$/, '') : server.url,
    }
    if (id === this.DEFAULT_SERVER_ID && updates.url) {
      this.localServerUrlOverride = null
    }
    const authChanged = Object.prototype.hasOwnProperty.call(updates, 'auth')
    this.saveToStorage()
    if (authChanged) this.syncHostCredential(this.servers[index])
    this.notify()
    return true
  }

  setLocalServerRuntimeUrl(url: string): boolean {
    if (!this.servers.some(s => s.id === this.DEFAULT_SERVER_ID)) return false

    const normalizedUrl = url.replace(/\/+$/, '')
    if (this.localServerUrlOverride === normalizedUrl) return false

    this.localServerUrlOverride = normalizedUrl
    this.notify()
    if (this.isActiveLocalServer()) {
      this.notifyServerChange(this.DEFAULT_SERVER_ID, 'local-runtime-url')
    }
    return true
  }

  /**
   * 删除服务器
   */
  removeServer(id: string): boolean {
    // 不能删除默认服务器
    const server = this.servers.find(s => s.id === id)
    if (!server || server.isDefault) return false

    this.servers = this.servers.filter(s => s.id !== id)
    this.healthMap.delete(id)
    this.healthCheckSeqMap.delete(id)
    this.healthInflight.delete(id)
    this.healthFailureStreakMap.delete(id)
    this.clockCalibrationMap.delete(id)
    this.hostAuthHeaders.delete(id)

    // 如果删除的是当前选中的，切换到默认
    const wasActive = this.activeServerId === id
    if (wasActive) {
      this.activeServerId = this.servers[0]?.id ?? null
    }

    this.saveToStorage()
    void forgetHostCredential(id)
    this.notify()
    // 活动服务器被删属于一次服务器切换：必须通知监听者，否则目录上下文
    // （savedDirectories / recentProjects）不会重载，界面仍显示已删实例的数据。
    if (wasActive) {
      this.notifyServerChange(this.getActiveServerId(), 'server-switch')
    }
    return true
  }

  /**
   * 设置活动服务器
   * 如果实际切换了服务器，会通知 serverChangeListeners（用于 SSE 重连等）
   */
  setActiveServer(id: string): boolean {
    if (!this.servers.some(s => s.id === id)) return false

    const changed = this.activeServerId !== id
    this.activeServerId = id
    writeHostSelection(this.getHostKey(id), id)
    this.saveToStorage()
    this.notify()

    if (changed) {
      this.notifyServerChange(id, 'server-switch')
    }

    return true
  }

  applyServerConnectedTimestamp(serverId: string, timestamp: unknown): boolean {
    const normalizedTimestamp = normalizeServerTimestamp(timestamp)
    if (normalizedTimestamp == null) return false

    this.clockCalibrationMap.set(serverId, {
      serverTimestamp: normalizedTimestamp,
      calibratedAtMonotonic: performance.now(),
    })
    this.notify()
    return true
  }

  // ============================================
  // Health Check
  // ============================================

  /**
   * 检查服务器健康状态
   */
  async checkHealth(serverId: string, options?: { silent?: boolean }): Promise<ServerHealth> {
    const storedServer = this.servers.find(s => s.id === serverId)
    if (!storedServer) {
      return { status: 'error', error: i18n.t('settings:servers.serverNotFound') }
    }

    // 在途合并：同一服务器的并发健康检查共享一次网络。
    //
    // 触发点很多（应用启动、切换服务器、SSE 重连、设置面板多个入口），实测
    // 打开会话时同一 URL 被打了 5 次。经隧道时每次约 1.1s 固定往返，重复探测
    // 既慢又无意义 —— 健康状态本身就是「最近一次的结论」，并发场景下取任一
    // 结果都是等价的。
    const pendingHealth = this.healthInflight.get(serverId)
    if (pendingHealth) return pendingHealth

    const request = this.performHealthCheck(serverId, storedServer, options).finally(() => {
      if (this.healthInflight.get(serverId) === request) this.healthInflight.delete(serverId)
    })
    this.healthInflight.set(serverId, request)
    return request
  }

  /** 健康检查的实际网络逻辑（由 checkHealth 做在途合并后调用） */
  private async performHealthCheck(
    serverId: string,
    storedServer: ServerConfig,
    options?: { silent?: boolean },
  ): Promise<ServerHealth> {
    const server = this.withRuntimeServerUrl(storedServer)
    const checkSeq = (this.healthCheckSeqMap.get(serverId) ?? 0) + 1
    this.healthCheckSeqMap.set(serverId, checkSeq)
    const infoUrl = `${server.url}/api/info`

    const commitHealth = (health: ServerHealth) => {
      if (this.healthCheckSeqMap.get(serverId) === checkSeq) {
        this.healthMap.set(serverId, health)
        this.notify()
      }
      return health
    }

    // 标记为检查中：仅在没有已知状态时写入。
    // 周期性/自动探测若把已确认的 online 短暂改成 checking，界面会先掉成
    // 「离线」再跳回，看起来像连接在反复刷新。保留上一次结果直到拿到新值，
    // 只有首次探测（无任何记录）才显示加载态。silent 进一步跳过这一步。
    if (!options?.silent && !this.healthMap.has(serverId)) {
      this.healthMap.set(serverId, { status: 'checking' })
      this.notify()
    }

    const startTime = Date.now()
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 5000)

    try {
      const headers: Record<string, string> = {}
      // 与请求路径保持一致：配置了令牌走 Bearer，否则回退 Basic；
      // 凭据由宿主托管时使用宿主保存的 Authorization 头。
      const authorization = this.getAuthorizationHeader(serverId)
      if (authorization) {
        headers['Authorization'] = authorization
      }

      const f = await getUnifiedFetch()
      const response = await f(infoUrl, {
        method: 'GET',
        signal: controller.signal,
        headers,
      })

      // 拿到响应即证明主机可达(哪怕是 4xx/5xx):网络层连续失败计数清零。
      this.healthFailureStreakMap.delete(serverId)

      const latency = Date.now() - startTime
      const responseBody = await response.text().catch(err => `[Failed to read response body: ${normalizeConnectionError(err)}]`)
      const details = formatResponseDiagnostics({ url: infoUrl, response, latency, body: responseBody })

      if (response.ok) {
        // OpenCode 2.x / mcode-bridge 的 /api/info 都返回 { version }。
        let data: unknown
        try {
          data = JSON.parse(responseBody)
        } catch {
          const health: ServerHealth = {
            status: 'error',
            latency,
            lastCheck: Date.now(),
            error: i18n.t('settings:servers.healthInvalidJson'),
            details,
          }
          return commitHealth(health)
        }

        const isMcodeBridge = server.backend === 'mcode'
        if (!isRecord(data) || typeof data.version !== 'string' || !data.version.trim()) {
          const health: ServerHealth = {
            status: 'error',
            latency,
            lastCheck: Date.now(),
            error: i18n.t('settings:servers.notAnOpenCodeServer'),
            details,
          }
          return commitHealth(health)
        }

        const health: ServerHealth = {
          status: 'online',
          latency,
          lastCheck: Date.now(),
          version: isMcodeBridge ? `mcode ${data.version}` : data.version,
          details,
        }
        return commitHealth(health)
      } else if (response.status === 401) {
        // 认证失败
        const health: ServerHealth = {
          status: 'unauthorized',
          latency,
          lastCheck: Date.now(),
          error: i18n.t('settings:servers.invalidCredentials'),
          details,
        }
        return commitHealth(health)
      } else {
        const health: ServerHealth = {
          status: 'error',
          latency,
          lastCheck: Date.now(),
          error: `HTTP ${response.status}`,
          details,
        }
        return commitHealth(health)
      }
    } catch (err) {
      const streak = (this.healthFailureStreakMap.get(serverId) ?? 0) + 1
      this.healthFailureStreakMap.set(serverId, streak)

      // 佐证优先:SSE 长连接最近仍在收数据(含心跳注释帧)说明主机可达且进程
      // 存活 —— 此时 /api/info 打不通多半是路径 / 代理层的抖动,不应把状态点
      // 刷红。恢复「在线」并沿用上次的版本号。
      const previous = this.healthMap.get(serverId)
      if (this.connectionLivenessProbe?.(serverId) === true) {
        return commitHealth({
          status: 'online',
          latency: previous?.latency,
          lastCheck: Date.now(),
          version: previous?.version,
        })
      }

      // 单次网络失败保留上一次的成功结论:这类失败往往是抖动(隧道瞬断、
      // 移动网络切换、后台被冻结后回前台),立刻翻红会让状态点闪烁。
      // 只有连续 OFFLINE_CONFIRMATIONS 次失败,或此前从未成功过,才判离线。
      if (streak < OFFLINE_CONFIRMATIONS && previous?.status === 'online') {
        return previous
      }

      const health: ServerHealth = {
        status: 'offline',
        lastCheck: Date.now(),
        error: normalizeConnectionError(err),
        details: formatExceptionDiagnostics(infoUrl, err),
      }
      return commitHealth(health)
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   * 检查所有服务器健康状态
   */
  async checkAllHealth(options?: { silent?: boolean }): Promise<void> {
    await Promise.all(this.servers.map(s => this.checkHealth(s.id, options)))
  }
}

// 单例导出
export const serverStore = new ServerStore()

/**
 * 服务器条目的有效性判定：id/name/url 必须是非空字符串。
 *
 * 读取存储与导入备份两条路径共用同一谓词，避免校验强度不一致——
 * 否则导入时放行的空字段条目会在下次启动加载时被丢弃，服务器凭空消失。
 */
function isValidServerConfig(item: unknown): item is ServerConfig {
  if (!item || typeof item !== 'object') return false
  const record = item as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    record.id !== '' &&
    typeof record.name === 'string' &&
    record.name !== '' &&
    typeof record.url === 'string' &&
    record.url !== ''
  )
}

function normalizeServerBackup(raw: unknown): ServerSettingsBackup {
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined
  const servers = Array.isArray(parsed?.servers)
    ? parsed.servers
        .filter(isValidServerConfig)
        .map(item => ({
          id: item.id,
          name: item.name,
          url: item.url.replace(/\/+$/, ''),
          isDefault: item.isDefault === true,
          // 缺省启用：旧备份没有该字段时不应被当成停用
          enabled: item.enabled !== false,
          backend: item.backend === 'mcode' ? ('mcode' as const) : undefined,
          ...(isRecord((item as { aiagent?: unknown }).aiagent)
            ? {
                aiagent: {
                  instanceId: String((item as { aiagent: Record<string, unknown> }).aiagent.instanceId ?? ''),
                  ...(typeof (item as { aiagent: Record<string, unknown> }).aiagent.hostId === 'string'
                    ? { hostId: (item as { aiagent: Record<string, unknown> }).aiagent.hostId as string }
                    : {}),
                  ...(typeof (item as { aiagent: Record<string, unknown> }).aiagent.hostName === 'string'
                    ? { hostName: (item as { aiagent: Record<string, unknown> }).aiagent.hostName as string }
                    : {}),
                  ...(typeof (item as { aiagent: Record<string, unknown> }).aiagent.label === 'string'
                    ? { label: (item as { aiagent: Record<string, unknown> }).aiagent.label as string }
                    : {}),
                  ...(typeof (item as { aiagent: Record<string, unknown> }).aiagent.provider === 'string'
                    ? { provider: (item as { aiagent: Record<string, unknown> }).aiagent.provider as string }
                    : {}),
                  ...(typeof (item as { aiagent: Record<string, unknown> }).aiagent.providerLabel === 'string'
                    ? { providerLabel: (item as { aiagent: Record<string, unknown> }).aiagent.providerLabel as string }
                    : {}),
                },
              }
            : {}),
          ...(isRecord(item.mcode)
            ? {
                mcode: {
                  ...(typeof item.mcode.dataDir === 'string' ? { dataDir: item.mcode.dataDir } : {}),
                  ...(typeof item.mcode.workspace === 'string' ? { workspace: item.mcode.workspace } : {}),
                  ...(typeof item.mcode.profile === 'string' ? { profile: item.mcode.profile } : {}),
                  ...(typeof item.mcode.bin === 'string' ? { bin: item.mcode.bin } : {}),
                  ...(typeof item.mcode.port === 'number' ? { port: item.mcode.port } : {}),
                },
              }
            : {}),
          auth:
            item.auth &&
            typeof item.auth === 'object' &&
            typeof item.auth.username === 'string' &&
            typeof item.auth.password === 'string'
              ? {
                  username: item.auth.username,
                  password: item.auth.password,
                  token: typeof item.auth.token === 'string' && item.auth.token ? item.auth.token : undefined,
                }
              : undefined,
        }))
    : []

  const normalizedServers = servers.length
    ? servers
    : [
        {
          id: 'local',
          name: 'Local',
          url: API_BASE_URL,
          isDefault: true,
        },
      ]

  const activeServerId =
    typeof parsed?.activeServerId === 'string' && normalizedServers.some(server => server.id === parsed.activeServerId)
      ? parsed.activeServerId
      : (normalizedServers[0]?.id ?? null)

  return {
    servers: normalizedServers,
    activeServerId,
  }
}

/**
 * 导出服务器设置备份。
 *
 * 刻意剥离 auth（密码 / 令牌）：备份文件是明文 JSON，用户可能把它存到网盘
 * 或发给别人用于同步配置，带上凭证等于泄露。导入时见 importServerSettingsBackup
 * ——它会把本机已有的凭证按 id 合并回去，因此同机恢复不受影响。
 */
export function exportServerSettingsBackup(): ServerSettingsBackup {
  return {
    servers: serverStore.getStoredServers().map(server => ({
      ...server,
      auth: undefined,
    })),
    activeServerId: serverStore.getActiveServerId(),
  }
}

/**
 * 从存储中按 id 取出已有的认证信息。
 *
 * 刻意读 localStorage 而非内存：导入备份是直接写存储的底层操作，读取来源
 * 应与写入目标一致，避免依赖「store 已加载」的隐式前提。
 */
function readStoredAuthById(): Map<string, ServerAuth> {
  const result = new Map<string, ServerAuth>()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return result
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return result
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const record = item as { id?: unknown; auth?: unknown }
      if (typeof record.id !== 'string' || !record.auth || typeof record.auth !== 'object') continue
      result.set(record.id, record.auth as ServerAuth)
    }
  } catch {
    // 存储损坏时按「无历史凭证」处理，由调用方走正常回退
  }
  return result
}

export function importServerSettingsBackup(raw: unknown): void {
  const normalized = normalizeServerBackup(raw)
  // 备份不含凭证（见 exportServerSettingsBackup），导入时按 id 合并本机已有凭证：
  // 既避免丢失当前配置，也避免把他人备份里的凭证写到本机。
  const existingAuthById = readStoredAuthById()
  const mergedServers = normalized.servers.map(server => {
    const localAuth = existingAuthById.get(server.id)
    return localAuth ? { ...server, auth: localAuth } : server
  })
  localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedServers))
  if (normalized.activeServerId) {
    localStorage.setItem(ACTIVE_SERVER_KEY, normalized.activeServerId)
    sessionStorage.setItem(ACTIVE_SERVER_KEY, normalized.activeServerId)
  } else {
    localStorage.removeItem(ACTIVE_SERVER_KEY)
    sessionStorage.removeItem(ACTIVE_SERVER_KEY)
  }
  // 同步内存状态：只写存储会让 UI 与再次导出继续读到旧值
  serverStore.replaceServers(mergedServers, normalized.activeServerId)
}

function normalizeServerTimestamp(timestamp: unknown): number | null {
  if (typeof timestamp === 'number') {
    return Number.isFinite(timestamp) ? timestamp : null
  }

  if (typeof timestamp === 'string') {
    const parsed = Date.parse(timestamp)
    return Number.isFinite(parsed) ? parsed : null
  }

  return null
}

