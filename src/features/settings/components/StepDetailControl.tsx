import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, EyeIcon, EyeOffIcon } from '../../../components/Icons'
import { ExpandableSection } from '../../../components/ui'
import {
  cloneStepDetail,
  matchStepDetailPreset,
  STEP_DETAIL_CATEGORIES,
  STEP_DETAIL_PRESETS,
  type StepDetail,
  type StepDetailCategory,
  type StepDetailPresetId,
  type StepPlacement,
} from '../../message/stepDetail'
import { cn } from '../../../utils/cn'
import { SegmentedControl, Toggle } from './SettingsUI'

interface StepDetailControlProps {
  value: StepDetail
  onChange: (next: StepDetail) => void
}

export function StepDetailControl({ value, onChange }: StepDetailControlProps) {
  const { t } = useTranslation('settings')
  const matchedPreset = matchStepDetailPreset(value)
  const [advancedOpen, setAdvancedOpen] = useState(() => matchedPreset === null)
  const [lastVisiblePlacements, setLastVisiblePlacements] = useState<
    Partial<Record<StepDetailCategory, Exclude<StepPlacement, 'hidden'>>>
  >({})

  const handlePresetChange = (presetId: string) => {
    const preset = STEP_DETAIL_PRESETS.find(item => item.id === (presetId as StepDetailPresetId))
    if (!preset) return
    onChange(cloneStepDetail(preset.value))
  }

  const toggleCategoryVisibility = (category: StepDetailCategory) => {
    const currentPlacement = value[category].placement
    if (currentPlacement !== 'hidden') {
      setLastVisiblePlacements(prev => ({ ...prev, [category]: currentPlacement }))
    }
    const restoredPlacement = lastVisiblePlacements[category] ?? 'grouped'
    onChange({
      ...value,
      [category]: {
        ...value[category],
        placement: currentPlacement === 'hidden' ? restoredPlacement : 'hidden',
      },
    })
  }

  const setCategoryPlacement = (category: StepDetailCategory, placement: Exclude<StepPlacement, 'hidden'>) => {
    onChange({
      ...value,
      [category]: {
        ...value[category],
        placement,
      },
    })
  }

  const toggleCategoryExpanded = (category: 'thinking' | 'shell' | 'edit') => {
    const current = value[category].details
    onChange({
      ...value,
      [category]: {
        ...value[category],
        details: current === 'expanded' ? 'collapsed' : 'expanded',
      },
    })
  }

  const activePresetDesc = t(`chat.stepDetail.presetDesc.${matchedPreset ?? 'custom'}`)

  return (
    <div className="flex flex-col gap-3 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="text-ui-sm font-medium text-text-100">{t('chat.stepDetail.title')}</span>
            {matchedPreset === null && (
              <span className="rounded bg-bg-200 px-1.5 py-0.5 text-ui-xs text-text-300">
                {t('chat.stepDetail.custom')}
              </span>
            )}
          </div>
          <span className="text-ui-xs text-text-400">{t('chat.stepDetail.desc')}</span>
        </div>

        <SegmentedControl
          value={matchedPreset ?? 'custom'}
          options={STEP_DETAIL_PRESETS.map(preset => ({
            value: preset.id,
            label: t(`chat.stepDetail.preset.${preset.id}`),
          }))}
          onChange={handlePresetChange}
        />
      </div>

      <p className="text-ui-xs text-text-400">{activePresetDesc}</p>

      <button
        type="button"
        onClick={() => setAdvancedOpen(prev => !prev)}
        className="flex items-center justify-between py-1 text-left text-ui-xs text-text-300 transition-colors hover:text-text-100"
        aria-expanded={advancedOpen}
      >
        <span>{t('chat.stepDetail.advanced')}</span>
        <ChevronDownIcon
          size={14}
          className={cn('text-text-400 transition-transform duration-150', advancedOpen ? '' : '-rotate-90')}
        />
      </button>

      <ExpandableSection show={advancedOpen}>
        <div className="ml-2 flex flex-col gap-2 border-l border-edge pl-3">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 pb-1 text-ui-xs text-text-400">
            <span>{t('chat.stepDetail.colCategory')}</span>
            <span className="text-center">{t('chat.stepDetail.colPlacement')}</span>
            <span className="w-12 text-right">{t('chat.stepDetail.colExpanded')}</span>
          </div>

          {STEP_DETAIL_CATEGORIES.map(category => {
            const entry = value[category]
            const isHidden = entry.placement === 'hidden'

            return (
              <div key={category} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 py-1">
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleCategoryVisibility(category)}
                    className="rounded p-1 text-text-400 transition-colors hover:bg-hover hover:text-text-100"
                    title={isHidden ? t('chat.stepDetail.show') : t('chat.stepDetail.hide')}
                    aria-label={t('chat.stepDetail.visibilityLabel', {
                      category: t(`chat.stepDetail.category.${category}`),
                    })}
                    aria-pressed={!isHidden}
                  >
                    {isHidden ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                  </button>
                  <span className={cn('truncate text-ui-xs', isHidden ? 'text-text-500 line-through' : 'text-text-200')}>
                    {t(`chat.stepDetail.category.${category}`)}
                  </span>
                </div>

                {isHidden ? (
                  <span className="px-2 text-ui-xs text-text-500">{t('chat.stepDetail.hidden')}</span>
                ) : (
                  <SegmentedControl
                    value={entry.placement}
                    options={[
                      { value: 'grouped', label: t('chat.stepDetail.grouped') },
                      { value: 'separate', label: t('chat.stepDetail.separate') },
                    ]}
                    onChange={val => setCategoryPlacement(category, val as Exclude<StepPlacement, 'hidden'>)}
                  />
                )}

                <div className="flex w-12 justify-end">
                  {'details' in entry && !isHidden ? (
                    <Toggle
                      enabled={entry.details === 'expanded'}
                      onChange={() => toggleCategoryExpanded(category as 'thinking' | 'shell' | 'edit')}
                    />
                  ) : (
                    <span className="text-ui-xs text-text-500">—</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </ExpandableSection>
    </div>
  )
}
