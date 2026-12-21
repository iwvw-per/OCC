// ============================================
// TimelineDetail — 任务 / 报告详情页
// ============================================
//
// 详情页取代列表而不是叠在列表之上:侧栏只有一列宽,叠层会把列表挤成一条缝。
//
// 时间相关读数由调用方传入 `now`,不在渲染期读系统时钟 —— 渲染必须幂等,
// 且「此刻」应由面板统一推进,否则每个子组件各自采样会前后不一致。

import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CircleQuestionMarkIcon, PauseIcon, PlayIcon } from 'lucide-react'
import { Chip, Tooltip } from './ui'
import { TimelineDiscussion } from './TimelineDiscussion'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'
import {
  countTreeTasks,
  estimateRemainingMs,
  formatTreePercent,
  measureAllTasks,
} from '../features/workStatus/taskTreeProgress'
import { formatDuration, formatClockSeconds } from '../features/workStatus/timelineFormat'
import { formatSpan } from '../features/workStatus/reportTimeline'
import type {
  TimelineAnnotation,
  TimelineAnnotationTarget,
  TimelinePriority,
  TimelineReport,
  TimelineTask,
  TimelineTaskStatus,
  TimelineTree,
} from '../api/timeline'

export interface TimelineDetailProps {
  tree: TimelineTree
  task?: TimelineTask
  report?: TimelineReport
  annotations: readonly TimelineAnnotation[]
  /** 当前时刻,由面板推进 */
  now: number
  onBack: () => void
  onAnnotate: (target: TimelineAnnotationTarget, text: string) => Promise<boolean | void> | boolean | void
  onComplete?: (task: TimelineTask) => void
  onPriority?: (task: TimelineTask, priority: TimelinePriority | null) => void
  onControl?: (action: 'pause' | 'resume') => void
  busy?: boolean
  /** 写操作失败的提示,由面板统一收口 */
  error?: string | null
}

const STATUS_TONE: Record<TimelineTaskStatus, 'neutral' | 'success' | 'danger' | 'warning' | 'info'> = {
  done: 'success',
  active: 'info',
  blocked: 'danger',
  paused: 'warning',
  pending: 'neutral',
  retired: 'neutral',
}

const PRIORITIES: Array<TimelinePriority | null> = ['P0', 'P1', 'P2', 'P3', null]

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div data-detail-stat className="flex min-w-0 flex-col gap-1 rounded-md border border-border-200/60 bg-bg-200/40 px-2.5 py-2">
      <span className="flex items-center gap-1 text-ui-xs text-text-500">
        <span className="truncate">{label}</span>
        {hint && (
          <Tooltip content={hint}>
            <span className="inline-flex shrink-0 items-center">
              <CircleQuestionMarkIcon size={11} />
            </span>
          </Tooltip>
        )}
      </span>
      <strong className="truncate text-ui-sm font-medium tabular-nums text-text-100">{value}</strong>
    </div>
  )
}

