import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog, NativeTooltip } from '../../../components/ui'
import { LlmContextInspectorDialog } from '../LlmContextInspectorDialog'
import { sessionKeyToSessionId } from '../../../utils/sessionKey'
import { CodeBlock } from '../../../components/CodeBlock'
import { ChevronDownIcon, ChevronUpIcon, CpuIcon, DollarSignIcon } from '../../../components/Icons'
import { useCurrentSessionId, useMessages } from '../../../store'
import { useSessionStats, formatTokens, formatCost } from '../../../hooks'
import { formatLocaleDateTime } from '../../../utils/formatUtils'
import { autoCompactCeiling, type CompactionBuffer } from '../../../utils/contextWindow'
import type { Message, TokenUsage } from '../../../types/message'

interface ContextDetailsDialogProps {
  isOpen: boolean
  onClose: () => void
  contextLimit: number
  buffer?: CompactionBuffer
  /** 调用方已按当前 harness 计算好的自动压缩触发线（mcode 与 OpenCode 公式不同） */
  autoCompactAt?: number
  /** 当前会话（用于打开 LLM 上下文检查器） */
  sessionId?: string | null
  serverId?: string
}

function normalizeContextComponents(raw: unknown): Array<{ kind: string; tokens: number }> {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const rec = item as Record<string, unknown>
    const kind = typeof rec.kind === 'string' ? rec.kind : ''
    const tokens = typeof rec.tokens === 'number' && Number.isFinite(rec.tokens) ? rec.tokens : 0
    if (!kind && tokens <= 0) return []
    return [{ kind: kind || 'component', tokens }]
  })
}

function tokenTotal(tokens: TokenUsage | undefined): number {
  if (!tokens) return 0
  return (
    (tokens.input ?? 0) +
    (tokens.output ?? 0) +
    (tokens.reasoning ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0)
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-ui-sm font-medium text-text-400">{label}</div>
      <NativeTooltip>
        <div className="text-ui-base text-text-200 font-mono truncate" title={value}>
          {value}
        </div>
      </NativeTooltip>
    </div>
  )
}

export function ContextDetailsDialog({ isOpen, onClose, contextLimit, buffer, autoCompactAt, sessionId, serverId }: ContextDetailsDialogProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const rawSessionId = sessionId ? sessionKeyToSessionId(sessionId) : ''

  return (
    <>
      <Dialog isOpen={isOpen} onClose={onClose} title={t('contextDetails.context')} width={900} className="w-full">
        {/* 关闭时不挂 body，避免 useMessages / stats 在流式时空转 */}
        {isOpen ? (
          <ContextDetailsBody
            contextLimit={contextLimit}
            buffer={buffer}
            autoCompactAt={autoCompactAt}
            onOpenInspector={rawSessionId ? () => setInspectorOpen(true) : undefined}
          />
        ) : null}
      </Dialog>
      {rawSessionId ? (
        <LlmContextInspectorDialog
          isOpen={inspectorOpen}
          onClose={() => setInspectorOpen(false)}
          sessionID={rawSessionId}
          serverId={serverId}
        />
      ) : null}
    </>
  )
}

