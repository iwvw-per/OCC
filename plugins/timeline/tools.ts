import { randomUUID } from 'node:crypto'
import { createTree, TreeError, leafTasks, patchTasks, recordHistory } from './tree.ts'
import { countLeaves, formatPercent, measureTree } from './progress.ts'
import { findTree, readTimeline, withSessionLock, writeTimeline } from './storage.ts'
import { LIMITS } from './types.ts'
import type { SessionTimeline, TaskPatch, Tree } from './types.ts'
import type { StorageLike } from './storage.ts'
import type { TimelineConfig } from './config.ts'

export interface ToolResult {
  title: string
  output: string
  metadata?: Record<string, unknown>
}

export interface TimelineRepository {
  storage: StorageLike
  notify(sessionID: string, timeline: SessionTimeline): Promise<void>
  /** 当前插件配置:报告层级数等约束由它决定。缺省时按默认配置处理。 */
  config?(): Promise<TimelineConfig>
}

function now(): number {
  return Date.now()
}

function summarize(tree: Tree): string {
  const measure = measureTree(tree.tasks)
  const counts = countLeaves(tree.tasks)
  const active = leafTasks(tree.tasks)
    .filter(task => task.status === 'active')
    .map(task => JSON.stringify(task.title))
  const parts = [
    `${counts.done}/${counts.total} done`,
    `${counts.active} active`,
    `${formatPercent(measure.progress)}% progress`,
  ]
  if (active.length > 0) parts.push(`Active: ${active.slice(0, 4).join(', ')}`)
  return `Tree "${tree.title}": ${parts.join(', ')}.`
}

export async function startTree(
  repository: TimelineRepository,
  input: { sessionID: string; title: string; description?: string },
): Promise<ToolResult> {
  return withSessionLock(input.sessionID, async () => {
    const timeline = await readTimeline(repository.storage, input.sessionID)
    const at = now()
    if (timeline.trees.length >= LIMITS.treesPerSession) {
      throw new TreeError(`At most ${LIMITS.treesPerSession} trees per session (got ${timeline.trees.length})`)
    }
    const tree = createTree({
      id: `tree-${randomUUID().slice(0, 8)}`,
      sessionID: input.sessionID,
      title: input.title,
      description: input.description ?? '',
      at,
    })
    const next: SessionTimeline = { ...timeline, trees: [...timeline.trees, tree], selected: tree.id }
    await writeTimeline(repository.storage, input.sessionID, next)
    await repository.notify(input.sessionID, next)
    return {
      title: 'Task tree created',
      output: `Created tree "${tree.title}" (${tree.id}). Add tasks with timeline_plan.`,
      metadata: { tree: tree.id },
    }
  })
}

export async function selectTree(
  repository: TimelineRepository,
  input: { sessionID: string; tree: string },
): Promise<ToolResult> {
  return withSessionLock(input.sessionID, async () => {
    const timeline = await readTimeline(repository.storage, input.sessionID)
    const tree = findTree(timeline, input.tree)
    if (!tree) throw new TreeError(`Unknown tree ${input.tree}`)
    const next: SessionTimeline = { ...timeline, trees: timeline.trees, selected: tree.id }
    await writeTimeline(repository.storage, input.sessionID, next)
    await repository.notify(input.sessionID, next)
    return { title: 'Task tree selected', output: summarize(tree), metadata: { tree: tree.id } }
  })
}

export async function listTrees(
  repository: TimelineRepository,
  input: { sessionID: string },
): Promise<ToolResult> {
  const timeline = await readTimeline(repository.storage, input.sessionID)
  if (timeline.trees.length === 0) {
    return { title: 'Task trees', output: 'No task trees yet. Create one with timeline_tree action=start.' }
  }
  const lines = timeline.trees.map(tree => {
    const measure = measureTree(tree.tasks)
    const counts = countLeaves(tree.tasks)
    const marker = tree.id === timeline.selected ? '* ' : '  '
    return `${marker}${tree.id} · "${tree.title}" · ${counts.done}/${counts.total} · ${formatPercent(measure.progress)}%`
  })
  return { title: 'Task trees', output: lines.join('\n'), metadata: { selected: timeline.selected } }
}

export async function patchTree(
  repository: TimelineRepository,
  input: { sessionID: string; tree?: string; tasks: TaskPatch[] },
): Promise<ToolResult> {
  return withSessionLock(input.sessionID, async () => {
    const timeline = await readTimeline(repository.storage, input.sessionID)
    if (timeline.trees.length === 0) {
      throw new TreeError('No task tree exists. Call timeline_tree with action=start first.')
    }
    const tree = findTree(timeline, input.tree)
    if (!tree) throw new TreeError(`Unknown tree ${input.tree ?? timeline.selected ?? '(none)'}`)

    const at = now()
    const patched = patchTasks(tree.tasks, input.tasks, at)
    const tasks = recordHistory(tree.tasks, patched, at)
    const updated: Tree = { ...tree, tasks, updatedAt: at }
    const next: SessionTimeline = {
      ...timeline,
      trees: timeline.trees.map(item => (item.id === updated.id ? updated : item)),
      selected: updated.id,
    }
    await writeTimeline(repository.storage, input.sessionID, next)
    await repository.notify(input.sessionID, next)

    return {
      title: 'Task tree updated',
      output: summarize(updated),
      metadata: { tree: updated.id, taskCount: tasks.length },
    }
  })
}
