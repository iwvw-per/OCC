// ============================================
// OpenCode 能力 API — v2 实验性 / 管理型端点
// ============================================
//
// 这些端点大多没有进入 @opencode/client@2.0.28 的命名空间,按仓库既有做法
// 走裸 HTTP(复用统一 fetch / 鉴权 / baseUrl)。所有函数都接受 directory,
// 用于把请求限定到当前项目(location[directory])。

import { getUnifiedFetch, serverStore } from '../store/serverStore'
import { buildHeaders } from './sdk'

export class FeatureRequestError extends Error {
  readonly status: number
  /** 403 = 该能力在服务端被配置关闭(如 experimental.artifacts / machines) */
  readonly disabled: boolean
  constructor(message: string, status: number) {
    super(message)
    this.name = 'FeatureRequestError'
    this.status = status
    this.disabled = status === 403 || status === 404
  }
}

/** 判断错误是否表示「该能力未启用/不支持」,用于 UI 降级而不是报错。 */
export function isFeatureDisabled(error: unknown): boolean {
  return error instanceof FeatureRequestError && error.disabled
}

export interface UsageLimits {
  workspace?: { id?: string; name?: string; usageURL?: string }
  go?: Record<string, unknown>
  budgets?: Record<string, unknown>[]
}

export type FeatureFlags = Record<string, boolean>

export interface BackgroundJob {
  id?: string
  /** shell | subagent | image | video | codemode */
  kind?: string
  status?: string
  title?: string
  sessionID?: string
  [key: string]: unknown
}

export interface ArtifactInfo {
  id: string
  provider?: string
  sessionID?: string
  title: string
  entry: string
  url: string
  time?: { created?: number; updated?: number }
}

export interface ArtifactProvider {
  id: string
  name: string
  capabilities?: string[]
  default?: boolean
}

export interface SearchProvider {
  id: string
  name: string
}

export interface WebSearchResult {
  url: string
  title?: string
  content?: string
  time?: { published?: number }
}

export interface WebSearchResponse {
  providerID?: string
  results?: WebSearchResult[]
}

export interface SavedPermission {
  id: string
  projectID: string
  action: string
  resource: string
  time?: { created?: number; updated?: number }
}

export interface InstructionEntry {
  key: string
  value: unknown
}

export type PluginSource =
  | { type: 'builtin' }
  | { type: 'package'; target: string; version?: string; outdated?: true; updating?: true }
  | { type: 'local'; path: string }
  | { type: 'sdk' }

export interface PluginInfo {
  id?: string
  source?: PluginSource
  features?: { server?: true; tui?: true; rpc?: true; gui?: true }
  state?: { status: 'active' } | { status: 'failed'; error: string; ref?: string }
}

/**
 * `/api/plugin/update` 只接受**包插件**的 `source.target`。
 * 内置/本地/SDK 插件都不在可更新范围内,传它们的 id 会被服务端拒绝。
 */
export function updatablePluginTargets(plugins: PluginInfo[]): string[] {
  return plugins.flatMap(plugin =>
    plugin.source?.type === 'package' && plugin.source.outdated ? [plugin.source.target] : [],
  )
}

export interface PushInfo {
  settings?: Record<string, unknown>
  devices?: Record<string, unknown>[]
  sessions?: Record<string, unknown>
}

export interface ReferenceInfo {
  name: string
  path: string
  description?: string
  hidden?: boolean
  source?: unknown
}

function baseUrl(serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
}

function withLocation(path: string, directory?: string): string {
  if (!directory) return path
  const sep = path.includes('?') ? '&' : '?'
  // key 也编码,与服务端 deepObject 解析、以及仓库其它查询串构造保持一致
  const key = encodeURIComponent('location[directory]')
  return `${path}${sep}${key}=${encodeURIComponent(directory)}`
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>
      if (typeof record.message === 'string' && record.message) return record.message
      const nested = record.error
      if (nested && typeof nested === 'object') {
        const inner = nested as Record<string, unknown>
        if (typeof inner.message === 'string' && inner.message) return inner.message
      }
    }
  } catch {
    // ignore non-JSON bodies
  }
  return `HTTP ${response.status}`
}

