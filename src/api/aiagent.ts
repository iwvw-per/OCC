// ============================================
// AI Agent 账号接入 - 连接 API Monitor 的 aiagent 模块
//
// 用户在客户端填写「面板域名 + 用户名 + 密码」，换取长期令牌；随后拉取
// 自己名下的 AI Agent 实例，并把每个实例登记为一个可切换的服务器。
// 转发地址形如 {domain}/api/aiagent/gw/{instanceId}，鉴权走 Bearer 令牌，
// 数据经主机 Agent 的原生流通道到达本机 Agent 服务，不需要开放公网端口。
// ============================================

import { getUnifiedFetch, serverStore, type ServerConfig } from '../store/serverStore'
import { isRecord } from '../utils/typeGuards'

const STORAGE_KEY = 'opencode-aiagent-account'

export interface AiAgentAccount {
  domain: string
  username: string
  token: string
  expiresAt?: string
  loginAt: number
}

export interface AiAgentInstance {
  id: string
  label: string
  provider: string
  providerLabel?: string
  /** 面板显式声明的 harness 类型（缺省由 provider 推断） */
  backend?: string
  serverId: string
  hostName?: string
  port: number
  enabled: boolean
  gatewayUrl?: string
  gatewayPath?: string
  status?: {
    online?: boolean
    hostOnline?: boolean
    processRunning?: boolean
    portListening?: boolean
    pid?: number
    error?: string
  }
}

/** 归一化用户输入的域名：补全协议、去掉尾部斜杠 */
export function normalizeDomain(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

export function readAccount(): AiAgentAccount | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return null
    const { domain, username, token, expiresAt, loginAt } = parsed
    if (typeof domain !== 'string' || typeof username !== 'string' || typeof token !== 'string') return null
    return {
      domain,
      username,
      token,
      expiresAt: typeof expiresAt === 'string' ? expiresAt : undefined,
      loginAt: typeof loginAt === 'number' ? loginAt : Date.now(),
    }
  } catch {
    return null
  }
}

function writeAccount(account: AiAgentAccount | null): void {
  try {
    if (account) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(account))
    } else {
      localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    // ignore
  }
}

function serverIdForInstance(instance: AiAgentInstance): string {
  return `aiagent:${instance.id}`
}

export async function accountRequest<T>(account: AiAgentAccount, path: string, init?: RequestInit): Promise<T> {
  const requestFetch = await getUnifiedFetch()
  const response = await requestFetch(`${account.domain}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${account.token}`,
      ...(init?.headers || {}),
    },
  })
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok || (isRecord(payload) && payload.success === false)) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败 (${response.status})`
    const error = new Error(message)
    ;(error as Error & { status?: number }).status = response.status
    throw error
  }
  return (isRecord(payload) ? payload.data : payload) as T
}

/**
 * 记录「该面板的 CORS 预检不放行 If-None-Match」的域。
 *
 * 面板的 `Access-Control-Allow-Headers` 是白名单：旧版本没有 `If-None-Match`，
 * 浏览器预检直接失败，连 304 优化都带崩整个请求。首次失败后记住该域，后续
 * 一律不带条件头，避免每轮轮询都在控制台刷一条 CORS 报错。
 */
const conditionalEtagBlocked = new Set<string>()

function hasIfNoneMatch(init?: RequestInit): boolean {
  const headers = init?.headers
  if (!headers) return false
  if (headers instanceof Headers) return headers.has('If-None-Match')
  if (Array.isArray(headers)) return headers.some(([k]) => k.toLowerCase() === 'if-none-match')
  return Object.keys(headers as Record<string, string>).some(k => k.toLowerCase() === 'if-none-match')
}

function withoutIfNoneMatch(init?: RequestInit): RequestInit | undefined {
  if (!init?.headers) return init
  const headers = new Headers(init.headers as HeadersInit)
  headers.delete('If-None-Match')
  return { ...init, headers }
}

/** accountRequest 的带响应头版本：供需要 ETag 条件请求的调用方使用。 */
export async function accountRequestWithMeta<T>(
  account: AiAgentAccount,
  path: string,
  init?: RequestInit,
): Promise<{ data: T; notModified: boolean; etag: string | null }> {
  const requestFetch = await getUnifiedFetch()
  const send = (requestInit?: RequestInit) =>
    requestFetch(`${account.domain}${path}`, {
      ...requestInit,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${account.token}`,
        ...(requestInit?.headers || {}),
      },
    })

  const conditional = !!init && hasIfNoneMatch(init) && !conditionalEtagBlocked.has(account.domain)
  let response: Response
  try {
    response = await send(conditional ? init : withoutIfNoneMatch(init))
  } catch (err) {
    // 预检被拒时浏览器只抛出 TypeError（看不到 OPTIONS 的响应头），
    // 据此判定该域不支持 If-None-Match，降级重试一次。
    if (!conditional) throw err
    conditionalEtagBlocked.add(account.domain)
    response = await send(withoutIfNoneMatch(init))
  }
  // 304 没有响应体，且不是错误：调用方据此复用本地缓存。
  if (response.status === 304) {
    return { data: undefined as T, notModified: true, etag: response.headers.get('ETag') }
  }
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok || (isRecord(payload) && payload.success === false)) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败 (${response.status})`
    const error = new Error(message)
    ;(error as Error & { status?: number }).status = response.status
    throw error
  }
  return {
    data: (isRecord(payload) ? payload.data : payload) as T,
    notModified: false,
    etag: response.headers.get('ETag'),
  }
}

/** 把 Tauri plugin-http 等非 Error 拒绝值归一为可读信息。 */
export function aiAgentErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (isRecord(error) && typeof error.message === 'string' && error.message.trim()) return error.message.trim()
  return fallback
}

/** 登录换取长期令牌（不落盘，由调用方决定是否保存） */
export async function login(domainInput: string, username: string, password: string, deviceLabel?: string) {
  const domain = normalizeDomain(domainInput)
  if (!domain) throw new Error('请填写面板域名')
  if (!username.trim()) throw new Error('请填写用户名')
  if (!password) throw new Error('请填写密码')

  const requestFetch = await getUnifiedFetch()
  let response: Response
  try {
    response = await requestFetch(`${domain}/api/aiagent/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.trim(), password, deviceLabel: deviceLabel || undefined }),
    })
  } catch (err) {
    throw new Error(aiAgentErrorMessage(err, '无法连接面板'))
  }
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok || (isRecord(payload) && payload.success === false)) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `登录失败 (${response.status})`
    throw new Error(message)
  }
  const data = isRecord(payload) ? payload.data : undefined
  if (!isRecord(data) || typeof data.token !== 'string' || !data.token) {
    throw new Error('登录响应缺少令牌')
  }
  const account: AiAgentAccount = {
    domain,
    username: username.trim(),
    token: data.token,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
    loginAt: Date.now(),
  }
  writeAccount(account)
  return account
}

