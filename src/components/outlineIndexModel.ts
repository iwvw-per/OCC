import type { Message } from '../types/message'
import { getMessageText, hasRenderableContent, isHumanUserMessage } from '../types/message'

const FULL_TITLE_MAX = 80

export interface OutlineSourceEntry {
  messageId: string
  title: string
  role?: 'user' | 'assistant'
  /**
   * 该轮次的消息是否已经在内存里（可立即滚动到位）。
   *
   * 不放进 turnOutlineStore 的持久化数据：加载状态是易变的，而大纲是跨设备
   * 长期复用的。所以这个标记在渲染时从 messageStore 现算。
   */
  loaded?: boolean
}

/** 独立轮次大纲的条目：在标题基础上带创建时间，供跨分页累积后稳定排序 */
export interface TurnOutlineEntry {
  messageId: string
  title: string
  createdAt: number
  role?: 'user' | 'assistant'
}

/** 从一条用户消息的原始文本里取标题：优先 summary.title，否则首行非空文本 */
function deriveOutlineTitle(rawTitle: string | undefined, text: string): string | undefined {
  const raw =
    rawTitle?.trim() ||
    text
      .trim()
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean)
  if (!raw) return undefined
  return truncate(normalizeWhitespace(raw), FULL_TITLE_MAX)
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max) + '\u2026'
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function messageHasContent(msg: Message): boolean {
  const hasRenderable = hasRenderableContent(msg)
  /**
   * 有错误的助手消息始终可见（含 abort）。
   *
   * abort 对应「这一轮被中断」，服务端记成一条内容为空的 assistant。
   * 与 `chatAreaVisibility` 保持一致，否则大纲里有这一轮、对话区没有
   * （或反之），点大纲跳转会落到空白处。
   */
  if (msg.info.role === 'assistant' && 'error' in msg.info && msg.info.error) {
    return true
  }
  if (msg.content.length === 0) return true
  return hasRenderable
}

export function truncateOutlineLabel(s: string, max: number): string {
  return truncate(s, max)
}

export function buildOutlineSourceEntries(messages: Message[]): OutlineSourceEntry[] {
  const entries: OutlineSourceEntry[] = []
  for (const msg of messages.filter(messageHasContent)) {
    if (!isHumanUserMessage(msg.info)) continue
    const title = deriveOutlineTitle(msg.info.summary?.title, getMessageText(msg))
    if (!title) continue
    entries.push({ messageId: msg.info.id, title })
  }
  return entries
}

/**
 * 从一批消息里提取轮次大纲条目（带创建时间）。
 *
 * 与 buildOutlineSourceEntries 不同，这里不要求消息「有可渲染内容」——
 * 独立大纲可能只拿到轻量投影，甚至只拿到 user 元信息，只要有标题就收。
 * 供 turnOutlineStore 跨分页累积使用。
 */
export function extractTurnOutlineEntries(messages: Message[]): TurnOutlineEntry[] {
  const entries: TurnOutlineEntry[] = []
  for (const msg of messages) {
    if (!isHumanUserMessage(msg.info)) continue
    const title = deriveOutlineTitle(msg.info.summary?.title, getMessageText(msg))
    if (!title) continue
    entries.push({
      messageId: msg.info.id,
      title,
      createdAt: msg.info.time?.created ?? 0,
    })
  }
  return entries
}

export function filterOutlineEntries<T extends { title: string; role?: 'user' | 'assistant' }>(
  entries: readonly T[],
  query: string,
  userOnly: boolean,
): T[] {
  const needle = query.trim().toLowerCase()
  return entries.filter(entry => {
    if (userOnly && (entry.role ?? 'user') !== 'user') return false
    if (!needle) return true
    return entry.title.toLowerCase().includes(needle)
  })
}

/**
 * 从大纲条目中选出当前视口应高亮的索引：
 * - 触底（最后一条可见）：高亮最后一条，保证长会话底部始终聚焦最新轮次；
 * - 触顶（首条可见且未同时触底）：高亮首条，避免顶部出现多轮或下方轮次露头时焦点偏移；
 * - 中段多条同屏：优先取第二条匹配项，避免视口顶边刚好擦到上一轮尾部时误判。
 */
