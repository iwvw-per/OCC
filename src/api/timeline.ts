// ============================================
// timeline — 任务树的统一前端 facade
// ============================================
//
// 读写按 serverId 分派到 harness adapter：
//   - OpenCode：`opencode.timeline` 插件 RPC（POST /api/rpc/timeline/*）
//   - mcode：bridge 的 `/minimax-desktop/api/v1/timeline/*` 路由
//
// 老服务端 / 插件未启用 / bridge 缺路由时抛 `PluginRpcError`（`unavailable === true`），
// 调用方必须自己降级，否则会让整块面板报错。

import { PluginRpcError } from './pluginRpc'
import { getHarness } from './harness/registry'
import type { HarnessTimelineCapability } from './harness/types'

/**
 * 插件 RPC 的注册 id。
 *
 * 注意:这不是插件的 `id`(`opencode.timeline`)。`ctx.rpc.register({ id })` 里的
 * `id` 决定 URL 段(`/api/rpc/<rpcID>/<method>`)和事件前缀(`rpc.<rpcID>.<event>`),
 * 而插件目录里 `rpc.ts` 用的是短名 `timeline` —— 实测 `/api/rpc/opencode.timeline/get`
 * 返回 400,`/api/rpc/timeline/get` 才是 200。
 */
export const TIMELINE_RPC_ID = 'timeline'

export type TimelineTaskStatus = 'pending' | 'active' | 'paused' | 'blocked' | 'done' | 'retired'

export type TimelinePriority = 'P0' | 'P1' | 'P2' | 'P3'

export interface TimelineHistoryEntry {
  at: number
  title?: string
  description?: string
  status?: TimelineTaskStatus
  done?: [number, number]
  note: string
  details?: string
  priority?: TimelinePriority | null
  progress?: number
  previousProgress?: number | null
  weight?: number
  from?: TimelineTaskStatus | null
  to?: TimelineTaskStatus
}

export interface TimelineTask {
  id: string
  parent: string | null
  title: string
  description: string
  status: TimelineTaskStatus
  done: [number, number]
  timeShare: number
  remaining: number | null
  mode: 'serial' | 'parallel'
  note: string
  details: string
  priority: TimelinePriority | null
  createdAt: number
  updatedAt: number
  history: TimelineHistoryEntry[]
}

export interface TimelineTree {
  id: string
  sessionID: string
  title: string
  description: string
  tasks: TimelineTask[]
  createdAt: number
  updatedAt: number
}

export interface TimelineAnnotationTarget {
  kind: 'tree' | 'task' | 'report'
  tree: string
  task?: string
  report?: string
}

export interface TimelineAnnotationControl {
  action: 'pause' | 'resume'
  delivery: 'waiting' | 'unknown'
  state: 'requested' | 'applied' | 'superseded'
  at: number
}

export interface TimelineAnnotation {
  id: string
  target: TimelineAnnotationTarget
  text: string
  createdAt: number
  reply: { text: string; createdAt: number } | null
  control?: TimelineAnnotationControl
}

