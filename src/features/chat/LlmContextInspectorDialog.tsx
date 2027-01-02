import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog } from '../../components/ui'
import {
  clearMcodeSessionLlmContextHistory,
  getMcodeLlmContextCapture,
  getMcodeSessionLlmContextCall,
  getMcodeSessionLlmContextOverview,
  setMcodeLlmContextCapture,
} from '../../api/mcodeAdmin'
import {
  normalizeLlmContextCallDetail,
  normalizeLlmContextCapture,
  normalizeLlmContextOverview,
  prettyJsonForDisplay,
  type LlmContextCallDetail,
  type LlmContextCallRow,
  type LlmContextCaptureState,
  type LlmContextOverview,
} from './LlmContextInspector'

interface LlmContextInspectorDialogProps {
  isOpen: boolean
  onClose: () => void
  /** 原始 session id（不带 serverId:: 前缀） */
  sessionID: string
  serverId?: string
}

export function LlmContextInspectorDialog({ isOpen, onClose, sessionID, serverId }: LlmContextInspectorDialogProps) {
  const { t } = useTranslation('chat')
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('llmContextInspector.title', { defaultValue: 'LLM 上下文检查器' })}
      width={980}
      className="w-full"
    >
      {isOpen ? <LlmContextInspectorBody sessionID={sessionID} serverId={serverId} /> : null}
    </Dialog>
  )
}

