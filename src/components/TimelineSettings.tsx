// ============================================
// TimelineSettings — 时间线插件的设置面板
// ============================================
//
// 对齐 DSH 的设置页结构:顶部保存栏 + 分区(进度显示 / 任务跟踪),
// 每项 = 标签 + 说明气泡 + 控件。
//
// 草稿与已保存值分开:改动先落在草稿里,点「保存」才写回插件。
// 这样一组改动可以一起生效,也能一键放弃。

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleQuestionMarkIcon, Plus as PlusIcon, Trash2 as TrashIcon } from 'lucide-react'
import { Button, Chip, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch, Tooltip } from './ui'
import {
  DEFAULT_TIMELINE_CONFIG,
  formatReportPeriod,
  getTimelineConfig,
  REPORT_LEVEL_LIMITS,
  setTimelineConfig,
  type TimelineConfig,
  type TimelineLanguage,
} from '../api/timeline'
import { PluginRpcError } from '../api/pluginRpc'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'

const LANGUAGES: TimelineLanguage[] = ['ui', 'en', 'zh']
const PRECISIONS: Array<0 | 1 | 2> = [0, 1, 2]
const PROMPT_LIMIT = 8000

/** 与插件端同口径:1..5 级、严格递增、落在 1 分钟到 24 小时之间。返回 i18n key。 */
function reportPeriodsErrorKey(periods: readonly number[]): string | null {
  if (periods.length === 0) return 'workStatus.timeline.settings.levelsRequired'
  if (periods.length > REPORT_LEVEL_LIMITS.maxLevels) return 'workStatus.timeline.settings.levelsTooMany'
  for (const [index, period] of periods.entries()) {
    if (!Number.isFinite(period)) return 'workStatus.timeline.settings.levelNotNumber'
    if (period < REPORT_LEVEL_LIMITS.minPeriodMs || period > REPORT_LEVEL_LIMITS.maxPeriodMs) {
      return 'workStatus.timeline.settings.levelOutOfRange'
    }
    const previous = periods[index - 1]
    if (previous !== undefined && period <= previous) return 'workStatus.timeline.settings.levelNotIncreasing'
  }
  return null
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string
  hint?: string
  htmlFor?: string
  children: React.ReactNode
}) {
  const { t } = useTranslation('chat')
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-center gap-1">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-ui-xs text-text-400">
            {label}
          </label>
        ) : (
          <span className="text-ui-xs text-text-400">{label}</span>
        )}
        {hint && (
          <Tooltip content={hint}>
            <button
              type="button"
              aria-label={t('workStatus.timeline.settings.hintAbout', { label })}
              className="inline-flex shrink-0 items-center rounded text-text-500"
            >
              <CircleQuestionMarkIcon size={11} />
            </button>
          </Tooltip>
        )}
      </span>
      {children}
    </div>
  )
}

export interface TimelineSettingsProps {
  serverId?: string
}