export interface TimelineReport {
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

export interface TimelineState {
  trees: TimelineTree[]
  selected: string | null
  annotations: TimelineAnnotation[]
  reports: TimelineReport[]
}

/** 写方法统一返回新视图,前端直接替换缓存即可。 */
export interface TimelineWriteResult {
  output: string
  view: TimelineState
}

const STATUSES: readonly TimelineTaskStatus[] = ['pending', 'active', 'paused', 'blocked', 'done', 'retired']
const PRIORITIES: readonly TimelinePriority[] = ['P0', 'P1', 'P2', 'P3']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeTask(raw: unknown): TimelineTask | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id)
  if (!id) return null
  const status = STATUSES.includes(raw.status as TimelineTaskStatus) ? (raw.status as TimelineTaskStatus) : 'pending'
  const doneRaw = Array.isArray(raw.done) ? raw.done : []
  const done: [number, number] = [
    Number(doneRaw[0]) || 0,
    Number(doneRaw[1]) || 1,
  ]
  const history = Array.isArray(raw.history)
    ? raw.history.filter(isRecord).map(entry => ({
        at: Number(entry.at) || 0,
        note: str(entry.note),
        ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
        ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
        ...(STATUSES.includes(entry.status as TimelineTaskStatus)
          ? { status: entry.status as TimelineTaskStatus }
          : {}),
        ...(Array.isArray(entry.done) && entry.done.length === 2
          ? { done: [Number(entry.done[0]) || 0, Number(entry.done[1]) || 1] as [number, number] }
          : {}),
        ...(typeof entry.details === 'string' ? { details: entry.details } : {}),
        ...(PRIORITIES.includes(entry.priority as TimelinePriority)
          ? { priority: entry.priority as TimelinePriority }
          : {}),
        ...(typeof entry.progress === 'number' ? { progress: entry.progress } : {}),
        ...(typeof entry.previousProgress === 'number' ? { previousProgress: entry.previousProgress } : {}),
        ...(typeof entry.weight === 'number' ? { weight: entry.weight } : {}),
        ...(STATUSES.includes(entry.from as TimelineTaskStatus) ? { from: entry.from as TimelineTaskStatus } : {}),
        ...(STATUSES.includes(entry.to as TimelineTaskStatus) ? { to: entry.to as TimelineTaskStatus } : {}),
      }))
    : []
  return {
    id,
    parent: typeof raw.parent === 'string' ? raw.parent : null,
    title: str(raw.title, id),
    description: str(raw.description),
    status,
    done,
    timeShare: typeof raw.timeShare === 'number' && raw.timeShare > 0 ? raw.timeShare : 1,
    remaining: numOrNull(raw.remaining),
    mode: raw.mode === 'parallel' ? 'parallel' : 'serial',
    note: str(raw.note),
    details: str(raw.details),
    priority: PRIORITIES.includes(raw.priority as TimelinePriority) ? (raw.priority as TimelinePriority) : null,
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    history,
  }
}

function normalizeTree(raw: unknown): TimelineTree | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id)
  if (!id) return null
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.map(normalizeTask).filter((task): task is TimelineTask => task !== null)
    : []
  return {
    id,
    sessionID: str(raw.sessionID),
    title: str(raw.title, id),
    description: str(raw.description),
    tasks,
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
  }
}

function normalizeAnnotation(raw: unknown): TimelineAnnotation | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id)
  if (!id) return null
  const targetRaw = isRecord(raw.target) ? raw.target : {}
  const kind = targetRaw.kind
  if (kind !== 'tree' && kind !== 'task' && kind !== 'report') return null
  const tree = str(targetRaw.tree)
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
    text: str(raw.text),
    createdAt: Number(raw.createdAt) || 0,
    reply: replyRaw ? { text: str(replyRaw.text), createdAt: Number(replyRaw.createdAt) || 0 } : null,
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
            at: Number(controlRaw.at) || 0,
          },
        }
      : {}),
  }
}

function normalizeReport(raw: unknown): TimelineReport | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id)
  const start = numOrNull(raw.start)
  const end = numOrNull(raw.end)
  if (!id || start === null || end === null) return null
  return {
    id,
    level: Math.max(0, Math.min(4, Math.round(Number(raw.level) || 0))),
    start,
    end,
    ...(numOrNull(raw.createdAt) !== null ? { createdAt: Number(raw.createdAt) } : {}),
    children: Array.isArray(raw.children) ? raw.children.filter((item): item is string => typeof item === 'string') : [],
    source: raw.source === 'no-activity' ? 'no-activity' : 'model',
    toolCount: Math.max(0, Number(raw.toolCount) || 0),
    covered: Math.max(0, Number(raw.covered) || 0),
    summary: str(raw.summary),
  }
}

/**
 * 把 RPC / 事件里的宽松 JSON 收敛成前端类型。
 *
 * 服务端是 `Schema.Struct` 校验过的,但跨版本时字段可能缺失或新增;
 * 这里做一次防御性归一,保证 UI 不会因为 `done` 不是数组而崩。
 */
