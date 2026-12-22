// ============================================
// taskTreeProgress — 任务树加权进度(与插件 `progress.ts` 同口径)
// ============================================
//
// 口径必须与插件一致,否则面板显示的百分比会与模型看到的摘要对不上:
//   1. `retired` 整棵子树排除在统计之外;
//   2. 叶子进度 = done[0] / done[1](done[1] 为 0 时按 0 处理);
//   3. 同级权重先除以**最大** timeShare 归一化,再做加权平均 —— 只比较相对大小,
//      这样把某项从 1 调到 100 不会把其它项的占比压成 0;
//   4. 组的 status 由子项推导,不看组自己被模型写入的 status;
//   5. 全部完成才允许 1,否则上限压到 0.9999,避免「99.9% 卡住」看起来像满格;
//   6. remaining 串行求和、并行取最大,任一项为 null 则整体 null。
//
// 分段(parts)同时携带 `leaves` 与 `titles`:进度条悬停时用来解释
// 「这一段是谁、占多少」,没有它就只能显示一个无信息的色块。

import type { TimelineTask, TimelineTaskStatus, TimelineTree } from '../../api/timeline'

const MAX_INCOMPLETE = 0.9999

/** 分段最多保留的标题数:足够列出一个小列表,或五项预览加省略号。 */
const MAX_PART_TITLES = 6

export const PROGRESS_STATES = ['done', 'active', 'pending', 'blocked'] as const
export type ProgressState = (typeof PROGRESS_STATES)[number]

export interface ProgressPart {
  fraction: number
  leaves: number
  titles: string[]
}

export type TaskTreeParts = Record<ProgressState, ProgressPart>

export interface TaskTreeMeasure {
  /** 0 到 1 */
  progress: number
  status: TimelineTaskStatus
  remaining: number | null
  parts: TaskTreeParts
}

export interface TaskTreeCounts {
  total: number
  done: number
  active: number
}

function emptyParts(): TaskTreeParts {
  return {
    done: { fraction: 0, leaves: 0, titles: [] },
    active: { fraction: 0, leaves: 0, titles: [] },
    pending: { fraction: 0, leaves: 0, titles: [] },
    blocked: { fraction: 0, leaves: 0, titles: [] },
  }
}

/** 未完成部分的归属:active/blocked 保持自身,其余一律算 pending。 */
function remainderState(status: TimelineTaskStatus): Exclude<ProgressState, 'done'> {
  return status === 'active' || status === 'blocked' ? status : 'pending'
}

function weightOf(task: TimelineTask): number {
  return task.timeShare > 0 && Number.isFinite(task.timeShare) ? task.timeShare : 1
}

function leafProgress(task: TimelineTask): number {
  if (task.status === 'done') return 1
  const total = task.done[1]
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(Math.max(task.done[0], 0), total) / total
}

/**
 * 把 `retired` 及挂在 `retired` 父级下的整棵子树剔掉。
 *
 * 先迭代求闭包再建索引:单次过滤只能剔除直接 retired 的节点,
 * 它们的子节点会因为找不到父级而被误判成顶层任务、混进统计。
 */
function liveTasks(tasks: readonly TimelineTask[]): TimelineTask[] {
  const retired = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const task of tasks) {
      if (retired.has(task.id)) continue
      if (task.status === 'retired' || (task.parent !== null && retired.has(task.parent))) {
        retired.add(task.id)
        changed = true
      }
    }
  }
  return tasks.filter(task => !retired.has(task.id))
}

function indexChildren(tasks: readonly TimelineTask[]): Map<string | null, TimelineTask[]> {
  const known = new Set(tasks.map(task => task.id))
  const map = new Map<string | null, TimelineTask[]>()
  for (const task of tasks) {
    const key = task.parent && known.has(task.parent) ? task.parent : null
    const bucket = map.get(key)
    if (bucket) bucket.push(task)
    else map.set(key, [task])
  }
  return map
}

