// ============================================
// TimelinePanel — 右侧边栏的「时间线」标签页
// ============================================
//
// 与 DeepSeek Harness 的时间线面板对齐:
//   - 「任务树 / 报告」双标签(项目 Tabs 组件,underline 变体)
//   - 概览卡:百分比数字在进度条**前面**,分段条悬停可看各段构成
//   - 层级列表:嵌套 <ul> + 竖线/横线组成的分支引线,折叠带动画
//   - 点任务或报告进入详情页
//
// 交互反馈遵循项目约定:只用底色(hover/selected),不改文字色、不做几何变换。
// 已完成任务只降饱和、不加删除线。

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, ChevronRightIcon, CircleQuestionMarkIcon, PauseIcon, PlayIcon } from 'lucide-react'
import { Chip, Tabs, TabsList, TabsTrigger, Tooltip } from './ui'
import { TimelineDetail } from './TimelineDetail'
import { TimelineReportAxis } from './TimelineReportAxis'
import {
  annotateTimeline,
  completeTimelineTask,
  getSessionTimeline,
  requestTimelineControl,
  setTimelinePriority,
} from '../api/timeline'
import { PluginRpcError } from '../api/pluginRpc'
import { timelineStore, useTimeline } from '../store/timelineStore'
import { makeSessionKey, sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'
import {
  countTreeTasks,
  estimateRemainingMs,
  formatTreePercent,
  measureAllTasks,
  measureTaskTree,
  parentIds,
  pickTree,
} from '../features/workStatus/taskTreeProgress'
import type { ProgressPart, ProgressState } from '../features/workStatus/taskTreeProgress'
import { formatDuration } from '../features/workStatus/timelineFormat'
import type {
  TimelineAnnotationTarget,
  TimelinePriority,
  TimelineState,
  TimelineTask,
  TimelineTaskStatus,
  TimelineTree,
} from '../api/timeline'

export interface TimelinePanelProps {
  sessionId?: string | null
  serverId?: string
  isResizing?: boolean
}

const STATUS_TONE: Record<TimelineTaskStatus, 'neutral' | 'success' | 'danger' | 'warning' | 'info'> = {
  done: 'success',
  active: 'info',
  blocked: 'danger',
  paused: 'warning',
  pending: 'neutral',
  retired: 'neutral',
}

const PRIORITY_TONE: Record<string, 'neutral' | 'success' | 'danger' | 'warning' | 'info'> = {
  P0: 'danger',
  P1: 'warning',
  P2: 'info',
  P3: 'neutral',
}

/**
 * 分段进度条的四段配色。
 *
 * `blocked` 用斜纹而不是纯色块：红绿在高密度列表里唯一的区分手段是色相，
 * 色弱用户读不出「这一段被卡住了」。斜纹是形状差异，与色相无关。
 */
const PART_TONE: Record<ProgressState, string> = {
  done: 'bg-success-100',
  active: 'bg-info-100',
  blocked:
    'bg-danger-100 [background-image:repeating-linear-gradient(135deg,transparent,transparent_2px,rgb(0_0_0/0.18)_2px,rgb(0_0_0/0.18)_4px)]',
  pending: 'bg-fill-200',
}

/** 没有分段数据时的整条兜底配色，与 `PART_TONE` 同源。 */
const FALLBACK_TONE: Record<TimelineTaskStatus, string> = {
  done: PART_TONE.done,
  active: PART_TONE.active,
  blocked: PART_TONE.blocked,
  paused: PART_TONE.pending,
  pending: PART_TONE.pending,
  retired: PART_TONE.pending,
}

const PART_LABEL_KEY: Record<ProgressState, string> = {
  done: 'workStatus.timeline.status.done',
  active: 'workStatus.timeline.status.active',
  blocked: 'workStatus.timeline.status.blocked',
  pending: 'workStatus.timeline.status.pending',
}

function StatusChip({ status }: { status: TimelineTaskStatus }) {
  const { t } = useTranslation('chat')
  return (
    <Chip tone={STATUS_TONE[status]} size="xs">
      {t(`workStatus.timeline.status.${status}`)}
    </Chip>
  )
}

/**
 * 列表行首的状态点。
 *
 * 不用 `ui/StatusDot` 的 `running`:它内置 `animate-pulse`,树上几十个进行中
 * 任务同时呼吸会很吵。这里改成「实心 = 正在推进、空心描边 = 待办/暂停」,
 * 形状差异让色弱用户也能区分,不依赖色相。
 */
function TaskDot({ status }: { status: TimelineTaskStatus }) {
  const tone =
    status === 'active'
      ? 'border-info-100 bg-info-100'
      : status === 'blocked'
        ? 'border-warning-100 bg-warning-100'
        : 'border-text-500 bg-transparent'
  return <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full border', tone)} />
}

function PartBreakdown({ state, parts }: { state: ProgressState; parts: ProgressPart }) {
  const { t } = useTranslation('chat')
  if (parts.leaves === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-text-200">
        {t(PART_LABEL_KEY[state])} · {t('workStatus.timeline.partShare', {
          percent: (parts.fraction * 100).toFixed(1),
          count: parts.leaves,
        })}
      </span>
      <span className="flex flex-col gap-0.5 text-text-400">
        {parts.titles.slice(0, 5).map(title => (
          <span key={title} className="max-w-[260px] truncate">
            {title}
          </span>
        ))}
        {parts.leaves > 5 && <span>{t('workStatus.timeline.partMore', { count: parts.leaves - 5 })}</span>}
      </span>
    </div>
  )
}

function ProgressBar({
  value,
  parts,
  status,
  label,
  compact,
}: {
  value: number
  parts?: ReturnType<typeof measureTaskTree>['parts']
  status: TimelineTaskStatus
  label: string
  compact?: boolean
}) {
  const { t } = useTranslation('chat')
  const [hover, setHover] = useState<ProgressState | null>(null)
  const work = parts ? parts.done.fraction + parts.active.fraction : value
  const states: ProgressState[] = ['done', 'active', 'blocked', 'pending']
  const visible = parts ? states.filter(state => parts[state].fraction > 0) : []

  /**
   * 分段条只对「分段本身」做高亮与键盘选中。
   *
   * `compact` 的旧实现直接 `return bar`，行内进度条因此既拿不到 Tooltip、
   * 也吃不到返回值里的各段构成；分段悬停还会写进一个没人读的 state，
   * 每次划过都白白触发一次父组件重渲染。这里让 compact 只决定尺寸。
   */
  const bar = (
    <div
      className={cn(
        'relative flex min-w-0 overflow-hidden rounded-full bg-fill-100 outline-none',
        'focus-visible:ring-1 focus-visible:ring-accent-main-100',
        compact ? 'h-1 w-9 flex-none' : 'h-2 flex-1',
      )}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Number(formatTreePercent(value))}
      aria-valuetext={
        visible.length > 0
          ? visible.map(state => `${t(PART_LABEL_KEY[state])} ${formatTreePercent(parts![state].fraction)}%`).join('，')
          : `${formatTreePercent(value)}%`
      }
      tabIndex={parts ? 0 : undefined}
      onMouseLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={event => {
        if (!parts || visible.length === 0) return
        const index = hover ? visible.indexOf(hover) : -1
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          event.preventDefault()
          setHover(visible[(index + 1) % visible.length])
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          event.preventDefault()
          setHover(visible[(index - 1 + visible.length) % visible.length])
        } else if (event.key === 'Escape') {
          setHover(null)
        }
      }}
    >
      {parts ? (
        <>
          {visible.map(state => (
            <span
              key={state}
              data-part={state}
              className={cn(
                'h-full transition-[width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
                'first:rounded-l-full last:rounded-r-full',
                PART_TONE[state],
                'hover:relative hover:z-[1] hover:brightness-110',
                hover === state && 'relative z-[1] brightness-110',
              )}
              style={{ width: `${parts[state].fraction * 100}%` }}
              onMouseEnter={() => setHover(state)}
            />
          ))}
          {status === 'active' && work > 0 && (
            <span
              className="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-transparent via-white/25 to-transparent opacity-60"
              style={{ width: `${work * 100}%` }}
            />
          )}
        </>
      ) : (
        <span
          className={cn(
            'h-full rounded-full transition-[width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
            FALLBACK_TONE[status],
          )}
          style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
        />
      )}
    </div>
  )

  if (!parts) return bar

  const active = hover ? parts[hover] : undefined
  return (
    <Tooltip
      content={
        active ? (
          <PartBreakdown state={hover as ProgressState} parts={active} />
        ) : (
          <div className="flex flex-col gap-0.5 tabular-nums">
            {visible.map(state => (
              <span key={state}>
                {t(PART_LABEL_KEY[state])} · {formatTreePercent(parts[state].fraction)}%
              </span>
            ))}
          </div>
        )
      }
    >
      {bar}
    </Tooltip>
  )
}

