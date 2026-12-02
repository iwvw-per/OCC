import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { CloseIcon, PauseIcon, PlayIcon, TargetIcon } from '../../components/Icons'
import type { GoalState } from '../../api/pluginRpc'

interface GoalBarProps {
  goal: GoalState
  /** 发送 `/goal ...` 命令(pause / resume / clear) */
  onCommand: (command: string) => void
}

/**
 * 状态 → 文案/颜色。
 *
 * 用查表代替嵌套三元:状态与配色原本分散在两处,新增状态时容易只改一处。
 */
const STATUS_META = {
  active: { labelKey: 'goal.status.active', fallback: '进行中', color: 'text-accent-main-100' },
  paused: { labelKey: 'goal.status.paused', fallback: '已暂停', color: 'text-warning-100' },
  complete: { labelKey: 'goal.status.complete', fallback: '已完成', color: 'text-success-100' },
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
 */
export const GoalBar = memo(function GoalBar({ goal, onCommand }: GoalBarProps) {
  const { t } = useTranslation('chat')
  const meta = STATUS_META[goal.status]
  const statusLabel = t(meta.labelKey, { defaultValue: meta.fallback })

  return (
    <div
      className="pointer-events-auto w-[min(92vw,42rem)] rounded-xl border border-edge glass px-2 py-1.5 shadow-lg"
      data-goal-bar
      data-goal-status={goal.status}
    >
      <div className="flex items-center gap-1.5 px-1 pb-0.5 text-ui-caption text-text-400">
        <TargetIcon size={12} />
        <span>{t('goal.title', { defaultValue: '目标' })}</span>
        <span
          className={meta.color}
        >
          {statusLabel}
        </span>
        <span className="tabular-nums">
          {t('goal.rounds', { defaultValue: '{{rounds}}/{{max}} 轮', rounds: goal.rounds, max: goal.maxRounds })}
        </span>
      </div>

      <div className="flex items-center gap-2 px-1 pb-0.5">
        <span className="min-w-0 flex-1 break-words text-ui-base text-text-200" title={goal.objective}>
          {goal.objective}
        </span>

        {goal.status === 'active' ? (
          <button
            type="button"
            data-goal-action="pause"
            onClick={() => onCommand('/goal pause')}
            className="shrink-0 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-caption text-text-300 hover:bg-hover"
            title={t('goal.pause', { defaultValue: '暂停' })}
          >
            <PauseIcon size={12} />
            {t('goal.pause', { defaultValue: '暂停' })}
          </button>
        ) : (
          <button
            type="button"
            data-goal-action="resume"
            onClick={() => onCommand('/goal resume')}
            className="shrink-0 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-caption text-text-300 hover:bg-hover"
            title={t('goal.resume', { defaultValue: '继续' })}
          >
            <PlayIcon size={12} />
            {t('goal.resume', { defaultValue: '继续' })}
          </button>
        )}

        <button
          type="button"
          data-goal-action="clear"
          onClick={() => onCommand('/goal clear')}
          className="shrink-0 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-caption text-text-400 hover:bg-hover hover:text-text-200"
          title={t('goal.clear', { defaultValue: '清除' })}
        >
          <CloseIcon size={12} />
        </button>
      </div>

      {goal.reason ? (
        <div className="px-1 pb-0.5 text-ui-caption text-text-400" title={goal.reason}>
          {goal.reason}
        </div>
      ) : null}
    </div>
  )
})
