/**
 * 压缩行(`CompactionRow[]`)的纯函数操作。
 *
 * 从 `messageStore` 抽出的原因:
 * - 同一段「按 id 去重 + 按时间排序」的合并逻辑原先在 `setMessages` 与
 *   `prependMessages` 各写了一遍(易分叉);
 * - 这段逻辑正是近期反复出问题的区域(压缩行重复、失败行被刷新抹掉、行 id 对不齐),
 *   纯函数化后可以脱离 store 直接单测。
 *
 * 纯函数,不触碰 store/React;输入输出都是不可变的新数组。
 */
import type { CompactionRow } from '../types/api/message'

export type CompactionUpsertInput = {
  id: string
  at: number
  status: CompactionRow['status']
  reason?: 'auto' | 'manual'
  error?: string
  summaryChars?: number
}

/** 允许客户端与服务端时钟轻微偏差（10s） */
const COMPACTION_CLOCK_SKEW_MS = 10_000

/**
 * 合并两组压缩行:按 id 去重(后者覆盖前者),再按时间升序。
 *
 * 「后者覆盖前者」是有意为之:调用方总是把**更新的来源**(事件期插入的行或新拉的页)
 * 放在 `incoming`,这样同一 id 的 running 行会被 completed/failed 覆盖。
 *
 * 另外：自动压缩 started 阶段可能用 `evt_`→`msg_` 推导 id 或回退 `compaction:<ts>`，
 * 与服务端落库后的真实消息 id 存在差异；当 `incoming` 包含不早于该 running 行的
 * `completed` 行时，淘汰这条已被取代的 running 临时行，避免时间线出现重复压缩行。
 */
export function mergeCompactionRows(
  existing: CompactionRow[] | undefined,
  incoming: CompactionRow[],
): CompactionRow[] {
  const byId = new Map<string, CompactionRow>()
  let latestIncomingCompletedAt = -Infinity
  for (const row of incoming) {
    if (row.status === 'completed' && row.at > latestIncomingCompletedAt) {
      latestIncomingCompletedAt = row.at
    }
  }
  for (const row of existing ?? []) {
    if (row.status === 'running' && latestIncomingCompletedAt >= row.at - COMPACTION_CLOCK_SKEW_MS) {
      continue
    }
    byId.set(row.id, row)
  }
  for (const row of incoming) byId.set(row.id, row)
  return [...byId.values()].sort((a, b) => a.at - b.at)
}

/** 插入或替换一条压缩行,保持时间升序。 */
export function upsertCompactionRow(
  rows: CompactionRow[] | undefined,
  row: CompactionUpsertInput,
): CompactionRow[] {
  const next = [...(rows ?? [])]
  const index = next.findIndex(r => r.id === row.id)
  /**
   * 终态行不接受 running 覆盖。
   *
   * `started` 事件是 durable 的，重连补发/重放时可能晚于 completed/failed 到达。
   * 若无条件 upsert，已完成的压缩会被改回「进行中」：指示器常驻、失败卡片的
   * error 与 summaryChars 一并丢失。与 `mergeToolPart` 的「状态不降级」保护对齐。
   */
  if (index >= 0 && row.status === 'running' && next[index].status !== 'running') {
    return rows ?? next
  }
  const value: CompactionRow = {
    id: row.id,
    at: row.at,
    status: row.status,
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.error ? { error: row.error } : {}),
    summaryChars: row.summaryChars ?? 0,
  }
  if (index >= 0) next[index] = value
  else next.push(value)
  next.sort((a, b) => a.at - b.at)
  return next
}

/**
 * 收敛一条 running 行(完成 / 失败)：提供 `id` 时优先精确匹配，否则收敛最近一条 running 行。
 *
 * 没有 running 行时返回 `null`(调用方据此跳过通知,与旧行为一致:无变化不 notify)。
 */
export function finishCompactionRow(
  rows: CompactionRow[] | undefined,
  patch: { id?: string; status: 'completed' | 'failed'; error?: string; summaryChars?: number },
): CompactionRow[] | null {
  if (!rows || rows.length === 0) return null
  let index = -1
  if (patch.id) {
    index = rows.findIndex(r => r.id === patch.id && r.status === 'running')
  }
  if (index < 0) {
    for (let k = rows.length - 1; k >= 0; k--) {
      if (rows[k].status === 'running') {
        index = k
        break
      }
    }
  }
  if (index < 0) return null
  const next = [...rows]
  next[index] = {
    ...next[index],
    status: patch.status,
    ...(patch.error ? { error: patch.error } : {}),
    ...(patch.summaryChars !== undefined ? { summaryChars: patch.summaryChars } : {}),
  }
  return next
}