function TaskRow({
  task,
  depth,
  hasChildren,
  expanded,
  onToggle,
  onOpen,
  progress,
  parts,
  status,
  children,
}: {
  task: TimelineTask
  depth: number
  hasChildren: boolean
  expanded: boolean
  onToggle: () => void
  onOpen: () => void
  progress: number
  parts: ReturnType<typeof measureTaskTree>['parts']
  status: TimelineTaskStatus
  children?: React.ReactNode
}) {
  const { t } = useTranslation('chat')
  const done = status === 'done'
  return (
    <li className="relative">
      {/* 行用 rowPress:只有按到主体按钮(data-row-main)才整行点亮,
          按折叠箭头或行内进度条不该让整行发光。 */}
      <div
        className={cn('group/row relative flex min-h-13 items-center gap-1.5 rounded-md py-0.5 pl-1 pr-1', interactive.rowPress)}
      >
        {depth > 0 && (
          <span aria-hidden="true" className="pointer-events-none absolute -left-3.5 w-3.5 border-t border-border-200" style={{ top: 26 }} />
        )}

        {hasChildren ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={t('workStatus.timeline.toggleChildren', { title: task.title })}
            className={cn(
              'flex h-7 w-5 shrink-0 items-center justify-center rounded text-text-400',
              interactive.subtle,
            )}
          >
            <ChevronRightIcon
              size={14}
              className={cn(
                'transition-transform duration-[160ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none',
                expanded && 'rotate-90',
              )}
            />
          </button>
        ) : (
          <span className="flex h-7 w-5 shrink-0 items-center justify-center">
            {done ? <CheckIcon size={14} className="text-success-100" /> : <TaskDot status={status} />}
          </span>
        )}

        <button type="button" onClick={onOpen} data-row-main className="min-w-0 flex-1 py-1 text-left">
          <span
            className={cn(
              'block truncate text-ui-sm',
              done ? 'text-text-300' : hasChildren ? 'font-medium text-text-100' : 'text-text-100',
            )}
          >
            {task.title}
          </span>
          <span className="mt-1 flex items-center gap-1.5">
            {(status === 'active' || status === 'blocked' || status === 'paused') && <StatusChip status={status} />}
            {task.priority && (
              <Chip tone={PRIORITY_TONE[task.priority] ?? 'neutral'} size="xs">
                {task.priority}
              </Chip>
            )}
            {task.note && <span className="min-w-0 truncate text-ui-xs text-text-500">{task.note}</span>}
          </span>
        </button>

        <span className="flex w-16 shrink-0 items-center justify-end gap-2">
          <ProgressBar value={progress} parts={parts} status={status} label={task.title} compact />
          <span className="w-[4.2ch] text-right text-ui-xs tabular-nums text-text-400">
            {formatTreePercent(progress, 0)}
            <span className="text-text-500">%</span>
          </span>
        </span>
      </div>

      {hasChildren && (
        <div
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none',
            expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
          )}
        >
          {/* 子列表用 border 侧边线当引线,不用绝对定位的 1px 竖条:
              border 会随内容高度自然延伸,折叠过渡期间不会露出游离的短线。 */}
          <ul className="relative ml-[11px] min-h-0 overflow-hidden border-l border-border-200/70 pl-3">
            {children}
          </ul>
        </div>
      )}
    </li>
  )
}