export function deriveStatus(statuses: readonly TimelineTaskStatus[]): TimelineTaskStatus {
  if (statuses.length === 0) return 'pending'
  if (statuses.every(status => status === 'done')) return 'done'
  if (statuses.includes('active')) return 'active'
  if (statuses.includes('blocked')) return 'blocked'
  if (statuses.includes('paused')) return 'paused'
  return 'pending'
}

function measureNode(
  task: TimelineTask,
  children: Map<string | null, TimelineTask[]>,
  seen: Set<string>,
): TaskTreeMeasure {
  if (seen.has(task.id)) {
    return { progress: 0, status: 'pending', remaining: null, parts: emptyParts() }
  }
  seen.add(task.id)

  const kids = children.get(task.id) ?? []
  if (kids.length === 0) {
    const progress = leafProgress(task)
    const parts = emptyParts()
    parts.done.fraction = progress
    const remainder = 1 - progress
    if (remainder > 0) parts[remainderState(task.status)].fraction = remainder
    const bucket = progress > 0 ? 'done' : remainderState(task.status)
    parts[bucket].leaves = 1
    if (parts[bucket].titles.length < MAX_PART_TITLES) parts[bucket].titles.push(task.title)
    return {
      progress,
      status: task.status,
      remaining: task.status === 'done' ? 0 : task.remaining,
      parts,
    }
  }

  return aggregate(kids, task.mode, seen, children)
}

function aggregate(
  siblings: readonly TimelineTask[],
  mode: 'serial' | 'parallel',
  seen: Set<string>,
  children: Map<string | null, TimelineTask[]>,
): TaskTreeMeasure {
  const values = siblings.map(task => ({ task, measure: measureNode(task, children, seen) }))
  const largest = Math.max(...siblings.map(weightOf))
  const divisor = largest > 0 ? largest : 1
  const total = values.reduce((sum, { task }) => sum + weightOf(task) / divisor, 0)
  const status = deriveStatus(values.map(({ measure }) => measure.status))

  const weighted = values.reduce((sum, { task, measure }) => sum + (weightOf(task) / divisor) * measure.progress, 0)
  const progress = status === 'done' ? 1 : Math.min(MAX_INCOMPLETE, total > 0 ? weighted / total : 0)

  const durations = values.map(({ measure }) => measure.remaining)
  const remaining = durations.some(duration => duration === null)
    ? null
    : mode === 'parallel'
      ? Math.max(0, ...(durations as number[]))
      : (durations as number[]).reduce((sum, duration) => sum + duration, 0)

  const parts = emptyParts()
  if (total > 0) {
    for (const { task, measure } of values) {
      const share = weightOf(task) / divisor / total
      for (const state of PROGRESS_STATES) {
        const part = measure.parts[state]
        parts[state].fraction += share * part.fraction
        parts[state].leaves += part.leaves
        const room = MAX_PART_TITLES - parts[state].titles.length
        if (room > 0) parts[state].titles.push(...part.titles.slice(0, room))
      }
    }
  }

  // done 段直接等于总进度(与进度数字严格一致),剩余三段按原比例缩放到 1-progress。
  parts.done.fraction = progress
  const rest = parts.active.fraction + parts.pending.fraction + parts.blocked.fraction
  for (const state of ['active', 'pending', 'blocked'] as const) {
    parts[state].fraction = rest === 0 ? 0 : (parts[state].fraction / rest) * (1 - progress)
  }
  if (rest === 0) parts[remainderState(status)].fraction = 1 - progress

  return { progress, status, remaining, parts }
}

/** 整棵树的加权进度。 */
export function measureTaskTree(tasks: readonly TimelineTask[]): TaskTreeMeasure {
  const live = liveTasks(tasks)
  const children = indexChildren(live)
  const roots = children.get(null) ?? []
  if (roots.length === 0) {
    return { progress: 0, status: 'pending', remaining: null, parts: emptyParts() }
  }
  return aggregate(roots, 'serial', new Set(), children)
}

