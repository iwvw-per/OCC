import { LIMITS, STATUSES, PRIORITIES, MODES } from './types.ts'
import type { Mode, Priority, Status, Task, TaskPatch, TaskRevision, Tree } from './types.ts'

export class TreeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TreeError'
  }
}

function requireText(value: string | undefined, field: string, max: number, required: boolean): string | undefined {
  if (value === undefined) {
    if (required) throw new TreeError(`${field} is required`)
    return undefined
  }
  const trimmed = value.trim()
  if (required && trimmed.length === 0) throw new TreeError(`${field} must not be empty`)
  if (trimmed.length > max) throw new TreeError(`${field} is limited to ${max} characters (got ${trimmed.length})`)
  return trimmed
}

function validateStatus(value: unknown): Status {
  if (typeof value !== 'string' || !(STATUSES as readonly string[]).includes(value)) {
    throw new TreeError(`status must be one of ${STATUSES.join(', ')}`)
  }
  return value as Status
}

function validatePriority(value: unknown): Priority | null {
  if (value === null) return null
  if (typeof value !== 'string' || !(PRIORITIES as readonly string[]).includes(value)) {
    throw new TreeError(`priority must be one of ${PRIORITIES.join(', ')}, or null`)
  }
  return value as Priority
}

function validateMode(value: unknown): Mode {
  if (typeof value !== 'string' || !(MODES as readonly string[]).includes(value)) {
    throw new TreeError(`mode must be one of ${MODES.join(', ')}`)
  }
  return value as Mode
}

function validateDone(value: unknown): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new TreeError('done must be [completed, total]')
  const [completed, total] = value
  if (typeof completed !== 'number' || !Number.isFinite(completed) || completed < 0) {
    throw new TreeError('done[0] must be a non-negative number')
  }
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) {
    throw new TreeError('done[1] must be a positive number')
  }
  if (completed > total) throw new TreeError('Completed units cannot exceed total units')
  return [completed, total]
}

function validateTimeShare(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TreeError('timeShare must be a positive number')
  }
  return value
}

function validateRemaining(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TreeError('remaining must be a non-negative number or null')
  }
  return value
}

function validateId(value: unknown): string {
  if (typeof value !== 'string') throw new TreeError('task id must be a string')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new TreeError('task id must not be empty')
  if (trimmed.length > LIMITS.idLength) {
    throw new TreeError(`task id is limited to ${LIMITS.idLength} characters (got ${trimmed.length})`)
  }
  return trimmed
}

function normalizePatch(raw: TaskPatch): TaskPatch {
  const patch: TaskPatch = { id: validateId(raw.id) }
  if (raw.parent !== undefined) patch.parent = raw.parent === null ? null : validateId(raw.parent)
  if (raw.title !== undefined) patch.title = requireText(raw.title, 'title', LIMITS.taskTitleLength, true)
  if (raw.description !== undefined) {
    patch.description = requireText(raw.description, 'description', LIMITS.taskDescriptionLength, false)
  }
  if (raw.status !== undefined) patch.status = validateStatus(raw.status)
  if (raw.done !== undefined) patch.done = validateDone(raw.done)
  if (raw.timeShare !== undefined) patch.timeShare = validateTimeShare(raw.timeShare)
  if (raw.remaining !== undefined) patch.remaining = validateRemaining(raw.remaining)
  if (raw.mode !== undefined) patch.mode = validateMode(raw.mode)
  if (raw.note !== undefined) patch.note = requireText(raw.note, 'note', LIMITS.noteLength, false)
  if (raw.details !== undefined) patch.details = requireText(raw.details, 'details', LIMITS.detailsLength, false)
  if (raw.priority !== undefined) patch.priority = validatePriority(raw.priority)
  if (raw.subtree !== undefined) patch.subtree = raw.subtree === true
  return patch
}

function changedFields(patch: TaskPatch): string[] {
  const tracked: Array<keyof TaskPatch> = ['status', 'done', 'parent', 'timeShare', 'remaining']
  return tracked.filter(field => patch[field] !== undefined)
}

function cyclesAt(tasks: Map<string, Task>, from: string): boolean {
  const seen = new Set<string>()
  let current: string | null = tasks.get(from)?.parent ?? null
  while (current !== null) {
    if (current === from) return true
    if (seen.has(current)) return true
    seen.add(current)
    current = tasks.get(current)?.parent ?? null
  }
  return false
}

