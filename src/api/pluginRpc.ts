// ============================================
// pluginRpc — 调用服务端插件 RPC
// ============================================
//
// 端点: `POST /api/rpc/:rpcID/:method`
// 定义在 `packages/protocol/src/groups/rpc.ts`:
//   payload `{ input?: unknown }`, 响应 `{ output?: unknown }`
//   事件侧: `rpc.<rpcID>.<eventName>` 走 `/api/event`(见 protocol 的
//   `isOpenCodeEvent`:`event.type.startsWith("rpc.")`)
//
// 目前用它读 `/goal` 的目标状态(`opencode.goal` 的 `get` 方法,
// 见 `packages/schema/src/goal.ts` 的 `Definition`)。
//
// 兼容性:老服务端没有该 RPC 时返回 4xx,统一抛 PluginRpcError 供上层降级。

import { getUnifiedFetch } from '../store/serverStore'
import { getNormalizedApiBaseUrl } from './http'
import { buildHeaders } from './sdk'
import type { GoalStatePayload } from '../types/api/event'
import { getHarness } from './harness/registry'

export class PluginRpcError extends Error {
  readonly status: number
  /** true 表示服务端没有该 RPC(未实现 / 插件未启用),调用方应降级而不是报错。 */
  readonly unavailable: boolean

  constructor(message: string, status: number, unavailable: boolean) {
    super(message)
    this.name = 'PluginRpcError'
    this.status = status
    this.unavailable = unavailable
  }
}

/** 调用一个插件 RPC 方法,返回 `output`。 */
export async function callPluginRpc<T>(
  rpcID: string,
  method: string,
  input?: unknown,
  directory?: string,
  serverId?: string,
): Promise<T> {
  const params = new URLSearchParams()
  if (directory) params.set('location[directory]', directory)
  const query = params.toString()

  const fetchImpl = await getUnifiedFetch()
  const response = await fetchImpl(
    `${getNormalizedApiBaseUrl(serverId)}/api/rpc/${encodeURIComponent(rpcID)}/${encodeURIComponent(method)}${query ? `?${query}` : ''}`,
    {
      method: 'POST',
      headers: { ...buildHeaders(serverId), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ input }),
    },
  )

  if (!response.ok) {
    // 404 = 该 RPC 未注册;400/403 = 请求被拒(多为插件未启用)→ 按「不可用」降级。
    // 其它 4xx(401/405/429 等)是真错误,不能伪装成「没有该能力」。
    const unavailable = response.status === 404 || response.status === 400 || response.status === 403
    console.warn('[pluginRpc] request failed', {
      rpcID,
      method,
      status: response.status,
      url: `${getNormalizedApiBaseUrl(serverId)}/api/rpc/${rpcID}/${method}`,
    })
    throw new PluginRpcError(`rpc ${rpcID}.${method} failed: HTTP ${response.status}`, response.status, unavailable)
  }
  if (response.status === 204) return undefined as T

  const payload: unknown = await response.json()
  if (payload && typeof payload === 'object' && 'output' in payload) {
    return (payload as { output: T }).output
  }
  return payload as T
}

// ============================================
// Goal(`/goal` 持久目标)
// ============================================

/**
 * `Goal.State`(见 `packages/schema/src/goal.ts`)。
 *
 * 与事件载荷 `GoalStatePayload` 共用同一份定义 —— 两处各写一份结构相同的
 * 接口,服务端加字段时必然漏掉一边。
 */
export type GoalState = GoalStatePayload

/**
 * 读取会话的持久目标。
 *
 * 返回 `null` 表示「会话没有目标」(服务端 schema 是 `NullOr(State)`)。
 *
 * ⚠️ 与旧注释不同:RPC 不可用(旧服务端 / 插件未启用)时这里**会抛**
 * `PluginRpcError`(`unavailable === true`),不会静默返回 `null`。需要降级的
 * 调用方(如 `useSessionGoal`)必须自己捕获并判断 `unavailable`。
 */
export async function getSessionGoal(
  sessionID: string,
  directory?: string,
  serverId?: string,
): Promise<GoalState | null> {
  const adapter = getHarness(serverId)
  if (adapter.goal) {
    return (await adapter.goal.get(serverId, { sessionID, directory })) as GoalState | null
  }
  const output = await callPluginRpc<GoalState | null>(
    'opencode.goal',
    'get',
    { sessionID },
    directory,
    serverId,
  )
  return output ?? null
}

/** 该服务端是否提供 goal RPC(用于决定 UI 是否显示目标条)。 */
export async function isGoalRpcAvailable(directory?: string, serverId?: string): Promise<boolean> {
  try {
    await callPluginRpc<unknown>('opencode.goal', 'get', { sessionID: 'probe' }, directory, serverId)
    return true
  } catch (error) {
    if (error instanceof PluginRpcError) return !error.unavailable
    return false
  }
}
