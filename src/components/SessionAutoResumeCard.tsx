import { memo, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  sessionAutoResumeStore,
  useSessionAutoResume,
  type AutoResumeItem,
  type ResumeSessionExecutor,
} from '../store/sessionAutoResumeStore'
import { Checkbox } from './ui'
import { CloseIcon, PlayIcon } from './Icons'
import { cn } from '../utils/cn'

export interface SessionAutoResumeCardProps {
  onOpenSession: (sessionId: string, directory?: string) => void
  onResumeSession: ResumeSessionExecutor
}

export const SessionAutoResumeCard = memo(function SessionAutoResumeCard({
  onOpenSession,
  onResumeSession,
}: SessionAutoResumeCardProps) {
  const { t } = useTranslation('components')
  const { enabled, items } = useSessionAutoResume()
  const [unselected, setUnselected] = useState<Set<string>>(() => new Set())
  const [submitting, setSubmitting] = useState(false)

  const awaiting = items.filter(item => item.status === 'awaiting-decision')
  const progress = items.filter(item => item.status !== 'awaiting-decision')

  const toggleSelect = useCallback((sessionId: string) => {
    setUnselected(prev => {
      const next = new Set(prev)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      return next
    })
  }, [])

  const selectedIds = awaiting.filter(item => !unselected.has(item.sessionId)).map(item => item.sessionId)

  const handleResume = useCallback(async () => {
    if (submitting || selectedIds.length === 0) return
    setSubmitting(true)
    try {
      await sessionAutoResumeStore.resumeSelected(selectedIds, onResumeSession)
    } finally {
      setSubmitting(false)
    }
  }, [onResumeSession, selectedIds, submitting])

  if (!enabled || items.length === 0) return null

  const settledCount = progress.filter(i => i.status === 'resumed' || i.status === 'failed').length
  const failedCount = progress.filter(i => i.status === 'failed').length
  const allSettled = progress.length > 0 && settledCount === progress.length

  return (
    <section
      aria-label={t('autoResume.panelLabel')}
      className="fixed top-14 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-edge bg-card/95 p-3 shadow-lg backdrop-blur-md space-y-3"
    >
      {awaiting.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-ui-caption font-semibold text-text-100">
                {t('autoResume.askHeading', { count: awaiting.length })}
              </h2>
              <p className="mt-0.5 text-ui-sm text-text-400">{t('autoResume.askHint')}</p>
            </div>
            <button
              type="button"
              onClick={() => sessionAutoResumeStore.dismiss()}
              aria-label={t('autoResume.dismiss')}
              className="rounded p-1 text-text-400 hover:bg-hover hover:text-text-100 transition-colors"
            >
              <CloseIcon size={13} />
            </button>
          </div>

          <ul className="max-h-44 overflow-y-auto space-y-1">
            {awaiting.map(item => {
              const checked = !unselected.has(item.sessionId)
              const label = item.title || t('autoResume.untitled')
              return (
                <li
                  key={item.sessionId}
                  className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-hover/60 transition-colors"
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={() => toggleSelect(item.sessionId)}
                    aria-label={label}
                  />
                  <button
                    type="button"
                    onClick={() => onOpenSession(item.sessionId, item.directory)}
                    className="min-w-0 flex-1 truncate text-left text-ui-caption text-text-200 hover:text-text-100"
                    title={label}
                  >
                    {label}
                  </button>
                </li>
              )
            })}
          </ul>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={() => sessionAutoResumeStore.dismiss()}
              className="rounded-md px-2.5 py-1 text-ui-sm text-text-300 hover:bg-hover hover:text-text-100 transition-colors"
            >
              {t('autoResume.dismiss')}
            </button>
            <button
              type="button"
              disabled={submitting || selectedIds.length === 0}
              onClick={() => void handleResume()}
              className="inline-flex items-center gap-1 rounded-md bg-accent-main-100 px-2.5 py-1 text-ui-sm font-medium text-oncolor-100 hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              <PlayIcon size={11} />
              {t('autoResume.resumeSelected', { count: selectedIds.length })}
            </button>
          </div>
        </div>
      )}

      {progress.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-ui-caption font-semibold text-text-100">
              {allSettled
                ? failedCount > 0
                  ? t('autoResume.progressPartial', {
                      resumed: settledCount - failedCount,
                      failed: failedCount,
                    })
                  : t('autoResume.progressDone', { count: settledCount })
                : t('autoResume.progressRunning', { done: settledCount, total: progress.length })}
            </h2>
            {allSettled && (
              <button
                type="button"
                onClick={() => sessionAutoResumeStore.closeReport()}
                className="rounded px-2 py-0.5 text-ui-sm text-text-300 hover:bg-hover hover:text-text-100 transition-colors"
              >
                {t('autoResume.close')}
              </button>
            )}
          </div>

          {!allSettled && (
            <div className="h-1 w-full overflow-hidden rounded-full bg-bg-200">
              <div
                className="h-full bg-accent-main-100 transition-[width] duration-200"
                style={{ width: `${(settledCount / progress.length) * 100}%` }}
              />
            </div>
          )}

          <ul className="max-h-44 overflow-y-auto space-y-1">
            {progress.map((item: AutoResumeItem) => {
              const label = item.title || t('autoResume.untitled')
              return (
                <li key={item.sessionId} className="space-y-0.5">
                  <div className="flex items-center gap-2 text-ui-caption">
                    <span
                      className={cn(
                        'inline-block size-1.5 shrink-0 rounded-full',
                        item.status === 'resumed'
                          ? 'bg-success-100'
                          : item.status === 'failed'
                            ? 'bg-danger-100'
                            : item.status === 'resuming'
                              ? 'bg-accent-main-100 animate-pulse'
                              : 'bg-text-400',
                      )}
                    />
                    <button
                      type="button"
                      onClick={() => onOpenSession(item.sessionId, item.directory)}
                      className="min-w-0 flex-1 truncate text-left text-text-200 hover:text-text-100"
                      title={label}
                    >
                      {label}
                    </button>
                    <span
                      className={cn(
                        'shrink-0 text-ui-sm',
                        item.status === 'failed' ? 'text-danger-100' : 'text-text-400',
                      )}
                    >
                      {t(`autoResume.status.${item.status}`)}
                    </span>
                  </div>
                  {item.error && <p className="pl-3.5 text-ui-sm text-danger-100">{item.error}</p>}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
})
