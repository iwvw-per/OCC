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

import { getUnifiedFetch, serverStore } from '../store/serverStore'
import { buildHeaders } from './sdk'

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

function baseUrl(serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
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
    `${baseUrl(serverId)}/api/rpc/${encodeURIComponent(rpcID)}/${encodeURIComponent(method)}${query ? `?${query}` : ''}`,
    {
      method: 'POST',
      headers: { ...buildHeaders(serverId), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ input }),
    },
  )

  if (!response.ok) {
    // 404 = 该 RPC 未注册;其它 4xx 多为插件未启用 —— 都按「不可用」降级
    const unavailable = response.status === 404 || response.status === 400 || response.status === 403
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

/** `Goal.State`(见 `packages/schema/src/goal.ts`)。 */
export interface GoalState {
  id: string
  objective: string
  status: 'active' | 'paused' | 'complete'
  reason?: string
  /** 自设定或上次恢复以来发送的续跑轮数 */
  rounds: number
  maxRounds: number
  /** 连续无进展轮数 */
  stalls?: number
  boot: string
  updatedAt: number
}

/**
 * 读取会话的持久目标。
 *
 * 返回 `null` 有两种含义(服务端 schema 就是 `NullOr(State)`):没有目标,
 * 或 RPC 不可用(旧服务端)。调用方可用 `isGoalRpcAvailable` 区分。
 */
export async function getSessionGoal(
  sessionID: string,
  directory?: string,
  serverId?: string,
): Promise<GoalState | null> {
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