/** 逐任务测量,供行渲染复用,避免每行重算整棵子树。 */
export function measureAllTasks(tasks: readonly TimelineTask[]): Map<string, TaskTreeMeasure> {
  const live = liveTasks(tasks)
  const children = indexChildren(live)
  const result = new Map<string, TaskTreeMeasure>()
  const visit = (task: TimelineTask) => {
    const measure = measureNode(task, children, new Set())
    result.set(task.id, measure)
    for (const child of children.get(task.id) ?? []) visit(child)
  }
  for (const root of children.get(null) ?? []) visit(root)
  return result
}

/** 哪些任务是父节点(有未归档的子任务)。 */
export function parentIds(tasks: readonly TimelineTask[]): Set<string> {
  const live = liveTasks(tasks)
  const ids = new Set(live.map(task => task.id))
  const parents = new Set<string>()
  for (const task of live) {
    if (task.parent && ids.has(task.parent)) parents.add(task.parent)
  }
  return parents
}

/** 叶子统计:总数 / 已完成 / 进行中,`retired` 不计入。 */
export function countTreeTasks(tasks: readonly TimelineTask[]): TaskTreeCounts {
  const live = liveTasks(tasks)
  const parents = parentIds(live)
  const leaves = live.filter(task => !parents.has(task.id))
  return {
    total: leaves.length,
    done: leaves.filter(task => task.status === 'done').length,
    active: leaves.filter(task => task.status === 'active').length,
  }
}

/**
 * 百分比文本。
 *
 * 未完成时按指定精度向下压到 100 以下:精度为 1 位时 0.9999 会四舍五入成
 * `100.0`,读起来像「做完了」,这比少显示一位小数更容易误判。
 */
export function formatTreePercent(progress: number, decimals = 1): string {
  const clamped = Math.min(Math.max(progress, 0), 1)
  const factor = 10 ** decimals
  const cap = clamped >= 1 ? 100 : 100 - 1 / factor
  return Math.min(clamped * 100, cap).toFixed(decimals)
}

/**
 * 按已完成部分的平均速率线性外推剩余时间(毫秒)。
 *
 * 没有任何进展时返回 null 而不是 0 或无穷大 —— 「不知道」和「已经完成」
 * 是两种完全不同的状态,不能共用一个数字。
 */
export function estimateRemainingMs(elapsedMs: number, progress: number): number | null {
  if (progress <= 0 || progress >= 1) return null
  const estimate = (elapsedMs * (1 - progress)) / progress
  return Number.isFinite(estimate) && estimate > 0 ? estimate : null
}

/** 选中的树;没有选中时退回第一棵。 */
export function pickTree(trees: readonly TimelineTree[], selected: string | null): TimelineTree | null {
  if (trees.length === 0) return null
  if (selected) {
    const found = trees.find(tree => tree.id === selected)
    if (found) return found
  }
  return trees[0] ?? null
}

export interface FlatRow {
  task: TimelineTask
  depth: number
  hasChildren: boolean
}

/** 当前进行中的叶子任务,按树中深度优先顺序返回。 */
export function activeLeafTasks(tasks: readonly TimelineTask[]): TimelineTask[] {
  return flattenTree(tasks)
    .filter(row => !row.hasChildren && row.task.status === 'active')
    .map(row => row.task)
}

/** 按父子关系铺平成「深度优先」的行序列,并剔除归档子树。 */
export function flattenTree(tasks: readonly TimelineTask[]): FlatRow[] {
  const live = liveTasks(tasks)
  const children = indexChildren(live)
  const rows: FlatRow[] = []
  const visited = new Set<string>()
  const walk = (parent: string | null, depth: number) => {
    for (const task of children.get(parent) ?? []) {
      if (visited.has(task.id)) continue
      visited.add(task.id)
      const kids = children.get(task.id) ?? []
      rows.push({ task, depth, hasChildren: kids.length > 0 })
      walk(task.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}
