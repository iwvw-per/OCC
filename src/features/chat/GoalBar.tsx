import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, CloseIcon, EyeIcon, PauseIcon, PlayIcon, TargetIcon } from '../../components/Icons'
import { Button, CopyButton, Dialog, NativeTooltip } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'
import { cn } from '../../utils/cn'
import type { GoalState } from '../../api/pluginRpc'

interface GoalBarProps {
  goal: GoalState
  /** 发送 `/goal ...` 命令(pause / resume / clear) */
  onCommand: (command: string) => void
}

/**
 * 状态 → 文案/配色。
 *
 * 用查表代替嵌套三元:状态与配色原本分散在两处,新增状态时容易只改一处。
 *
 * `badge` 是状态徽标的底色+文字色，`dot` 是徽标内的小圆点。
 * 圆点给「进行中」一点呼吸感（配合 CSS 呼吸动画），
 * 已暂停/已完成用静态点，避免整条面板持续跳动分散注意力。
 */
const STATUS_META = {
  active: {
    labelKey: 'goal.status.active',
    fallback: '进行中',
    resultLabelKey: 'goal.resultLabel.active',
    resultFallback: '当前说明',
    badge: 'border-accent-main-100/30 bg-accent-main-100/10 text-accent-main-100',
    dot: 'bg-accent-main-100',
    pulse: true,
    Icon: TargetIcon,
  },
  paused: {
    labelKey: 'goal.status.paused',
    fallback: '已暂停',
    resultLabelKey: 'goal.resultLabel.paused',
    resultFallback: '暂停原因',
    badge: 'border-warning-100/30 bg-warning-100/10 text-warning-100',
    dot: 'bg-warning-100',
    pulse: false,
    Icon: PauseIcon,
  },
  complete: {
    labelKey: 'goal.status.complete',
    fallback: '已完成',
    resultLabelKey: 'goal.resultLabel.complete',
    resultFallback: '完成结果',
    badge: 'border-success-100/30 bg-success-100/10 text-success-100',
    dot: 'bg-success-100',
    pulse: false,
    Icon: CheckIcon,
  },
} as const

function formatUpdatedAt(timestamp: number): string | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * 持久目标条(`/goal`)。
 *
 * 目标由服务端 `opencode.goal` 插件维护(`packages/core/src/plugin/goal.ts`),
 * 只能通过 RPC 读取、通过 `/goal` 命令写入 —— 没有专门的写端点。
 * 所以这里只做「展示 + 发命令」,不在本地维护状态:真正的真相在服务端,
 * 每次操作后由 `useSessionGoal` 重新读取。
 *
 * 挂在输入框上方(`InputBox` 的 `topAccessory` 插槽),不进消息流虚拟列表。
 * 外壳复用 InputDockCard，与「排队中」消息条保持同款。
 */
