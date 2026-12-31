// ============================================
// Usage Stats API — 全局用量统计(experimental)
// ============================================
//
// 端点: GET /api/experimental/session/stats
//
// 服务端按时间范围聚合**整台主机**的所有会话:会话数/子代理数/提问数/步数、
// token 用量、花费、工具调用可靠性、活跃天数与连续天数、按天活动量、按模型用量。
// 这是 OCC 之前完全没接的能力(session.stats 在 SDK 里存在但从未被调用),
// 前端只能看到「当前会话」的用量,看不到主机维度的历史。
//
// 参数说明(取自服务端 openapi):
//   - from/to: Unix 毫秒,左闭右开;缺省分别是「最早一条消息」与「现在」;
//   - project: 项目 ID(不是目录),用于只看某个项目;
//   - timezone: IANA 时区,决定 activity 按哪天分组,缺省 UTC;
//   - tools: none | summary | detail,tools=detail 时额外返回每个工具的使用量。
//
// 兼容性:老服务器没有该路由时返回 404;403/404 统一视为「未启用」由上层降级。

import { getUnifiedFetch } from '../store/serverStore'
import { getNormalizedApiBaseUrl, readApiErrorMessage } from './http'
import { buildHeaders } from './sdk'
import { getHarnessId } from './harness/registry'
import { getMcodeUsageStats } from './harness/mcode/usageStats'
import { McodeHttpError } from './mcodeClient'

export interface UsageStatsTokenUsage {
  input?: number
  output?: number
  reasoning?: number
  cache?: { read?: number; write?: number }
}

export interface UsageStatsToolUsage {
  name: string
  calls: number
  succeeded: number
  failed: number
  unfinished: number
  durationP50?: number
}

export type UsageStatsTools =
  | { mode: 'none' }
  | { mode: 'summary'; totals: UsageStatsToolTotals }
  | { mode: 'detail'; totals: UsageStatsToolTotals; usage: UsageStatsToolUsage[] }

export interface UsageStatsToolTotals {
  calls: number
  succeeded: number
  failed: number
  unfinished: number
}

export interface UsageStatsModelUsage {
  model: { id: string; providerID: string; variant?: string }
  steps: number
  tokens: UsageStatsTokenUsage
  cost: number
}

export interface UsageStatsInfo {
  range: { from: number; to: number }
  sessions: number
  subagents: number
  prompts: number
  steps: number
  tokens: UsageStatsTokenUsage
  cost: number
  tools: UsageStatsTools
  activeDays: number
  streak: number
  /** 按天分组,date 形如 `2026-12-14`(由服务端按 timezone 切分) */
  activity: Array<{ date: string; steps: number }>
  models: UsageStatsModelUsage[]
}

export interface UsageStatsQuery {
  from?: number
  to?: number
  project?: string
  timezone?: string
  tools?: 'none' | 'summary' | 'detail'
}

/** 服务端没有该路由 / 该目录关闭了该能力;调用方据此降级而不是报错。 */
export class UsageStatsUnsupportedError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'UsageStatsUnsupportedError'
    this.status = status
  }
}

export function isUsageStatsUnsupported(error: unknown): boolean {
  return error instanceof UsageStatsUnsupportedError
}

export async function getUsageStats(query: UsageStatsQuery = {}, serverId?: string): Promise<UsageStatsInfo> {
  if (getHarnessId(serverId) === 'mcode') {
    try {
      return await getMcodeUsageStats(serverId, query)
    } catch (error) {
      if (error instanceof McodeHttpError && (error.status === 403 || error.status === 404)) {
        throw new UsageStatsUnsupportedError(error.message, error.status)
      }
      throw error
    }
  }
  const params = new URLSearchParams()
  if (query.from !== undefined) params.set('from', String(query.from))
  if (query.to !== undefined) params.set('to', String(query.to))
  if (query.project) params.set('project', query.project)
  if (query.timezone) params.set('timezone', query.timezone)
  if (query.tools) params.set('tools', query.tools)
  const search = params.toString()

  const fetchImpl = await getUnifiedFetch()
  const response = await fetchImpl(
    `${getNormalizedApiBaseUrl(serverId)}/api/experimental/session/stats${search ? `?${search}` : ''}`,
    {
      method: 'GET',
      headers: { ...buildHeaders(serverId), Accept: 'application/json' },
    },
  )

  if (!response.ok) {
    const message = await readApiErrorMessage(response)
    if (response.status === 403 || response.status === 404) {
      throw new UsageStatsUnsupportedError(message, response.status)
    }
    throw new Error(message)
  }

  const payload: unknown = await response.json()
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as { data: UsageStatsInfo }).data
  }
  return payload as UsageStatsInfo
}

/** 浏览器本地时区(用于让服务端按本地日历切分每日活动)。 */
export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}
