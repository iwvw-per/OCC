export const STATUSES = ['pending', 'active', 'paused', 'blocked', 'done', 'retired'] as const
export type Status = (typeof STATUSES)[number]

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const
export type Priority = (typeof PRIORITIES)[number]

export const MODES = ['serial', 'parallel'] as const
export type Mode = (typeof MODES)[number]

export const LIMITS = {
  treeTasks: 512,
  batchPatches: 32,
  treeTitleLength: 120,
  treeDescriptionLength: 320,
  taskTitleLength: 120,
  taskDescriptionLength: 320,
  noteLength: 400,
  detailsLength: 4000,
  idLength: 80,
  historyLength: 50,
  treesPerSession: 32,
  payloadBytes: 2 * 1024 * 1024,
  annotationsPerSession: 500,
  annotationTextLength: 2000,
  reportsPerSession: 400,
  reportSummaryLength: 800,
  replyTextLength: 2000,
} as const

export interface TaskRevision {
  at: number
  title: string
  description: string
  status: Status
  done: [number, number]
  note: string
  details: string
  priority: Priority | null
  progress: number
  previousProgress: number | null
  weight: number
}

export interface Task {
  id: string
  parent: string | null
  title: string
  description: string
  status: Status
  done: [number, number]
  timeShare: number
  remaining: number | null
  mode: Mode
  note: string
  details: string
  priority: Priority | null
  createdAt: number
  updatedAt: number
  history: TaskRevision[]
}

export interface TaskPatch {
  id: string
  parent?: string | null
  title?: string
  description?: string
  status?: Status
  done?: [number, number]
  timeShare?: number
  remaining?: number | null
  mode?: Mode
  note?: string
  details?: string
  priority?: Priority | null
  subtree?: boolean
}

export interface Tree {
  id: string
  sessionID: string
  title: string
  description: string
  tasks: Task[]
  createdAt: number
  updatedAt: number
}

export interface SessionTimeline {
  trees: Tree[]
  selected: string | null
  annotations?: Annotation[]
  reports?: IntervalReport[]
}

export interface AnnotationTarget {
  kind: 'tree' | 'task' | 'report'
  tree: string
  task?: string
  report?: string
}

export interface AnnotationControl {
  action: 'pause' | 'resume'
  /** 宿主何时处理这条请求:等待当前步骤结束,还是立即 */
  delivery: 'waiting' | 'unknown'
  /** 请求状态:待处理 / 已采纳 / 已过期 */
  state: 'requested' | 'applied' | 'superseded'
  at: number
}

export interface Annotation {
  id: string
  target: AnnotationTarget
  text: string
  createdAt: number
  reply: { text: string; createdAt: number } | null
  control?: AnnotationControl
}

/**
 * 一段被覆盖的工作时间片与其摘要。
 *
 * `level` 对应报告粒度(15 分钟 / 1 小时 / 4 小时…),`children` 指向上一次
 * 汇总来源,让「展开较粗的报告能看到它由哪些细报告构成」这条链路可追溯。
 */
export interface IntervalReport {
  id: string
  level: number
  start: number
  end: number
  createdAt?: number
  children: string[]
  source: 'model' | 'no-activity'
  toolCount: number
  covered: number
  summary: string
}

export interface TimelineView {
  trees: Tree[]
  selected: string | null
  annotations: Annotation[]
  reports: IntervalReport[]
}

export interface ProgressPart {
  fraction: number
  leaves: number
  titles: string[]
}

export interface ProgressParts {
  done: ProgressPart
  active: ProgressPart
  pending: ProgressPart
  blocked: ProgressPart
}

export interface Measure {
  progress: number
  remaining: number | null
  status: Status
  parts?: ProgressParts
}

export function isStatus(value: unknown): value is Status {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

export function isPriority(value: unknown): value is Priority {
  return typeof value === 'string' && (PRIORITIES as readonly string[]).includes(value)
}

export function isMode(value: unknown): value is Mode {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value)
}