export function normalizeTimelineState(raw: unknown): TimelineState {
  if (!isRecord(raw)) return { trees: [], selected: null, annotations: [], reports: [] }
  const trees = Array.isArray(raw.trees)
    ? raw.trees.map(normalizeTree).filter((tree): tree is TimelineTree => tree !== null)
    : []
  const selectedRaw = str(raw.selected)
  const selected = trees.some(tree => tree.id === selectedRaw) ? selectedRaw : null
  const annotations = Array.isArray(raw.annotations)
    ? raw.annotations.map(normalizeAnnotation).filter((item): item is TimelineAnnotation => item !== null)
    : []
  const reports = Array.isArray(raw.reports)
    ? raw.reports.map(normalizeReport).filter((item): item is TimelineReport => item !== null)
    : []
  return { trees, selected, annotations, reports }
}

function requireTimeline(serverId?: string): HarnessTimelineCapability {
  const adapter = getHarness(serverId)
  if (!adapter.capabilities.timeline || !adapter.timeline) {
    throw new PluginRpcError('timeline is not available for this server', 404, true)
  }
  return adapter.timeline
}

/**
 * 统一分派入口。
 *
 * 把不同 harness 的「能力不可用」错误收敛成 `PluginRpcError(unavailable=true)`，
 * UI 的可用性判断和降级逻辑保持原样（只有真正不可用才标记 available=false）。
 */
export function isTimelineUnavailableError(error: unknown): boolean {
  if (error instanceof PluginRpcError) return error.unavailable
  const status =
    error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number'
      ? (error as { status: number }).status
      : 0
  if (status === 404 || status === 400 || status === 403) return true
  const message = error instanceof Error ? error.message : ''
  // mcode bridge 缺少 plugins/timeline 或启动参数没有 --data-dir 时返回 500，
  // 语义同样是「时间线未安装/未配置」，不能当成瞬时网络错误让面板一直转圈。
  return status === 500 && /timeline (core not found|store unavailable|route not found)/i.test(message)
}

async function runTimeline<T>(
  serverId: string | undefined,
  run: (capability: HarnessTimelineCapability) => Promise<T>,
): Promise<T> {
  const capability = requireTimeline(serverId)
  try {
    return await run(capability)
  } catch (error) {
    if (isTimelineUnavailableError(error)) {
      const status =
        error instanceof PluginRpcError
          ? error.status
          : error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number'
            ? (error as { status: number }).status
            : 0
      throw new PluginRpcError(error instanceof Error ? error.message : 'timeline unavailable', status, true)
    }
    throw error
  }
}

/** 读取会话的任务树。返回 `null` 表示能力在线但该会话还没有树。 */
export async function getSessionTimeline(
  sessionID: string,
  directory?: string,
  serverId?: string,
): Promise<TimelineState | null> {
  const output = await runTimeline(serverId, capability =>
    capability.get(serverId, { sessionID, directory }),
  )
  return output ? normalizeTimelineState(output) : null
}

export type TimelineLanguage = 'ui' | 'en' | 'zh'

export interface TimelineConfig {
  language: TimelineLanguage
  progressDecimals: 0 | 1 | 2
  segmentedProgress: boolean
  autoOpenSidebar: boolean
  reminderIterations: number
  taskPrompt: string
  reportsEnabled: boolean
  reportPeriods: number[]
  levelPrompts: string[]
}

export const DEFAULT_TIMELINE_CONFIG: TimelineConfig = {
  language: 'ui',
  progressDecimals: 1,
  segmentedProgress: true,
  autoOpenSidebar: false,
  reminderIterations: 8,
  taskPrompt: '',
  reportsEnabled: true,
  reportPeriods: [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000],
  levelPrompts: [],
}

export const REPORT_LEVEL_LIMITS = {
  maxLevels: 5,
  minPeriodMs: 60_000,
  maxPeriodMs: 86_400_000,
} as const

/** 把毫秒压成 `15m` / `1h` 这类紧凑标签。 */
export function formatReportPeriod(ms: number): string {
  if (ms >= 86_400_000) return `${Number((ms / 86_400_000).toFixed(2))}d`
  if (ms >= 3_600_000) return `${Number((ms / 3_600_000).toFixed(2))}h`
  if (ms >= 60_000) return `${Number((ms / 60_000).toFixed(2))}m`
  return `${Number((ms / 1000).toFixed(2))}s`
}

const CONFIG_LANGUAGES: readonly string[] = ['ui', 'en', 'zh']
const CONFIG_PRECISIONS: readonly number[] = [0, 1, 2]