export async function logout(): Promise<void> {
  const account = readAccount()
  if (account) {
    try {
      await accountRequest(account, '/api/aiagent/auth/logout', { method: 'POST' })
    } catch {
      // 登出失败也要清本地状态
    }
  }
  clearAccountServers()
  writeAccount(null)
}

export async function listInstances(account?: AiAgentAccount | null): Promise<AiAgentInstance[]> {
  const current = account ?? readAccount()
  if (!current) throw new Error('尚未登录')
  const instances = await accountRequest<AiAgentInstance[]>(current, '/api/aiagent/instances')
  return Array.isArray(instances) ? instances : []
}

/** 把实例登记为一个服务器配置（Bearer 令牌 + 网关地址） */
export function ensureServerForInstance(account: AiAgentAccount, instance: AiAgentInstance): ServerConfig {
  const id = serverIdForInstance(instance)
  const url = `${account.domain}${instance.gatewayPath || `/api/aiagent/gw/${instance.id}`}`
  // label 与 hostName 常相同（面板里两者都填机器名），此时拼成「工作（工作）」是纯噪音，
  // 只在确实不同时才补括号说明。
  const hostName = instance.hostName?.trim()
  const label = instance.label?.trim()
  const name = hostName && hostName !== label ? `${label}（${hostName}）` : label || hostName || instance.id
  const provider = instance.provider || 'opencode'
  const declared = instance.backend?.trim().toLowerCase()
  const backend =
    declared === 'mcode' || (!declared && provider === 'mcode')
      ? ('mcode' as const)
      : undefined
  return serverStore.addServerWithId(id, {
    name,
    url,
    backend,
    auth: { username: account.username, password: '', token: account.token },
    aiagent: {
      instanceId: instance.id,
      hostId: instance.serverId || undefined,
      hostName: instance.hostName || undefined,
      label: instance.label || undefined,
      provider,
      providerLabel: instance.providerLabel || undefined,
    },
  })
}

/** 拉取实例并同步为服务器列表；返回同步后的实例与服务器 id 映射 */
export async function syncInstances(account?: AiAgentAccount | null): Promise<AiAgentInstance[]> {
  const current = account ?? readAccount()
  if (!current) throw new Error('尚未登录')
  const instances = await listInstances(current)
  for (const instance of instances) {
    ensureServerForInstance(current, instance)
  }
  pruneStaleAccountServers(instances)
  if (serverStore.getActiveServerId() === 'local') {
    const firstInstance = instances.find(instance => {
      const server = serverStore.getServer(serverIdForInstance(instance))
      return server && server.enabled !== false
    })
    if (firstInstance) {
      serverStore.setActiveServer(serverStore.getPreferredServerForHost(serverIdForInstance(firstInstance)))
    }
  }
  return instances
}

