import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CircularProgress } from '../../components/CircularProgress'
import { MinimizeIcon } from '../../components/Icons'
import { HintTooltip, Popover, PopoverContent, PopoverTrigger } from '../../components/ui'
import { formatCost, formatTokens, useSessionStats } from '../../hooks'
import {
  COMPACTION_THRESHOLD_PRESETS,
  compactRatio,
  compactionBufferForFill,
  compactionBufferForThreshold,
  compactionThresholdPercent,
  resolveCompactionThreshold,
  resolveMcodeCompactionThreshold,
} from '../../utils/contextWindow'
import { saveCompactionBuffer, useCompactionConfig } from '../../api/compactionConfig'
import { getHarnessCapabilities, getHarnessId } from '../../api/harness/registry'
import { getMcodeRuntimeConfig, setMcodeRuntimeConfig } from '../../api/mcodeAdmin'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'

interface ContextUsageRingProps {
  contextLimit: number
  /** 当前模型声明的最大输出 token 数（mcode 自动压缩触发线按它预留输出空间） */
  modelOutputLimit?: number
  serverId?: string
  onCompact?: () => void
  compactDisabled?: boolean
  className?: string
}

const MIN_FILL_PERCENT = 5

export function ContextUsageRing({
  contextLimit,
  modelOutputLimit = 0,
  serverId,
  onCompact,
  compactDisabled = false,
  className,
}: ContextUsageRingProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [open, setOpen] = useState(false)
  const stats = useSessionStats(contextLimit)
  const compactionConfig = useCompactionConfig(serverId)
  const [draftThreshold, setDraftThreshold] = useState('')
  const [fillDraft, setFillDraft] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const isMcode = getHarnessId(serverId) === 'mcode'
  const [mcodeTriggerAt, setMcodeTriggerAt] = useState<number | null>(null)

  useEffect(() => {
    if (!isMcode) {
      setMcodeTriggerAt(null)
      return undefined
    }
    let cancelled = false
    void getMcodeRuntimeConfig(serverId)
      .then(res => {
        if (!cancelled) setMcodeTriggerAt(typeof res.compactionTriggerAt === 'number' ? res.compactionTriggerAt : null)
      })
      .catch(() => {
        if (!cancelled) setMcodeTriggerAt(null)
      })
    return () => {
      cancelled = true
    }
  }, [isMcode, serverId])

  const buffer = compactionConfig.buffer
  const thresholdEditable = getHarnessCapabilities(serverId).configWrite || isMcode
  const windowKnown = stats.contextLimit > 0
  const known = stats.contextPercent !== null
  const percent = known ? Math.min(Math.max(stats.contextPercent ?? 0, 0), 100) : 0
  const threshold = isMcode
    ? resolveMcodeCompactionThreshold(stats.contextLimit, modelOutputLimit, mcodeTriggerAt)
    : resolveCompactionThreshold(stats.contextLimit, buffer)
  const effectiveBuffer = isMcode
    ? fillDraft === null && mcodeTriggerAt === null
      ? undefined
      : (() => {
          const draftPercent =
            fillDraft !== null
              ? fillDraft
              : compactionThresholdPercent(
                  resolveMcodeCompactionThreshold(stats.contextLimit, modelOutputLimit, mcodeTriggerAt),
                )
          return compactionBufferForFill(stats.contextLimit, draftPercent) ?? undefined
        })()
    : fillDraft === null
      ? buffer
      : (compactionBufferForFill(stats.contextLimit, fillDraft) ?? buffer)
  const effectiveThreshold = isMcode
    ? fillDraft === null
      ? threshold
      : resolveMcodeCompactionThreshold(stats.contextLimit, modelOutputLimit, fillDraft / 100)
    : fillDraft === null
      ? threshold
      : resolveCompactionThreshold(stats.contextLimit, effectiveBuffer)
  const thresholdPercent = compactionThresholdPercent(effectiveThreshold)
  const ratio = isMcode
    ? effectiveThreshold && effectiveThreshold.ceiling > 0
      ? (stats.contextUsed ?? 0) / effectiveThreshold.ceiling
      : null
    : compactRatio(stats.contextUsed ?? 0, stats.contextLimit, effectiveBuffer)
  const progressColor =
    percent === 0
      ? 'text-text-400'
      : ratio !== null && ratio >= 1
        ? 'text-danger-100'
        : ratio !== null && ratio >= 0.85
          ? 'text-warning-100'
          : 'text-text-200'
  const barColor =
    percent === 0
      ? 'bg-text-400/40'
      : ratio !== null && ratio >= 1
        ? 'bg-danger-100'
        : ratio !== null && ratio >= 0.85
          ? 'bg-warning-100'
          : 'bg-text-200'
  const markerTone =
    ratio === null
      ? 'bg-text-400'
      : ratio >= 1
        ? 'bg-danger-100'
        : ratio >= 0.85
          ? 'bg-warning-100'
          : 'bg-text-200'
  const effectiveCeiling = effectiveThreshold?.ceiling ?? 0

  const usedLabel = stats.contextUsed === null ? '—' : formatTokens(stats.contextUsed)
  const limitLabel = windowKnown ? formatTokens(stats.contextLimit) : t('sidebar.contextLimitUnknown')
  const title = known
    ? `${t('sidebar.contextUsage')}: ${usedLabel} / ${limitLabel} · ${Math.round(percent)}%`
    : `${t('sidebar.contextUsage')}: ${usedLabel} / ${limitLabel}`

  const runSave = async (task: () => Promise<void>) => {
    setSaving(true)
    setLocalError(null)
    try {
      await task()
      setDraftThreshold('')
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
      // OpenCode 侧错误已写入 compactionConfig.error；mcode bridge 错误放本地 state
    } finally {
      setSaving(false)
    }
  }

  const saveMcodeTrigger = async (value: number | null) => {
    const res = await setMcodeRuntimeConfig({ compactionTriggerAt: value }, serverId)
    setMcodeTriggerAt(typeof res.compactionTriggerAt === 'number' ? res.compactionTriggerAt : null)
  }

  const applyThreshold = (value: number) => {
    if (!windowKnown) return
    if (isMcode) {
      void runSave(() => saveMcodeTrigger(value / stats.contextLimit))
      return
    }
    const nextBuffer = compactionBufferForThreshold(stats.contextLimit, value)
    if (nextBuffer === null) return
    void runSave(() => saveCompactionBuffer(nextBuffer, serverId))
  }

  const applyFill = (value: number) => {
    if (!windowKnown) return
    if (isMcode) {
      void runSave(() => saveMcodeTrigger(value / 100))
      return
    }
    const nextBuffer = compactionBufferForFill(stats.contextLimit, value)
    if (nextBuffer === null) return
    void runSave(() => saveCompactionBuffer(nextBuffer, serverId))
  }

  const resetThreshold = () => {
    if (isMcode) {
      void runSave(() => saveMcodeTrigger(null))
      return
    }
    void runSave(() => saveCompactionBuffer(undefined, serverId))
  }

  const customThresholdValid =
    draftThreshold.trim() !== '' &&
    Number.isFinite(Number(draftThreshold)) &&
    Number(draftThreshold) > 0 &&
    Number(draftThreshold) <= stats.contextLimit

  const sliderValue = fillDraft ?? thresholdPercent
  const fillText = `${Number.isInteger(sliderValue) ? sliderValue : sliderValue.toFixed(1)}%`
  const presets = COMPACTION_THRESHOLD_PRESETS.filter(preset => preset < stats.contextLimit)
  const bufferLabel =
    effectiveBuffer === undefined
      ? t('contextThreshold.badgeDefault')
      : typeof effectiveBuffer === 'string'
        ? t('contextThreshold.badgeReserve', { value: effectiveBuffer })
        : formatTokens(effectiveBuffer)
  const activePreset =
    effectiveThreshold !== null && !effectiveThreshold.custom
      ? undefined
      : presets.find(preset => effectiveCeiling === preset)
  const remaining = Math.max(0, effectiveCeiling - (stats.contextUsed ?? 0))

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HintTooltip title={title} openOnFocus={false}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-context-ring
            aria-label={t('sidebar.contextUsage')}
            className={cn(
              'relative flex h-7 w-7 shrink-0 items-center justify-center rounded-composer-control text-text-400 hover:text-text-100',
              interactive.subtle,
              className,
            )}
          >
          {known ? (
            <CircularProgress
              progress={percent / 100}
              size={18}
              strokeWidth={2.4}
              trackClassName="text-text-100/15"
              progressClassName={progressColor}
            />
          ) : (
            <>
              <CircularProgress
                progress={0}
                size={18}
                strokeWidth={2.4}
                trackClassName="text-text-100/15"
                progressClassName="text-transparent"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute h-[1.5px] w-[5px] rounded-full bg-text-400/80"
              />
            </>
          )}
          </button>
        </PopoverTrigger>
      </HintTooltip>

      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        data-context-ring-popover
        className="w-64 p-3 rounded-xl border border-popover-border bg-menu shadow-floating"
      >
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <span className="text-ui-caption font-medium text-text-100">{t('sidebar.contextUsage')}</span>
          <span className="font-mono text-ui-caption font-medium tabular-nums text-text-200">
            {known ? `${Math.round(percent)}%` : '—'}
          </span>
        </div>

        <div className="relative mb-1 h-1.5 w-full overflow-hidden rounded-full bg-track">
          <div
            className={cn('h-full rounded-full transition-[width] duration-300 ease-out', barColor)}
            style={{ width: `${known ? Math.min(percent, thresholdEditable ? thresholdPercent : 100) : 0}%` }}
          />
          {thresholdEditable && windowKnown && thresholdPercent > 0 && (
            <div
              className={cn('absolute top-0 h-full w-[2px] -translate-x-1/2 rounded-full', markerTone)}
              style={{ left: `${thresholdPercent}%` }}
              aria-hidden="true"
            />
          )}
        </div>
        {thresholdEditable && windowKnown && (
          <div className="mb-2 flex items-center justify-between text-ui-xs tabular-nums text-text-500">
            <span>{t('contextThreshold.scaleStart')}</span>
            <span>{t('contextThreshold.scaleMarker', { value: `${thresholdPercent}%` })}</span>
            <span>100%</span>
          </div>
        )}

        <div className="space-y-1 text-ui-xs tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <span className="text-text-400">Tokens</span>
            <span className="font-mono text-text-200">
              {usedLabel} / {limitLabel}
            </span>
          </div>
          {thresholdEditable && windowKnown && effectiveCeiling > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-400">{t('contextThreshold.triggerLine')}</span>
              <span className="font-mono text-text-300">
                {formatTokens(effectiveCeiling)} ({thresholdPercent}%)
              </span>
            </div>
          )}
          {thresholdEditable && windowKnown && effectiveCeiling > 0 && known && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-400">{t('contextThreshold.remainingBeforeTrigger')}</span>
              <span className={cn('font-mono', remaining === 0 ? 'text-danger-100' : 'text-text-300')}>
                {formatTokens(remaining)}
              </span>
            </div>
          )}
          {stats.totalCost > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-400">Cost</span>
              <span className="font-mono text-text-300">{formatCost(stats.totalCost)}</span>
            </div>
          )}
        </div>

        {windowKnown && thresholdEditable && (
          <div className="mt-3 border-t border-edge-muted pt-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-ui-xs font-medium text-text-300">{t('contextThreshold.title')}</span>
              <span className="font-mono text-ui-xs tabular-nums text-text-200">{bufferLabel}</span>
            </div>
            <input
              type="range"
              min={MIN_FILL_PERCENT}
              max={95}
              step={1}
              value={sliderValue}
              disabled={saving}
              aria-label={t('contextThreshold.sliderLabel')}
              aria-valuetext={fillText}
              onChange={event => setFillDraft(Number(event.target.value))}
              onPointerUp={event => {
                if (fillDraft === null) return
                const next = Number((event.target as HTMLInputElement).value)
                setFillDraft(null)
                applyFill(next)
              }}
              onKeyUp={event => {
                if (fillDraft === null) return
                if (
                  event.key !== 'ArrowLeft' &&
                  event.key !== 'ArrowRight' &&
                  event.key !== 'Home' &&
                  event.key !== 'End'
                )
                  return
                const next = Number((event.target as HTMLInputElement).value)
                setFillDraft(null)
                applyFill(next)
              }}
              onBlur={event => {
                if (fillDraft === null) return
                const next = Number((event.target as HTMLInputElement).value)
                setFillDraft(null)
                applyFill(next)
              }}
              className="w-full accent-text-200 disabled:opacity-40"
            />
            <div className="flex items-center justify-between text-ui-xs tabular-nums text-text-500">
              <span>{`${MIN_FILL_PERCENT}%`}</span>
              <span>{t('contextThreshold.fillHint', { value: sliderValue.toFixed(1) })}</span>
              <span>95%</span>
            </div>
            {presets.length > 0 && (
              <div className="mt-2 grid grid-cols-4 gap-1">
                {presets.map(preset => (
                  <button
                    key={preset}
                    type="button"
                    disabled={saving}
                    aria-pressed={activePreset === preset}
                    onClick={() => applyThreshold(preset)}
                    className={cn(
                      'h-7 rounded-md border border-edge-muted px-1 text-ui-xs font-medium tabular-nums transition-colors hover:bg-hover',
                      activePreset === preset ? 'bg-bg-200 text-text-100' : 'bg-bg-100/60 text-text-300',
                      interactive.disabled,
                    )}
                  >
                    {formatTokens(preset)}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-2 flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={Math.max(1, Math.round(stats.contextLimit))}
                step={1000}
                value={draftThreshold}
                disabled={saving}
                aria-label={t('contextThreshold.customLabel')}
                placeholder={t('contextThreshold.customPlaceholder')}
                onChange={event => setDraftThreshold(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && customThresholdValid) {
                    applyThreshold(Number(draftThreshold))
                  }
                }}
                className="h-7 min-w-0 flex-1 rounded-md border border-edge-muted bg-bg-100/60 px-2 font-mono text-ui-xs text-text-100 outline-none placeholder:text-text-500 focus-visible:border-edge-strong"
              />
              <button
                type="button"
                disabled={saving || !customThresholdValid}
                onClick={() => applyThreshold(Number(draftThreshold))}
                className={cn(
                  'h-7 rounded-md border border-edge-muted bg-bg-100/60 px-2.5 text-ui-xs font-medium text-text-200 transition-colors hover:bg-hover',
                  interactive.disabled,
                )}
              >
                {t('contextThreshold.apply')}
              </button>
              {(isMcode ? mcodeTriggerAt !== null : buffer !== undefined) && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={resetThreshold}
                  className={cn(
                    'h-7 rounded-md border border-edge-muted bg-bg-100/60 px-2 text-ui-xs text-text-400 transition-colors hover:bg-hover hover:text-text-200',
                    interactive.disabled,
                  )}
                >
                  {t('contextThreshold.reset')}
                </button>
              )}
            </div>
            {(compactionConfig.error || localError) && (
              <div role="alert" className="mt-1.5 text-ui-xs text-danger-100">
                {compactionConfig.error || localError}
              </div>
            )}
          </div>
        )}

        {onCompact && (
          <div className="mt-2.5 border-t border-edge-muted pt-2">
            <button
              type="button"
              disabled={compactDisabled}
              onClick={() => {
                setOpen(false)
                onCompact()
              }}
              className={cn(
                'flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-edge-muted bg-bg-100/60 px-2.5 text-ui-xs font-medium text-text-200 transition-colors hover:bg-hover',
                interactive.disabled,
              )}
            >
              <MinimizeIcon size={13} className="text-text-300" />
              <span>{t('workStatus.compact', { defaultValue: '压缩上下文' })}</span>
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
