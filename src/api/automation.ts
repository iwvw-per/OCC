// ============================================
// Automation API — OpenCode v2 服务端自动化(experimental)
// ============================================
//
// 端点: /api/experimental/automation
//
// @opencode/client@2.0.28 依赖的 experimental 命名空间还没有 automation
// (2.4.x 才生成),这里沿用 v2NativeSession 里处理 experimental/generate
// 的方式:直接走 HTTP,复用统一的 fetch / 鉴权 / baseUrl。
//
// 兼容性:老服务器、或目录在配置里关闭了 automations 时,会返回 403/404。
// 这类情况统一抛 AutomationRequestError 且 unsupported=true,由上层降级展示。

import { getUnifiedFetch, serverStore } from '../store/serverStore'
import { buildHeaders } from './sdk'
import type {
  AutomationCreateInput,
  AutomationID,
  AutomationInfo,
  AutomationListQuery,
} from '../types/domain/automation'

const PATH = '/api/experimental/automation'

/** 服务端不可用(未实现 / 被配置关闭 / 认证失败以外的拒绝)时置位,调用方可降级。 */
export class AutomationRequestError extends Error {
  readonly status: number
  readonly unsupported: boolean

  constructor(message: string, status: number) {
    super(message)
    this.name = 'AutomationRequestError'
    this.status = status
    // 403: automations 在该目录被关闭;404/405: 老服务器没有该路由。
    this.unsupported = status === 403 || status === 404 || status === 405
  }
}

function baseUrl(serverId: string | undefined): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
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
    // 非 JSON 响应,退回状态码描述
  }
  return `HTTP ${response.status}`
}

async function request<T>(
  serverId: string | undefined,
  method: 'GET' | 'POST' | 'DELETE',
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

  if (!response.ok) {
    throw new AutomationRequestError(await readErrorMessage(response), response.status)
  }
  if (response.status === 204) return undefined as T

  const payload: unknown = await response.json()
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as { data: T }).data
  }
  return payload as T
}

/** 列出自动化任务,最旧的在前。 */
export function listAutomations(serverId: string | undefined, query: AutomationListQuery = {}): Promise<AutomationInfo[]> {
  const params = new URLSearchParams()
  if (query.sessionID) params.set('sessionID', query.sessionID)
  if (query.directory) params.set('directory', query.directory)
  const search = params.toString()
  const suffix = search ? `?${search}` : ''
  return request<AutomationInfo[]>(serverId, 'GET', `${PATH}${suffix}`)
}

/** 创建自动化任务。 */
export function createAutomation(
  serverId: string | undefined,
  input: AutomationCreateInput,
): Promise<AutomationInfo> {
  return request<AutomationInfo>(serverId, 'POST', PATH, input)
}

/** 读取单个自动化任务。 */
export function getAutomation(serverId: string | undefined, id: AutomationID): Promise<AutomationInfo> {
  return request<AutomationInfo>(serverId, 'GET', `${PATH}/${encodeURIComponent(id)}`)
}

/** 暂停:保留配置,不再触发。 */
export function pauseAutomation(serverId: string | undefined, id: AutomationID): Promise<AutomationInfo> {
  return request<AutomationInfo>(serverId, 'POST', `${PATH}/${encodeURIComponent(id)}/pause`)
}

/** 恢复:错过的 at 补跑一次,周期任务从下一个时间点继续。 */
export function resumeAutomation(serverId: string | undefined, id: AutomationID): Promise<AutomationInfo> {
  return request<AutomationInfo>(serverId, 'POST', `${PATH}/${encodeURIComponent(id)}/resume`)
}

/** 永久删除。 */
export async function deleteAutomation(serverId: string | undefined, id: AutomationID): Promise<void> {
  await request<void>(serverId, 'DELETE', `${PATH}/${encodeURIComponent(id)}`)
}