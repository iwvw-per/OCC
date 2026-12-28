// ============================================
// ToastContainer - 顶部右侧通知弹窗
// ============================================
//
// 位置：PC 右上角固定，移动端顶部居中全宽
// 动画：从上方滑入（translateY 负值），shouldRender + isVisible 两阶段
// 交互：悬停暂停自动消失倒计时，鼠标离开后恢复
// 上限：由 store 的 MAX_TOASTS 控制，新 toast 覆盖最旧的
// 点击：跳转到对应 session + 标记通知已读

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  useNotificationStore,
  notificationStore,
  type ToastItem,
  type NotificationType,
} from '../store/notificationStore'
import { hasUpdateAvailable, shouldShowUpdateToast, updateStore, useUpdateStore } from '../store/updateStore'
import { LAYER_TOAST } from '../constants/layers'
import { CloseIcon, HandIcon, QuestionIcon, CheckIcon, AlertCircleIcon, DownloadIcon, UndoIcon, ArchiveIcon, TrashIcon } from './Icons'
import { undoableSessionActionStore, useUndoableSessionActions } from '../store/undoableSessionActionStore'

// ============================================
// 类型图标映射
// ============================================

const typeConfig: Record<
  NotificationType,
  {
    icon: typeof HandIcon
    color: string
    bgAccent: string
  }
> = {
  permission: { icon: HandIcon, color: 'text-warning-100', bgAccent: 'bg-warning-bg' },
  question: { icon: QuestionIcon, color: 'text-info-100', bgAccent: 'bg-info-bg' },
  completed: { icon: CheckIcon, color: 'text-success-100', bgAccent: 'bg-success-bg' },
  error: { icon: AlertCircleIcon, color: 'text-danger-100', bgAccent: 'bg-danger-bg' },
}

// ============================================
// 单个 Toast
// ============================================

function Toast({ item, onDismiss, onClick }: { item: ToastItem; onDismiss: () => void; onClick: () => void }) {
  const { t } = useTranslation(['components', 'common'])
  const { notification, exiting } = item
  const config = typeConfig[notification.type]
  const Icon = config.icon

  // 进入动画
  const [isVisible, setIsVisible] = useState(false)
  useEffect(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setIsVisible(true))
    })
  }, [])

  // 悬停暂停
  const handleMouseEnter = useCallback(() => {
    notificationStore.pauseToast(notification.id)
  }, [notification.id])

  const handleMouseLeave = useCallback(() => {
    notificationStore.resumeToast(notification.id)
  }, [notification.id])

  const show = isVisible && !exiting

  return (
    <div
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      style={{
        transition: show
          ? 'opacity var(--motion-popup-duration) var(--motion-popup-easing), transform var(--motion-popup-duration) var(--motion-popup-easing), background-color 150ms ease, border-color 150ms ease'
          : 'opacity var(--motion-popup-exit-duration) var(--motion-popup-exit-easing), transform var(--motion-popup-exit-duration) var(--motion-popup-exit-easing)',
        opacity: show ? 1 : 0,
        transform: show ? 'translateY(0) translateX(0) scale(1)' : 'translateY(-4px) translateX(12px) scale(0.98)',
        pointerEvents: show ? 'auto' : 'none',
      }}
      className="group relative flex items-center gap-2.5 px-3 py-2.5 bg-toast border border-popover-border rounded-xl shadow-floating cursor-default-ui hover:border-edge-strong pointer-events-auto"
      onClick={onClick}
      role="alert"
      data-haptic="light"
    >
      {/* Icon with accent background */}
      <div className={`shrink-0 flex items-center justify-center w-6 h-6 rounded-md ${config.bgAccent}`}>
        <Icon size={14} className={config.color} />
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="text-ui-caption font-medium text-text-100 truncate leading-tight">
          {notification.title}
        </div>
        {notification.body && (
          <div className="text-ui-sm text-text-300 truncate mt-0.5 leading-tight">
            {notification.body}
          </div>
        )}
      </div>

      {/* Close — always visible */}
      <button
        type="button"
        className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md text-text-400 hover:text-text-200 hover:bg-hover active:bg-selected transition-colors duration-150"
        onClick={e => {
          e.stopPropagation()
          onDismiss()
        }}
        aria-label={t('common:dismiss')}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  )
}

