import { DEFAULT_CONFIG, normalizeConfig, validateConfig } from './config.ts'
import type { TimelineConfig } from './config.ts'
import { LIMITS, isPriority, isStatus } from './types.ts'
import type { Annotation, IntervalReport, SessionTimeline, Task, Tree } from './types.ts'

export interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan?(options: unknown): Promise<unknown>
}

export const KEY_PREFIX = 'timeline/session:'

export function storageKey(sessionID: string): string {
  return KEY_PREFIX + sessionID
}

/** 插件级配置与任何会话无关,单独一个键。 */
export const CONFIG_STORAGE_KEY = 'timeline/config'

export const NUDGE_PREFIX = 'timeline/nudge:'

export async function readNudge(storage: StorageLike, sessionID: string): Promise<string | null> {
  try {
    const value = await storage.get(NUDGE_PREFIX + sessionID)
    return typeof value === 'string' ? value : null
  } catch (error) {
    console.warn('[timeline] failed to read wrap-up nudge:', String(error))
    return null
  }
}

export async function writeNudge(storage: StorageLike, sessionID: string, signature: string): Promise<void> {
  await storage.set(NUDGE_PREFIX + sessionID, signature)
}

export async function clearNudge(storage: StorageLike, sessionID: string): Promise<void> {
  try {
    await storage.remove(NUDGE_PREFIX + sessionID)
  } catch (error) {
    console.warn('[timeline] failed to clear wrap-up nudge:', String(error))
  }
}

export async function readConfig(storage: StorageLike): Promise<TimelineConfig> {
  try {
    return normalizeConfig(await storage.get(CONFIG_STORAGE_KEY))
  } catch (error) {
    console.warn('[timeline] failed to read config, using defaults:', String(error))
    return { ...DEFAULT_CONFIG }
  }
}

export async function writeConfig(storage: StorageLike, config: TimelineConfig): Promise<void> {
  const invalid = validateConfig(config)
  if (invalid !== null) throw new Error(invalid)
  await storage.set(CONFIG_STORAGE_KEY, config)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeTask(raw: unknown): Task | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!id) return null
  const done = Array.isArray(raw.done) && raw.done.length === 2 ? raw.done : [0, 1]
  // 旧数据或手写数据可能带任意字符串:非法枚举值会让 deriveStatus 一路落到
  // pending、让 "P9" 静默参与优先级排序。两个已有校验函数直接挡掉。
  const status = isStatus(raw.status) ? raw.status : 'pending'
  return {
    id,
    parent: typeof raw.parent === 'string' ? raw.parent : null,
    title: typeof raw.title === 'string' ? raw.title : id,
    description: typeof raw.description === 'string' ? raw.description : '',
    status,
    done: [Number(done[0]) || 0, Number(done[1]) || 1] as [number, number],
    timeShare: typeof raw.timeShare === 'number' && raw.timeShare > 0 ? raw.timeShare : 1,
    remaining: typeof raw.remaining === 'number' ? raw.remaining : null,
    mode: raw.mode === 'parallel' ? 'parallel' : 'serial',
    note: typeof raw.note === 'string' ? raw.note : '',
    details: typeof raw.details === 'string' ? raw.details : '',
    priority: isPriority(raw.priority) ? raw.priority : null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    history: Array.isArray(raw.history) ? (raw.history as Task['history']) : [],
  }
}

function normalizeTree(raw: unknown): Tree | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!id) return null
  const tasks = Array.isArray(raw.tasks) ? raw.tasks.map(normalizeTask).filter((task): task is Task => task !== null) : []
  return {
    id,
    sessionID: typeof raw.sessionID === 'string' ? raw.sessionID : '',
    title: typeof raw.title === 'string' ? raw.title : id,
    description: typeof raw.description === 'string' ? raw.description : '',
    tasks,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
  }
}

function normalizeAnnotation(raw: unknown): Annotation | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!id) return null
  const targetRaw = isRecord(raw.target) ? raw.target : {}
  const kind = targetRaw.kind
  if (kind !== 'tree' && kind !== 'task' && kind !== 'report') return null
  const tree = typeof targetRaw.tree === 'string' ? targetRaw.tree : ''
  if (!tree) return null
  const replyRaw = isRecord(raw.reply) ? raw.reply : null
  const controlRaw = isRecord(raw.control) ? raw.control : null
  return {
    id,
    target: {
      kind,
      tree,
      ...(typeof targetRaw.task === 'string' ? { task: targetRaw.task } : {}),
      ...(typeof targetRaw.report === 'string' ? { report: targetRaw.report } : {}),
    },
    text: typeof raw.text === 'string' ? raw.text : '',
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    reply:
      replyRaw && typeof replyRaw.text === 'string'
        ? { text: replyRaw.text, createdAt: typeof replyRaw.createdAt === 'number' ? replyRaw.createdAt : 0 }
        : null,
    ...(controlRaw
      ? {
          control: {
            action: controlRaw.action === 'resume' ? ('resume' as const) : ('pause' as const),
            delivery: controlRaw.delivery === 'unknown' ? ('unknown' as const) : ('waiting' as const),
            state:
              controlRaw.state === 'applied'
                ? ('applied' as const)
                : controlRaw.state === 'superseded'
                  ? ('superseded' as const)
                  : ('requested' as const),
            at: typeof controlRaw.at === 'number' ? controlRaw.at : 0,
          },
        }
      : {}),
  }
}

