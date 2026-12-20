import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, ChevronRightIcon, StatsIcon } from './Icons'
import { useMessages } from '../store/messageStoreHooks'
import {
  computeSessionStepStats,
  type StepStatRow,
  type TurnStatRow,
} from '../features/stats/sessionStepStats'
import { formatDuration } from '../utils/formatUtils'
import { cn } from '../utils/cn'

export interface SessionStatsPanelProps {
  sessionId?: string | null
  isResizing?: boolean
}

type ContextDisplayMode = 'latest' | 'cumulative'

function formatCompactTokens(value: number): string {
  if (value <= 0) return '0'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}k`
  return String(value)
}

function formatDeltaTokens(delta: number | null): string | null {
  if (delta === null || delta === 0) return null
  const prefix = delta > 0 ? '+' : '-'
  return `${prefix}${formatCompactTokens(Math.abs(delta))}`
}

function formatCost(cost: number): string {
  if (cost <= 0) return '$0'
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(3)}`
}

interface StepDetailRowProps {
  step: StepStatRow
  open: boolean
  onToggle: () => void
}

function StepDetailRow({ step, open, onToggle }: StepDetailRowProps) {
  const { t } = useTranslation('components')
  const hasTools = step.toolCalls.length > 0

  return (
    <div className="border-t border-edge-muted/60 bg-bg-100/35">
      <button
        type="button"
        onClick={hasTools ? onToggle : undefined}
        className={cn(
          'flex w-full items-center gap-2 px-3 py-1.5 text-left text-ui-xs transition-colors',
          hasTools ? 'cursor-default-ui hover:bg-hover/60' : 'cursor-default',
        )}
      >
        <span className="inline-flex w-3.5 shrink-0 items-center justify-center text-text-400">
          {hasTools ? open ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} /> : null}
        </span>
        <span className="w-10 shrink-0 font-mono text-text-400">S{step.stepIndex}</span>
        <span className="min-w-0 flex-1 truncate text-text-200" title={step.didSummary}>
          {step.didSummary || step.modelID || '—'}
        </span>
        <span className="shrink-0 font-mono text-text-300" title={t('sessionStatsPanel.context')}>
          {formatCompactTokens(step.contextTokens)}
        </span>
        <span className="w-11 shrink-0 text-right font-mono text-text-400" title={t('sessionStatsPanel.cacheHit')}>
          {step.cacheHitPercent !== null ? `${Math.round(step.cacheHitPercent)}%` : '—'}
        </span>
        <span className="w-12 shrink-0 text-right font-mono text-text-300" title={t('sessionStatsPanel.duration')}>
          {step.isRunning ? '…' : formatDuration(step.totalMs)}
        </span>
      </button>

      {hasTools && open && (
        <div className="border-t border-edge-muted/40 bg-bg-200/20 px-4 py-1.5 space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ui-xs text-text-400">
            <span>
              {t('sessionStatsPanel.modelTime')}: <strong className="font-mono text-text-200">{formatDuration(step.modelMs)}</strong>
            </span>
            <span>
              {t('sessionStatsPanel.toolTime')}: <strong className="font-mono text-text-200">{formatDuration(step.toolMs)}</strong>
            </span>
            {step.ttftMs !== null && (
              <span>
                TTFT: <strong className="font-mono text-text-200">{formatDuration(step.ttftMs)}</strong>
              </span>
            )}
            {step.tokensPerSec !== null && (
              <span>
                <strong className="font-mono text-text-200">{step.tokensPerSec}</strong> tok/s
              </span>
            )}
            <span>
              {t('sessionStatsPanel.output')}: <strong className="font-mono text-text-200">{formatCompactTokens(step.outputTokens + step.reasoningTokens)}</strong>
            </span>
          </div>

          <div className="space-y-0.5 pt-0.5">
            {step.toolCalls.map(call => (
              <div key={call.id} className="flex items-center justify-between gap-2 text-ui-xs">
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  <span
                    className={cn(
                      'inline-block size-1.5 shrink-0 rounded-full',
                      call.status === 'error'
                        ? 'bg-danger-100'
                        : call.status === 'running' || call.status === 'pending'
                          ? 'bg-accent-main-100'
                          : 'bg-success-100',
                    )}
                  />
                  <span className="truncate font-mono text-text-200">{call.tool}</span>
                </span>
                <span className="shrink-0 font-mono text-text-400">
                  {call.durationMs !== null ? formatDuration(call.durationMs) : '…'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

interface TurnGroupProps {
  turn: TurnStatRow
  open: boolean
  contextMode: ContextDisplayMode
  showContextDelta: boolean
  expandedSteps: ReadonlySet<string>
  onToggleTurn: () => void
  onToggleStep: (messageId: string) => void
}

function TurnGroup({
  turn,
  open,
  contextMode,
  showContextDelta,
  expandedSteps,
  onToggleTurn,
  onToggleStep,
}: TurnGroupProps) {
  const { t } = useTranslation('components')
  const contextTokens = contextMode === 'latest' ? turn.latestContextTokens : turn.cumulativeInputTokens
  const deltaLabel = showContextDelta && contextMode === 'latest' ? formatDeltaTokens(turn.contextDelta) : null

  return (
    <div className="border-b border-edge-muted/75 last:border-b-0">
      <button
        type="button"
        onClick={onToggleTurn}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-hover/65"
      >
        <span className="inline-flex w-3.5 shrink-0 items-center justify-center text-text-400">
          {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
        </span>
        <span className="w-7 shrink-0 font-mono text-ui-xs font-medium text-text-300">T{turn.turnIndex}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-caption font-medium text-text-100" title={turn.promptExcerpt}>
            {turn.promptExcerpt || t('sessionStatsPanel.untitledTurn', { index: turn.turnIndex })}
          </div>
          <div className="flex items-center gap-2 text-ui-xs text-text-400">
            <span>{t('sessionStatsPanel.stepsCount', { count: turn.steps.length })}</span>
            {turn.didSummary && <span className="truncate">· {turn.didSummary}</span>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="flex items-center justify-end gap-1 font-mono text-ui-xs text-text-200">
            <span>{formatCompactTokens(contextTokens)}</span>
            {deltaLabel && (
              <span className={cn('text-ui-xs', (turn.contextDelta ?? 0) > 0 ? 'text-text-400' : 'text-success-100')}>
                ({deltaLabel})
              </span>
            )}
          </div>
          <div className="font-mono text-ui-xs text-text-400">
            {turn.isRunning ? '…' : formatDuration(turn.totalMs)}
            {turn.cacheHitPercent !== null ? ` · ${Math.round(turn.cacheHitPercent)}%` : ''}
          </div>
        </div>
      </button>

      {open && turn.steps.length > 0 && (
        <div>
          {turn.steps.map(step => (
            <StepDetailRow
              key={step.messageId}
              step={step}
              open={expandedSteps.has(step.messageId)}
              onToggle={() => onToggleStep(step.messageId)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export const SessionStatsPanel = memo(function SessionStatsPanel({ sessionId }: SessionStatsPanelProps) {
  const { t } = useTranslation('components')
  const messages = useMessages(sessionId ?? null)
  const snapshot = useMemo(() => computeSessionStepStats(messages), [messages])

  const [contextMode, setContextMode] = useState<ContextDisplayMode>('latest')
  const [showContextDelta, setShowContextDelta] = useState(true)
  const [expandedTurns, setExpandedTurns] = useState<Set<number>>(() => new Set())
  const [expandedSteps, setExpandedSteps] = useState<Set<string>>(() => new Set())

  const allExpanded = snapshot.turns.length > 0 && expandedTurns.size >= snapshot.turns.length

  const toggleTurn = (turnIndex: number) => {
    setExpandedTurns(prev => {
      const next = new Set(prev)
      if (next.has(turnIndex)) next.delete(turnIndex)
      else next.add(turnIndex)
      return next
    })
  }

  const toggleStep = (messageId: string) => {
    setExpandedSteps(prev => {
      const next = new Set(prev)
      if (next.has(messageId)) next.delete(messageId)
      else next.add(messageId)
      return next
    })
  }

  const toggleAll = () => {
    if (allExpanded) {
      setExpandedTurns(new Set())
      setExpandedSteps(new Set())
    } else {
      setExpandedTurns(new Set(snapshot.turns.map(turn => turn.turnIndex)))
    }
  }

  if (!sessionId || snapshot.turns.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-text-400">
        <StatsIcon size={20} className="opacity-50" />
        <p className="text-ui-caption">{t('sessionStatsPanel.empty')}</p>
      </div>
    )
  }

  const { totals } = snapshot

  return (
    <div className="flex h-full flex-col overflow-hidden bg-input">
      {/* 顶部汇总指标条 */}
      <div className="grid grid-cols-3 gap-2 border-b border-edge-muted px-3 py-2.5 bg-bg-100/40">
        <div>
          <div className="text-ui-xs text-text-400">{t('sessionStatsPanel.turnsSteps')}</div>
          <div className="font-mono text-ui-caption font-medium text-text-100 tabular-nums">
            {totals.turns} / {totals.steps}
          </div>
        </div>
        <div>
          <div className="text-ui-xs text-text-400">{t('sessionStatsPanel.context')}</div>
          <div className="font-mono text-ui-caption font-medium text-text-100 tabular-nums">
            {formatCompactTokens(contextMode === 'latest' ? totals.latestContextTokens : totals.cumulativeInputTokens)}
          </div>
        </div>
        <div>
          <div className="text-ui-xs text-text-400">{t('sessionStatsPanel.cacheHit')}</div>
          <div className="font-mono text-ui-caption font-medium text-text-100 tabular-nums">
            {totals.cacheHitPercent !== null ? `${totals.cacheHitPercent}%` : '—'}
          </div>
        </div>
        <div>
          <div className="text-ui-xs text-text-400">{t('sessionStatsPanel.modelTime')}</div>
          <div className="font-mono text-ui-caption font-medium text-text-100 tabular-nums">{formatDuration(totals.modelMs)}</div>
        </div>
        <div>
          <div className="text-ui-xs text-text-400">{t('sessionStatsPanel.toolTime')}</div>
          <div className="font-mono text-ui-caption font-medium text-text-100 tabular-nums">{formatDuration(totals.toolMs)}</div>
        </div>
        <div>
          <div className="text-ui-xs text-text-400">
            {totals.cost > 0 ? t('sessionStatsPanel.cost') : t('sessionStatsPanel.output')}
          </div>
          <div className="font-mono text-ui-caption font-medium text-text-100 tabular-nums">
            {totals.cost > 0
              ? formatCost(totals.cost)
              : formatCompactTokens(totals.outputTokens + totals.reasoningTokens)}
          </div>
        </div>
      </div>

      {/* 选项工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge-muted px-3 py-1.5 text-ui-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setContextMode(m => (m === 'latest' ? 'cumulative' : 'latest'))}
            className="rounded px-1.5 py-0.5 text-text-300 bg-bg-200/60 hover:bg-bg-200 transition-colors"
          >
            {contextMode === 'latest' ? t('sessionStatsPanel.contextLatest') : t('sessionStatsPanel.contextCumulative')}
          </button>
          {contextMode === 'latest' && (
            <button
              type="button"
              onClick={() => setShowContextDelta(v => !v)}
              aria-pressed={showContextDelta}
              className={cn(
                'rounded px-1.5 py-0.5 transition-colors',
                showContextDelta
                  ? 'bg-accent-main-100/15 text-accent-main-100'
                  : 'bg-bg-200/60 text-text-400 hover:bg-hover active:bg-selected',
              )}
            >
              {t('sessionStatsPanel.contextDelta')}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="rounded px-1.5 py-0.5 text-text-400 hover:bg-hover transition-colors"
        >
          {allExpanded ? t('sessionStatsPanel.collapseAll') : t('sessionStatsPanel.expandAll')}
        </button>
      </div>

      {/* 逐轮/逐步明细列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {snapshot.turns.map(turn => (
          <TurnGroup
            key={turn.userMessageId}
            turn={turn}
            open={expandedTurns.has(turn.turnIndex)}
            contextMode={contextMode}
            showContextDelta={showContextDelta}
            expandedSteps={expandedSteps}
            onToggleTurn={() => toggleTurn(turn.turnIndex)}
            onToggleStep={toggleStep}
          />
        ))}
      </div>
    </div>
  )
})