function LlmContextInspectorBody({ sessionID, serverId }: { sessionID: string; serverId?: string }) {
  const { t } = useTranslation('chat')
  const [capture, setCapture] = useState<LlmContextCaptureState>({ enabled: false, available: true })
  const [overview, setOverview] = useState<LlmContextOverview>({ unchanged: false, calls: [] })
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null)
  const [detail, setDetail] = useState<LlmContextCallDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(
    async (options: { refreshCapture?: boolean; knownRevision?: string } = {}) => {
      setLoading(true)
      setError(null)
      try {
        const [captureRaw, overviewRaw] = await Promise.all([
          options.refreshCapture
            ? getMcodeLlmContextCapture(serverId)
            : getMcodeLlmContextCapture(serverId).catch(() => ({})),
          getMcodeSessionLlmContextOverview(
            { sessionID, knownRevision: options.knownRevision },
            serverId,
          ),
        ])
        setCapture(normalizeLlmContextCapture(captureRaw))
        const next = normalizeLlmContextOverview(overviewRaw)
        if (!next.unchanged) setOverview(next)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    },
    [serverId, sessionID],
  )

  useEffect(() => {
    void load()
  }, [load])

  const handleToggleCapture = useCallback(async () => {
    setBusy('capture')
    setError(null)
    try {
      const raw = await setMcodeLlmContextCapture(!capture.enabled, serverId)
      const next = normalizeLlmContextCapture(raw)
      setCapture(next.enabled === !capture.enabled ? next : { ...capture, enabled: !capture.enabled })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }, [capture, serverId])

  const handleClear = useCallback(async () => {
    setBusy('clear')
    setError(null)
    try {
      await clearMcodeSessionLlmContextHistory(sessionID, serverId)
      setOverview({ ...overview, calls: [] })
      setSelectedCallId(null)
      setDetail(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }, [overview, serverId, sessionID])

  const handleSelectCall = useCallback(
    async (call: LlmContextCallRow) => {
      setSelectedCallId(call.callId)
      setDetail(null)
      setDetailLoading(true)
      setError(null)
      try {
        const raw = await getMcodeSessionLlmContextCall({ sessionID, callID: call.callId }, serverId)
        setDetail(normalizeLlmContextCallDetail(raw))
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setDetailLoading(false)
      }
    },
    [serverId, sessionID],
  )

  const formatTime = (value?: number) => {
    if (!value) return ''
    try {
      return new Date(value).toLocaleTimeString()
    } catch {
      return String(value)
    }
  }

  return (
    <div className="flex max-h-[70vh] flex-col gap-3" data-testid="llm-context-inspector">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-ui-caption text-text-400">
          {t('llmContextInspector.session', { defaultValue: '会话' })}: <span className="font-mono">{sessionID}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={capture.enabled ? 'secondary' : 'ghost'}
            disabled={busy !== null}
            onClick={() => void handleToggleCapture()}
            data-testid="llm-context-capture-toggle"
          >
            {capture.enabled
              ? t('llmContextInspector.captureOn', { defaultValue: '捕获已开启 · 点击关闭' })
              : t('llmContextInspector.captureOff', { defaultValue: '开启捕获' })}
          </Button>
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load({ refreshCapture: true })}>
            {t('common:refresh', { defaultValue: '刷新' })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null || overview.calls.length === 0}
            onClick={() => void handleClear()}
            data-testid="llm-context-clear"
          >
            {t('llmContextInspector.clear', { defaultValue: '清空历史' })}
          </Button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-danger-100/40 bg-danger-100/10 px-3 py-2 text-ui-caption text-danger-100">
          {error}
        </div>
      ) : null}

      {loading && overview.calls.length === 0 ? (
        <div className="py-6 text-center text-ui-caption text-text-400">
          {t('llmContextInspector.loading', { defaultValue: '加载中…' })}
        </div>
      ) : overview.calls.length === 0 ? (
        <div className="rounded-lg border border-edge-muted/60 bg-tint-subtle/50 px-3 py-6 text-center text-ui-caption text-text-400">
          {capture.enabled
            ? t('llmContextInspector.empty', { defaultValue: '当前会话还没有捕获的模型调用' })
            : t('llmContextInspector.captureOffHint', {
                defaultValue: '捕获默认关闭。开启后再运行一轮对话即可在这里查看模型请求与响应。',
              })}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
          <div className="w-full shrink-0 overflow-y-auto rounded-lg border border-edge-muted/60 md:w-72" data-testid="llm-context-call-list">
            {overview.calls.map((call, index) => {
              const active = call.callId === selectedCallId
              return (
                <button
                  key={call.callId}
                  type="button"
                  onClick={() => void handleSelectCall(call)}
                  className={`flex w-full flex-col gap-0.5 border-b border-edge-muted/40 px-2.5 py-2 text-left text-ui-caption transition-colors last:border-b-0 ${
                    active ? 'bg-selected text-text-100' : 'text-text-300 hover:bg-hover'
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-mono">#{index + 1}</span>
                    <span className="truncate text-ui-xs text-text-500">{formatTime(call.startedAtMs)}</span>
                  </span>
                  <span className="truncate font-mono text-ui-xs text-text-400">
                    {call.providerId ?? '—'} / {call.modelId ?? '—'}
                  </span>
                  <span className="text-ui-xs text-text-500">
                    {call.durationMs !== undefined ? `${call.durationMs} ms` : ''}
                    {call.outcome === 'error' ? ' · error' : ''}
                    {call.requestState ? ` · ${call.requestState}` : ''}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto rounded-lg border border-edge-muted/60 bg-bg-100/50 p-3">
            {detailLoading ? (
              <div className="py-6 text-center text-ui-caption text-text-400">
                {t('llmContextInspector.loadingDetail', { defaultValue: '加载调用详情…' })}
              </div>
            ) : !selectedCallId || !detail ? (
              <div className="py-6 text-center text-ui-caption text-text-400">
                {t('llmContextInspector.selectCall', { defaultValue: '选择左侧一次调用查看请求与响应' })}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-ui-caption text-text-200">{detail.callId}</span>
                  <span className="text-ui-xs text-text-500">
                    {detail.requestByteLength !== undefined ? `request ${detail.requestByteLength} B` : ''}
                    {detail.responseByteLength !== undefined ? ` · response ${detail.responseByteLength} B` : ''}
                  </span>
                </div>
                <section>
                  <div className="mb-1 text-ui-caption font-medium text-text-300">Request</div>
                  {detail.requestJson ? (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg-000/60 p-2 font-mono text-ui-xs text-text-200" data-testid="llm-context-request-json">
                      {prettyJsonForDisplay(detail.requestJson)}
                    </pre>
                  ) : (
                    <div className="text-ui-caption text-text-500">{detail.requestState ?? 'not captured'}</div>
                  )}
                </section>
                <section>
                  <div className="mb-1 text-ui-caption font-medium text-text-300">Response</div>
                  {detail.responseJson ? (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg-000/60 p-2 font-mono text-ui-xs text-text-200" data-testid="llm-context-response-json">
                      {prettyJsonForDisplay(detail.responseJson)}
                    </pre>
                  ) : (
                    <div className="text-ui-caption text-text-500">{detail.responseState ?? 'not captured'}</div>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