/** 递归铺出嵌套行,形成真正的树形分支。 */
function renderRows(
  parent: string | null,
  tasks: readonly TimelineTask[],
  parents: Set<string>,
  measures: Map<string, ReturnType<typeof measureTaskTree>>,
  collapsed: readonly string[],
  onToggle: (id: string) => void,
  onOpen: (id: string) => void,
  depth = 0,
): React.ReactNode {
  return tasks
    .filter(task => task.parent === parent && task.status !== 'retired')
    .map(task => {
      const measure = measures.get(task.id)
      if (!measure) return null
      const hasChildren = parents.has(task.id)
      const expanded = !collapsed.includes(task.id)
      return (
        <TaskRow
          key={task.id}
          task={task}
          depth={depth}
          hasChildren={hasChildren}
          expanded={expanded}
          onToggle={() => onToggle(task.id)}
          onOpen={() => onOpen(task.id)}
          progress={measure.progress}
          parts={measure.parts}
          status={measure.status}
        >
          {hasChildren && renderRows(task.id, tasks, parents, measures, collapsed, onToggle, onOpen, depth + 1)}
        </TaskRow>
      )
    })
}

type DetailTarget = { kind: 'task'; task: string } | { kind: 'report'; report: string } | null

export const TimelinePanel = memo(function TimelinePanel({ sessionId, serverId }: TimelinePanelProps) {
  const { t } = useTranslation('chat')
  // RightPanel 传进来的 sessionId 是 sessionKey(`${serverId}::${sessionId}`)。
  //
  // 必须从这个 key 里解析出服务器，而不是依赖 props.serverId：多个服务器并存时
  // baseUrl 取的是「活动服务器」，而认证取的是「这个会话所属服务器」，
  // 两者不一致就会发出「地址是 A、凭据是 B」的请求，服务端一律 401。
  const resolvedServerId = useMemo(
    () => (sessionId ? sessionKeyToServerId(sessionId) || serverId : serverId),
    [sessionId, serverId],
  )
  const rawSessionId = useMemo(() => (sessionId ? sessionKeyToSessionId(sessionId) : ''), [sessionId])
  const sessionKey = useMemo(
    () => (sessionId ? makeSessionKey(resolvedServerId ?? '', rawSessionId) : ''),
    [sessionId, resolvedServerId, rawSessionId],
  )
  const entry = useTimeline(sessionKey)
  const [tab, setTab] = useState<'tasks' | 'reports'>('tasks')
  const [collapsed, setCollapsed] = useState<Record<string, string[]>>({})
  const [selectedTree, setSelectedTree] = useState<string | null>(null)
  const [detail, setDetail] = useState<DetailTarget>(null)
  const [scale, setScale] = useState(2)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const apply = useCallback(
    (state: TimelineState) => {
      if (sessionKey) timelineStore.set(sessionKey, { state, available: true })
    },
    [sessionKey],
  )

  useEffect(() => {
    if (!sessionKey || !rawSessionId || timelineStore.get(sessionKey)) return
    let alive = true
    void (async () => {
      try {
        const state = await getSessionTimeline(rawSessionId, undefined, resolvedServerId)
        if (!alive) return
        timelineStore.set(sessionKey, {
          state: state ?? { trees: [], selected: null, annotations: [], reports: [] },
          available: true,
        })
      } catch (error) {
        if (!alive) return
        const unavailable = error instanceof PluginRpcError ? error.unavailable : false
        timelineStore.set(sessionKey, {
          state: { trees: [], selected: null, annotations: [], reports: [] },
          available: !unavailable,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })()
    return () => {
      alive = false
    }
  }, [sessionKey, rawSessionId, resolvedServerId])

  const trees = entry?.state.trees
  const annotations = entry?.state.annotations
  const reports = entry?.state.reports

  const tree: TimelineTree | null = useMemo(() => {
    if (!trees) return null
    if (selectedTree) {
      const found = trees.find(item => item.id === selectedTree)
      if (found) return found
    }
    return pickTree(trees, entry?.state.selected ?? null)
  }, [trees, selectedTree, entry?.state.selected])

  const measures = useMemo(() => (tree ? measureAllTasks(tree.tasks) : new Map()), [tree])
  const parents = useMemo(() => (tree ? parentIds(tree.tasks) : new Set<string>()), [tree])
  const overall = useMemo(() => (tree ? measureTaskTree(tree.tasks) : null), [tree])
  const counts = useMemo(() => (tree ? countTreeTasks(tree.tasks) : null), [tree])

  const working = overall?.status === 'active'
  useEffect(() => {
    if (!working && tab !== 'reports') return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [working, tab])

  const collapsedForTree = tree ? (collapsed[tree.id] ?? []) : []
  const toggle = (id: string) =>
    setCollapsed(prev => {
      if (!tree) return prev
      const current = prev[tree.id] ?? []
      return {
        ...prev,
        [tree.id]: current.includes(id) ? current.filter(item => item !== id) : [...current, id],
      }
    })
  const setAll = (collapse: boolean) =>
    setCollapsed(prev => (tree ? { ...prev, [tree.id]: collapse ? [...parents] : [] } : prev))

  /** 写操作统一入口:失败要在界面上说清楚,不能只打 console。返回是否成功。 */
  const run = async (action: () => Promise<{ view: TimelineState }>): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    setActionError(null)
    try {
      const result = await action()
      apply(result.view)
      return true
    } catch (error) {
      console.warn('[timeline] action failed:', error)
      setActionError(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  if (!entry) {
    return (
      <div className="flex h-full items-center justify-center text-ui-caption text-text-400">
        {t('workStatus.timeline.loading')}
      </div>
    )
  }

  if (!entry.available) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-ui-sm text-text-300">{t('workStatus.timeline.unavailableTitle')}</p>
        <p className="text-ui-caption text-text-500">{t('workStatus.timeline.unavailableHint')}</p>
        {entry.error && <p className="break-all font-mono text-ui-xs text-text-500">{entry.error}</p>}
      </div>
    )
  }

  const header = (
    <div className="flex h-10 shrink-0 items-center justify-between px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-ui-sm font-medium text-text-100">
          {t('workStatus.timeline.title', { defaultValue: '时间线' })}
        </span>
      </div>
      <span className="shrink-0 text-ui-xs text-text-500">{t('workStatus.timeline.guide')}</span>
    </div>
  )

  const tabs = (
    <Tabs
      value={tab}
      onValueChange={next => {
        setTab(next as 'tasks' | 'reports')
        setDetail(null)
      }}
      variant="underline"
      size="sm"
      className="shrink-0"
    >
      <TabsList className="gap-4 border-b border-border-200/30 px-3">
        <TabsTrigger value="tasks">
          {t('workStatus.timeline.tabTasks', { defaultValue: '任务树' })}
        </TabsTrigger>
        <TabsTrigger value="reports">
          <span className="flex items-center gap-1">
            {t('workStatus.timeline.tabReports', { defaultValue: '报告' })}
            {reports && reports.length > 0 && (
              <span className="rounded bg-fill-100 px-1 text-ui-xs tabular-nums text-text-400">{reports.length}</span>
            )}
          </span>
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )

  if (tab === 'reports') {
    const list = reports ?? []
    const anchor = list.reduce((latest, report) => Math.max(latest, report.end), now)
    const activeReport = detail?.kind === 'report' ? list.find(report => report.id === detail.report) : undefined
    return (
      <div data-timeline-panel className="flex h-full flex-col bg-bg-100">
        {header}
        {tabs}
        <div className="h-px shrink-0 bg-border-200/30" />
        {activeReport ? (
          <TimelineDetail
            tree={tree ?? emptyTreeFor(activeReport)}
            report={activeReport}
            annotations={annotations ?? []}
            now={now}
            onBack={() => setDetail(null)}
            onAnnotate={(target, text) =>
              run(() => annotateTimeline({ ...annotationInput(rawSessionId, target), text }, resolvedServerId))
            }
            busy={busy}
          error={actionError}
          />
        ) : (
          <div className="min-h-0 flex-1">
            <TimelineReportAxis
              reports={list}
              anchor={anchor}
              scale={scale}
              onScaleChange={setScale}
              onOpenReport={id => setDetail({ kind: 'report', report: id })}
            />
          </div>
        )}
      </div>
    )
  }

  if (!tree || !overall || !counts) {
    return (
      <div data-timeline-panel className="flex h-full flex-col bg-bg-100">
        {header}
        {tabs}
        <div className="h-px shrink-0 bg-border-200/30" />
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
          <p className="text-ui-sm text-text-300">{t('workStatus.timeline.emptyTitle')}</p>
          <p className="text-ui-caption text-text-500">{t('workStatus.timeline.emptyHint')}</p>
        </div>
      </div>
    )
  }

  const activeTask = detail?.kind === 'task' ? tree.tasks.find(item => item.id === detail.task) : undefined
  if (activeTask) {
    return (
      <div data-timeline-panel className="flex h-full flex-col bg-bg-100">
        <TimelineDetail
          tree={tree}
          task={activeTask}
          annotations={annotations ?? []}
            now={now}
          onBack={() => setDetail(null)}
          onAnnotate={(target, text) =>
            run(() => annotateTimeline({ ...annotationInput(rawSessionId, target), text }, resolvedServerId))
          }
          onComplete={task =>
            void run(() => completeTimelineTask({ sessionID: rawSessionId, tree: tree.id, task: task.id }, resolvedServerId))
          }
          onPriority={(task, priority: TimelinePriority | null) =>
            void run(() =>
              setTimelinePriority({ sessionID: rawSessionId, tree: tree.id, task: task.id, priority }, resolvedServerId),
            )
          }
          onControl={action =>
            void run(() =>
              requestTimelineControl(
                { sessionID: rawSessionId, tree: tree.id, task: activeTask.id, action },
                resolvedServerId,
              ),
            )
          }
          busy={busy}
          error={actionError}
        />
      </div>
    )
  }

  const lastUpdated = Math.max(tree.createdAt, ...tree.tasks.map(task => task.updatedAt))
  const observedAt = working ? now : lastUpdated
  const elapsed = Math.max(0, observedAt - tree.createdAt)
  const remaining = estimateRemainingMs(elapsed, overall.progress)
  const paused = overall.status === 'paused'

  return (
    <div data-timeline-panel className="flex h-full flex-col bg-bg-100">
      {header}
      {tabs}
      <div className="h-px shrink-0 bg-border-200/30" />

      <div className="shrink-0 px-3 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-ui-caption text-text-400">{tree.title}</span>
          <Tooltip content={t('workStatus.timeline.controlHint')}>
            <button
              type="button"
              onClick={() =>
                void run(() =>
                  requestTimelineControl(
                    { sessionID: rawSessionId, tree: tree.id, action: paused ? 'resume' : 'pause' },
                    resolvedServerId,
                  ),
                )
              }
              aria-label={paused ? t('workStatus.timeline.resumeTree') : t('workStatus.timeline.pauseTree')}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md',
                paused ? 'text-success-100' : 'text-warning-100',
                paused ? interactive.subtle : interactive.warning,
              )}
            >
              {paused ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
            </button>
          </Tooltip>
        </div>
      </div>

      {trees && trees.length > 1 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto px-3 pb-1 pt-1.5 oc-hide-scrollbar">
          {trees.map(item => {
            const active = item.id === tree.id
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                data-timeline-tree={item.id}
                onClick={() => setSelectedTree(item.id)}
                className={cn(
                  'max-w-[42%] shrink-0 truncate rounded px-1.5 py-0.5 text-ui-xs transition-colors duration-150',
                  active ? 'bg-selected text-text-100' : interactive.subtle + ' text-text-500',
                )}
              >
                {item.title}
              </button>
            )
          })}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4 pt-2 custom-scrollbar">
        <section className="rounded-lg border border-border-200/60 bg-bg-200/40 px-3.5 py-3">
          <div className="mb-3 flex items-start justify-between gap-3">
            <span className="text-ui-sm font-medium text-text-200">
              {t('workStatus.timeline.progress')}
            </span>
            <StatusChip status={overall.status} />
          </div>

          {actionError && (
            <p
              role="alert"
              className="mb-2.5 rounded-md bg-danger-100/10 px-2 py-1.5 text-ui-xs text-danger-100"
            >
              {t('workStatus.timeline.actionFailed', { message: actionError })}
            </p>
          )}

          <div className="flex items-center gap-3">
            <strong data-timeline-overall-percent className="shrink-0 text-ui-xl font-medium leading-none tracking-tight tabular-nums text-text-100">
              {formatTreePercent(overall.progress)}
              <span className="ml-0.5 text-ui-base font-normal text-text-500">%</span>
            </strong>
            <ProgressBar
              value={overall.progress}
              parts={overall.parts}
              status={overall.status}
              label={t('workStatus.timeline.progress')}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-ui-xs tabular-nums text-text-500">
            <span>
              <span data-timeline-leaves>{counts.done}/{counts.total}</span> {t('workStatus.timeline.leafTasks')}
            </span>
            <span className="flex items-center gap-2">
              <span>
                {t('workStatus.timeline.elapsed')} {formatDuration(elapsed)}
              </span>
              {working && remaining !== null && (
                <span className="flex items-center gap-0.5">
                  <span>
                    {t('workStatus.timeline.remaining')} ≈{formatDuration(remaining)}
                  </span>
                  <Tooltip content={t('workStatus.timeline.estimateHint')}>
                    <span className="inline-flex items-center text-text-500">
                      <CircleQuestionMarkIcon size={12} />
                    </span>
                  </Tooltip>
                </span>
              )}
            </span>
          </div>

          {parents.size > 0 && (
            <div className="mt-2.5 flex gap-1 border-t border-border-200/40 pt-2">
              <button
                type="button"
                onClick={() => setAll(false)}
                className={cn('rounded px-1.5 py-0.5 text-ui-xs text-text-500', interactive.subtle)}
              >
                {t('workStatus.timeline.expandAll')}
              </button>
              <button
                type="button"
                onClick={() => setAll(true)}
                className={cn('rounded px-1.5 py-0.5 text-ui-xs text-text-500', interactive.subtle)}
              >
                {t('workStatus.timeline.collapseAll')}
              </button>
            </div>
          )}
        </section>

        <ul className="mt-1.5 flex flex-col">
          {renderRows(null, tree.tasks, parents, measures, collapsedForTree, toggle, id =>
            setDetail({ kind: 'task', task: id }),
          )}
        </ul>
      </div>
    </div>
  )
})

/** 把详情页的批注目标拍平成 RPC 入参。 */
function annotationInput(sessionID: string, target: TimelineAnnotationTarget) {
  return {
    sessionID,
    tree: target.tree,
    ...(target.task ? { task: target.task } : {}),
    ...(target.report ? { report: target.report } : {}),
  }
}

/**
 * 只有报告、没有任务树时的占位树。
 *
 * 报告的批注目标挂在树上,但详情页只需要树 id 与标题做上下文,
 * 不该因为「这个会话还没建树」就让报告详情整块不可用。
 */
function emptyTreeFor(report: { id: string }): TimelineTree {
  return {
    id: `report-${report.id}`,
    sessionID: '',
    title: '',
    description: '',
    tasks: [],
    createdAt: 0,
    updatedAt: 0,
  }
}