/**
 * 清理本地已不存在于账号下的 AI Agent 服务器。
 *
 * 实例被删除或重新创建后，旧的 `aiagent:inst_xxx` 服务器条目会一直留在本地，
 * 并且可能仍是活动服务器 —— 此时用户新加的项目会写进这个孤儿实例的存储桶
 * （srv:aiagent:inst_xxx:...），既同步不到、切回来也看不到。
 *
 * 活动服务器被清理时回退到本地服务器，避免指向不存在的条目。
 */
export function pruneStaleAccountServers(instances: AiAgentInstance[]): string[] {
  const valid = new Set(instances.map(instance => serverIdForInstance(instance)))
  const stale = serverStore
    .getStoredServers()
    .filter(server => server.id.startsWith('aiagent:') && !valid.has(server.id))
    .map(server => server.id)
  for (const id of stale) {
    serverStore.removeServer(id)
  }
  return stale
}

/** 切换到某个实例作为当前活动服务器 */
export function selectInstance(instance: AiAgentInstance): boolean {
  const id = serverIdForInstance(instance)
  if (!serverStore.getStoredServers().some(server => server.id === id)) return false
  return serverStore.setActiveServer(id)
}

/**
 * 某实例所在主机的**整机**实时指标（CPU / 内存 / 磁盘 / 负载）。
 *
 * 与 `/instances/{id}/status` 的进程级指标区分：那个描述 opencode 进程自身
 * （pid / memoryBytes / cpuPercent），这里描述整台主机 —— 用户关心的「编译时
 * 主机压力」属于后者（编译由 agent 拉起的子进程执行，进程级数字会低估）。
 *
 * 数据源是面板的 server_metrics_history（主机 Agent 每 10~30 秒上报一条）。
 * 面板自身的 /api/server/metrics/latest/{id} 要求后台 session Cookie，
 * 模块 token 进不去，因此由网关转发同一份数据。
 *
 * 返回 null 表示「主机还没上报过指标」（实例刚建、或 Agent 未上报），
 * 调用方应显示「暂无数据」而不是错误。
 */
export interface HostMetrics {
  serverId: string
  /** 整机 CPU 使用率（0-100） */
  cpuPercent?: number
  /** 1 分钟平均负载（Linux 有意义，Windows 通常缺失） */
  cpuLoad?: number
  cpuCores?: number
  cpuThreads?: number
  /** 内存使用率（0-100） */
  memPercent?: number
  /**
   * 内存用量 / 总量，单位 **MB**（不是字节）。
   *
   * 实测网关返回 memUsed=4020 / memTotal=23972，且 4020/23972 = 16.77% 与
   * 接口的 memPercent 完全吻合，故确认是 MB。按字节解读会显示成 0M。
   */
  memUsed?: number
  memTotal?: number
  /** 磁盘使用率（0-100） */
  diskPercent?: number
  diskUsed?: number
  diskTotal?: number
  platform?: string
  /** 采集时刻（RFC3339）。采集停摆时它会停在旧时间，据此判断数据新鲜度 */
  recordedAt?: string
}

/**
 * 从服务器 id 解析出 AI Agent 实例 id。
 *
 * 服务器 id 形如 `aiagent:inst_xxx`（见 serverIdForInstance）。非该形态返回 null，
 * 表示这是一台手填 URL 的普通服务器，没有实例指标可查。
 */
export function instanceIdFromServerId(serverId: string): string | null {
  if (!serverId.startsWith('aiagent:')) return null
  const id = serverId.slice('aiagent:'.length)
  return id || null
}

/** 读取某实例所在主机的整机指标；无数据时返回 null */
export async function fetchHostMetrics(account: AiAgentAccount, instanceId: string): Promise<HostMetrics | null> {
  const data = await accountRequest<HostMetrics | null>(
    account,
    `/api/aiagent/instances/${encodeURIComponent(instanceId)}/metrics`,
    { method: 'GET' },
  )
  return data ?? null
}

/** 清除由账号同步出来的全部服务器（登出时调用） */
export function clearAccountServers(): void {
  for (const server of serverStore.getStoredServers()) {
    if (server.id.startsWith('aiagent:')) {
      serverStore.removeServer(server.id)
    }
  }
}

export const AiAgentAccountApi = {
  normalizeDomain,
  readAccount,
  login,
  logout,
  listInstances,
  syncInstances,
  pruneStaleAccountServers,
  selectInstance,
  clearAccountServers,
  instanceIdFromServerId,
  fetchHostMetrics,
}

export default AiAgentAccountApi
