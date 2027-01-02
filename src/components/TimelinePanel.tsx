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

import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleQuestionMarkIcon,
  Copy as CopyIcon,
  ListTree as ListTreeIcon,
  PauseIcon,
  PlayIcon,
  Settings as SettingsIcon,
} from 'lucide-react'
import { Button, Chip, DropdownMenu, Popover, PopoverContent, PopoverTrigger, Tabs, TabsList, TabsTrigger, Tooltip } from './ui'
import { TimelineDetail } from './TimelineDetail'
import { TimelineSettings } from './TimelineSettings'
import { TimelineReportAxis } from './TimelineReportAxis'
import {
  annotateTimeline,
  completeTimelineTask,
  DEFAULT_TIMELINE_CONFIG,
  getSessionTimeline,
  getTimelineConfig,
  requestTimelineControl,
  setTimelinePriority,
} from '../api/timeline'
import type { TimelineConfig } from '../api/timeline'
import { PluginRpcError } from '../api/pluginRpc'
import { getHarnessId } from '../api/harness/registry'
import type { HarnessId } from '../api/harness/types'
import { timelineStore, useTimeline } from '../store/timelineStore'
import { makeSessionKey, sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'
import { cn } from '../utils/cn'
import { clipboardErrorHandler, copyTextToClipboard } from '../utils'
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
import type { ProgressState } from '../features/workStatus/taskTreeProgress'
import { PART_TONE, PROGRESS_FILL_CLASS } from '../features/workStatus/progressTone'
import { PRIORITY_TONE } from '../features/workStatus/priorityTone'
import { ProgressPartBreakdown } from '../features/workStatus/ProgressPartBreakdown'
import { PART_LABEL_KEY } from '../features/workStatus/progressLabels'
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

/** 面板级配置向下传递:行、概览、下拉都要用到小数位数与分段开关。 */
const ConfigContext = createContext<TimelineConfig>(DEFAULT_TIMELINE_CONFIG)
const usePanelConfig = () => useContext(ConfigContext)

const STATUS_TONE: Record<TimelineTaskStatus, 'neutral' | 'success' | 'danger' | 'warning' | 'info'> = {
  done: 'success',
  active: 'info',
  blocked: 'danger',
  paused: 'warning',
  pending: 'neutral',
  retired: 'neutral',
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

function StatusChip({ status, className }: { status: TimelineTaskStatus; className?: string }) {
  const { t } = useTranslation('chat')
  return (
    <Chip tone={STATUS_TONE[status]} size="xs" className={className}>
      {t(`workStatus.timeline.status.${status}`)}
    </Chip>
  )
}

function TimelineInstallGuide({ harness }: { harness: HarnessId }) {
  const { t } = useTranslation('chat')
  const prompt = t(
    harness === 'mcode' ? 'workStatus.timeline.mcodeInstallPrompt' : 'workStatus.timeline.installPrompt',
  )
  const [copied, setCopied] = useState(false)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
    }
  }, [])

  const handleCopy = useCallback(async () => {
    try {
      await copyTextToClipboard(prompt)
      setCopied(true)
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
      timeoutRef.current = setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      clipboardErrorHandler('copy timeline install prompt', error)
    }
  }, [prompt])

  return (
    <div className="mt-2 w-full max-w-md rounded-xl border border-edge-muted/80 bg-card/50 p-2.5 text-left shadow-inset-highlight">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui-caption text-text-400">{t('workStatus.timeline.installPromptLabel')}</span>
        <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          {copied ? t('workStatus.timeline.installPromptCopied') : t('workStatus.timeline.installPromptCopy')}
        </Button>
      </div>
      <p className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-edge-muted/60 bg-bg-200/35 px-2 py-1.5 font-mono text-ui-xs leading-relaxed text-text-300">
        {prompt}
      </p>
    </div>
  )
}