export const TimelineSettings = memo(function TimelineSettings({ serverId }: TimelineSettingsProps) {
  const { t } = useTranslation('chat')
  const [saved, setSaved] = useState<TimelineConfig | null>(null)
  const [draft, setDraft] = useState<TimelineConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const config = await getTimelineConfig(serverId)
        if (!alive) return
        setSaved(config)
        setDraft(config)
        setUnavailable(null)
      } catch (error) {
        if (!alive) return
        const isUnavailable = error instanceof PluginRpcError && error.unavailable
        setUnavailable(isUnavailable ? t('workStatus.timeline.settings.unavailable') : String(error))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [serverId, t])

  const dirty = useMemo(
    () => saved !== null && draft !== null && JSON.stringify(saved) !== JSON.stringify(draft),
    [saved, draft],
  )

  const patch = useCallback((next: Partial<TimelineConfig>) => {
    setDraft(current => (current ? { ...current, ...next } : current))
    setMessage(null)
  }, [])

  const save = async () => {
    if (!draft || saving) return
    setSaving(true)
    setMessage(null)
    try {
      const next = await setTimelineConfig(draft, serverId)
      setSaved(next)
      setDraft(next)
      setMessage({ text: t('workStatus.timeline.settings.saved'), error: false })
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), error: true })
    } finally {
      setSaving(false)
    }
  }

  const discard = () => {
    setDraft(saved)
    setMessage(null)
  }

  const periods = draft?.reportPeriods ?? []

  /** 改某一级的时长;保持严格递增,越界的输入直接夹到合法区间。 */
  const patchPeriod = (index: number, next: number) => {
    if (!draft) return
    if (!Number.isFinite(next)) return
    const lower = index === 0 ? REPORT_LEVEL_LIMITS.minPeriodMs : draft.reportPeriods[index - 1] + 60_000
    const upper =
      index === draft.reportPeriods.length - 1
        ? REPORT_LEVEL_LIMITS.maxPeriodMs
        : draft.reportPeriods[index + 1] - 60_000
    const clamped = Math.min(Math.max(next, lower), Math.max(lower, upper))
    patch({
      reportPeriods: draft.reportPeriods.map((item, position) => (position === index ? clamped : item)),
    })
  }

  const addPeriod = () => {
    if (!draft || draft.reportPeriods.length >= REPORT_LEVEL_LIMITS.maxLevels) return
    const last = draft.reportPeriods.at(-1) ?? 15 * 60_000
    const next = Math.min(last * 4, REPORT_LEVEL_LIMITS.maxPeriodMs)
    if (next <= last) return
    patch({ reportPeriods: [...draft.reportPeriods, next] })
  }

  const removePeriod = (index: number) => {
    if (!draft || draft.reportPeriods.length <= 1) return
    patch({ reportPeriods: draft.reportPeriods.filter((_, position) => position !== index) })
  }

  const periodsErrorKey = reportPeriodsErrorKey(periods)

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-ui-caption text-text-400">
        {t('workStatus.timeline.settings.loading')}
      </div>
    )
  }

  if (unavailable !== null || !draft) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-ui-sm text-text-300">{t('workStatus.timeline.settings.unavailableTitle')}</p>
        <p className="text-ui-caption text-text-500">{unavailable ?? ''}</p>
      </div>
    )
  }

  const invalidReminder =
    !Number.isSafeInteger(draft.reminderIterations) ||
    draft.reminderIterations < 0 ||
    draft.reminderIterations > 1000
  const invalidPrompt = draft.taskPrompt.length > PROMPT_LIMIT
  const invalid = invalidReminder || invalidPrompt || periodsErrorKey !== null

  return (
    <div data-timeline-settings className="flex h-full min-h-0 flex-col bg-bg-100">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border-200/30 px-3 py-2">
        <span className="min-w-0 truncate text-ui-sm font-medium text-text-100">
          {t('workStatus.timeline.settings.title')}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            role="status"
            className={cn('text-ui-xs', message?.error ? 'text-danger-100' : 'text-text-500')}
          >
            {message?.text ?? (dirty ? t('workStatus.timeline.settings.unsaved') : t('workStatus.timeline.settings.upToDate'))}
          </span>
          {dirty && (
            <Button size="sm" variant="ghost" disabled={saving} onClick={discard}>
              {t('workStatus.timeline.settings.discard')}
            </Button>
          )}
          <Button size="sm" disabled={!dirty || saving || invalid} onClick={() => void save()}>
            {saving ? t('workStatus.timeline.settings.saving') : t('workStatus.timeline.settings.save')}
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3 custom-scrollbar">
        {message?.error && (
          <p role="alert" className="mb-3 rounded-md bg-danger-100/10 px-2 py-1.5 text-ui-xs text-danger-100">
            {message.text}
          </p>
        )}

        <section className="mb-5">
          <h3 className="mb-2 text-ui-sm font-medium text-text-200">
            {t('workStatus.timeline.settings.general')}
          </h3>
          <div className="flex flex-col gap-3">
            <Field
              label={t('workStatus.timeline.settings.language')}
              hint={t('workStatus.timeline.settings.languageHint')}
            >
              <Select
                value={draft.language}
                onValueChange={next => patch({ language: next as TimelineLanguage })}
              >
                <SelectTrigger aria-label={t('workStatus.timeline.settings.language')} className="h-7 w-32 text-ui-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LANGUAGES.map(language => (
                    <SelectItem key={language} value={language} className="text-ui-xs">
                      {t(`workStatus.timeline.settings.language_${language}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field
              label={t('workStatus.timeline.settings.decimals')}
              hint={t('workStatus.timeline.settings.decimalsHint')}
            >
              <Select
                value={String(draft.progressDecimals)}
                onValueChange={next => patch({ progressDecimals: Number(next) as 0 | 1 | 2 })}
              >
                <SelectTrigger aria-label={t('workStatus.timeline.settings.decimals')} className="h-7 w-20 text-ui-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRECISIONS.map(precision => (
                    <SelectItem key={precision} value={String(precision)} className="text-ui-xs">
                      {precision}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1">
                <span className="text-ui-xs text-text-400">
                  {t('workStatus.timeline.settings.segmented')}
                </span>
                <Tooltip content={t('workStatus.timeline.settings.segmentedHint')}>
                  <button
                    type="button"
                    aria-label={t('workStatus.timeline.settings.hintAbout', {
                      label: t('workStatus.timeline.settings.segmented'),
                    })}
                    className="inline-flex shrink-0 items-center rounded text-text-500"
                  >
                    <CircleQuestionMarkIcon size={11} />
                  </button>
                </Tooltip>
              </span>
              <Switch
                checked={draft.segmentedProgress}
                onCheckedChange={checked => patch({ segmentedProgress: checked })}
                aria-label={t('workStatus.timeline.settings.segmented')}
              />
            </div>
          </div>
        </section>

        <section className="mb-5">
          <h3 className="mb-2 text-ui-sm font-medium text-text-200">
            {t('workStatus.timeline.settings.tracking')}
          </h3>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1">
                <span className="text-ui-xs text-text-400">
                  {t('workStatus.timeline.settings.autoOpen')}
                </span>
                <Tooltip content={t('workStatus.timeline.settings.autoOpenHint')}>
                  <button
                    type="button"
                    aria-label={t('workStatus.timeline.settings.hintAbout', {
                      label: t('workStatus.timeline.settings.autoOpen'),
                    })}
                    className="inline-flex shrink-0 items-center rounded text-text-500"
                  >
                    <CircleQuestionMarkIcon size={11} />
                  </button>
                </Tooltip>
              </span>
              <Switch
                checked={draft.autoOpenSidebar}
                onCheckedChange={checked => patch({ autoOpenSidebar: checked })}
                aria-label={t('workStatus.timeline.settings.autoOpen')}
              />
            </div>

            <Field
              label={t('workStatus.timeline.settings.reminder')}
              hint={t('workStatus.timeline.settings.reminderHint')}
              htmlFor="timeline-reminder"
            >
              <span className="flex items-center gap-1.5">
                <input
                  id="timeline-reminder"
                  type="number"
                  min={0}
                  max={1000}
                  step={1}
                  value={draft.reminderIterations}
                  aria-invalid={invalidReminder || undefined}
                  onChange={event => patch({ reminderIterations: Number(event.currentTarget.value) })}
                  className="h-7 w-20 rounded-md border border-border-200/60 bg-bg-200/40 px-2 text-ui-xs tabular-nums text-text-200 outline-none focus:border-accent-main-100/60"
                />
                <span className="text-ui-xs text-text-500">{t('workStatus.timeline.settings.steps')}</span>
                {draft.reminderIterations === 0 && (
                  <Chip tone="neutral" size="xs">
                    {t('workStatus.timeline.settings.off')}
                  </Chip>
                )}
              </span>
            </Field>
          </div>
        </section>

        <section className="mb-5">
          <h3 className="mb-2 text-ui-sm font-medium text-text-200">
            {t('workStatus.timeline.settings.reports')}
          </h3>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1">
                <span className="text-ui-xs text-text-400">
                  {t('workStatus.timeline.settings.reportsEnabled')}
                </span>
                <Tooltip content={t('workStatus.timeline.settings.reportsEnabledHint')}>
                  <button
                    type="button"
                    aria-label={t('workStatus.timeline.settings.hintAbout', {
                      label: t('workStatus.timeline.settings.reportsEnabled'),
                    })}
                    className="inline-flex shrink-0 items-center rounded text-text-500"
                  >
                    <CircleQuestionMarkIcon size={11} />
                  </button>
                </Tooltip>
              </span>
              <Switch
                checked={draft.reportsEnabled}
                onCheckedChange={checked => patch({ reportsEnabled: checked })}
                aria-label={t('workStatus.timeline.settings.reportsEnabled')}
              />
            </div>

            {draft.reportsEnabled && (
              <Field
                label={t('workStatus.timeline.settings.levels')}
                hint={t('workStatus.timeline.settings.levelsHint')}
              >
                <div className="flex flex-col gap-1.5">
                  {periods.map((period, index) => (
                    <div
                      key={index}
                      data-report-level={index}
                      className="flex items-center gap-1.5 rounded-md border border-card-border bg-card px-2 py-1.5"
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-tint-strong text-ui-xs tabular-nums text-text-300">
                        {index + 1}
                      </span>
                      <span className="w-12 shrink-0 text-ui-xs text-text-400">
                        {formatReportPeriod(period)}
                      </span>
                      <input
                        type="number"
                        min={1}
                        step="any"
                        aria-label={t('workStatus.timeline.settings.levelPeriod', { index: index + 1 })}
                        value={Number((period / 60_000).toFixed(2))}
                        onChange={event =>
                          patchPeriod(index, Math.round(Number(event.currentTarget.value) * 60_000))
                        }
                        className="h-6 w-16 rounded border border-border-200/60 bg-bg-200/40 px-1.5 text-ui-xs tabular-nums text-text-200 outline-none focus:border-accent-main-100/60"
                      />
                      <span className="shrink-0 text-ui-xs text-text-500">
                        {t('workStatus.timeline.settings.minutes')}
                      </span>
                      <span className="min-w-0 flex-1" />
                      <button
                        type="button"
                        disabled={periods.length <= 1}
                        aria-label={t('workStatus.timeline.settings.removeLevel', { index: index + 1 })}
                        onClick={() => removePeriod(index)}
                        className={cn(
                          'flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400',
                          interactive.subtle,
                          interactive.disabled,
                        )}
                      >
                        <TrashIcon size={12} />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={periods.length >= REPORT_LEVEL_LIMITS.maxLevels}
                    onClick={addPeriod}
                    className={cn(
                      'flex items-center justify-center gap-1 rounded-md border border-dashed border-border-200/60 py-1.5 text-ui-xs text-text-400',
                      interactive.subtle,
                      interactive.disabled,
                    )}
                  >
                    <PlusIcon size={12} />
                    {t('workStatus.timeline.settings.addLevel')}
                  </button>
                  {periodsErrorKey && (
                    <p role="alert" className="text-ui-xs text-danger-100">
                      {t(periodsErrorKey)}
                    </p>
                  )}
                </div>
              </Field>
            )}
          </div>
        </section>

        <section>
          <h3 className="mb-2 text-ui-sm font-medium text-text-200">
            {t('workStatus.timeline.settings.prompt')}
          </h3>
          <Field label={t('workStatus.timeline.settings.promptLabel')} hint={t('workStatus.timeline.settings.promptHint')}>
            <textarea
              value={draft.taskPrompt}
              spellCheck={false}
              maxLength={PROMPT_LIMIT}
              rows={6}
              placeholder={t('workStatus.timeline.settings.promptPlaceholder')}
              aria-label={t('workStatus.timeline.settings.promptLabel')}
              aria-invalid={invalidPrompt || undefined}
              onChange={event => patch({ taskPrompt: event.currentTarget.value })}
              className="min-h-24 w-full resize-y rounded-md border border-border-200/60 bg-bg-200/40 px-2 py-1.5 font-mono text-ui-xs leading-relaxed text-text-200 outline-none focus:border-accent-main-100/60"
            />
            <div className="flex items-center justify-between text-ui-xs text-text-500">
              <span className="tabular-nums">
                {draft.taskPrompt.length} / {PROMPT_LIMIT}
              </span>
              <button
                type="button"
                onClick={() => patch({ taskPrompt: '' })}
                className={cn('rounded px-1.5 py-0.5', interactive.subtle)}
              >
                {t('workStatus.timeline.settings.resetPrompt')}
              </button>
            </div>
          </Field>
        </section>
      </div>
    </div>
  )
})

export { DEFAULT_TIMELINE_CONFIG }