export const GoalBar = memo(function GoalBar({ goal, onCommand }: GoalBarProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [detailOpen, setDetailOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const meta = STATUS_META[goal.status]
  const statusLabel = t(meta.labelKey, { defaultValue: meta.fallback })
  const roundsLabel =
    goal.rounds > 0
      ? t('goal.rounds', {
          defaultValue: '续跑 {{rounds}}/{{max}} 轮',
          rounds: goal.rounds,
          max: goal.maxRounds,
        })
      : null
  const updatedTime = formatUpdatedAt(goal.updatedAt)

  const statusBadge = (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px',
        'text-ui-xs font-medium leading-4',
        meta.badge,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('size-1.5 shrink-0 rounded-full', meta.dot, meta.pulse && 'goal-status-pulse')}
      />
      {statusLabel}
    </span>
  )

  return (
    <>
      <InputDockCard
        status={goal.status}
        data-testid="goal-bar"
        rootAttrs={{ 'data-goal-bar': '', 'data-goal-status': goal.status }}
        icon={<TargetIcon size={12} />}
        iconTone="goal"
        collapsible
        expanded={expanded}
        onToggle={() => setExpanded(prev => !prev)}
        expandLabel={t('goal.expand', { defaultValue: '展开目标' })}
        collapseLabel={t('goal.collapse', { defaultValue: '折叠目标' })}
        label={
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="shrink-0">{t('goal.title', { defaultValue: '目标' })}</span>
            {!expanded && <span className="min-w-0 truncate font-normal text-text-400">{goal.objective}</span>}
          </span>
        }
        badge={statusBadge}
        meta={roundsLabel ? <span className="text-ui-xs text-text-500">{roundsLabel}</span> : undefined}
        headerActions={
          <>
            <NativeTooltip>
              <button
                type="button"
                data-goal-action="details"
                onClick={() => setDetailOpen(true)}
                className="inline-flex size-6 sm:size-auto sm:h-6 sm:px-1.5 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption text-text-300 transition-colors hover:bg-hover active:bg-selected"
                title={t('goal.details', { defaultValue: '详情' })}
                aria-label={t('goal.details', { defaultValue: '详情' })}
              >
                <EyeIcon size={13} />
                <span className="hidden sm:inline">{t('goal.details', { defaultValue: '详情' })}</span>
              </button>
            </NativeTooltip>

            {goal.status === 'active' ? (
              <NativeTooltip>
                <button
                  type="button"
                  data-goal-action="pause"
                  onClick={() => onCommand('/goal pause')}
                  className="inline-flex size-6 sm:size-auto sm:h-6 sm:px-1.5 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption text-text-300 transition-colors hover:bg-hover active:bg-selected"
                  title={t('goal.pause', { defaultValue: '暂停' })}
                  aria-label={t('goal.pause', { defaultValue: '暂停' })}
                >
                  <PauseIcon size={13} />
                  <span className="hidden sm:inline">{t('goal.pause', { defaultValue: '暂停' })}</span>
                </button>
              </NativeTooltip>
            ) : (
              <NativeTooltip>
                <button
                  type="button"
                  data-goal-action="resume"
                  onClick={() => onCommand('/goal resume')}
                  className="inline-flex size-6 sm:size-auto sm:h-6 sm:px-1.5 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption text-text-300 transition-colors hover:bg-hover active:bg-selected"
                  title={t('goal.resume', { defaultValue: '继续' })}
                  aria-label={t('goal.resume', { defaultValue: '继续' })}
                >
                  <PlayIcon size={13} />
                  <span className="hidden sm:inline">{t('goal.resume', { defaultValue: '继续' })}</span>
                </button>
              </NativeTooltip>
            )}

            <NativeTooltip>
              <button
                type="button"
                data-goal-action="clear"
                onClick={() => onCommand('/goal clear')}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-200 active:bg-selected"
                title={t('goal.clear', { defaultValue: '清除' })}
                aria-label={t('goal.clear', { defaultValue: '清除' })}
              >
                <CloseIcon size={13} />
              </button>
            </NativeTooltip>
          </>
        }
        footer={
          goal.reason ? (
            <div data-goal-reason="" className="truncate text-ui-xs text-text-400">
              {goal.reason}
            </div>
          ) : undefined
        }
      >
        <div className="min-w-0 truncate text-ui-base text-text-200">{goal.objective}</div>
      </InputDockCard>

      <Dialog
        isOpen={detailOpen}
        onClose={() => setDetailOpen(false)}
        width={560}
        title={
          <div className="flex items-center gap-2">
            <TargetIcon size={15} className="shrink-0 text-text-300" />
            <span>{t('goal.detailsTitle', { defaultValue: '目标详情' })}</span>
            {statusBadge}
          </div>
        }
      >
        <div className="space-y-4">
          {(roundsLabel || updatedTime) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-text-400 tabular-nums">
              {roundsLabel && <span>{roundsLabel}</span>}
              {updatedTime && (
                <span>{t('goal.updatedAt', { defaultValue: '更新于 {{time}}', time: updatedTime })}</span>
              )}
            </div>
          )}

          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-ui-xs font-medium text-text-400">
                {t('goal.objectiveLabel', { defaultValue: '目标' })}
              </h3>
              <CopyButton text={goal.objective} position="static" />
            </div>
            <div className="rounded-lg border border-edge-muted bg-bg-100/60 p-3 text-ui-base leading-relaxed text-text-100 whitespace-pre-wrap break-words select-text">
              {goal.objective}
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-ui-xs font-medium text-text-400">
                {t(meta.resultLabelKey, { defaultValue: meta.resultFallback })}
              </h3>
              {goal.reason && <CopyButton text={goal.reason} position="static" />}
            </div>
            {goal.reason ? (
              <div className="rounded-lg border border-edge-muted bg-bg-100/60 p-3 text-ui-base leading-relaxed text-text-200 whitespace-pre-wrap break-words select-text">
                {goal.reason}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-edge-muted px-3 py-2.5 text-ui-caption text-text-500">
                {t('goal.emptyResult', { defaultValue: '暂无结果说明' })}
              </div>
            )}
          </section>

          <div className="flex items-center justify-end gap-2 pt-1">
            {goal.status === 'active' ? (
              <Button
                variant="outline"
                size="md"
                onClick={() => {
                  onCommand('/goal pause')
                  setDetailOpen(false)
                }}
              >
                <PauseIcon size={14} />
                {t('goal.pause', { defaultValue: '暂停' })}
              </Button>
            ) : (
              <Button
                variant="outline"
                size="md"
                onClick={() => {
                  onCommand('/goal resume')
                  setDetailOpen(false)
                }}
              >
                <PlayIcon size={14} />
                {t('goal.resume', { defaultValue: '继续' })}
              </Button>
            )}
            <Button
              variant="ghost"
              size="md"
              onClick={() => {
                onCommand('/goal clear')
                setDetailOpen(false)
              }}
            >
              {t('goal.clear', { defaultValue: '清除' })}
            </Button>
            <Button variant="secondary" size="md" onClick={() => setDetailOpen(false)}>
              {t('common:close', { defaultValue: '关闭' })}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  )
})
