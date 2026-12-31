// ============================================
// MiniMax Code (mcode) 后端桥接客户端
// ============================================
//
// mcode 通过 `scripts/mcode-bridge.mjs`（Tauri sidecar / 独立进程）暴露为普通
// HTTP 端点：`/api/info` 健康检查，`/minimax-desktop/api/v1/*` 为 DesktopService
// 路由。本模块只做 URL/鉴权与 fetch 封装，不依赖 @opencode/client。
// ============================================

import { serverStore } from '../store/serverStore'
import { buildHeaders, trackedFetch, getApiRequestGeneration } from './sdk'
import { isRecord } from '../utils/typeGuards'

export class McodeHttpError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'McodeHttpError'
    this.status = status
    this.body = body
  }
}

function baseUrl(serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
}

export interface McodeRequestOptions {
  method?: string
  body?: unknown
  signal?: AbortSignal
  headers?: Record<string, string>
}

/**
 * 调用 mcode DesktopService 路由（`/minimax-desktop/api/v1/...`）。
 * 失败时抛 McodeHttpError，调用方可按 status 做能力降级。
 */
export async function mcodeRequest<T = unknown>(
  serverId: string | undefined,
  path: string,
  options: McodeRequestOptions = {},
): Promise<T> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const generation = getApiRequestGeneration()
  const method = (options.method ?? (options.body !== undefined ? 'POST' : 'GET')).toUpperCase()
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...buildHeaders(sid),
    ...(options.headers ?? {}),
  }
  let body: BodyInit | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const url = `${baseUrl(sid)}${path.startsWith('/') ? path : `/${path}`}`
  let response: Response
  try {
    response = await trackedFetch(url, { method, headers, body, signal: options.signal }, generation)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new McodeHttpError(0, error instanceof Error ? error.message : String(error))
  }
  const text = await response.text().catch(() => '')
  let payload: unknown = undefined
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = text
    }
  }
  if (!response.ok) {
    const record = isRecord(payload) ? payload : {}
    const message =
      (typeof record.message === 'string' && record.message) ||
      (typeof record.error === 'string' && record.error) ||
      `mcode request failed: HTTP ${response.status}`
    throw new McodeHttpError(response.status, message, payload)
  }
  if (isRecord(payload) && payload.success === false) {
    const message = typeof payload.error === 'string' ? payload.error : 'mcode request failed'
    throw new McodeHttpError(response.status, message, payload)
  }
  // 面板网关/包装层可能返回 { data: ... }，桌面路由直接返回实体
  if (isRecord(payload) && 'data' in payload && Object.keys(payload).length === 1) {
    return payload.data as T
  }
  return payload as T
}

/** DesktopService 路径工具：拼 `/minimax-desktop/api/v1/...`。 */
export function mcodeApi(path: string): string {
  return `/minimax-desktop/api/v1${path.startsWith('/') ? path : `/${path}`}`
}
