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

/**
 * 合并两组压缩行:按 id 去重(后者覆盖前者),再按时间升序。
 *
 * 「后者覆盖前者」是有意为之:调用方总是把**更新的来源**(事件期插入的行或新拉的页)
 * 放在 `incoming`,这样同一 id 的 running 行会被 completed/failed 覆盖。
 */
export function mergeCompactionRows(
  existing: CompactionRow[] | undefined,
  incoming: CompactionRow[],
): CompactionRow[] {
  const byId = new Map<string, CompactionRow>()
  for (const row of existing ?? []) byId.set(row.id, row)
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
 * 收敛**最近一条** running 行(完成 / 失败)。
 *
 * 没有 running 行时返回 `null`(调用方据此跳过通知,与旧行为一致:无变化不 notify)。
 */
export function finishCompactionRow(
  rows: CompactionRow[] | undefined,
  patch: { status: 'completed' | 'failed'; error?: string; summaryChars?: number },
): CompactionRow[] | null {
  if (!rows || rows.length === 0) return null
  let index = -1
  for (let k = rows.length - 1; k >= 0; k--) {
    if (rows[k].status === 'running') {
      index = k
      break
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
