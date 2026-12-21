// ============================================
// TimelineDiscussion — 讨论列表与输入
// ============================================

import { memo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Chip } from './ui'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'
import { filterAnnotations } from '../features/workStatus/timelineAnnotations'
import { formatClockSeconds } from '../features/workStatus/timelineFormat'
import type { TimelineAnnotation, TimelineAnnotationTarget } from '../api/timeline'

export interface TimelineDiscussionProps {
  annotations: readonly TimelineAnnotation[]
  target: TimelineAnnotationTarget
  /** 返回 `false` 表示提交失败,草稿要保留给用户重试。 */
  onSubmit: (text: string) => Promise<boolean | void> | boolean | void
  busy?: boolean
}

export const TimelineDiscussion = memo(function TimelineDiscussion({
  annotations,
  target,
  onSubmit,
  busy,
}: TimelineDiscussionProps) {
  const { t } = useTranslation('chat')
  const [draft, setDraft] = useState('')
  const sending = useRef(false)
  const items = filterAnnotations(annotations, target)

  const submit = async () => {
    const text = draft.trim()
    // busy 从点击到 setBusy(true) 之间有一拍空窗,连点会发两条;
    // ref 是同步的,能把这段空窗堵住。
    if (!text || busy || sending.current) return
    sending.current = true
    try {
      // 失败时保留草稿:用户刚写的一整段话不该因为提交失败一起消失。
      const ok = await onSubmit(text)
      if (ok !== false) setDraft('')
    } finally {
      sending.current = false
    }
  }

  return (
    <section className="mt-5 border-t border-border-200/50 pt-4">
      <div className="mb-2 flex items-center gap-1.5">
        <span className="text-ui-sm font-medium text-text-200">{t('workStatus.timeline.discussion')}</span>
        <Chip tone="neutral" size="xs" className="tabular-nums">
          {items.length}
        </Chip>
      </div>

      {items.length === 0 ? (
        <p className="text-ui-caption text-text-500">{t('workStatus.timeline.noDiscussion')}</p>
      ) : (
        <ul role="list" aria-live="polite" className="flex flex-col gap-2">
          {items.map(item => (
            <li key={item.id} className="rounded-md border border-border-200/50 bg-bg-200/40 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-1.5 text-ui-xs text-text-500">
                <span className="tabular-nums">{formatClockSeconds(item.createdAt)}</span>
                {item.control && (
                  <Chip tone={item.control.action === 'pause' ? 'warning' : 'info'} size="xs">
                    {item.control.action === 'pause'
                      ? t('workStatus.timeline.controlPause')
                      : t('workStatus.timeline.controlResume')}
                  </Chip>
                )}
                {item.control?.state === 'applied' && (
                  <Chip tone="success" size="xs">
                    {t('workStatus.timeline.controlApplied')}
                  </Chip>
                )}
                {/* 请求送达未知要和「已处理」区分开,否则用户会误以为已经生效。 */}
                {item.control?.delivery === 'unknown' && item.control.state !== 'applied' && (
                  <Chip tone="warning" size="xs">
                    {t('workStatus.timeline.controlUnknown')}
                  </Chip>
                )}
                <Chip
                  tone={item.reply ? 'success' : 'info'}
                  size="xs"
                  className="ml-auto"
                >
                  {item.reply ? t('workStatus.timeline.replied') : t('workStatus.timeline.open')}
                </Chip>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-ui-sm text-text-200">{item.text}</p>
              {item.reply && (
                <div className="mt-1.5 border-l-2 border-success-100/50 pl-2">
                  <span className="text-ui-xs text-text-500">{t('workStatus.timeline.reply')}</span>
                  <p className="whitespace-pre-wrap break-words text-ui-sm text-text-300">{item.reply.text}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <form
        className="mt-2 flex items-end gap-2"
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <textarea
          value={draft}
          onChange={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            // Ctrl/⌘+Enter 提交;裸 Enter 保留换行,讨论里常有分条内容。
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void submit()
            }
          }}
          rows={2}
          aria-label={t('workStatus.timeline.discussLabel')}
          placeholder={t('workStatus.timeline.discussPlaceholder')}
          className="min-h-[52px] min-w-0 flex-1 resize-y rounded-md border border-border-200/60 bg-bg-200/40 px-2 py-1.5 text-ui-sm text-text-100 outline-none focus:border-accent-main-100/60"
        />
        <button
          type="submit"
          disabled={!draft.trim() || busy}
          className={cn(
            'h-7 shrink-0 rounded-md px-2.5 text-ui-xs',
            draft.trim() && !busy ? 'bg-selected text-text-100' : 'text-text-500',
            interactive.subtle,
            interactive.disabled,
          )}
        >
          {busy ? t('workStatus.timeline.sending') : t('workStatus.timeline.send')}
        </button>
      </form>
    </section>
  )
})
