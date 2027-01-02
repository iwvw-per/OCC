import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ListTree as ListTreeIcon } from 'lucide-react'
import { CheckIcon, EyeIcon, PanelRightCloseIcon } from '../../components/Icons'
import { Chip, NativeTooltip, Popover, PopoverContent, PopoverTrigger } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import type { TimelineState } from '../../api/timeline'
import {
  activeLeafTasks,
  countTreeTasks,
  flattenTree,
  formatTreePercent,
  measureAllTasks,
  measureTaskTree,
  pickTree,
} from '../workStatus/taskTreeProgress'
import type { ProgressState } from '../workStatus/taskTreeProgress'
import { PART_TONE, PROGRESS_FILL_CLASS } from '../workStatus/progressTone'
import { ProgressPartBreakdown } from '../workStatus/ProgressPartBreakdown'
import { PRIORITY_TONE } from '../workStatus/priorityTone'

const PROGRESS_STATES: readonly ProgressState[] = ['done', 'active', 'blocked', 'pending']

interface TreeGuide {
  continues: boolean
  connector: boolean
}

function buildGuideRows(rows: ReturnType<typeof flattenTree>) {
  const hasNextSibling = rows.map((row, index) => {
    for (let cursor = index + 1; cursor < rows.length; cursor += 1) {
      const next = rows[cursor]
      if (next.depth <= row.depth) return next.depth === row.depth
    }
    return false
  })

  const ancestors: number[] = []
  return rows.map((row, index) => {
    ancestors[row.depth] = index
    const guides: TreeGuide[] = []
    for (let level = 0; level < row.depth; level += 1) {
      const connector = level === row.depth - 1
      const branchIndex = connector ? index : ancestors[level + 1]
      guides.push({
        continues: branchIndex !== undefined && hasNextSibling[branchIndex],
        connector,
      })
    }
    return { row, guides }
  })
}

interface TimelineActiveBarProps {
  state: TimelineState | null
  open?: boolean
  onToggle: () => void
}

/**
 * 当前激活任务条。
 *
 * 挂在输入框上方(topAccessory 插槽),外壳与「目标」条共用 InputDockCard,
 * 保持两条功能条同款视觉。任务树来自 timelineStore,由 SSE 事件实时驱动。
 */
