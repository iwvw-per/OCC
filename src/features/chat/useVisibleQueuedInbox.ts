import { useEffect, useState } from 'react'
import type { QueuedInboxItem } from '../../store/messageStoreTypes'

export const QUEUED_INBOX_REVEAL_DELAY_MS = 700

/**
 * 过滤尚未超过滞留阈值的单条入队项，避免空闲会话每次发消息都先走一遍
 * `session.inbox.enqueued` → `.delivered` 而闪出「排队中」提示条。
 */
export function useVisibleQueuedInbox(
  sessionId: string | null,
  items: QueuedInboxItem[] | undefined,
  delayMs: number = QUEUED_INBOX_REVEAL_DELAY_MS,
): QueuedInboxItem[] | undefined {
  const [revealedKeys, setRevealedKeys] = useState<ReadonlySet<string>>(() => new Set())

  const singleItem = items?.length === 1 ? items[0] : undefined
  const singleItemKey = singleItem ? `${sessionId ?? ''}:${singleItem.id}` : null
  const singleImmediate = Boolean(
    singleItem && (delayMs <= 0 || singleItem.receivedAt === undefined || singleItem.receivedAt <= 0),
  )

  useEffect(() => {
    if (!items || items.length === 0) return

    if (items.length >= 2) {
      const keys = items.map(item => `${sessionId ?? ''}:${item.id}`)
      if (keys.every(key => revealedKeys.has(key))) return
      const timer = setTimeout(() => {
        setRevealedKeys(new Set(keys))
      }, 0)
      return () => clearTimeout(timer)
    }

    const item = items[0]
    if (!item || singleImmediate || (singleItemKey && revealedKeys.has(singleItemKey))) return

    const elapsed = Math.max(0, Date.now() - item.receivedAt!)
    const remaining = Math.max(0, delayMs - elapsed)
    const timer = setTimeout(() => {
      if (singleItemKey) {
        setRevealedKeys(new Set([singleItemKey]))
      }
    }, remaining)
    return () => clearTimeout(timer)
  }, [sessionId, items, delayMs, revealedKeys, singleImmediate, singleItemKey])

  if (!items || items.length === 0) return undefined
  if (items.length >= 2) return items
  if (singleImmediate || (singleItemKey && revealedKeys.has(singleItemKey))) return items
  return undefined
}