async function request<T>(
  serverId: string | undefined,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const fetchImpl = await getUnifiedFetch()
  const headers: Record<string, string> = { ...buildHeaders(serverId), Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetchImpl(`${baseUrl(serverId)}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new FeatureRequestError(await readErrorMessage(response), response.status)
  if (response.status === 204) return undefined as T
  const payload: unknown = await response.json()
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as { data: T }).data
  }
  return payload as T
}

// ---- 用量 / 开关 -----------------------------------------------------------

export function getUsageLimits(directory?: string, serverId?: string): Promise<UsageLimits | null> {
  return request<UsageLimits | null>(serverId, 'GET', withLocation('/api/experimental/usage/limits', directory))
}

export function getFeatureFlags(directory?: string, serverId?: string): Promise<FeatureFlags> {
  return request<FeatureFlags>(serverId, 'GET', withLocation('/api/experimental/flag', directory))
}

// ---- 后台任务 --------------------------------------------------------------

/**
 * 列出后台任务。
 *
 * `sessionID` 交给服务端过滤(`job.list` 支持该查询参数),避免把整台服务器的
 * 任务都拉回来再在客户端剪枝;`descendants` 让子代理会话的任务一并返回
 * (仅在同时提供 `sessionID` 时生效 —— 服务端按会话聚合,没有会话就没有可展开的子树)。
 */
export function listBackgroundJobs(
  serverId?: string,
  sessionID?: string,
  options: { descendants?: boolean } = {},
): Promise<BackgroundJob[]> {
  const params = new URLSearchParams()
  if (sessionID) {
    params.set('sessionID', sessionID)
    if (options.descendants) params.set('descendants', 'true')
  }
  const query = params.toString()
  return request<BackgroundJob[]>(serverId, 'GET', `/api/experimental/job${query ? `?${query}` : ''}`)
}

export function cancelBackgroundJob(id: string, serverId?: string): Promise<void> {
  return request<void>(serverId, 'POST', `/api/experimental/job/${encodeURIComponent(id)}/cancel`)
}

// ---- 产物 ------------------------------------------------------------------

export function listArtifacts(directory?: string, serverId?: string): Promise<ArtifactInfo[]> {
  return request<ArtifactInfo[]>(serverId, 'GET', withLocation('/api/experimental/artifacts', directory))
}

export function listArtifactProviders(directory?: string, serverId?: string): Promise<ArtifactProvider[]> {
  return request<ArtifactProvider[]>(serverId, 'GET', withLocation('/api/experimental/artifacts/providers', directory))
}

export function deleteArtifact(id: string, directory?: string, serverId?: string): Promise<void> {
  return request<void>(serverId, 'DELETE', withLocation(`/api/experimental/artifacts/${encodeURIComponent(id)}`, directory))
}

// ---- 联网搜索 --------------------------------------------------------------

export function listSearchProviders(directory?: string, serverId?: string): Promise<SearchProvider[]> {
  return request<SearchProvider[]>(serverId, 'GET', withLocation('/api/websearch/provider', directory))
}

export function webSearch(
  query: string,
  providerID?: string,
  directory?: string,
  serverId?: string,
): Promise<WebSearchResponse> {
  return request<WebSearchResponse>(serverId, 'POST', withLocation('/api/websearch', directory), {
    query,
    ...(providerID ? { providerID } : {}),
  })
}

// ---- 已保存权限 ------------------------------------------------------------

export function listSavedPermissions(serverId?: string): Promise<SavedPermission[]> {
  return request<SavedPermission[]>(serverId, 'GET', '/api/permission/saved')
}

export function deleteSavedPermission(id: string, serverId?: string): Promise<void> {
  return request<void>(serverId, 'DELETE', `/api/permission/saved/${encodeURIComponent(id)}`)
}

// ---- 会话导出 / 导入 -------------------------------------------------------

export function exportSession(sessionID: string, sanitize = false, serverId?: string): Promise<unknown> {
  const suffix = sanitize ? '?sanitize=true' : ''
  return request<unknown>(serverId, 'GET', `/api/experimental/session/${encodeURIComponent(sessionID)}/export${suffix}`)
}

export function importSession(data: unknown, serverId?: string): Promise<unknown> {
  return request<unknown>(serverId, 'POST', '/api/experimental/session/import', data)
}

// ---- 会话指令条目 ----------------------------------------------------------

export function listInstructionEntries(sessionID: string, serverId?: string): Promise<InstructionEntry[]> {
  return request<InstructionEntry[]>(
    serverId,
    'GET',
    `/api/experimental/session/${encodeURIComponent(sessionID)}/instructions/entries`,
  )
}

export function putInstructionEntry(sessionID: string, key: string, value: unknown, serverId?: string): Promise<void> {
  return request<void>(
    serverId,
    'PUT',
    `/api/experimental/session/${encodeURIComponent(sessionID)}/instructions/entries/${encodeURIComponent(key)}`,
    { value },
  )
}

export function deleteInstructionEntry(sessionID: string, key: string, serverId?: string): Promise<void> {
  return request<void>(
    serverId,
    'DELETE',
    `/api/experimental/session/${encodeURIComponent(sessionID)}/instructions/entries/${encodeURIComponent(key)}`,
  )
}

// ---- 插件 ------------------------------------------------------------------

export function checkPluginUpdates(directory?: string, serverId?: string): Promise<PluginInfo[]> {
  // 不传 target:服务端把 `target !== undefined` 当作「按包名过滤」,
  // 传 null 会被当成一个不存在的包名而报错。
  return request<PluginInfo[]>(serverId, 'POST', withLocation('/api/plugin/check', directory), {})
}

export function updatePlugins(targets: string[], directory?: string, serverId?: string): Promise<void> {
  return request<void>(serverId, 'POST', withLocation('/api/plugin/update', directory), { targets })
}

// ---- 推送 ------------------------------------------------------------------

export function getPushInfo(serverId?: string): Promise<PushInfo> {
  return request<PushInfo>(serverId, 'GET', '/api/experimental/push')
}

export function setPushPaused(paused: boolean, serverId?: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(serverId, 'PUT', '/api/experimental/push/settings', { paused })
}

// ---- 语音 / 多机 / 引用 / 迁移 --------------------------------------------

export function listVoiceModels(serverId?: string): Promise<unknown> {
  return request<unknown>(serverId, 'GET', '/api/experimental/voice/models')
}

export function listMachines(serverId?: string): Promise<Record<string, unknown>[]> {
  return request<Record<string, unknown>[]>(serverId, 'GET', '/api/experimental/machine')
}

export function listReferences(directory?: string, serverId?: string): Promise<ReferenceInfo[]> {
  return request<ReferenceInfo[]>(serverId, 'GET', withLocation('/api/reference', directory))
}

export function getMigrationStatus(serverId?: string): Promise<unknown> {
  return request<unknown>(serverId, 'GET', '/api/experimental/migration/v1')
}