/**
 * 任务树下拉。
 *
 * 会话里可能有多棵树,平铺成一排标签会把侧栏横向撑满、还各占一行高度。
 * 收进下拉后无论几棵都只占一行,完整标题在下拉里也能看清。
 *
 * 弹层与触发条沿用模型选择器(`features/chat/ModelSelector`)的观感:
 * 288px 宽的 `overlay-surface` 面板、8px 高的行、悬停底色、选中项右侧对勾,
 * 让两个「换一个东西」的入口在同一个界面里表现一致。
 *
 * 每项右侧带上整棵树的进度:切换树时最想知道的是「那棵树干到哪了」,
 * 只给标题就得先切过去再看进度。
 */
function TreeSelect({
  trees,
  activeId,
  onSelect,
  label,
}: {
  trees: readonly TimelineTree[]
  activeId: string
  onSelect: (id: string) => void
  label: string
}) {
  const { t } = useTranslation('chat')
  const { progressDecimals: decimals } = usePanelConfig()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const measures = useMemo(() => new Map(trees.map(item => [item.id, measureTaskTree(item.tasks)])), [trees])
  const active = trees.find(item => item.id === activeId)

  return (
    <>
      {/* 触发按钮按内容取宽并居中:整行铺满会让短标题看起来像输入框,
          而这一行的重点是两端的按钮与状态,树名只是当前上下文。 */}
      <div className="flex min-w-0 flex-1 justify-center">
        <button
          ref={triggerRef}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          data-timeline-tree-select
          onClick={() => setOpen(value => !value)}
          className={cn(
            'group flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 text-ui-sm text-text-200',
            open ? 'bg-hover' : 'bg-transparent',
            interactive.subtle,
          )}
        >
          <span className="min-w-0 truncate text-left font-medium">{active?.title ?? ''}</span>
          <ChevronDownIcon
            size={14}
            className={cn(
              'shrink-0 text-text-400 transition-transform duration-150 motion-reduce:transition-none',
              open && 'rotate-180',
            )}
          />
        </button>
      </div>

      <DropdownMenu
        triggerRef={triggerRef}
        isOpen={open}
        onClose={() => setOpen(false)}
        position="bottom"
        align="left"
        width="288px"
        minWidth="248px"
        maxWidth="min(288px, calc(100vw - 24px))"
        mobileFullWidth
        clampToViewport
        className="!p-0"
      >
        <div role="menu" aria-label={label} className="flex flex-col gap-0.5 p-1.5">
          {trees.map(item => {
            const measure = measures.get(item.id)
            const percent = measure ? formatTreePercent(measure.progress, decimals) : '—'
            const selected = item.id === activeId
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                data-tree-option
                onClick={() => {
                  onSelect(item.id)
                  setOpen(false)
                }}
                className={cn(
                  'flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-left text-ui-caption',
                  selected ? 'bg-selected/70 font-medium text-text-100' : 'text-text-200',
                  interactive.subtle,
                )}
              >
                <ListTreeIcon size={14} className={selected ? 'shrink-0 text-text-200' : 'shrink-0 text-text-400'} />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span
                  data-tree-option-percent
                  className="shrink-0 tabular-nums text-ui-xs text-text-400"
                  aria-label={t('workStatus.timeline.progress')}
                >
                  {percent}%
                </span>
                {selected && <CheckIcon size={14} className="shrink-0 text-accent-main-100" />}
              </button>
            )
          })}
        </div>
      </DropdownMenu>
    </>
  )
}