function UpdateToast({ onOpenAbout }: { onOpenAbout: () => void }) {
  const { t } = useTranslation(['settings', 'common'])
  const updateState = useUpdateStore()
  const latestVersion = updateState.latestRelease?.tagName || `v${updateState.currentVersion}`
  const show = shouldShowUpdateToast(updateState)

  if (!show || !hasUpdateAvailable(updateState)) return null

  return (
    <div
      style={{
        animation: 'toast-update-enter 200ms var(--motion-popup-easing)',
      }}
      className="group relative flex items-center gap-2.5 px-3 py-2.5 bg-toast border border-popover-border rounded-xl shadow-floating cursor-default-ui hover:border-edge-strong transition-colors duration-150 pointer-events-auto"
      onClick={() => {
        updateStore.hideToastForCurrentVersion()
        onOpenAbout()
      }}
      data-haptic="light"
      role="status"
    >
      <div className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md bg-info-bg">
        <DownloadIcon size={14} className="text-info-100" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="text-ui-caption font-medium text-text-100 truncate leading-tight">
          {t('about.toastTitle', { version: latestVersion })}
        </div>
        <div className="text-ui-sm text-text-300 truncate mt-0.5 leading-tight">
          {t('about.toastBody')}
        </div>
      </div>

      <button
        type="button"
        className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md text-text-400 hover:text-text-200 hover:bg-hover active:bg-selected transition-colors duration-150"
        onClick={e => {
          e.stopPropagation()
          updateStore.dismissCurrentVersion()
        }}
        aria-label={t('common:dismiss')}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  )
}

// ============================================
// Container — 平铺布局
// ============================================
//
// toast 上限由 store 的 MAX_TOASTS 控制，新的覆盖旧的。
// 点击 toast 跳转 session 并标记对应通知已读。
// 2+ 条时右对齐显示 clear all 文字按钮。

export function ToastContainer({ onOpenAbout }: { onOpenAbout: () => void }) {
  const { t } = useTranslation(['components', 'common'])
  const { toasts } = useNotificationStore()
  const undoActions = useUndoableSessionActions()

  const updateState = useUpdateStore()
  const showUpdateToast = shouldShowUpdateToast(updateState)

  if (!showUpdateToast && toasts.length === 0 && undoActions.length === 0) return null

  const handleClick = (item: ToastItem) => {
    const { id, sessionId, directory } = item.notification
    notificationStore.dismissToast(id)
    notificationStore.markRead(id)
    if (sessionId) {
      const dir = directory ? `?dir=${directory}` : ''
      window.location.assign(`#/session/${sessionId}${dir}`)
    }
  }

  return (
    <>
      <style>{`@keyframes toast-update-enter { from { opacity: 0; transform: translateY(-4px) translateX(12px) scale(0.98); } to { opacity: 1; transform: translateY(0) translateX(0) scale(1); } }`}</style>
      <div
        className="toast-safe-top absolute right-3 left-3 md:left-auto md:w-80 flex flex-col gap-2 pointer-events-none"
        style={{ zIndex: LAYER_TOAST }}
      >
      <UpdateToast onOpenAbout={onOpenAbout} />

      {undoActions.map(action => (
        <div
          key={action.id}
          role="status"
          data-undo-toast
          className="group relative flex items-center gap-2.5 px-3 py-2.5 bg-toast border border-popover-border rounded-xl shadow-floating cursor-default-ui hover:border-edge-strong transition-colors duration-150 pointer-events-auto"
        >
          <div
            className={`shrink-0 flex items-center justify-center w-6 h-6 rounded-md ${
              action.kind === 'delete' ? 'bg-danger-bg' : 'bg-info-bg'
            }`}
          >
            {action.kind === 'delete' ? (
              <TrashIcon size={14} className="text-danger-100" />
            ) : (
              <ArchiveIcon size={14} className="text-info-100" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-ui-caption font-medium text-text-100 truncate leading-tight">
              {action.title}
            </div>
            {action.body && (
              <div className="text-ui-sm text-text-300 truncate mt-0.5 leading-tight">{action.body}</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => undoableSessionActionStore.undo(action.id)}
            className="shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-1 text-ui-xs font-medium text-accent-brand hover:bg-hover active:bg-selected transition-colors"
          >
            <UndoIcon size={12} />
            {t('common:undo')}
          </button>
        </div>
      ))}

      {toasts.map(item => (
        <Toast
          key={item.notification.id}
          item={item}
          onDismiss={() => notificationStore.dismissToast(item.notification.id)}
          onClick={() => handleClick(item)}
        />
      ))}

      {/* Clear all — 轻量文字按钮，右对齐 */}
      {toasts.length >= 2 && (
        <div className="flex justify-end pointer-events-auto">
          <button
            type="button"
            className="text-ui-xs font-medium text-text-300 bg-toast border border-popover-border shadow-floating px-2.5 py-1 rounded-md hover:bg-hover hover:border-edge-strong active:bg-selected transition-colors duration-150"
            onClick={() => notificationStore.dismissAllToasts()}
          >
            {t('toast.clearAll')}
          </button>
        </div>
      )}
      </div>
    </>
  )
}