function normalizeReport(raw: unknown): IntervalReport | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : ''
  const start = typeof raw.start === 'number' ? raw.start : NaN
  const end = typeof raw.end === 'number' ? raw.end : NaN
  if (!id || !Number.isFinite(start) || !Number.isFinite(end)) return null
  const level = typeof raw.level === 'number' ? raw.level : 0
  return {
    id,
    level: Math.max(0, Math.min(4, Math.round(level))),
    start,
    end,
    ...(typeof raw.createdAt === 'number' ? { createdAt: raw.createdAt } : {}),
    children: Array.isArray(raw.children) ? raw.children.filter((item): item is string => typeof item === 'string') : [],
    source: raw.source === 'no-activity' ? 'no-activity' : 'model',
    toolCount: typeof raw.toolCount === 'number' ? Math.max(0, raw.toolCount) : 0,
    covered: typeof raw.covered === 'number' ? Math.max(0, raw.covered) : 0,
    summary: typeof raw.summary === 'string' ? raw.summary : '',
  }
}

export function normalizeTimeline(raw: unknown): SessionTimeline {
  if (!isRecord(raw)) return { trees: [], selected: null }
  const trees = Array.isArray(raw.trees)
    ? raw.trees.map(normalizeTree).filter((tree): tree is Tree => tree !== null)
    : []
  const selected = typeof raw.selected === 'string' ? raw.selected : null
  const annotations = Array.isArray(raw.annotations)
    ? raw.annotations.map(normalizeAnnotation).filter((item): item is Annotation => item !== null)
    : []
  const reports = Array.isArray(raw.reports)
    ? raw.reports.map(normalizeReport).filter((item): item is IntervalReport => item !== null)
    : []
  return {
    trees,
    selected: selected !== null && trees.some(tree => tree.id === selected) ? selected : null,
    annotations,
    reports,
  }
}

export async function readTimeline(storage: StorageLike, sessionID: string): Promise<SessionTimeline> {
  try {
    const raw = await storage.get(storageKey(sessionID))
    return normalizeTimeline(raw)
  } catch (error) {
    console.warn('[timeline] failed to read stored timeline, starting empty:', String(error))
    return { trees: [], selected: null }
  }
}

export async function writeTimeline(
  storage: StorageLike,
  sessionID: string,
  timeline: SessionTimeline,
): Promise<void> {
  if (timeline.trees.length > LIMITS.treesPerSession) {
    throw new Error(`At most ${LIMITS.treesPerSession} trees per session (got ${timeline.trees.length})`)
  }
  for (const tree of timeline.trees) {
    if (tree.tasks.length > LIMITS.treeTasks) {
      throw new Error(`At most ${LIMITS.treeTasks} tasks per tree (got ${tree.tasks.length})`)
    }
  }
  const payload = JSON.stringify(timeline)
  const bytes = Buffer.byteLength(payload, 'utf8')
  if (bytes > LIMITS.payloadBytes) {
    throw new Error(`Timeline payload is limited to ${LIMITS.payloadBytes} bytes (got ${bytes})`)
  }
  await storage.set(storageKey(sessionID), timeline)
}

const sessionLocks = new Map<string, Promise<void>>()

export function withSessionLock<T>(sessionID: string, run: () => Promise<T>): Promise<T> {
  const previous = sessionLocks.get(sessionID) ?? Promise.resolve()
  const result = previous.then(run)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  sessionLocks.set(sessionID, tail)
  void tail.then(() => {
    if (sessionLocks.get(sessionID) === tail) sessionLocks.delete(sessionID)
  })
  return result
}

export async function removeTimeline(storage: StorageLike, sessionID: string): Promise<void> {
  try {
    await storage.remove(storageKey(sessionID))
  } catch (error) {
    console.warn('[timeline] failed to remove stored timeline:', String(error))
  }
}

export function findTree(timeline: SessionTimeline, treeID: string | null | undefined): Tree | undefined {
  if (!treeID) return timeline.trees.find(tree => tree.id === timeline.selected)
  return timeline.trees.find(tree => tree.id === treeID)
}
