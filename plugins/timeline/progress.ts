import { LIMITS } from './types.ts'
import type { Measure, ProgressPart, ProgressParts, Status, Task } from './types.ts'

export const PROGRESS_STATES = ['done', 'active', 'pending', 'blocked'] as const
export type ProgressState = (typeof PROGRESS_STATES)[number]

function emptyParts(): ProgressParts {
  return {
    done: { fraction: 0, leaves: 0, titles: [] },
    active: { fraction: 0, leaves: 0, titles: [] },
    pending: { fraction: 0, leaves: 0, titles: [] },
    blocked: { fraction: 0, leaves: 0, titles: [] },
  }
}

function remainderState(status: Status): Exclude<ProgressState, 'done'> {
  return status === 'active' || status === 'blocked' ? status : 'pending'
}

function leafProgress(task: Task): number {
  if (task.status === 'done') return 1
  const [completed, total] = task.done
  if (!Number.isFinite(total) || total <= 0) return 0
  if (!Number.isFinite(completed) || completed <= 0) return 0
  return Math.min(completed, total) / total
}

function deriveStatus(states: readonly Status[]): Status {
  if (states.length === 0) return 'pending'
  if (states.every(state => state === 'done')) return 'done'
  if (states.includes('active')) return 'active'
  if (states.includes('blocked')) return 'blocked'
  if (states.includes('paused')) return 'paused'
  return 'pending'
}

function aggregateRemaining(values: readonly Measure[], mode: Task['mode']): number | null {
  if (values.some(value => value.remaining === null)) return null
  const durations = values.map(value => value.remaining ?? 0)
  if (durations.length === 0) return 0
  return mode === 'parallel' ? Math.max(...durations) : durations.reduce((sum, item) => sum + item, 0)
}

/**
 * 求出「被 retire 的节点」闭包:显式 retire 的节点 + 其后代。
 *
 * 只判断 `status === 'retired'` 不够:模型显式 retire 父节点但没带
 * `subtree: true` 时,子任务仍挂在那个父节点下,它们既进不了父级聚合、
 * 也永远访问不到。进度与叶子计数必须用同一套闭包,否则两边读数会对不上。
 */
function retiredClosure(tasks: readonly Task[]): Set<string> {
  const retired = new Set<string>()
  for (const task of tasks) {
    if (task.status === 'retired' || (task.parent !== null && retired.has(task.parent))) {
      retired.add(task.id)
    }
  }
  return retired
}

export function measureAll(tasks: readonly Task[], withParts = false): Map<string | null, Measure> {
  const retired = retiredClosure(tasks)
  const children = new Map<string | null, Task[]>()
  for (const task of tasks) {
    if (retired.has(task.id)) continue
    const siblings = children.get(task.parent)
    if (siblings === undefined) children.set(task.parent, [task])
    else siblings.push(task)
  }

  const result = new Map<string | null, Measure>()
  const visiting = new Set<string>()

  const visit = (id: string | null, mode: Task['mode']): Measure | undefined => {
    const rows = children.get(id)
    if (rows === undefined) return undefined
    if (id !== null) {
      if (visiting.has(id)) return { progress: 0, remaining: null, status: 'pending' }
      visiting.add(id)
    }
    const values = rows.map(task => {
      const child = visit(task.id, task.mode)
      const value: Measure =
        child ?? {
          progress: leafProgress(task),
          remaining: task.status === 'done' ? 0 : task.remaining,
          status: task.status,
        }
      if (withParts && value.parts === undefined) {
        const parts = emptyParts()
        parts.done.fraction = value.progress
        parts[remainderState(value.status)].fraction = 1 - value.progress
        const bucket = parts[value.status === 'done' ? 'done' : remainderState(value.status)]
        bucket.leaves = 1
        bucket.titles = [task.title]
        value.parts = parts
      }
      result.set(task.id, value)
      return { task, value }
    })
    if (id !== null) visiting.delete(id)

    const shares = rows.map(task => (Number.isFinite(task.timeShare) && task.timeShare > 0 ? task.timeShare : 1))
    const largest = Math.max(...shares)
    const total = values.reduce((sum, _entry, index) => sum + shares[index] / largest, 0)
    const status = deriveStatus(values.map(entry => entry.value.status))

    const progress =
      status === 'done'
        ? 1
        : total <= 0
          ? 0
          : Math.min(
              0.9999,
              values.reduce((sum, entry, index) => sum + (shares[index] / largest) * entry.value.progress, 0) / total,
            )

    const value: Measure = {
      progress,
      remaining: aggregateRemaining(
        values.map(entry => entry.value),
        mode,
      ),
      status,
    }

    if (withParts) {
      const parts = emptyParts()
      for (let index = 0; index < values.length; index++) {
        const entry = values[index]
        const childParts = entry.value.parts ?? emptyParts()
        const share = shares[index] / largest / total
        for (const state of PROGRESS_STATES) {
          const part = childParts[state]
          parts[state].fraction += share * part.fraction
          parts[state].leaves += part.leaves
          if (parts[state].titles.length < 6) {
            parts[state].titles.push(...part.titles.slice(0, 6 - parts[state].titles.length))
          }
        }
      }
      parts.done.fraction = progress
      const rest = parts.active.fraction + parts.pending.fraction + parts.blocked.fraction
      for (const state of ['active', 'pending', 'blocked'] as const) {
        parts[state].fraction = rest === 0 ? 0 : (parts[state].fraction / rest) * (1 - progress)
      }
      if (rest === 0) parts[remainderState(status)].fraction = 1 - progress
      value.parts = parts
    }

    result.set(id, value)
    return value
  }

  visit(null, 'serial')
  return result
}

export function measureTree(tasks: readonly Task[]): Measure {
  return measureAll(tasks, true).get(null) ?? { progress: 0, remaining: null, status: 'pending', parts: emptyParts() }
}

export function formatPercent(progress: number, decimals = 1): string {
  const percent = Math.max(0, Math.min(1, progress)) * 100
  const capped = progress < 1 ? Math.min(percent, 100 - 10 ** -decimals) : 100
  return capped.toFixed(decimals)
}

export function countLeaves(tasks: readonly Task[]): { total: number; done: number; active: number } {
  const retired = retiredClosure(tasks)
  const parents = new Set(tasks.filter(task => !retired.has(task.id)).map(task => task.parent))
  const leaves = tasks.filter(task => !retired.has(task.id) && !parents.has(task.id))
  return {
    total: leaves.length,
    done: leaves.filter(task => task.status === 'done').length,
    active: leaves.filter(task => task.status === 'active').length,
  }
}

export function enforceLimits(taskCount: number): void {
  if (taskCount > LIMITS.treeTasks) {
    throw new Error(`At most ${LIMITS.treeTasks} tasks per tree (got ${taskCount})`)
  }
}

export function emptyProgressParts(): ProgressParts {
  return emptyParts()
}

export type { ProgressPart }