export const TimelineActiveBar = memo(function TimelineActiveBar({
  state,
  open = false,
  onToggle,
}: TimelineActiveBarProps) {
  const { t } = useTranslation('chat')
  const [expanded, setExpanded] = useState(false)
  if (!state) return null
  const tree = pickTree(state.trees, state.selected)
  if (!tree) return null
  const active = activeLeafTasks(tree.tasks)
  const task = active[0]
  if (!task) return null

  const overall = measureTaskTree(tree.tasks)
  const counts = countTreeTasks(tree.tasks)
  const percent = formatTreePercent(overall.progress, 1)
  const visibleParts = PROGRESS_STATES.filter(state => overall.parts[state].fraction > 0)
  const rows = buildGuideRows(flattenTree(tree.tasks))
  const measures = measureAllTasks(tree.tasks)
  const extra = active.length - 1
  const description = task.description.trim() || task.details.trim()
  const statusLabel = t('workStatus.timeline.status.active')
  const actionLabel = t(open ? 'timelineActive.collapse' : 'timelineActive.view', {
    defaultValue: open ? '收起' : '查看',
  })

  const statusBadge = (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5',
        'text-ui-xs font-medium leading-none',
        'bg-accent-main-100/10 text-accent-main-100',
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent-main-100 goal-status-pulse" />
      {statusLabel}
    </span>
  )

  return (
    <InputDockCard
      status="active"
      data-testid="timeline-active-bar"
      rootAttrs={{ 'data-timeline-active-bar': '', 'data-timeline-active-task': task.id }}
      icon={<ListTreeIcon size={12} />}
      iconTone="plan"
      collapsible
      expanded={expanded}
      onToggle={() => setExpanded(prev => !prev)}
      expandLabel={t('timelineActive.expandDetails', { defaultValue: '展开当前任务' })}
      collapseLabel={t('timelineActive.collapseDetails', { defaultValue: '折叠当前任务' })}
      label={
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {task.priority && (
            <Chip tone={PRIORITY_TONE[task.priority] ?? 'neutral'} size="xs">
              {task.priority}
            </Chip>
          )}
          <span className="min-w-0 truncate font-normal text-text-400">{task.title}</span>
          {extra > 0 && (
            <NativeTooltip>
              <span
                className="shrink-0 rounded bg-bg-200 px-1 text-ui-xs font-normal text-text-400 tabular-nums"
                title={t('workStatus.timeline.leafTasks')}
              >
                +{extra}
              </span>
            </NativeTooltip>
          )}
        </span>
      }
      badge={statusBadge}
      meta={
        <span className="hidden text-ui-xs text-text-500 sm:inline">
          {percent}% · {counts.done}/{counts.total}
        </span>
      }
      headerActions={
        <NativeTooltip>
          <button
            type="button"
            data-timeline-action={open ? 'collapse' : 'open'}
            aria-pressed={open}
            onClick={onToggle}
            className={cn(
              'inline-flex size-6 sm:size-auto sm:h-6 sm:px-1.5 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption transition-colors hover:bg-hover active:bg-selected',
              open ? interactive.toggleActive : 'text-text-300',
            )}
            title={actionLabel}
            aria-label={actionLabel}
          >
            {open ? <PanelRightCloseIcon size={13} /> : <EyeIcon size={13} />}
            <span className="hidden sm:inline">{actionLabel}</span>
          </button>
        </NativeTooltip>
      }
      progress={
        <div
          data-timeline-active-progress=""
          className="relative flex h-1.5 w-full min-w-0 overflow-hidden rounded-full bg-track"
          role="progressbar"
          aria-label={t('workStatus.timeline.progress')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Number(percent)}
        >
          {visibleParts.map(state => (
            <Popover key={state}>
              <PopoverTrigger asChild>
                <span
                  data-part={state}
                  className={cn(
                    'h-full cursor-pointer transition-[width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
                    PROGRESS_FILL_CLASS,
                    PART_TONE[state],
                    'hover:brightness-110 data-[state=open]:brightness-110',
                  )}
                  style={{ width: `${overall.parts[state].fraction * 100}%` }}
                />
              </PopoverTrigger>
              <PopoverContent side="bottom" align="center" className="w-max max-w-[280px] p-2.5 text-ui-sm">
                <ProgressPartBreakdown state={state} parts={overall.parts[state]} decimals={1} />
              </PopoverContent>
            </Popover>
          ))}
        </div>
      }
      footer={
        description ? (
          <div data-timeline-task-description="" className="truncate text-ui-xs text-text-400">
            {description}
          </div>
        ) : undefined
      }
    >
      <div
        data-timeline-task-tree=""
        className="flex min-w-0 flex-col max-h-[min(40dvh,320px)] overflow-y-auto overscroll-contain custom-scrollbar pr-3.5 sm:max-h-[min(50dvh,360px)]"
      >
        {rows.map(({ row: { task: rowTask }, guides }) => {
          const measure = measures.get(rowTask.id)
          const rowStatus = measure?.status ?? rowTask.status
          return (
            <div
              key={rowTask.id}
              data-timeline-task-id={rowTask.id}
              className="flex min-w-0 items-stretch rounded-md pl-1"
            >
              {guides.length > 0 && (
                <span className="flex shrink-0 items-stretch" aria-hidden="true">
                  {guides.map((guide, level) => (
                    <span
                      key={level}
                      data-timeline-guide={guide.connector ? 'connector' : 'branch'}
                      className="relative w-4 shrink-0 self-stretch"
                    >
                      {(guide.continues || guide.connector) && (
                        <span
                          className={cn(
                            'absolute left-1/2 w-px -translate-x-1/2 bg-border-200/70',
                            guide.connector && !guide.continues ? 'top-0 h-1/2' : 'inset-y-0',
                          )}
                        />
                      )}
                      {guide.connector && (
                        <span className="absolute left-1/2 top-1/2 h-px w-2.5 -translate-y-1/2 bg-border-200/70" />
                      )}
                    </span>
                  ))}
                </span>
              )}
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-0.5 pl-0.5 pr-1">
                <span className="inline-flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
                  {rowStatus === 'done' ? (
                    <CheckIcon size={11} strokeWidth={2.5} className="text-success-100" />
                  ) : (
                    <span
                      className={cn(
                        'size-1.5 rounded-full border',
                        rowStatus === 'active'
                          ? 'border-info-100 bg-info-100'
                          : rowStatus === 'blocked'
                            ? 'border-warning-100 bg-warning-100'
                            : rowStatus === 'paused'
                              ? 'border-warning-100'
                              : 'border-text-500',
                      )}
                    />
                  )}
                </span>
                {rowTask.priority && (
                  <Chip tone={PRIORITY_TONE[rowTask.priority] ?? 'neutral'} size="xs">
                    {rowTask.priority}
                  </Chip>
                )}
                <span
                  className={cn(
                    'min-w-0 flex-1 break-words text-ui-xs leading-relaxed',
                    rowStatus === 'done'
                      ? 'text-text-400'
                      : rowStatus === 'active'
                        ? 'font-medium text-text-100'
                        : 'text-text-300',
                  )}
                >
                  {rowTask.title}
                </span>
                {measure && (
                  <span className="shrink-0 text-ui-xs text-text-500 tabular-nums">
                    {formatTreePercent(measure.progress, 0)}%
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </InputDockCard>
  )
})
