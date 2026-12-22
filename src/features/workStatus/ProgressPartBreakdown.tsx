import { useTranslation } from 'react-i18next'
import { PART_LABEL_KEY } from './progressLabels'
import type { ProgressPart, ProgressState } from './taskTreeProgress'

export function ProgressPartBreakdown({
  state,
  parts,
  decimals = 1,
}: {
  state: ProgressState
  parts: ProgressPart
  decimals?: number
}) {
  const { t } = useTranslation('chat')
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-text-200">
        {t(PART_LABEL_KEY[state])} · {t('workStatus.timeline.partShare', {
          percent: (parts.fraction * 100).toFixed(decimals),
          count: parts.leaves,
        })}
      </span>
      <span className="flex flex-col gap-0.5 text-text-400">
        {parts.titles.slice(0, 5).map(title => (
          <span key={title} className="max-w-[260px] truncate">
            {title}
          </span>
        ))}
        {parts.leaves > 5 && <span>{t('workStatus.timeline.partMore', { count: parts.leaves - 5 })}</span>}
      </span>
    </div>
  )
}