function ContextDetailsBody({ contextLimit, buffer, autoCompactAt, onOpenInspector }: { contextLimit: number; buffer?: CompactionBuffer; autoCompactAt?: number; onOpenInspector?: () => void }) {
  const { t } = useTranslation(['chat', 'common'])
  const sessionId = useCurrentSessionId()
  const messages = useMessages()
  const stats = useSessionStats(contextLimit)

  const [expandedId, setExpandedId] = useState<string | null>(null)

  const lastAssistantWithTokens = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]
      if (msg.info.role !== 'assistant') continue
      const total = tokenTotal(msg.info.tokens)
      if (total <= 0) continue
      return { msg, total }
    }
    return undefined
  }, [messages])

  const counts = useMemo(() => {
    let user = 0
    let assistant = 0
    for (const m of messages) {
      if (m.info.role === 'user') user++
      else assistant++
    }
    return { all: messages.length, user, assistant }
  }, [messages])

  const contextUsagePercent = useMemo(() => {
    // contextPercent 为 null 表示「窗口未知」或「占用未知」，不能当成 0% 展示
    if (!stats.contextUsed || stats.contextPercent === null) return null
    return Math.round(stats.contextPercent)
  }, [stats.contextUsed, stats.contextPercent])

  const contextMsg = lastAssistantWithTokens?.msg
  const contextTokens = contextMsg?.info.role === 'assistant' ? contextMsg.info.tokens : undefined
  const contextComponents =
    contextMsg?.info.role === 'assistant'
      ? normalizeContextComponents(contextMsg.info.mcodeContextUsage?.components)
      : []

  const handleToggleMessage = useCallback((msg: Message) => {
    const id = msg.info.id
    setExpandedId(prev => (prev === id ? null : id))
  }, [])

  return (
    <>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Stat label={t('contextDetails.session')} value={sessionId || '—'} />
          <Stat
            label={t('contextDetails.messages')}
            value={`${counts.all} (user ${counts.user}, assistant ${counts.assistant})`}
          />
          <Stat
            label={t('contextDetails.provider')}
            value={contextMsg?.info.role === 'assistant' ? contextMsg.info.providerID : '—'}
          />
          <Stat
            label={t('contextDetails.model')}
            value={contextMsg?.info.role === 'assistant' ? contextMsg.info.modelID : '—'}
          />
          <Stat label={t('contextDetails.contextLimit')} value={formatTokens(contextLimit)} />
          <Stat
            label={t('contextDetails.autoCompactAt')}
            value={
              autoCompactAt !== undefined && autoCompactAt > 0
                ? formatTokens(autoCompactAt)
                : contextLimit > 0
                  ? formatTokens(autoCompactCeiling(contextLimit, buffer))
                  : '—'
            }
          />
          <Stat
            label={t('contextDetails.totalTokens')}
            value={stats.contextUsed ? formatTokens(stats.contextUsed) : '—'}
          />
          <Stat
            label={t('contextDetails.usage')}
            value={
              contextUsagePercent === null
                ? '—'
                : stats.contextEstimated
                  ? `${contextUsagePercent}% (estimated)`
                  : `${contextUsagePercent}%`
            }
          />
          <Stat label={t('contextDetails.totalCost')} value={formatCost(stats.totalCost)} />
        </div>

        {contextTokens && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 rounded-xl border border-card-border bg-card/80">
            <Stat label={t('contextDetails.inputTokens')} value={formatTokens(contextTokens.input ?? 0)} />
            <Stat label={t('contextDetails.outputTokens')} value={formatTokens(contextTokens.output ?? 0)} />
            <Stat label={t('contextDetails.reasoning')} value={formatTokens(contextTokens.reasoning ?? 0)} />
            <Stat
              label={t('contextDetails.cacheRW')}
              value={`${formatTokens(contextTokens.cache?.read ?? 0)} / ${formatTokens(contextTokens.cache?.write ?? 0)}`}
            />
          </div>
        )}

        {contextComponents.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 rounded-xl border border-card-border bg-card/80" data-testid="context-components">
            {contextComponents.map((component, index) => (
              <Stat
                key={`${component.kind}-${index}`}
                label={component.kind}
                value={formatTokens(component.tokens)}
              />
            ))}
          </div>
        )}

        {onOpenInspector ? (
          <div className="flex justify-end">
            <Button size="sm" variant="secondary" onClick={onOpenInspector} data-testid="open-llm-inspector">
              {t('contextDetails.llmInspector', { defaultValue: 'LLM 上下文检查' })}
            </Button>
          </div>
        ) : null}

        {contextMsg && (
          <div className="flex items-center justify-between text-ui-sm text-text-400">
            <div className="flex items-center gap-2">
              <CpuIcon size={14} className="opacity-60" />
              <span className="font-mono">last: {contextMsg.info.id}</span>
            </div>
            <span className="tabular-nums">{formatLocaleDateTime(contextMsg.info.time?.created)}</span>
          </div>
        )}
      </div>

      <div className="mt-6">
        <div className="text-ui-sm font-medium text-text-400 mb-2">{t('contextDetails.rawMessages')}</div>
        <div className="space-y-1">
          {messages.map(msg => {
            const isExpanded = expandedId === msg.info.id

            const headerLabel = `${msg.info.role} • ${msg.info.id}`
            const time = formatLocaleDateTime(msg.info.time?.created)

            const assistantTokens = msg.info.role === 'assistant' ? tokenTotal(msg.info.tokens) : null
            const assistantCost = msg.info.role === 'assistant' ? msg.info.cost : null

            return (
              <div key={msg.info.id} className="rounded-xl border border-card-border overflow-hidden">
                <button
                  type="button"
                  onClick={() => handleToggleMessage(msg)}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left bg-bg-100 hover:bg-hover transition-colors"
                >
                  <div className="min-w-0">
                    <NativeTooltip>
                      <div className="text-ui-caption text-text-200 font-mono truncate" title={headerLabel}>
                        {headerLabel}
                      </div>
                    </NativeTooltip>
                    <div className="flex items-center gap-2 mt-0.5 text-ui-xs text-text-500 font-mono">
                      <span className="tabular-nums">{time}</span>
                      {assistantTokens !== null && (
                        <>
                          <span className="opacity-30">·</span>
                          <span className="flex items-center gap-1">
                            <CpuIcon size={10} className="opacity-60" />
                            {formatTokens(assistantTokens)}
                          </span>
                        </>
                      )}
                      {assistantCost !== null && assistantCost > 0 && (
                        <>
                          <span className="opacity-30">·</span>
                          <span className="flex items-center gap-1">
                            <DollarSignIcon size={10} className="opacity-60" />
                            {formatCost(assistantCost)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center gap-2 text-text-400">
                    {isExpanded ? <ChevronUpIcon size={16} /> : <ChevronDownIcon size={16} />}
                  </div>
                </button>

                {isExpanded && (
                  <div className="p-3 bg-bg-000 border-t border-edge">
                    <CodeBlock
                      code={JSON.stringify({ message: msg.info, parts: msg.content }, null, 2)}
                      language="json"
                      maxHeight={420}
                      className="select-text"
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
