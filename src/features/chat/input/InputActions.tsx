import { memo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownIcon, CloseIcon, PermissionListIcon, QuestionIcon } from '../../../components/Icons'
import { NativeTooltip } from '../../../components/ui'
import { UndoStatus } from './UndoStatus'
import type { EditPhase } from '../../../api/conversation/editTransaction'
import { usePresence } from '../../../hooks'
import type { CollapsedDialogInfo } from '../InputBox'

// ============================================
// PresenceItem — 通用的入场/退场动画包装器
// ============================================

export function PresenceItem({ show, children }: { show: boolean; children: ReactNode }) {
  const { shouldRender, ref } = usePresence<HTMLDivElement>(show, {
    from: { opacity: 0 },
    to: { opacity: 1 },
    duration: 0.15,
  })
  if (!shouldRender) return null
  return (
    <div ref={ref} className="shrink-0 pointer-events-auto">
      {children}
    </div>
  )
}

// ============================================
// FloatingActions — 输入框上方的浮动操作栏
// permission capsule / question capsule / undo status / scroll-to-bottom
// （移动端收起态回底由右下角 ChatFab 承担；展开态与桌面端在此显示悬浮回底按钮）
// ============================================

interface FloatingActionsProps {
  canRedo?: boolean
  revertSteps?: number
  onRedo?: () => void
  onRedoAll?: () => void
  editTransactionPhase?: EditPhase | null
  editTransactionError?: string
  onRetryUndo?: () => void
  onCancelUndo?: () => void
  collapsedPermission?: CollapsedDialogInfo
  collapsedQuestion?: CollapsedDialogInfo
  /** 离开底部且未收起时显示快速回到底部按钮 */
  showScrollToBottom?: boolean
  onScrollToBottom?: () => void
  /**
   * 会话里堆积的「重型内联内容」提示。
   *
   * 用于解释一个反直觉的故障：用户只发「继续」两个字却收到 413。
   * 真实原因是 agent 读了若干张截图，base64 一直留在服务端上下文里，
   * 转发给模型时超过上游上限。前端无法减小它，但必须提前说明，
   * 否则用户完全无法理解这个错误。
   */
  heavyContent?: { label: string; onDismiss?: () => void }
}

export const FloatingActions = memo(function FloatingActions({
  canRedo,
  revertSteps,
  onRedo,
  onRedoAll,
  editTransactionPhase,
  editTransactionError,
  onRetryUndo,
  onCancelUndo,
  collapsedPermission,
  collapsedQuestion,
  showScrollToBottom,
  onScrollToBottom,
  heavyContent,
}: FloatingActionsProps) {
  const { t } = useTranslation('chat')
  return (
    <div className="flex items-center justify-center gap-2 pointer-events-none">
      {/* Scroll to Bottom — 桌面端及展开态离开底部时快速回底 */}
      <PresenceItem show={Boolean(showScrollToBottom && onScrollToBottom)}>
        {onScrollToBottom && (
          <NativeTooltip>
            <button
              type="button"
              onClick={onScrollToBottom}
              title={t('inputActions.scrollToBottom')}
              aria-label={t('inputActions.scrollToBottom')}
              data-haptic="light"
              className="inline-flex size-8 items-center justify-center rounded-full border border-edge bg-menu text-text-200 shadow-raised transition-[background-color,color,box-shadow] duration-150 hover:bg-menu-hover hover:text-text-100 active:bg-menu-hover active:shadow-inset-well"
            >
              <ArrowDownIcon size={15} />
            </button>
          </NativeTooltip>
        )}
      </PresenceItem>
      {/* Collapsed Permission Capsule */}
      <PresenceItem show={!!collapsedPermission}>
        {collapsedPermission && (
          <button
            type="button"
            onClick={collapsedPermission.onExpand}
            className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-accent-main-100/10 border border-accent-main-100/20 text-ui-caption leading-none text-accent-main-000 hover:bg-accent-main-100/20 transition-colors"
          >
            <PermissionListIcon size={14} />
            <span className="whitespace-nowrap">{collapsedPermission.label}</span>
            {collapsedPermission.queueLength > 1 && (
              <span className="text-ui-xs opacity-70">+{collapsedPermission.queueLength - 1}</span>
            )}
          </button>
        )}
      </PresenceItem>

      {/* Collapsed Question Capsule */}
      <PresenceItem show={!!collapsedQuestion}>
        {collapsedQuestion && (
          <button
            type="button"
            onClick={collapsedQuestion.onExpand}
            className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-accent-main-100/10 border border-accent-main-100/20 text-ui-caption leading-none text-accent-main-000 hover:bg-accent-main-100/20 transition-colors"
          >
            <QuestionIcon size={14} />
            <span className="whitespace-nowrap">{collapsedQuestion.label}</span>
            {collapsedQuestion.queueLength > 1 && (
              <span className="text-ui-xs opacity-70">+{collapsedQuestion.queueLength - 1}</span>
            )}
          </button>
        )}
      </PresenceItem>

      <PresenceItem
        show={Boolean(
          canRedo ||
            (editTransactionPhase &&
              editTransactionPhase !== 'idle' &&
              editTransactionPhase !== 'synced'),
        )}
      >
        {Boolean(
          canRedo ||
            (editTransactionPhase &&
              editTransactionPhase !== 'idle' &&
              editTransactionPhase !== 'synced'),
        ) && (
          <UndoStatus
            revertSteps={revertSteps ?? 0}
            onRedo={onRedo}
            onRedoAll={onRedoAll}
            phase={editTransactionPhase}
            error={editTransactionError}
            onRetry={onRetryUndo}
            onCancel={onCancelUndo}
          />
        )}
      </PresenceItem>

      {/* 上下文过重量提示：解释「只发两个字也 413」，并给出脱困路径 */}
      <PresenceItem show={!!heavyContent}>
        {heavyContent && (
          <span
            className={`flex items-center gap-1.5 h-8 rounded-lg bg-bg-100/95 border border-warning-100/40 text-ui-caption leading-none text-warning-100 shadow-raised ${heavyContent.onDismiss ? 'pl-3 pr-1.5' : 'px-3'}`}
          >
            <span className="whitespace-nowrap">{heavyContent.label}</span>
            {heavyContent.onDismiss && (
              <button
                type="button"
                data-compact
                onClick={heavyContent.onDismiss}
                title={t('inputActions.dismissHeavyContext')}
                aria-label={t('inputActions.dismissHeavyContext')}
                className="inline-flex size-5 items-center justify-center rounded-md text-warning-100/80 transition-colors hover:bg-warning-100/15 hover:text-warning-100"
              >
                <CloseIcon size={11} />
              </button>
            )}
          </span>
        )}
      </PresenceItem>
    </div>
  )
})