/** 把插件返回的配置收成可用结构,逐字段回落避免旧版本缺字段时整份失效。 */
export function normalizeTimelineConfig(raw: unknown): TimelineConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_TIMELINE_CONFIG }
  const value = raw as Record<string, unknown>
  return {
    language:
      typeof value.language === 'string' && CONFIG_LANGUAGES.includes(value.language)
        ? (value.language as TimelineLanguage)
        : DEFAULT_TIMELINE_CONFIG.language,
    progressDecimals:
      typeof value.progressDecimals === 'number' && CONFIG_PRECISIONS.includes(value.progressDecimals)
        ? (value.progressDecimals as 0 | 1 | 2)
        : DEFAULT_TIMELINE_CONFIG.progressDecimals,
    segmentedProgress:
      typeof value.segmentedProgress === 'boolean'
        ? value.segmentedProgress
        : DEFAULT_TIMELINE_CONFIG.segmentedProgress,
    autoOpenSidebar:
      typeof value.autoOpenSidebar === 'boolean'
        ? value.autoOpenSidebar
        : DEFAULT_TIMELINE_CONFIG.autoOpenSidebar,
    reminderIterations:
      typeof value.reminderIterations === 'number' && value.reminderIterations >= 0
        ? value.reminderIterations
        : DEFAULT_TIMELINE_CONFIG.reminderIterations,
    taskPrompt:
      typeof value.taskPrompt === 'string' ? value.taskPrompt : DEFAULT_TIMELINE_CONFIG.taskPrompt,
    reportsEnabled:
      typeof value.reportsEnabled === 'boolean'
        ? value.reportsEnabled
        : DEFAULT_TIMELINE_CONFIG.reportsEnabled,
    reportPeriods:
      Array.isArray(value.reportPeriods) && value.reportPeriods.length > 0
        ? value.reportPeriods.filter((item): item is number => typeof item === 'number')
        : DEFAULT_TIMELINE_CONFIG.reportPeriods,
    levelPrompts: Array.isArray(value.levelPrompts)
      ? value.levelPrompts.filter((item): item is string => typeof item === 'string')
      : [],
  }
}

export async function getTimelineConfig(serverId?: string): Promise<TimelineConfig> {
  const output = await runTimeline(serverId, capability => capability.configGet(serverId))
  return normalizeTimelineConfig(output)
}

export async function setTimelineConfig(config: TimelineConfig, serverId?: string): Promise<TimelineConfig> {
  const output = await runTimeline(serverId, capability => capability.configSet(serverId, config))
  return normalizeTimelineConfig(output)
}

function normalizeWriteResult(output: TimelineWriteResult): TimelineWriteResult {
  return { output: typeof output.output === 'string' ? output.output : '', view: normalizeTimelineState(output.view) }
}

/** 请求暂停/恢复整棵树或单个任务(由模型在下一步处理)。 */
export async function requestTimelineControl(
  input: { sessionID: string; tree: string; task?: string; action: 'pause' | 'resume'; note?: string },
  serverId?: string,
): Promise<TimelineWriteResult> {
  const output = await runTimeline(serverId, capability => capability.control(serverId, input))
  return normalizeWriteResult(output)
}

/** 设置任务优先级(直接落库)。 */
export async function setTimelinePriority(
  input: { sessionID: string; tree: string; task: string; priority: TimelinePriority | null },
  serverId?: string,
): Promise<TimelineWriteResult> {
  const output = await runTimeline(serverId, capability => capability.priority(serverId, input))
  return normalizeWriteResult(output)
}

/** 标记任务完成。 */
export async function completeTimelineTask(
  input: { sessionID: string; tree: string; task: string },
  serverId?: string,
): Promise<TimelineWriteResult> {
  const output = await runTimeline(serverId, capability => capability.complete(serverId, input))
  return normalizeWriteResult(output)
}

/** 给树、任务或报告留一条讨论。 */
export async function annotateTimeline(
  input: { sessionID: string; tree: string; task?: string; report?: string; text: string },
  serverId?: string,
): Promise<TimelineWriteResult> {
  const output = await runTimeline(serverId, capability => capability.annotate(serverId, input))
  return normalizeWriteResult(output)
}