export const TimelineDetail = memo(function TimelineDetail({
  tree,
  task,
  report,
  annotations,
  now,
  onBack,
  onAnnotate,
  onComplete,
  onPriority,
  onControl,
  busy,
  error,
}: TimelineDetailProps) {
  const { t } = useTranslation('chat')
  const measures = useMemo(() => measureAllTasks(tree.tasks), [tree])
  const [revisionsOpen, setRevisionsOpen] = useState(false)
  const measure = task ? measures.get(task.id) : undefined
  const counts = useMemo(() => countTreeTasks(tree.tasks), [tree])

  const target: TimelineAnnotationTarget = report
    ? { kind: 'report', tree: tree.id, report: report.id }
    : task
      ? { kind: 'task', tree: tree.id, task: task.id }
      : { kind: 'tree', tree: tree.id }

  const title = report ? report.summary.slice(0, 40) : task ? task.title : tree.title
  const status: TimelineTaskStatus = report ? 'done' : (measure?.status ?? task?.status ?? 'pending')
  const revisions = task?.history ?? []
  const isGroup = task !== undefined && tree.tasks.some(item => item.parent === task.id)
  const progress = report ? 1 : (measure?.progress ?? 0)
  const eta = task ? estimateRemainingMs(Math.max(0, now - tree.createdAt), progress) : null

  return (
    <div data-timeline-detail className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start gap-1 px-2 pb-2 pt-2.5">
        <button
          type="button"
          data-detail-back
          onClick={onBack}
          aria-label={t('workStatus.timeline.back')}
          className={cn('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400', interactive.subtle)}
        >
          <ChevronLeftIcon size={16} />
        </button>
        <div className="min-w-0 flex-1">
          <strong data-detail-title className="block truncate text-ui-sm font-medium text-text-100">{title}</strong>
          {/* 报告详情页的上下文树是占位空树,标题为空时那一行只会多出一条空行。 */}
          {!report && tree.title && (
            <span className="mt-0.5 block truncate text-ui-caption text-text-500">{tree.title}</span>
          )}
          {report && (
            <span className="mt-0.5 block truncate text-ui-caption tabular-nums text-text-500">
              {formatClockSeconds(report.start)} → {formatClockSeconds(report.end)}
            </span>
          )}
        </div>
        {/* 报告只是「一段时间的记录」,不是「已完成的任务」;}
            给它打绿色已完成会让用户误以为整棵树收工了。 */}
        {report ? (
          <Chip tone="neutral" size="sm">L{report.level}</Chip>
        ) : (
          <Chip tone={STATUS_TONE[status]} size="sm">
            {t(`workStatus.timeline.status.${status}`)}
          </Chip>
        )}
      </header>

      <div className="h-px shrink-0 bg-border-200/30" />

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4 pt-3 custom-scrollbar">
        {error && (
          <p
            role="alert"
            className="mb-3 rounded-md bg-danger-100/10 px-2 py-1.5 text-ui-xs text-danger-100"
          >
            {t('workStatus.timeline.actionFailed', { message: error })}
          </p>
        )}
        {report && (
          <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs tabular-nums text-text-500">
            <span className="text-text-300">{formatSpan(report.end - report.start)}</span>
            <span>{formatClockSeconds(report.start)}</span>
            <span>→ {formatClockSeconds(report.end)}</span>
            {report.source === 'no-activity' && (
              <Chip tone="neutral" size="xs">
                {t('workStatus.timeline.noActivity')}
              </Chip>
            )}
          </div>
        )}

        {(task?.description || task?.details || task?.note || report) && (
          <div className="flex flex-col gap-2 text-ui-sm leading-relaxed text-text-300">
            {task?.description && <p className="whitespace-pre-wrap break-words">{task.description}</p>}
            {task?.details && (
              <p className="whitespace-pre-wrap break-words text-text-400">{task.details}</p>
            )}
            {task?.note && (
              <p className="rounded-md bg-fill-100 px-2 py-1 text-ui-xs text-text-400">{task.note}</p>
            )}
            {report && <p className="whitespace-pre-wrap break-words">{report.summary}</p>}
          </div>
        )}

        {/* 右侧边栏最窄只有 ~280px,固定三列会把「1 / 1」挤成两行。
            自动适配列宽,窄栏自然降成两列。 */}
        <div className={cn('mt-3 grid gap-2', isGroup ? 'grid-cols-2' : 'grid-cols-[repeat(auto-fit,minmax(6.5em,1fr))]')}>
          <StatCard label={t('workStatus.timeline.statProgress')} value={`${formatTreePercent(progress, 2)}%`} />
          <StatCard
            label={t('workStatus.timeline.statWeight')}
            value={task ? String(Number(task.timeShare.toFixed(2))) : String(counts.total)}
            hint={t('workStatus.timeline.statWeightHint')}
          />
          {/* 分组任务的完成步数是子任务加总,与「进度」重复;留空会撑出孤立卡片。 */}
          {!isGroup && (
            <StatCard
              label={t('workStatus.timeline.statSteps')}
              value={task ? `${task.done[0]} / ${task.done[1]}` : `${counts.done} / ${counts.total}`}
            />
          )}
        </div>

        {(task?.remaining != null || eta !== null) && (
          <div className="mt-2 flex flex-wrap gap-x-3 text-ui-xs tabular-nums text-text-500">
            {task?.remaining != null && (
              <span>
                {t('workStatus.timeline.remainingLabel')} {task.remaining}
              </span>
            )}
            {eta !== null && (
              <span>
                {t('workStatus.timeline.etaLabel')} ≈{formatDuration(eta)}
              </span>
            )}
          </div>
        )}

        <div data-detail-discussion>
          <TimelineDiscussion
            annotations={annotations}
            target={target}
            onSubmit={text => onAnnotate(target, text)}
            busy={busy}
          />
        </div>

        {revisions.length > 0 && (
          <details
            data-detail-revisions
            open={revisionsOpen}
            onToggle={event => setRevisionsOpen(event.currentTarget.open)}
            className="mt-3 border-t border-border-200/40 pt-2"
          >
            <summary
              className={cn(
                'flex cursor-pointer list-none items-center gap-1 rounded text-ui-xs text-text-500 [&::-webkit-details-marker]:hidden',
                interactive.subtle,
              )}
            >
              <ChevronRightIcon
                size={12}
                className={cn('transition-transform duration-150 motion-reduce:transition-none', revisionsOpen && 'rotate-90')}
              />
              {t('workStatus.timeline.revisions', { count: revisions.length })}
            </summary>
            {/* 折叠时不挂载:历史数组可以很长,没必要在收起状态下也占着 DOM。 */}
            {revisionsOpen && (
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {revisions.toReversed().map((revision, index) => (
                  <li key={`${revision.at}-${index}`} className="flex gap-2 text-ui-xs text-text-400">
                    <span className="shrink-0 tabular-nums text-text-500">{formatClockSeconds(revision.at)}</span>
                    <span className="min-w-0 flex-1 line-clamp-2">
                      {revision.note ||
                        [revision.status, revision.progress !== undefined ? `${formatTreePercent(revision.progress)}%` : null]
                          .filter(Boolean)
                          .join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
      </div>

      {task && (
        <footer data-detail-footer className="flex shrink-0 items-center gap-0.5 border-t border-border-200/30 px-2 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto oc-hide-scrollbar">
            <span className="shrink-0 pr-1 text-ui-xs text-text-500">
              {t('workStatus.timeline.priority')}
            </span>
            {PRIORITIES.map(priority => {
              const active = task.priority === priority
              return (
                <button
                  key={priority ?? 'none'}
                  type="button"
                  onClick={() => onPriority?.(task, priority)}
                  disabled={busy}
                  aria-pressed={active}
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 text-ui-xs',
                    active ? 'bg-selected text-text-100' : 'text-text-500',
                    interactive.subtle,
                    interactive.disabled,
                  )}
                >
                  {priority ?? t('workStatus.timeline.noPriority')}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            onClick={() => onControl?.(task.status === 'paused' ? 'resume' : 'pause')}
            disabled={busy}
            className={cn(
              'flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-ui-xs text-text-200',
              interactive.subtle,
              interactive.disabled,
            )}
          >
            {task.status === 'paused' ? (
              <PlayIcon size={11} className="text-success-100" />
            ) : (
              <PauseIcon size={11} className="text-warning-100" />
            )}
            {task.status === 'paused' ? t('workStatus.timeline.resume') : t('workStatus.timeline.pause')}
          </button>
          {task.status !== 'done' && (
            <button
              type="button"
              onClick={() => onComplete?.(task)}
              disabled={busy}
              className={cn(
                'flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-ui-xs text-text-200',
                interactive.subtle,
                interactive.disabled,
              )}
            >
              <CheckIcon size={11} className="text-success-100" />
              {t('workStatus.timeline.complete')}
            </button>
          )}
        </footer>
      )}
    </div>
  )
})
