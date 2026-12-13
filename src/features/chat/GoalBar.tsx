import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, CloseIcon, PauseIcon, PlayIcon, TargetIcon } from '../../components/Icons'
import { NativeTooltip } from '../../components/ui'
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
    badge: 'border-accent-main-100/30 bg-accent-main-100/10 text-accent-main-100',
    dot: 'bg-accent-main-100',
    pulse: true,
    Icon: TargetIcon,
  },
  paused: {
    labelKey: 'goal.status.paused',
    fallback: '已暂停',
    badge: 'border-warning-100/30 bg-warning-100/10 text-warning-100',
    dot: 'bg-warning-100',
    pulse: false,
    Icon: PauseIcon,
  },
  complete: {
    labelKey: 'goal.status.complete',
    fallback: '已完成',
    badge: 'border-success-100/30 bg-success-100/10 text-success-100',
    dot: 'bg-success-100',
    pulse: false,
    Icon: CheckIcon,
  },
} as const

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
  const { t } = useTranslation('chat')
  const meta = STATUS_META[goal.status]
  const statusLabel = t(meta.labelKey, { defaultValue: meta.fallback })

  return (
    <InputDockCard
      status={goal.status}
      data-testid="goal-bar"
      rootAttrs={{ 'data-goal-bar': '', 'data-goal-status': goal.status }}
      icon={<TargetIcon size={12} />}
      label={<span className="font-medium text-text-300">{t('goal.title', { defaultValue: '目标' })}</span>}
      badge={
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px',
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
      }
      meta={
        <span className="text-ui-xs text-text-500">
          {t('goal.rounds', { defaultValue: '{{rounds}}/{{max}} 轮', rounds: goal.rounds, max: goal.maxRounds })}
        </span>
      }
      actions={
        <>
          {goal.status === 'active' ? (
            <NativeTooltip>
              <button
                type="button"
                data-goal-action="pause"
                onClick={() => onCommand('/goal pause')}
                className="inline-flex size-7 sm:size-auto sm:h-7 sm:px-2 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption text-text-300 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
                title={t('goal.pause', { defaultValue: '暂停' })}
                aria-label={t('goal.pause', { defaultValue: '暂停' })}
              >
                <PauseIcon size={14} />
                <span className="hidden sm:inline">{t('goal.pause', { defaultValue: '暂停' })}</span>
              </button>
            </NativeTooltip>
          ) : (
            <NativeTooltip>
              <button
                type="button"
                data-goal-action="resume"
                onClick={() => onCommand('/goal resume')}
                className="inline-flex size-7 sm:size-auto sm:h-7 sm:px-2 shrink-0 items-center justify-center gap-1 rounded-md text-ui-caption text-text-300 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
                title={t('goal.resume', { defaultValue: '继续' })}
                aria-label={t('goal.resume', { defaultValue: '继续' })}
              >
                <PlayIcon size={14} />
                <span className="hidden sm:inline">{t('goal.resume', { defaultValue: '继续' })}</span>
              </button>
            </NativeTooltip>
          )}

          <NativeTooltip>
            <button
              type="button"
              data-goal-action="clear"
              onClick={() => onCommand('/goal clear')}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-200 active:bg-selected"
              title={t('goal.clear', { defaultValue: '清除' })}
              aria-label={t('goal.clear', { defaultValue: '清除' })}
            >
              <CloseIcon size={14} />
            </button>
          </NativeTooltip>
        </>
      }
    >
      {/* 目标正文 + 暂停原因同行：原因此前独占一行（实测多占 22px），
          而它多数时候是一句短说明，跟在正文后面用分隔符隔开即可，
          既省一行高度又能立刻看清「为什么停」。超长时右侧截断。

          这两处刻意不挂 tooltip：内容本身已经完整显示，hover 再弹一遍同样的文字
          属于重复信息；目标条只占一行，鼠标划过几乎必然经过它，
          频繁冒出气泡反而干扰。操作按钮才需要提示（纯图标时无可见文案）。 */}
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-ui-base text-text-200">{goal.objective}</span>
        {goal.reason && (
          <span className="max-w-[45%] shrink-0 truncate text-ui-xs text-text-400">{goal.reason}</span>
        )}
      </div>
    </InputDockCard>
  )
})
