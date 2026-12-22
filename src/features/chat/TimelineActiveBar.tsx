import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { ListTree as ListTreeIcon } from 'lucide-react'
import { EyeIcon, PanelRightCloseIcon } from '../../components/Icons'
import { Chip, NativeTooltip, Popover, PopoverContent, PopoverTrigger } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import type { TimelineState } from '../../api/timeline'
import {
  activeLeafTasks,
  countTreeTasks,
  formatTreePercent,
  measureTaskTree,
  pickTree,
} from '../workStatus/taskTreeProgress'
import type { ProgressState } from '../workStatus/taskTreeProgress'
import { PART_TONE, PROGRESS_FILL_CLASS } from '../workStatus/progressTone'
import { ProgressPartBreakdown } from '../workStatus/ProgressPartBreakdown'
import { PRIORITY_TONE } from '../workStatus/priorityTone'

const PROGRESS_STATES: readonly ProgressState[] = ['done', 'active', 'blocked', 'pending']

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
export const TimelineActiveBar = memo(function TimelineActiveBar({ state, open = false, onToggle }: TimelineActiveBarProps) {
  const { t } = useTranslation('chat')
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
  const extra = active.length - 1
  const description = task.description.trim() || task.details.trim()
  const statusLabel = t('workStatus.timeline.status.active')
  const actionLabel = t(open ? 'timelineActive.collapse' : 'timelineActive.view', {
    defaultValue: open ? '收起' : '查看',
  })

  const statusBadge = (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px',
        'text-ui-xs font-medium leading-4',
        'border-accent-main-100/30 bg-accent-main-100/10 text-accent-main-100',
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
      label={
        <span className="font-medium text-text-300">
          {t('timelineActive.title', { defaultValue: '当前任务' })}
        </span>
      }
      badge={statusBadge}
      meta={
        <span className="text-ui-xs text-text-500">
          {percent}% · {counts.done}/{counts.total}
        </span>
      }
      actions={
        <NativeTooltip>
          <button
            type="button"
            data-timeline-action={open ? 'collapse' : 'open'}
            aria-pressed={open}
            onClick={onToggle}
            className={cn(
              'inline-flex size-7 sm:size-auto sm:h-7 sm:px-2 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption transition-colors hover:bg-hover active:bg-selected',
              open ? interactive.toggleActive : 'text-text-300',
            )}
            title={actionLabel}
            aria-label={actionLabel}
          >
            {open ? <PanelRightCloseIcon size={14} /> : <EyeIcon size={14} />}
            <span className="hidden sm:inline">{actionLabel}</span>
          </button>
        </NativeTooltip>
      }
      progress={
        <div
          data-timeline-active-progress=""
          className="relative flex h-2 w-full min-w-0 overflow-hidden rounded-full border border-edge bg-fill-100"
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
              <PopoverContent
                side="bottom"
                align="center"
                className="w-max max-w-[280px] p-2.5 text-ui-sm"
              >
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
      <div className="flex min-w-0 items-center gap-1.5">
        {task.priority && (
          <Chip tone={PRIORITY_TONE[task.priority] ?? 'neutral'} size="xs">
            {task.priority}
          </Chip>
        )}
        <span className="min-w-0 truncate text-ui-base text-text-200">{task.title}</span>
        {extra > 0 && (
          <span
            className="shrink-0 rounded bg-bg-200 px-1 text-ui-xs text-text-400 tabular-nums"
            title={t('workStatus.timeline.leafTasks')}
          >
            +{extra}
          </span>
        )}
      </div>
    </InputDockCard>
  )
})
