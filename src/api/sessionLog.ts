// ============================================
// sessionLog — 读取 v2 的耐久会话事件日志
// ============================================
//
// 端点: `GET /api/experimental/session/:sessionID/log`
// 定义在 `packages/protocol/src/groups/session.ts` 的 `session.log`:
//   - query `after`: 只返回该 seq 之后的事件(独占)
//   - query `follow=true`: 存完历史后继续保持连接,推实时事件
//   - 响应: SSE,每条形如 `SessionEvent.Durable` 或 `EventLog.Synced`
//     (`{ type: 'log.synced', aggregateID, seq? }`,表示「已追平到该水位」)
//
// 用途:
//   1. **测试回放**:真实会话事件流可直接喂给 messageStore 做快照测试,
//      不必自己录夹具(这解决了「回放脚手架没有数据源」的问题)。
//   2. 诊断:排查「消息丢了/顺序乱了」时能拿到服务端权威日志。
//
// 不做实时订阅 —— 实时通道仍走 `/api/event`(见 api/events.ts)。

import { getUnifiedFetch, serverStore } from '../store/serverStore'
import { buildHeaders } from './sdk'
import { createSseTextParser } from './sse'

export interface SessionLogEvent {
  /** 事件类型,如 `message.updated` / `turn/start` */
  type: string
  /** 该事件在会话聚合内的序号 */
  seq?: number
  /** 服务端写入时间(ms) */
  created?: number
  /** 原始载荷(未做形状校验,调用方按 type 自行解析) */
  data: Record<string, unknown>
}

export interface ReadSessionLogOptions {
  /** 只返回该 seq 之后的事件(独占)。 */
  after?: number
  /** 读取上限,防止病态会话一次拉太多。默认 500。 */
  limit?: number
  /** 外部取消信号(AbortController)。 */
  signal?: AbortSignal
  /** 每次解析出一批事件时回调(流式返回,不必等全部读完)。 */
  onEvents?: (events: SessionLogEvent[]) => void
}

export interface SessionLogResult {
  events: SessionLogEvent[]
  /** `log.synced` 标记的水位;读完后表示「此时刻之前的都拿到了」 */
  syncedSeq?: number
  /** 是否因 limit 截断(还有更早/更多事件) */
  truncated: boolean
}

function baseUrl(serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return serverStore.getServerBaseUrl(sid).replace(/\/+$/, '')
}

/**
 * 读取一段会话日志(非 follow 模式,读完即返回)。
 *
 * 用 `follow=false` 而不是订阅:测试与诊断需要的是**有限快照**,
 * 保持连接会让调用方还要负责断开。
 */
export async function readSessionLog(
  sessionId: string,
  directory?: string,
  serverId?: string,
  options: ReadSessionLogOptions = {},
): Promise<SessionLogResult> {
  const limit = options.limit ?? 500
  const params = new URLSearchParams({ follow: 'false' })
  if (options.after != null) params.set('after', String(options.after))
  if (directory) params.set('location[directory]', directory)

  const fetchImpl = await getUnifiedFetch()
  const response = await fetchImpl(
    `${baseUrl(serverId)}/api/experimental/session/${encodeURIComponent(sessionId)}/log?${params.toString()}`,
    {
      method: 'GET',
      headers: { ...buildHeaders(serverId), Accept: 'text/event-stream' },
      signal: options.signal,
    },
  )
  if (!response.ok) {
    throw new Error(`session.log failed: HTTP ${response.status}`)
  }

  const events: SessionLogEvent[] = []
  let syncedSeq: number | undefined
  let truncated = false

  // 服务端可能一次推完整段;也可能分块。用既有 SSE 文本解析器按块消费。
  const parser = createSseTextParser()
  const reader = response.body?.getReader()
  if (!reader) return { events, truncated }

  const decoder = new TextDecoder()
  const consume = (payloads: string[]) => {
    const batch: SessionLogEvent[] = []
    for (const payload of payloads) {
      let raw: unknown
      try {
        raw = JSON.parse(payload)
      } catch {
        continue
      }
      if (!raw || typeof raw !== 'object') continue
      const rec = raw as Record<string, unknown>
      const type = typeof rec.type === 'string' ? rec.type : ''
      if (!type) continue
      if (type === 'log.synced') {
        if (typeof rec.seq === 'number') syncedSeq = rec.seq
        continue
      }
      if (events.length >= limit) {
        truncated = true
        continue
      }
      const data =
        rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : ({} as Record<string, unknown>)
      const event: SessionLogEvent = {
        type,
        ...(typeof rec.seq === 'number' ? { seq: rec.seq } : {}),
        ...(typeof rec.created === 'number' ? { created: rec.created } : {}),
        data,
      }
      events.push(event)
      batch.push(event)
    }
    if (batch.length > 0) options.onEvents?.(batch)
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        // 服务端断开时最后一帧可能没有结尾空行:不 flush 会丢掉它
        // (例如末尾的 `log.synced` 水位 / 最后一条事件)。
        consume(parser.flush())
        break
      }
      if (value) consume(parser.push(decoder.decode(value, { stream: true })))
      if (truncated && options.after == null) {
        // 只读模式且已达上限:主动断开,避免服务端继续推
        await reader.cancel().catch(() => {})
        break
      }
    }
  } finally {
    reader.releaseLock?.()
  }

  return { events, ...(syncedSeq != null ? { syncedSeq } : {}), truncated }
}
