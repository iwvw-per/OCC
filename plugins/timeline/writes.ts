import { randomUUID } from 'node:crypto'
import { patchTasks, recordHistory, TreeError } from './tree.ts'
import { findTree, readTimeline, withSessionLock, writeTimeline } from './storage.ts'
import { LIMITS } from './types.ts'
import type {
  Annotation,
  AnnotationTarget,
  IntervalReport,
  SessionTimeline,
  Task,
  TimelineView,
  Tree,
} from './types.ts'
import type { TimelineRepository } from './tools.ts'

export interface WriteResult {
  output: string
  view: TimelineView
}

function now(): number {
  return Date.now()
}

/** 把存储态补成前端需要的完整视图(旧数据没有 annotations/reports)。 */
export function toView(timeline: SessionTimeline): TimelineView {
  return {
    trees: timeline.trees,
    selected: timeline.selected,
    annotations: timeline.annotations ?? [],
    reports: timeline.reports ?? [],
  }
}

function requireTree(timeline: SessionTimeline, treeID: string | undefined): Tree {
  const tree = findTree(timeline, treeID)
  if (!tree) throw new TreeError(`Unknown tree ${treeID ?? timeline.selected ?? '(none)'}`)
  return tree
}

function requireTask(tree: Tree, taskID: string | undefined): Task {
  if (!taskID) throw new TreeError('task id is required')
  const task = tree.tasks.find(item => item.id === taskID)
  if (!task) throw new TreeError(`Unknown task ${taskID}`)
  return task
}

/**
 * 读会话时间线，顺带挡掉空会话 ID。
 *
 * 空串会拼出 `timeline/session:` 这个 key：读写都成功，数据却落在错误位置，
 * 表面上看不出任何异常。RPC schema 的 `required` 只保证字段存在，不保证非空。
 */
async function load(repository: TimelineRepository, sessionID: string): Promise<SessionTimeline> {
  if (typeof sessionID !== 'string' || sessionID.trim() === '') {
    throw new TreeError('sessionID is required')
  }
  return readTimeline(repository.storage, sessionID)
}

async function persist(
  repository: TimelineRepository,
  sessionID: string,
  next: SessionTimeline,
): Promise<WriteResult> {
  await writeTimeline(repository.storage, sessionID, next)
  await repository.notify(sessionID, next)
  return { output: '', view: toView(next) }
}

/**
 * 用户对任务或整棵子树发出的暂停/恢复请求。
 *
 * 不直接改任务状态:状态是模型的领域,前端写入会和模型的下一步编辑打架。
 * 这里只记录一条带 `control` 的批注,由模型在下一步看到并处理。
 */
export async function requestControl(
  repository: TimelineRepository,
  input: { sessionID: string; tree?: string; task?: string; action: 'pause' | 'resume'; note?: string },
): Promise<WriteResult> {
  return withSessionLock(input.sessionID, async () => {
    const timeline = await load(repository, input.sessionID)
    const tree = requireTree(timeline, input.tree)
    if (input.task) requireTask(tree, input.task)

    const at = now()
    const target: AnnotationTarget = input.task
      ? { kind: 'task', tree: tree.id, task: input.task }
      : { kind: 'tree', tree: tree.id }
    const label = input.task ? tree.tasks.find(item => item.id === input.task)?.title ?? input.task : tree.title
    const verb = input.action === 'pause' ? '暂停' : '继续'
    const note = input.note?.trim() ?? ''
    if (note.length > LIMITS.annotationTextLength) {
      throw new TreeError(`note is longer than ${LIMITS.annotationTextLength} characters`)
    }

    const annotation: Annotation = {
      id: `ann-${randomUUID().slice(0, 8)}`,
      target,
      text: note || `请求${verb}「${label}」`,
      createdAt: at,
      reply: null,
      control: { action: input.action, delivery: 'waiting', state: 'requested', at },
    }

    const annotations = [...(timeline.annotations ?? []), annotation].slice(-LIMITS.annotationsPerSession)
    const result = await persist(repository, input.sessionID, { ...timeline, annotations })
    return { ...result, output: `Requested to ${input.action} "${label}".` }
  })
}

/**
 * 设置任务优先级。
 *
 * 与状态不同,优先级纯属用户的排程意图,前端可以直接落库;
 * 仍然写一条 change note,让模型知道排序被用户改过。
 */
export async function setPriority(
  repository: TimelineRepository,
  input: { sessionID: string; tree?: string; task: string; priority: 'P0' | 'P1' | 'P2' | 'P3' | null },
): Promise<WriteResult> {
  return withSessionLock(input.sessionID, async () => {
    const timeline = await load(repository, input.sessionID)
    const tree = requireTree(timeline, input.tree)
    const task = requireTask(tree, input.task)
    const label = input.priority === null ? '无' : input.priority

    const at = now()
    const patched = patchTasks(
      tree.tasks,
      [{ id: task.id, priority: input.priority, note: `用户将优先级设为 ${label}` }],
      at,
    )
    const tasks = recordHistory(tree.tasks, patched, at)
    const updated: Tree = { ...tree, tasks, updatedAt: at }
    const next: SessionTimeline = {
      ...timeline,
      trees: timeline.trees.map(item => (item.id === updated.id ? updated : item)),
    }
    const result = await persist(repository, input.sessionID, next)
    return { ...result, output: `Priority of "${task.title}" set to ${label}.` }
  })
}

