import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { CheckIcon } from '../../components/Icons'
import { LAYER_TOAST } from '../../constants/layers'

export interface OptionCopyFeedbackState {
  key: number
  x: number
  y: number
}

export function OptionCopyFeedback({ feedback }: { feedback: OptionCopyFeedbackState | null }) {
  const { t } = useTranslation('common')

  if (!feedback || typeof document === 'undefined') return null

  const viewportWidth = typeof window === 'undefined' ? feedback.x : window.innerWidth
  const x = Math.min(Math.max(feedback.x, 44), Math.max(44, viewportWidth - 44))
  const placeBelow = feedback.y < 48

  return createPortal(
    <div
      key={feedback.key}
      role="status"
      aria-live="polite"
      data-copy-feedback="true"
      className="pointer-events-none fixed flex items-center gap-1 rounded-lg border border-popover-border bg-menu px-2 py-1 text-ui-xs font-medium text-text-100 shadow-floating animate-in fade-in duration-150"
      style={{
        left: x,
        top: feedback.y,
        zIndex: LAYER_TOAST,
        transform: placeBelow ? 'translate(-50%, 12px)' : 'translate(-50%, calc(-100% - 12px))',
      }}
    >
      <CheckIcon size={12} className="text-success-100" />
      <span>{t('copied')}</span>
    </div>,
    document.body,
  )
}