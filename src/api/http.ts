// ============================================
// HTTP Utilities
// 仅保留给 SSE / PTY WebSocket 使用的 URL 与 auth 辅助函数
// ============================================

import { serverStore, makeAuthHeader } from '../store/serverStore'

/**
 * 获取 API Base URL
 * 优先使用 serverStore 中的活动服务器，回退到常量
 * @param serverId 指定服务器（缺省用活动服务器）
 */
export function getApiBaseUrl(serverId?: string): string {
  return serverId ? serverStore.getServerBaseUrl(serverId) : serverStore.getActiveBaseUrl()
}

export function getNormalizedApiBaseUrl(serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
}

export async function readApiErrorMessage(response: Response): Promise<string> {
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
    // 非 JSON 响应，退回状态码描述
  }
  return `HTTP ${response.status}`
}

/**
 * 获取指定服务器的 Authorization header
 * 如果服务器配置了密码则返回 Basic Auth header，否则返回 undefined
 * @param serverId 指定服务器（缺省用活动服务器）
 */
export function getAuthHeader(serverId?: string): Record<string, string> {
  const auth = serverId ? serverStore.getServerAuth(serverId) : serverStore.getActiveAuth()
  if (auth?.token || auth?.password) {
    return { Authorization: makeAuthHeader(auth) }
  }
  return {}
}

type QueryValue = string | number | boolean | undefined

/**
 * 构建查询字符串
 * 值会进行 URL 编码以安全处理空格、特殊字符等
 * （Go 后端的 r.URL.Query().Get() 会自动解码）
 */
export function buildQueryString(params: Record<string, QueryValue>): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    }
  }
  return parts.length > 0 ? '?' + parts.join('&') : ''
}
