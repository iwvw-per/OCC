// ============================================
// mcode 排队消息适配
// ============================================
//
// mcode 的队列接口字段为 item_id/content/created_at，事件 session.queue.updated
// 只带 sessionId/itemId/status（入队时可能带 clientRequestId）。这里统一解析，
// 供 inbox 恢复、取消与 SSE 事件映射共用。

import { mcodeRequest, mcodeApi } from '../../mcodeClient'
import { rec, str, num } from '../../v2/adapt'

export interface McodeQueueUpdate {
  sessionID: string
  itemID: string
  status: string
  clientRequestID?: string
  reason?: string
}

export function parseMcodeQueueUpdate(raw: unknown): McodeQueueUpdate | null {
  const e = rec(raw)
  if (str(e.type) !== 'session.queue.updated') return null
  let payload = rec(e.payload)
  const payloadJson = str(e.payload_json)
  if (payloadJson) {
    try {
      payload = rec(JSON.parse(payloadJson))
    } catch {
      payload = {}
    }
  }
  const sessionID = str(payload.sessionId) ?? str(payload.session_id) ?? ''
  const itemID = str(payload.itemId) ?? str(payload.item_id) ?? ''
  const status = str(payload.status) ?? ''
  if (!sessionID || !itemID || !status) return null
  const clientRequestID = str(payload.clientRequestId) ?? str(payload.client_request_id)
  const reason = str(payload.reason)
  return {
    sessionID,
    itemID,
    status,
    ...(clientRequestID ? { clientRequestID } : {}),
    ...(reason ? { reason } : {}),
  }
}

export interface McodeQueueItem {
  itemID: string
  sessionID: string
  content: string
  createdAt: number
}

export function adaptMcodeQueueItem(raw: unknown): McodeQueueItem | null {
  const item = rec(raw)
  const itemID = str(item.item_id) ?? str(item.itemId) ?? ''
  if (!itemID) return null
  return {
    itemID,
    sessionID: str(item.session_id) ?? str(item.sessionId) ?? '',
    content: str(item.content) ?? '',
    createdAt: num(item.created_at) ?? num(item.createdAt) ?? Date.now(),
  }
}

const inboxIDByQueueItem = new Map<string, string>()

function queueKey(serverId: string | undefined, sessionID: string, itemID: string): string {
  return `${serverId ?? ''}\0${sessionID}\0${itemID}`
}

/** 记住 mcode 队列项 id 与客户端乐观消息 id（clientRequestId）的对应关系。 */
export function rememberMcodeQueueInboxID(
  serverId: string | undefined,
  sessionID: string,
  itemID: string,
  inboxID: string,
): void {
  if (!itemID || !inboxID || itemID === inboxID) return
  inboxIDByQueueItem.set(queueKey(serverId, sessionID, itemID), inboxID)
}

/** 取队列项对应的 OCC 消息 id；未登记时退回 item_id。 */
export function resolveMcodeQueueInboxID(
  serverId: string | undefined,
  sessionID: string,
  itemID: string,
): string {
  return inboxIDByQueueItem.get(queueKey(serverId, sessionID, itemID)) ?? itemID
}

export function resolveMcodeQueueItemID(
  serverId: string | undefined,
  sessionID: string,
  inboxID: string,
): string | null {
  const prefix = `${serverId ?? ''}\0${sessionID}\0`
  for (const [key, value] of inboxIDByQueueItem) {
    if (key.startsWith(prefix) && value === inboxID) return key.slice(prefix.length)
  }
  return null
}

export function forgetMcodeQueueInboxID(serverId: string | undefined, sessionID: string, itemID: string): void {
  inboxIDByQueueItem.delete(queueKey(serverId, sessionID, itemID))
}

export async function nativeGetMcodeQueueItem(
  serverId: string | undefined,
  sessionID: string,
  itemID: string,
): Promise<McodeQueueItem | null> {
  try {
    const res = await mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/session/${encodeURIComponent(sessionID)}/queue/${encodeURIComponent(itemID)}`),
    )
    return adaptMcodeQueueItem(res.item ?? res)
  } catch {
    return null
  }
}
