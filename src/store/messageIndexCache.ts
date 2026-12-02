/**
 * 消息 / part 的 id→index 缓存。
 *
 * 从 `messageStore` 抽出:这两份缓存只依赖「数组引用」判定是否复用,是纯数据结构,
 * 与 store 的其余状态无关。抽出来后 store 少两份私有 Map,
 * 也便于单测「引用不变即复用、变则重建、按会话失效」。
 *
 * 约定:缓存绑定传入数组的**引用**。引用未变直接复用其索引,变了才重建。
 */
import type { Content, Message } from '../types/message'

interface MessageIndexEntry {
  messages: Message[]
  byId: Map<string, number>
}

interface PartIndexEntry {
  parts: Content[]
  byId: Map<string, number>
}

const messageIndexCache = new Map<string, MessageIndexEntry>()
const partIndexCache = new Map<string, Map<string, PartIndexEntry>>()

/** 返回 session 的 message id→index 映射,绑定当前 messages 数组引用。 */
export function getMessageIndex(sessionId: string, messages: Message[]): Map<string, number> {
  const cached = messageIndexCache.get(sessionId)
  if (cached && cached.messages === messages) return cached.byId
  const byId = new Map<string, number>()
  for (let i = 0; i < messages.length; i++) {
    byId.set(messages[i].info.id, i)
  }
  messageIndexCache.set(sessionId, { messages, byId })
  // messages 变更时顺带清理已不在会话内的 part 索引,避免长会话滚动时无界增长
  const perMessage = partIndexCache.get(sessionId)
  if (perMessage && perMessage.size > byId.size * 2) {
    for (const messageId of perMessage.keys()) {
      if (!byId.has(messageId)) perMessage.delete(messageId)
    }
  }
  return byId
}

/** 返回某条消息内 part id→index 映射,绑定当前 parts 数组引用。 */
export function getPartIndex(sessionId: string, messageId: string, parts: Content[]): Map<string, number> {
  let perMessage = partIndexCache.get(sessionId)
  if (!perMessage) {
    perMessage = new Map()
    partIndexCache.set(sessionId, perMessage)
  }
  const cached = perMessage.get(messageId)
  if (cached && cached.parts === parts) return cached.byId
  const byId = new Map<string, number>()
  for (let i = 0; i < parts.length; i++) {
    byId.set(parts[i].id, i)
  }
  perMessage.set(messageId, { parts, byId })
  return byId
}

/** 只让某会话的 message 索引失效(part 索引保留)。 */
export function invalidateMessageIndex(sessionId: string): void {
  messageIndexCache.delete(sessionId)
}

/** 让某会话的 message 与 part 索引同时失效(会话被清/驱逐时)。 */
export function invalidateSessionIndices(sessionId: string): void {
  messageIndexCache.delete(sessionId)
  partIndexCache.delete(sessionId)
}

/** 清空全部索引(重连/重置时)。 */
export function clearMessageIndices(): void {
  messageIndexCache.clear()
  partIndexCache.clear()
}