export function findBiasedVisibleIndex(
  entries: ReadonlyArray<{ messageId: string }>,
  ownerVisibleIds?: ReadonlySet<string>,
): number {
  if (!ownerVisibleIds || ownerVisibleIds.size === 0 || entries.length === 0) return -1
  let first = -1
  let second = -1
  let last = -1
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry && ownerVisibleIds.has(entry.messageId)) {
      if (first === -1) first = i
      else if (second === -1) second = i
      last = i
    }
  }
  if (first === -1) return -1
  if (last === entries.length - 1) return last
  if (first === 0) return 0
  return second !== -1 ? second : first
}

export interface OutlineBucket<T extends { messageId: string }> {
  id: string
  /** 0-based 起始轮次下标 */
  startIndex: number
  /** 0-based 结束轮次下标（含） */
  endIndex: number
  items: T[]
  /** 是否为多轮聚合桶 */
  isGrouped: boolean
}

/**
 * 根据视口高度动态计算右侧导航条最多容纳的刻度数量，
 * 避免长对话溢出视口或强行截断首尾轮次。
 */
export function computeOutlineMaxBuckets(viewportHeight: number, itemPitch: number, hardMax: number): number {
  const safePitch = Math.max(6, itemPitch)
  const available = Math.max(140, Math.min(viewportHeight - 220, 560))
  return Math.max(10, Math.min(hardMax, Math.floor(available / safePitch)))
}

/** 聚合段的最小目标轮次数：每张聚合卡片默认承载约 10 轮对话 */
const MIN_OUTLINE_GROUP_SIZE = 10

/**
 * 自适应聚合大纲条目（上半段历史聚合为连续线段，下半段近期对话保持 1:1 圆点）：
 * - 总数 ≤ maxBuckets：全部 1:1 圆点，不聚合；
 * - 总数 > maxBuckets：优先保留底部近期轮次为 1:1 圆点，其余较早历史聚合成
 *   顶部连续区间段，且每段尽量达到 MIN_OUTLINE_GROUP_SIZE（4 轮及以上），
 *   轮次极多时按可用段数均匀加深每段容量，绝不出现线段与圆点交错。
 */
export function bucketOutlineEntries<T extends { messageId: string }>(
  entries: readonly T[],
  maxBuckets: number,
): OutlineBucket<T>[] {
  if (entries.length === 0) return []
  const limit = Math.max(1, maxBuckets)
  if (entries.length <= limit) {
    return entries.map((item, idx) => ({
      id: item.messageId,
      startIndex: idx,
      endIndex: idx,
      items: [item],
      isGrouped: false,
    }))
  }

  if (limit === 1) {
    return [
      {
        id: `bucket-0-${entries.length - 1}`,
        startIndex: 0,
        endIndex: entries.length - 1,
        items: entries.slice(),
        isGrouped: entries.length > 1,
      },
    ]
  }

  const preferredRecentDots = Math.min(limit - 1, Math.max(6, Math.floor(limit * 0.45)))
  const maxSegmentSlots = limit - preferredRecentDots
  const overflow = entries.length - limit
  const minSegmentsForGroupSize = Math.max(1, Math.ceil(overflow / (MIN_OUTLINE_GROUP_SIZE - 1)))
  const segmentSlots = Math.min(maxSegmentSlots, minSegmentsForGroupSize)
  const earlierCount =
    minSegmentsForGroupSize <= maxSegmentSlots
      ? Math.min(entries.length - 1, Math.max(overflow + segmentSlots, segmentSlots * MIN_OUTLINE_GROUP_SIZE))
      : entries.length - preferredRecentDots

  const buckets: OutlineBucket<T>[] = []
  for (let b = 0; b < segmentSlots; b++) {
    const start = Math.floor((b * earlierCount) / segmentSlots)
    const end = Math.floor(((b + 1) * earlierCount) / segmentSlots) - 1
    if (end < start) continue
    const items = entries.slice(start, end + 1)
    buckets.push({
      id: `bucket-${start}-${end}`,
      startIndex: start,
      endIndex: end,
      items,
      isGrouped: items.length > 1,
    })
  }

  for (let i = earlierCount; i < entries.length; i++) {
    const item = entries[i]
    buckets.push({
      id: item.messageId,
      startIndex: i,
      endIndex: i,
      items: [item],
      isGrouped: false,
    })
  }

  return buckets
}

/** 将全量条目下标映射到所属桶下标。 */
export function findBucketIndexForEntry<T extends { messageId: string }>(
  buckets: readonly OutlineBucket<T>[],
  entryIndex: number,
): number {
  if (entryIndex < 0) return -1
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i]
    if (entryIndex >= b.startIndex && entryIndex <= b.endIndex) return i
  }
  return -1
}
