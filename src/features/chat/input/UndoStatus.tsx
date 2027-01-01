import { useTranslation } from 'react-i18next'
import { RedoIcon } from '../../../components/Icons'
import type { EditPhase } from '../../../api/conversation/editTransaction'

interface UndoStatusProps {
  revertSteps: number
  onRedo?: () => void
  onRedoAll?: () => void
  phase?: EditPhase | null
  error?: string
  onRetry?: () => void
  onCancel?: () => void
}

/** 纯展示组件 — 显隐动画由外层 PresenceItem 负责 */
export function UndoStatus({ revertSteps, onRedo, onRedoAll, phase, error, onRetry, onCancel }: UndoStatusProps) {
  const { t } = useTranslation(['chat', 'common'])
  if (phase === 'failed') {
    return (
      <div
        className="flex items-center gap-2 px-3 h-[32px] bg-danger-500/10 border border-danger-500/30 rounded-lg"
        data-edit-phase="failed"
        role="status"
      >
        <span className="text-ui-sm text-danger-600 whitespace-nowrap">{t('undoStatus.failed')}</span>
        {error && <span className="max-w-48 truncate text-ui-caption text-danger-600/80">{error}</span>}
        {onRetry && (
          <button
            type="button"
            data-compact
            onClick={onRetry}
            className="px-2 py-0.5 text-ui-sm text-danger-600 hover:bg-danger-500/15 rounded-md transition-colors"
          >
            {t('undoStatus.retry')}
          </button>
        )}
        {onCancel && (
          <button
            type="button"
            data-compact
            onClick={onCancel}
            className="px-2 py-0.5 text-ui-sm text-text-400 hover:bg-hover rounded-md transition-colors"
          >
            {t('undoStatus.cancel')}
          </button>
        )}
      </div>
    )
  }
  const syncing = phase === 'aborting' || phase === 'pending' || phase === 'syncing'
  return (
    <div className="flex items-center gap-2 px-3 h-[32px] bg-accent-main-100/10 border border-accent-main-100/20 rounded-lg">
      <div className="w-1.5 h-1.5 bg-accent-main-100 rounded-full animate-pulse" />
      <span className="text-ui-sm text-accent-main-000 whitespace-nowrap">
        {syncing ? t('undoStatus.syncing') : t('undoStatus.editing')}
        {revertSteps > 1 ? ` (${revertSteps})` : ''}
      </span>
      <button
        type="button"
        data-compact
        onClick={onRedo}
        className="flex items-center gap-1 px-2 py-0.5 text-ui-sm text-accent-main-000 hover:bg-accent-main-100/20 rounded-md transition-colors"
      >
        <RedoIcon size={12} />
        <span>{t('undoStatus.redo')}</span>
      </button>
      {revertSteps > 1 && (
        <button
          type="button"
          data-compact
          onClick={onRedoAll}
          className="flex items-center gap-1 px-2 py-0.5 text-ui-sm text-accent-main-000 hover:bg-accent-main-100/20 rounded-md transition-colors"
        >
          <span>{t('undoStatus.redoAll')}</span>
        </button>
      )}
      {syncing && onCancel && (
        <button
          type="button"
          data-compact
          onClick={onCancel}
          className="px-2 py-0.5 text-ui-sm text-text-400 hover:bg-hover rounded-md transition-colors"
        >
          {t('undoStatus.cancel')}
        </button>
      )}
    </div>
  )
}