export function patchTasks(
  previous: readonly Task[],
  input: readonly TaskPatch[],
  at: number,
  source: 'edit' | 'checkpoint' = 'edit',
): Task[] {
  if (!Array.isArray(input) || input.length === 0) throw new TreeError('tasks must be a non-empty array')
  if (input.length > LIMITS.batchPatches) {
    throw new TreeError(`At most ${LIMITS.batchPatches} task patches per call (got ${input.length})`)
  }

  const patches = input.map(normalizePatch)
  const tasks = new Map(previous.map(task => [task.id, task]))
  const seen = new Set<string>()

  for (const patch of patches) {
    if (seen.has(patch.id)) throw new TreeError(`Duplicate task ${patch.id}`)
    seen.add(patch.id)

    const before = tasks.get(patch.id)

    if (before === undefined) {
      if (patch.title === undefined) throw new TreeError(`New task ${patch.id} needs a title`)
    }

    if (patch.subtree === true && patch.status !== 'retired') {
      throw new TreeError('subtree:true requires status:"retired" to retire a branch')
    }

    const tracked = changedFields(patch)
    if (before !== undefined && tracked.length > 0 && !patch.note?.trim()) {
      throw new TreeError(
        `Task ${patch.id} needs a note explaining its change (changed: ${tracked.join(', ')})`,
      )
    }
    if (source === 'edit' && patch.status !== undefined && ['blocked', 'paused', 'retired'].includes(patch.status)) {
      if (!patch.note?.trim() && before?.status !== patch.status) {
        throw new TreeError(`Task ${patch.id} needs a reason to become ${patch.status}`)
      }
    }
    if (before?.status === 'retired' && patch.status === undefined) {
      throw new TreeError(`Restoring task ${patch.id} needs an explicit status`)
    }

    const done = patch.done ?? before?.done ?? [0, 1]
    if (done[0] > done[1]) throw new TreeError('Completed units cannot exceed total units')

    const status: Status =
      patch.status ??
      (patch.done === undefined
        ? (before?.status ?? 'pending')
        : done[0] === done[1]
          ? 'done'
          : done[0] > 0
            ? 'active'
            : 'pending')

    const parent = patch.parent === undefined ? (before?.parent ?? null) : patch.parent
    if (parent !== null && !tasks.has(parent) && !seen.has(parent)) {
      throw new TreeError(`Unknown parent ${parent} for task ${patch.id}`)
    }

    const next: Task = {
      id: patch.id,
      parent,
      title: patch.title ?? before?.title ?? '',
      description: patch.description ?? before?.description ?? '',
      status,
      done: status === 'done' ? [done[1], done[1]] : done,
      timeShare: patch.timeShare ?? before?.timeShare ?? 1,
      remaining: status === 'done' ? 0 : patch.remaining === undefined ? (before?.remaining ?? null) : patch.remaining,
      mode: patch.mode ?? before?.mode ?? 'serial',
      note: patch.note ?? before?.note ?? '',
      details: patch.details ?? before?.details ?? '',
      priority: patch.priority !== undefined ? patch.priority : (before?.priority ?? null),
      createdAt: before?.createdAt ?? at,
      updatedAt: at,
      history: before?.history ?? [],
    }

    if (status === 'pending' && next.done[0] !== 0) {
      throw new TreeError(`Pending task ${patch.id} cannot have completed units`)
    }
    if (status === 'done' && patch.remaining !== undefined && patch.remaining !== 0) {
      throw new TreeError(`Done task ${patch.id} has no remaining work`)
    }

    tasks.set(patch.id, next)
  }

  if (tasks.size > LIMITS.treeTasks) {
    throw new TreeError(`At most ${LIMITS.treeTasks} tasks per tree (got ${tasks.size})`)
  }

  for (const task of tasks.values()) {
    if (task.parent !== null && !tasks.has(task.parent)) {
      throw new TreeError(`Task ${task.id} has unknown parent ${task.parent}`)
    }
    if (cyclesAt(tasks, task.id)) throw new TreeError('Task tree contains a cycle')
  }

  if (patches.some(patch => patch.subtree === true && patch.status === 'retired')) {
    const retired = new Set(patches.filter(patch => patch.subtree === true).map(patch => patch.id))
    for (const branch of retired) {
      let changed = true
      while (changed) {
        changed = false
        for (const task of tasks.values()) {
          if (task.parent !== null && retired.has(task.parent) && !retired.has(task.id)) {
            retired.add(task.id)
            changed = true
          }
        }
      }
    }
    for (const id of retired) {
      const task = tasks.get(id)
      if (task && task.status !== 'retired') {
        tasks.set(id, { ...task, status: 'retired', updatedAt: at })
      }
    }
  }

  return [...tasks.values()]
}

export function recordHistory(previous: readonly Task[], next: readonly Task[], at: number): Task[] {
  const before = new Map(previous.map(task => [task.id, task]))
  return next.map(task => {
    const prior = before.get(task.id)
    if (prior === undefined) return task
    if (
      prior.title === task.title &&
      prior.description === task.description &&
      prior.status === task.status &&
      prior.done[0] === task.done[0] &&
      prior.done[1] === task.done[1] &&
      prior.note === task.note &&
      prior.details === task.details &&
      prior.priority === task.priority
    ) {
      return task
    }
    const revision: TaskRevision = {
      at,
      title: task.title,
      description: task.description,
      status: task.status,
      done: task.done,
      note: task.note,
      details: task.details,
      priority: task.priority,
      progress: task.status === 'done' ? 1 : task.done[1] > 0 ? task.done[0] / task.done[1] : 0,
      previousProgress: prior.status === 'done' ? 1 : prior.done[1] > 0 ? prior.done[0] / prior.done[1] : 0,
      weight: task.timeShare,
    }
    const history = [...task.history, revision].slice(-LIMITS.historyLength)
    return { ...task, history }
  })
}

export function createTree(args: {
  id: string
  sessionID: string
  title: string
  description: string
  at: number
}): Tree {
  const title = requireText(args.title, 'tree title', LIMITS.treeTitleLength, true) as string
  const description = requireText(args.description, 'tree description', LIMITS.treeDescriptionLength, false) ?? ''
  return {
    id: args.id,
    sessionID: args.sessionID,
    title,
    description,
    tasks: [],
    createdAt: args.at,
    updatedAt: args.at,
  }
}

export function leafTasks(tasks: readonly Task[]): Task[] {
  const parents = new Set(tasks.filter(task => task.status !== 'retired').map(task => task.parent))
  return tasks.filter(task => task.status !== 'retired' && !parents.has(task.id))
}

export function unfinishedTopLevel(tasks: readonly Task[], limit = 12): Task[] {
  const visible = tasks.filter(task => task.status !== 'retired')
  const parents = new Set(visible.map(task => task.parent))
  return visible
    .filter(task => task.parent === null || !parents.has(task.parent))
    .filter(task => task.status !== 'done')
    .sort((left, right) => (left.priority ?? 'P4').localeCompare(right.priority ?? 'P4'))
    .slice(0, limit)
}

export function priorityLabel(task: Task): string {
  return task.priority ?? 'P4'
}
