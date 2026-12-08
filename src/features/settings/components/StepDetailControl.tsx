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
import { SegmentedControl, SettingRow, Toggle } from './SettingsUI'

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
    <>
      <SettingRow
        label={
          <span className="inline-flex items-center gap-2">
            <span>{t('chat.stepDetail.title')}</span>
            {matchedPreset === null && (
              <span className="rounded bg-bg-200 px-1.5 py-0.5 text-ui-xs font-normal text-text-300">
                {t('chat.stepDetail.custom')}
              </span>
            )}
          </span>
        }
        description={t('chat.stepDetail.desc')}
        searchContext={t('chat.stepDetail.title')}
      >
        <SegmentedControl
          value={matchedPreset ?? 'custom'}
          options={STEP_DETAIL_PRESETS.map(preset => ({
            value: preset.id,
            label: t(`chat.stepDetail.preset.${preset.id}`),
          }))}
          onChange={handlePresetChange}
        />
      </SettingRow>

      <SettingRow
        label={t('chat.stepDetail.advanced')}
        description={activePresetDesc}
        onClick={() => setAdvancedOpen(prev => !prev)}
      >
        <ChevronDownIcon
          size={14}
          className={cn('text-text-400 transition-transform duration-150', advancedOpen ? '' : '-rotate-90')}
        />
      </SettingRow>

      <ExpandableSection show={advancedOpen}>
        <div className="ml-4 mr-4 mb-3 border-l border-edge pl-3.5 pt-1">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_4.5rem] items-center gap-x-3 border-b border-edge-muted/60 pb-2 text-ui-xs font-medium text-text-400">
            <span>{t('chat.stepDetail.colCategory')}</span>
            <span className="text-center">{t('chat.stepDetail.colPlacement')}</span>
            <span className="text-right">{t('chat.stepDetail.colExpanded')}</span>
          </div>

          <div className="divide-y divide-edge-muted/50">
            {STEP_DETAIL_CATEGORIES.map(category => {
              const entry = value[category]
              const isHidden = entry.placement === 'hidden'
              const categoryLabel = t(`chat.stepDetail.category.${category}`)

              return (
                <div key={category} className="grid grid-cols-[minmax(0,1fr)_auto_4.5rem] items-center gap-x-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleCategoryVisibility(category)}
                      className="shrink-0 rounded p-1 text-text-400 transition-colors hover:bg-hover hover:text-text-100"
                      title={isHidden ? t('chat.stepDetail.show') : t('chat.stepDetail.hide')}
                      aria-label={t('chat.stepDetail.visibilityLabel', { category: categoryLabel })}
                      aria-pressed={!isHidden}
                    >
                      {isHidden ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                    </button>
                    <span className={cn('truncate text-ui-sm', isHidden ? 'text-text-500 line-through' : 'text-text-200')}>
                      {categoryLabel}
                    </span>
                  </div>

                  {isHidden ? (
                    <span className="min-w-[88px] text-center text-ui-xs text-text-500">{t('chat.stepDetail.hidden')}</span>
                  ) : (
                    <SegmentedControl
                      size="sm"
                      value={entry.placement}
                      options={[
                        { value: 'grouped', label: t('chat.stepDetail.grouped') },
                        { value: 'separate', label: t('chat.stepDetail.separate') },
                      ]}
                      onChange={val => setCategoryPlacement(category, val as Exclude<StepPlacement, 'hidden'>)}
                    />
                  )}

                  <div className="flex justify-end">
                    {'details' in entry && !isHidden ? (
                      <Toggle
                        enabled={entry.details === 'expanded'}
                        ariaLabel={`${categoryLabel} - ${t('chat.stepDetail.colExpanded')}`}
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
        </div>
      </ExpandableSection>
    </>
  )
}
