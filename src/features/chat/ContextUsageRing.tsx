// ============================================
// ContextUsageRing — 输入框底栏上下文占用圆环
// ============================================
//
// 位于输入框底栏右侧（附件与发送按钮左侧），显示当前会话的上下文占用百分比。
// 点击展开轻量 Popover 概览（不再弹出整页详情弹窗），悬停仍可快速查看摘要。
//
// 数据源与侧栏底部 / 工作状态面板一致：useSessionStats（订 messageStore）。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CircularProgress } from '../../components/CircularProgress'
import { MinimizeIcon } from '../../components/Icons'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui'
import { formatCost, formatTokens, useSessionStats } from '../../hooks'
import {
  autoCompactCeiling,
  compactRatio,
  compactionBufferForThreshold,
  COMPACTION_THRESHOLD_PRESETS,
} from '../../utils/contextWindow'
import { saveCompactionBuffer, useCompactionConfig } from '../../api/compactionConfig'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'

interface ContextUsageRingProps {
  contextLimit: number
  serverId?: string
  onCompact?: () => void
  compactDisabled?: boolean
  className?: string
}

export function ContextUsageRing({
  contextLimit,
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
  const [sliderDraft, setSliderDraft] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)

  const buffer = compactionConfig.buffer
  /**
   * 窗口未知（模型列表还没到手 / 该模型没声明 limit）时不画环、不算百分比。
   */
  const known = stats.contextPercent !== null
  const percent = known ? Math.min(Math.max(stats.contextPercent ?? 0, 0), 100) : 0
  /**
   * 常态使用克制中性灰（去掉品牌强调色，融入单色底栏）；
   * 仅在接近/越过自动压缩触发线时以语义色提示。
   */
  const ratio = compactRatio(stats.contextUsed ?? 0, stats.contextLimit, buffer)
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
  const ceiling = autoCompactCeiling(stats.contextLimit, buffer)

  const windowKnown = stats.contextLimit > 0
  const usedLabel = stats.contextUsed === null ? '—' : formatTokens(stats.contextUsed)
  const limitLabel = windowKnown ? formatTokens(stats.contextLimit) : t('sidebar.contextLimitUnknown')
  const title = known
    ? `${t('sidebar.contextUsage')}: ${usedLabel} / ${limitLabel} · ${Math.round(percent)}%`
    : `${t('sidebar.contextUsage')}: ${usedLabel} / ${limitLabel}`

  const applyThreshold = async (threshold: number) => {
    if (!windowKnown) return
    const nextBuffer = compactionBufferForThreshold(stats.contextLimit, threshold)
    if (nextBuffer === null) return
    setSaving(true)
    try {
      await saveCompactionBuffer(nextBuffer, serverId)
      setDraftThreshold('')
    } catch {
      // 错误已写入 compactionConfig.error，弹层内展示
    } finally {
      setSaving(false)
    }
  }

  const applyPercent = async (percentValue: number) => {
    const rounded = Math.round(percentValue * 10) / 10
    if (rounded < 0 || rounded >= 100) return
    setSaving(true)
    try {
      await saveCompactionBuffer(rounded === 0 ? 0 : `${rounded}%`, serverId)
      setDraftThreshold('')
    } catch {
      // 错误已写入 compactionConfig.error，弹层内展示
    } finally {
      setSaving(false)
    }
  }

  const resetThreshold = async () => {
    setSaving(true)
    try {
      await saveCompactionBuffer(undefined, serverId)
      setDraftThreshold('')
    } catch {
      // 错误已写入 compactionConfig.error，弹层内展示
    } finally {
      setSaving(false)
    }
  }

  const customThresholdValid =
    draftThreshold.trim() !== '' &&
    Number.isFinite(Number(draftThreshold)) &&
    Number(draftThreshold) > 0 &&
    Number(draftThreshold) <= stats.contextLimit

  const percentBuffer = typeof buffer === 'string' && buffer.endsWith('%') ? Number.parseFloat(buffer) : undefined
  const computedPercent = windowKnown
    ? Math.round(((stats.contextLimit - ceiling) / stats.contextLimit) * 1000) / 10
    : 15
  const sliderValue = sliderDraft ?? percentBuffer ?? Math.max(0, Math.min(99, computedPercent))
  const sliderText = `${Number.isInteger(sliderValue) ? sliderValue : sliderValue.toFixed(1)}%`
  const presets = COMPACTION_THRESHOLD_PRESETS.filter(preset => preset < stats.contextLimit)
  const bufferLabel =
    buffer === undefined ? t('contextThreshold.default') : typeof buffer === 'string' ? buffer : formatTokens(buffer)
  const activePreset = presets.find(preset => ceiling === preset)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-context-ring
          title={title}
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

      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="w-64 p-3 rounded-xl border border-popover-border bg-menu shadow-floating"
      >
        <div className="flex items-baseline justify-between gap-2 mb-2">
          <span className="text-ui-caption font-medium text-text-100">{t('sidebar.contextUsage')}</span>
          <span className="text-ui-caption font-mono font-medium text-text-200 tabular-nums">
            {known ? `${Math.round(percent)}%` : '—'}
          </span>
        </div>

        <div className="h-1.5 w-full rounded-full bg-track overflow-hidden mb-2.5">
          <div
            className={cn('h-full rounded-full transition-[width] duration-300 ease-out', barColor)}
            style={{ width: `${known ? percent : 0}%` }}
          />
        </div>

        <div className="space-y-1 text-ui-xs tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <span className="text-text-400">Tokens</span>
            <span className="font-mono text-text-200">
              {usedLabel} / {limitLabel}
            </span>
          </div>
          {known && ceiling > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-400">{t('sidebar.contextAutoCompactAt', { value: '' }).replace(/[:：\s]+$/, '')}</span>
              <span className="font-mono text-text-300">{formatTokens(ceiling)}</span>
            </div>
          )}
          {stats.totalCost > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-400">Cost</span>
              <span className="font-mono text-text-300">{formatCost(stats.totalCost)}</span>
            </div>
          )}
        </div>

        {windowKnown && (
          <div className="mt-3 pt-3 border-t border-edge-muted">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-ui-xs font-medium text-text-300">{t('contextThreshold.title')}</span>
              <span className="font-mono text-ui-xs text-text-200 tabular-nums">{bufferLabel}</span>
            </div>
            <input
              type="range"
              min={0}
              max={99}
              step={0.1}
              value={sliderValue}
              disabled={saving}
              aria-label={t('contextThreshold.sliderLabel')}
              aria-valuetext={sliderText}
              onChange={event => setSliderDraft(Number(event.target.value))}
              onPointerUp={event => {
                if (sliderDraft === null) return
                const next = Number((event.target as HTMLInputElement).value)
                setSliderDraft(null)
                void applyPercent(next)
              }}
              onKeyUp={event => {
                if (sliderDraft === null) return
                if (
                  event.key !== 'ArrowLeft' &&
                  event.key !== 'ArrowRight' &&
                  event.key !== 'Home' &&
                  event.key !== 'End'
                )
                  return
                const next = Number((event.target as HTMLInputElement).value)
                setSliderDraft(null)
                void applyPercent(next)
              }}
              onBlur={event => {
                if (sliderDraft === null) return
                const next = Number((event.target as HTMLInputElement).value)
                setSliderDraft(null)
                void applyPercent(next)
              }}
              className="w-full accent-text-200 disabled:opacity-40"
            />
            <div className="flex items-center justify-between text-ui-xs text-text-500 tabular-nums">
              <span>0%</span>
              <span>{t('contextThreshold.percentHint', { value: sliderText.replace(/%$/, '') })}</span>
              <span>99%</span>
            </div>
            {presets.length > 0 && (
              <div className="mt-2 grid grid-cols-4 gap-1">
                {presets.map(preset => (
                  <button
                    key={preset}
                    type="button"
                    disabled={saving}
                    aria-pressed={activePreset === preset}
                    onClick={() => void applyThreshold(preset)}
                    className={cn(
                      'h-6 rounded-md border border-edge-muted px-1 text-ui-xs font-medium tabular-nums transition-colors hover:bg-hover',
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
                    void applyThreshold(Number(draftThreshold))
                  }
                }}
                className="min-w-0 flex-1 h-7 rounded-md border border-edge-muted bg-bg-100/60 px-2 font-mono text-ui-xs text-text-100 outline-none placeholder:text-text-500 focus-visible:border-edge-strong"
              />
              <button
                type="button"
                disabled={saving || !customThresholdValid}
                onClick={() => void applyThreshold(Number(draftThreshold))}
                className={cn(
                  'h-7 rounded-md border border-edge-muted bg-bg-100/60 px-2.5 text-ui-xs font-medium text-text-200 transition-colors hover:bg-hover',
                  interactive.disabled,
                )}
              >
                {t('contextThreshold.apply')}
              </button>
              {buffer !== undefined && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void resetThreshold()}
                  className={cn(
                    'h-7 rounded-md border border-edge-muted bg-bg-100/60 px-2 text-ui-xs text-text-400 transition-colors hover:bg-hover hover:text-text-200',
                    interactive.disabled,
                  )}
                >
                  {t('contextThreshold.reset')}
                </button>
              )}
            </div>
            {compactionConfig.error && (
              <div role="alert" className="mt-1.5 text-ui-xs text-danger-100">
                {compactionConfig.error}
              </div>
            )}
          </div>
        )}

        {onCompact && (
          <div className="mt-2.5 pt-2 border-t border-edge-muted">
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