function ProgressBar({
  value,
  parts,
  status,
  label,
  compact,
  decimals = 1,
  segmented = true,
}: {
  value: number
  parts?: ReturnType<typeof measureTaskTree>['parts']
  status: TimelineTaskStatus
  label: string
  compact?: boolean
  decimals?: TimelineConfig['progressDecimals']
  /** 关闭时只画单色调进度条,不分成四段。 */
  segmented?: boolean
}) {
  const { t } = useTranslation('chat')
  const [hover, setHover] = useState<ProgressState | null>(null)
  const [openPart, setOpenPart] = useState<ProgressState | null>(null)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const states: ProgressState[] = ['done', 'active', 'blocked', 'pending']
  const showSegments = segmented && Boolean(parts)
  const visible = showSegments ? states.filter(state => parts![state].fraction > 0) : []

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
        'relative flex min-w-0 overflow-hidden rounded-full bg-track',
        compact ? 'h-1.5 w-full' : 'h-2 flex-1',
      )}
      role="progressbar"
      data-focus-ring
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Number(formatTreePercent(value, decimals))}
      aria-valuetext={
        visible.length > 0
          ? visible
              .map(state => `${t(PART_LABEL_KEY[state])} ${formatTreePercent(parts![state].fraction, decimals)}%`)
              .join('，')
          : `${formatTreePercent(value, decimals)}%`
      }
      tabIndex={showSegments ? 0 : undefined}
      onMouseLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={event => {
        if (!showSegments || visible.length === 0) return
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
      {showSegments ? (
        <>
          {visible.map(state => (
            <Popover
              key={state}
              onOpenChange={next => {
                setOpenPart(prev => (next ? state : prev === state ? null : prev))
                if (next) setTooltipOpen(false)
              }}
            >
              <PopoverTrigger asChild>
                <span
                  data-part={state}
                  className={cn(
                    'h-full cursor-pointer transition-[width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
                    'first:rounded-l-full last:rounded-r-full',
                    PROGRESS_FILL_CLASS,
                    PART_TONE[state],
                    'hover:relative hover:z-[1] hover:brightness-110',
                    'data-[state=open]:relative data-[state=open]:z-[1] data-[state=open]:brightness-110',
                    hover === state && 'relative z-[1] brightness-110',
                  )}
                  style={{ width: `${parts![state].fraction * 100}%` }}
                  onMouseEnter={() => setHover(state)}
                />
              </PopoverTrigger>
              <PopoverContent side="bottom" align="center" className="w-max max-w-[280px] p-2.5 text-ui-sm">
                <ProgressPartBreakdown state={state} parts={parts![state]} decimals={decimals} />
              </PopoverContent>
            </Popover>
          ))}
        </>
      ) : (
        <span
          data-part={status}
          className={cn(
            'h-full rounded-full transition-[width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
            PROGRESS_FILL_CLASS,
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
      open={openPart ? false : tooltipOpen}
      onOpenChange={next => setTooltipOpen(openPart ? false : next)}
      content={
        active ? (
          <ProgressPartBreakdown state={hover as ProgressState} parts={active} decimals={decimals} />
        ) : (
          <div className="flex flex-col gap-0.5 tabular-nums">
            {visible.map(state => (
              <span key={state}>
                {t(PART_LABEL_KEY[state])} · {formatTreePercent(parts[state].fraction, decimals)}%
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
  const config = usePanelConfig()
  const done = status === 'done'
  return (
    <li className="relative">
      {/* 行用 rowPress:只有按到主体按钮(data-row-main)才整行点亮,
          按折叠箭头或行内进度条不该让整行发光。 */}
      <div
        className={cn(
          'group/row relative flex min-h-13 items-center gap-1.5 rounded-md py-0.5 pl-1 pr-1.5',
          interactive.rowPress,
        )}
      >
        {depth > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -left-[12.75px] top-1/2 w-4 -translate-y-1/2 border-t border-edge-muted"
          />
        )}
        {/* 左侧标记:分组是折叠箭头,叶子是对勾/状态点(对齐 DSH 的
            .timeline-disclosure / .timeline-leaf)。两种都占同样宽度,缩进才齐。 */}
        <span className="relative z-10 flex h-7 w-5 shrink-0 items-center justify-center">
          {hasChildren ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-label={t('workStatus.timeline.toggleChildren', { title: task.title })}
              className="flex h-8 w-7 shrink-0 -mx-1 items-center justify-center rounded text-text-400 transition-colors hover:text-text-200 active:text-text-100"
            >
              <ChevronRightIcon
                size={13}
                className={cn(
                  'transition-transform duration-[160ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none',
                  expanded && 'rotate-90',
                )}
              />
            </button>
          ) : done ? (
            <CheckIcon size={13} strokeWidth={2.5} className="text-success-100" />
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                'h-1.5 w-1.5 rounded-full border',
                status === 'active'
                  ? 'border-info-100 bg-info-100'
                  : status === 'blocked'
                    ? 'border-warning-100 bg-warning-100'
                    : 'border-text-500',
              )}
            />
          )}
        </span>

        <button type="button" onClick={onOpen} data-row-main className="min-w-0 flex-1 py-1 text-left">
          <span
            className={cn(
              'block truncate text-ui-sm',
              done ? 'text-text-300' : hasChildren ? 'font-medium text-text-100' : 'text-text-100',
            )}
          >
            {task.title}
          </span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5">
            {task.priority && (
              <Chip tone={PRIORITY_TONE[task.priority] ?? 'neutral'} size="xs">
                {task.priority}
              </Chip>
            )}
            {/* 六种状态统一在同一位置渲染,不再「有的显示、有的不显示」:
                只给 active/blocked/paused 渲染时,已完成与待办的行只剩标题,
                行高和节奏就跟其它行对不齐了。 */}
            <StatusChip status={status} />
            {task.note && <span className="min-w-0 truncate text-ui-xs text-text-500">{task.note}</span>}
          </span>
        </button>

        {/* 百分比在上、进度条在下,整体右对齐。
            宽度取 9ch 对齐 DSH 的 `.timeline-percent`:这是「100.0%」不换行
            所需的宽度,再窄会把百分号裁掉。精度与概览卡保持一致(1 位)。 */}
        <span className="flex w-16 shrink-0 flex-col items-end gap-1 pr-0.5">
          <span data-row-percent className="min-w-[9ch] text-right text-ui-xs leading-none tabular-nums text-text-400">
            {formatTreePercent(progress, config.progressDecimals)}
            <span className="text-text-500">%</span>
          </span>
          <ProgressBar
            value={progress}
            parts={parts}
            status={status}
            label={task.title}
            compact
            decimals={config.progressDecimals}
            segmented={config.segmentedProgress}
          />
        </span>
      </div>

      {hasChildren && (
        <div
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none',
            expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
          )}
        >
          {/* 竖线用 ul 的 border 贯穿整段(对齐 DSH 的 `.timeline-tasks ul`):
              border 会随内容高度自然延伸,折叠过渡时不会露出游离的短线。 */}
          <ul className="relative ml-[13.25px] min-h-0 overflow-hidden border-l border-edge-muted pl-3">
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

const TimelinePanelBody = memo(function TimelinePanelBody({
  sessionId,
  serverId,
  config,
}: TimelinePanelProps & { config: TimelineConfig }) {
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
  const harness = useMemo(() => getHarnessId(resolvedServerId), [resolvedServerId])
  const entry = useTimeline(sessionKey)
  const [tab, setTab] = useState<'tasks' | 'reports'>('tasks')
  const [collapsed, setCollapsed] = useState<Record<string, string[]>>({})
  const [selectedTree, setSelectedTree] = useState<string | null>(null)
  const [detail, setDetail] = useState<DetailTarget>(null)
  const [scale, setScale] = useState(2)
  const [busy, setBusy] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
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
  const allCollapsed =
    parents.size > 0 && [...parents].every(id => collapsedForTree.includes(id))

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
      <div className="flex h-full flex-col items-center overflow-y-auto px-5 py-4 text-center">
        <div className="my-auto flex w-full flex-col items-center gap-2">
          <p className="text-ui-sm text-text-300">{t('workStatus.timeline.unavailableTitle')}</p>
          <p className="text-ui-caption text-text-500">
            {t(
              harness === 'mcode'
                ? 'workStatus.timeline.mcodeUnavailableHint'
                : 'workStatus.timeline.unavailableHint',
            )}
          </p>
          {entry.error && <p className="break-all font-mono text-ui-xs text-text-500">{entry.error}</p>}
          <TimelineInstallGuide harness={harness} />
        </div>
      </div>
    )
  }

  const tabs = (
    <div className="flex shrink-0 items-center gap-1.5 px-3 py-2">
      <Tabs
        value={tab}
        onValueChange={next => {
          setTab(next as 'tasks' | 'reports')
          setDetail(null)
          setShowSettings(false)
        }}
        variant="segmented"
        size="sm"
        className="min-w-0 flex-1"
      >
        {/* 侧边栏宽度有限,两个标签平分整行比靠左挤着更稳:
            点击目标更大,激活项的底色也更容易看出当前在哪个页签。 */}
        <TabsList variant="segmented" size="sm" className="grid grid-cols-2">
          <TabsTrigger value="tasks" variant="segmented" size="sm" className="justify-center">
            {t('workStatus.timeline.tabTasks', { defaultValue: '任务树' })}
          </TabsTrigger>
          <TabsTrigger value="reports" variant="segmented" size="sm" className="justify-center">
            <span className="flex items-center gap-1">
              {t('workStatus.timeline.tabReports', { defaultValue: '报告' })}
              {reports && reports.length > 0 && (
                <Chip tone="neutral" size="xs" className="tabular-nums">
                  {reports.length}
                </Chip>
              )}
            </span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <Tooltip content={t('workStatus.timeline.settings.title')}>
        <button
          type="button"
          data-timeline-settings-toggle
          aria-label={t('workStatus.timeline.settings.title')}
          aria-pressed={showSettings}
          onClick={() => setShowSettings(value => !value)}
          className={cn(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
            showSettings ? 'bg-selected text-text-100' : 'text-text-400',
            interactive.subtle,
          )}
        >
          <SettingsIcon size={14} />
        </button>
      </Tooltip>
    </div>
  )

  if (showSettings) {
    return (
      <div data-timeline-panel className="flex h-full flex-col bg-bg-100">
        {tabs}
        <TimelineSettings serverId={resolvedServerId} />
      </div>
    )
  }

  if (tab === 'reports') {
    const list = reports ?? []
    const anchor = list.reduce((latest, report) => Math.max(latest, report.end), now)
    const activeReport = detail?.kind === 'report' ? list.find(report => report.id === detail.report) : undefined
    return (
      <div data-timeline-panel className="flex h-full flex-col bg-bg-100">
        {tabs}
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
        {tabs}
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
            void run(() =>
              completeTimelineTask({ sessionID: rawSessionId, tree: tree.id, task: task.id }, resolvedServerId),
            )
          }
          onPriority={(task, priority: TimelinePriority | null) =>
            void run(() =>
              setTimelinePriority(
                { sessionID: rawSessionId, tree: tree.id, task: task.id, priority },
                resolvedServerId,
              ),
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
      {tabs}

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4 pt-2 custom-scrollbar">
        <section className="rounded-xl border border-card-border bg-card/60 px-3.5 py-3">
          {/* 树选择、整体状态、暂停合并进卡片标题行:
              之前它们各占独立一行,把真正要看的进度挤到更下面。 */}
          <div className="mb-3 flex h-6 items-center gap-1.5">
            {/* 左:暂停请求 + 任务计数;中:当前树;右:整体状态。
                三者都用 h-6,整行高度才一致。 */}
            <div className="flex shrink-0 items-center gap-1">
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
                    'flex h-6 w-6 items-center justify-center rounded-md',
                    paused ? 'text-success-100' : 'text-warning-100',
                    paused ? interactive.subtle : interactive.warning,
                  )}
                >
                  {paused ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
                </button>
              </Tooltip>
            </div>
            {/* 计数紧贴树名之前:先读「完成 3/4」再看「这是哪棵树」,
                两段信息连起来才是「这棵树干到哪了」。 */}
            <span
              data-timeline-leaf-count
              className="flex h-6 shrink-0 items-center pr-1 text-ui-sm tabular-nums text-text-400"
              aria-label={t('workStatus.timeline.leafTasks')}
            >
              {counts.done}/{counts.total}
            </span>
            {trees && trees.length > 1 ? (
              <TreeSelect
                trees={trees}
                activeId={tree.id}
                onSelect={setSelectedTree}
                label={t('workStatus.timeline.treeChoice')}
              />
            ) : (
              <span
                className="flex h-6 min-w-0 flex-1 items-center justify-center truncate text-ui-sm font-medium text-text-200"
                data-timeline-tree-name
              >
                {tree.title}
              </span>
            )}
            <div className="flex shrink-0 items-center">
              <StatusChip status={overall.status} className="px-1.5" />
            </div>
          </div>

          {actionError && (
            <p role="alert" className="mb-2.5 rounded-md bg-danger-100/10 px-2 py-1.5 text-ui-xs text-danger-100">
              {t('workStatus.timeline.actionFailed', { message: actionError })}
            </p>
          )}

          <div className="flex items-center gap-3">
            <strong
              data-timeline-overall-percent
              className="shrink-0 text-ui-xl font-medium leading-none tracking-tight tabular-nums text-text-100"
            >
              {formatTreePercent(overall.progress, config.progressDecimals)}
              <span className="ml-0.5 text-ui-base font-normal text-text-500">%</span>
            </strong>
            <ProgressBar
              value={overall.progress}
              parts={overall.parts}
              status={overall.status}
              decimals={config.progressDecimals}
              segmented={config.segmentedProgress}
              label={t('workStatus.timeline.progress')}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-ui-xs tabular-nums text-text-500">
            {parents.size > 0 && (
              <button
                type="button"
                onClick={() => setAll(!allCollapsed)}
                aria-label={allCollapsed ? t('workStatus.timeline.expandAll') : t('workStatus.timeline.collapseAll')}
                aria-pressed={allCollapsed}
                className={cn(
                  'mr-auto flex h-5 items-center gap-1 rounded px-1 text-ui-xs text-text-500',
                  interactive.subtle,
                )}
              >
                {allCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
                <span>{allCollapsed ? t('workStatus.timeline.expandAll') : t('workStatus.timeline.collapseAll')}</span>
              </button>
            )}
            <span className="sr-only" data-timeline-leaves>
              {counts.done}/{counts.total}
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

/**
 * 面板外壳:读出插件配置并向下提供。
 *
 * 配置是面板级的(小数位数、分段开关),行、概览、下拉都要用。
 * 放在外壳而不是层层传 props,避免每加一个消费点就改一串签名。
 */
export const TimelinePanel = memo(function TimelinePanel({ sessionId, serverId, isResizing }: TimelinePanelProps) {
  const resolvedServerId = useMemo(
    () => (sessionId ? sessionKeyToServerId(sessionId) || serverId : serverId),
    [sessionId, serverId],
  )
  const [config, setConfig] = useState<TimelineConfig>(DEFAULT_TIMELINE_CONFIG)

  useEffect(() => {
    let alive = true
    void getTimelineConfig(resolvedServerId)
      .then(next => {
        if (alive) setConfig(next)
      })
      .catch(() => {
        // 插件未启用时保持默认配置,面板照常渲染。
      })
    return () => {
      alive = false
    }
  }, [resolvedServerId])

  return (
    <ConfigContext.Provider value={config}>
      <TimelinePanelBody sessionId={sessionId} serverId={serverId} isResizing={isResizing} config={config} />
    </ConfigContext.Provider>
  )
})