/** 把任务标记完成(done 计数拉满)。 */
export async function completeTask(
  repository: TimelineRepository,
  input: { sessionID: string; tree?: string; task: string },
): Promise<WriteResult> {
  return withSessionLock(input.sessionID, async () => {
    const timeline = await load(repository, input.sessionID)
    const tree = requireTree(timeline, input.tree)
    const task = requireTask(tree, input.task)

    const at = now()
    const patched = patchTasks(
      tree.tasks,
      [{ id: task.id, status: 'done', done: [task.done[1], task.done[1]], note: '用户标记完成' }],
      at,
    )
    const tasks = recordHistory(tree.tasks, patched, at)
    const updated: Tree = { ...tree, tasks, updatedAt: at }
    const next: SessionTimeline = {
      ...timeline,
      trees: timeline.trees.map(item => (item.id === updated.id ? updated : item)),
    }
    const result = await persist(repository, input.sessionID, next)
    return { ...result, output: `Marked "${task.title}" done.` }
  })
}

/** 给任务树、任务或报告留下一条讨论。 */
export async function annotate(
  repository: TimelineRepository,
  input: {
    sessionID: string
    tree?: string
    task?: string
    report?: string
    text: string
  },
): Promise<WriteResult> {
  return withSessionLock(input.sessionID, async () => {
    const text = input.text.trim()
    if (!text) throw new TreeError('annotation text is required')
    if (text.length > LIMITS.annotationTextLength) {
      throw new TreeError(`Annotation is limited to ${LIMITS.annotationTextLength} characters`)
    }

    const timeline = await load(repository, input.sessionID)
    const tree = requireTree(timeline, input.tree)
    if (input.report) {
      const exists = (timeline.reports ?? []).some(report => report.id === input.report)
      if (!exists) throw new TreeError(`Unknown report ${input.report}`)
    } else if (input.task) {
      requireTask(tree, input.task)
    }

    const target: AnnotationTarget = input.report
      ? { kind: 'report', tree: tree.id, report: input.report }
      : input.task
        ? { kind: 'task', tree: tree.id, task: input.task }
        : { kind: 'tree', tree: tree.id }

    const annotation: Annotation = {
      id: `ann-${randomUUID().slice(0, 8)}`,
      target,
      text,
      createdAt: now(),
      reply: null,
    }
    const annotations = [...(timeline.annotations ?? []), annotation].slice(-LIMITS.annotationsPerSession)
    const result = await persist(repository, input.sessionID, { ...timeline, annotations })
    return { ...result, output: 'Annotation saved.' }
  })
}

/** 模型对用户讨论的回复。 */
export async function replyAnnotation(
  repository: TimelineRepository,
  input: { sessionID: string; annotation: string; text: string },
): Promise<WriteResult> {
  return withSessionLock(input.sessionID, async () => {
    const text = input.text.trim()
    if (!text) throw new TreeError('reply text is required')
    if (text.length > LIMITS.replyTextLength) {
      throw new TreeError(`Reply is limited to ${LIMITS.replyTextLength} characters`)
    }

    const timeline = await load(repository, input.sessionID)
    const annotations = timeline.annotations ?? []
    const found = annotations.find(item => item.id === input.annotation)
    if (!found) throw new TreeError(`Unknown annotation ${input.annotation}`)

    const next = annotations.map(item =>
      item.id === found.id ? { ...item, reply: { text, createdAt: now() } } : item,
    )
    const result = await persist(repository, input.sessionID, { ...timeline, annotations: next })
    return { ...result, output: 'Reply saved.' }
  })
}

/** 记录一段工作区间的报告。 */
export async function saveReport(
  repository: TimelineRepository,
  input: {
    sessionID: string
    level: number
    start: number
    end: number
    summary: string
    source?: 'model' | 'no-activity'
    toolCount?: number
    covered?: number
    children?: string[]
  },
): Promise<WriteResult> {
  return withSessionLock(input.sessionID, async () => {
    const summary = input.summary.trim()
    if (!summary) throw new TreeError('summary is required')
    if (summary.length > LIMITS.reportSummaryLength) {
      throw new TreeError(`Summary is limited to ${LIMITS.reportSummaryLength} characters`)
    }
    if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || input.end <= input.start) {
      throw new TreeError('report end must be after start')
    }
    const config = (await repository.config?.()) ?? null
    const levelCount = config?.reportPeriods.length ?? 5
    if (!Number.isInteger(input.level) || input.level < 0 || input.level >= levelCount) {
      throw new TreeError(
        `level must be an integer between 0 and ${levelCount - 1} (configured report levels)`,
      )
    }
    if (config !== null && !config.reportsEnabled) {
      throw new TreeError('interval reports are disabled in the timeline settings')
    }

    const timeline = await load(repository, input.sessionID)
    const reports = timeline.reports ?? []
    if (reports.length >= LIMITS.reportsPerSession) {
      throw new TreeError(`At most ${LIMITS.reportsPerSession} reports per session`)
    }

    const report: IntervalReport = {
      id: `rep-${randomUUID().slice(0, 8)}`,
      level: input.level,
      start: input.start,
      end: input.end,
      createdAt: now(),
      children: input.children ?? [],
      source: input.source ?? 'model',
      toolCount: Math.max(0, input.toolCount ?? 0),
      covered: Math.max(0, input.covered ?? 0),
      summary,
    }
    const result = await persist(repository, input.sessionID, { ...timeline, reports: [...reports, report] })
    return { ...result, output: `Report ${report.id} saved.` }
  })
}

/** 读取完整视图(树 + 批注 + 报告)。 */
export async function readView(repository: TimelineRepository, sessionID: string): Promise<TimelineView> {
  return toView(await readTimeline(repository.storage, sessionID))
}
