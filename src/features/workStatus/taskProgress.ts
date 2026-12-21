// ============================================
// taskProgress — 待办的进度与耗时计算
// ============================================
//
// 数据全部来自消息流里最后一条 `todowrite`：
//   - 任务本身只有 content 与 status（真实服务端实测确认，无 priority、无 id）
//   - 开始时刻只能取那次工具调用的 part 级 time.created
//   - 结束时刻取该 part 的 time.completed（若仍 running 则为当前时间）
//
// 剩余时间没有可靠数据源，只能按已完成项的均速线性外推；
// 样本不足（已完成少于 2 项）时返回 null，调用方据此不显示这一项。

import type { TodoItem } from '../../types/api/event'

const MIN_SAMPLES_FOR_ETA = 2

/** 已完成的占比，0 到 1；没有任何任务时为 0（而不是 NaN） */
export function doneRatio(todos: readonly TodoItem[]): number {
  const countable = todos.filter(todo => todo.status !== 'cancelled')
  if (countable.length === 0) return 0
  const done = countable.filter(todo => todo.status === 'completed').length
  return done / countable.length
}

/** 已用时长（毫秒）；时间戳缺失或非法时返回 null，绝不补 0 */
export function elapsedMs(start: number | null | undefined, now: number): number | null {
  if (typeof start !== 'number' || !Number.isFinite(start) || start <= 0) return null
  if (!Number.isFinite(now)) return null
  const delta = now - start
  return delta >= 0 ? delta : null
}

/**
 * 剩余时长估算（毫秒）。
 *
 * 依据只有「已完成项的平均耗时 × 剩余项数」。前提不满足时一律返回 null：
 *   - 没有开始时刻或无法算出已用时长
 *   - 已完成项少于 {@link MIN_SAMPLES_FOR_ETA} 条（单条样本的均值没有意义）
 *   - 没有剩余项（已全部完成或已取消）
 */
export function etaMs(
  todos: readonly TodoItem[],
  usedMs: number | null,
): number | null {
  if (usedMs === null || usedMs <= 0) return null
  const countable = todos.filter(todo => todo.status !== 'cancelled')
  const done = countable.filter(todo => todo.status === 'completed').length
  const remaining = countable.filter(todo => todo.status !== 'completed').length
  if (done < MIN_SAMPLES_FOR_ETA || remaining === 0) return null
  const perTask = usedMs / done
  const estimate = perTask * remaining
  return Number.isFinite(estimate) && estimate > 0 ? Math.round(estimate) : null
}

/** 面板头部要显示的全部读数 */
export interface TaskProgress {
  total: number
  done: number
  remaining: number
  /** 百分比整数，0 到 100 */
  percent: number
  usedMs: number | null
  etaMs: number | null
  /** 当前进行中的第一条任务名，没有则 null */
  current: string | null
}

/**
 * 汇总一次会话的待办进度。
 *
 * `cancelled` 不计入总数：一条被取消的任务不该拉低完成度，
 * 也不该算进剩余工作量。
 */
export function summarizeTaskProgress(args: {
  todos: readonly TodoItem[]
  startedAt: number | null | undefined
  now: number
}): TaskProgress {
  const { todos, startedAt, now } = args
  const countable = todos.filter(todo => todo.status !== 'cancelled')
  const done = countable.filter(todo => todo.status === 'completed').length
  const remaining = countable.length - done
  const usedMs = elapsedMs(startedAt, now)
  return {
    total: countable.length,
    done,
    remaining,
    percent: Math.round(doneRatio(todos) * 100),
    usedMs,
    etaMs: etaMs(todos, usedMs),
    current: countable.find(todo => todo.status === 'in_progress')?.content ?? null,
  }
}
