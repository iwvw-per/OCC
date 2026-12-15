import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ArrowUpIcon, CheckIcon, ExternalLinkIcon, MessageSquareIcon, StopIcon } from './Icons'
import { useMessages } from '../store/messageStoreHooks'
import { messageStore } from '../store/messageStore'
import { useSessionStatus } from '../store/activeSessionStore'
import { inputDraftStore } from '../store/inputDraftStore'
import { getSessionMessages, sendMessageAsync } from '../api/message'
import { abortSession } from '../api/session'
import { getMessageText, type Message } from '../types/message'
import { uiErrorHandler } from '../utils/errorHandling'
import { cn } from '../utils/cn'

export const INSERT_DRAFT_EVENT = 'occ:insert-draft'

export interface InsertDraftEventDetail {
  sessionId: string
  text: string
}

export function formatQuoteForMainChat(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  const quoted = trimmed
    .split(/\r?\n/)
    .map(line => `> ${line}`)
    .join('\n')
  return `${quoted}\n\n`
}

export function insertTextIntoMainSession(parentSessionId: string, rawText: string): boolean {
  const formatted = formatQuoteForMainChat(rawText)
  if (!formatted) return false

  // 同步写入 inputDraftStore，确保即使主会话当前未挂载也能保留
  const existing = inputDraftStore.load(parentSessionId)
  const prevText = existing?.text ?? ''
  const separator = prevText && !prevText.endsWith('\n') ? '\n\n' : ''
  inputDraftStore.save(parentSessionId, {
    text: `${prevText}${separator}${formatted}`,
    attachments: existing?.attachments ?? [],
  })

  // 通知已挂载的 InputBox 立即插入
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<InsertDraftEventDetail>(INSERT_DRAFT_EVENT, {
        detail: { sessionId: parentSessionId, text: formatted },
      }),
    )
  }
  return true
}

export interface SidechatPanelProps {
  sessionId: string
  parentSessionId?: string
  title?: string
  directory?: string
  serverId?: string
  anchorMessageCount?: number
  onOpenInMain?: (sessionId: string, directory?: string, serverId?: string) => void
}

function SidechatMessageBubble({
  message,
  canInsertToMain,
  onInsertToMain,
}: {
  message: Message
  canInsertToMain: boolean
  onInsertToMain: (text: string) => void
}) {
  const { t } = useTranslation('components')
  const [inserted, setInserted] = useState(false)
  const text = useMemo(() => getMessageText(message), [message])
  const toolCount = useMemo(
    () => message.content.filter(part => part.type === 'tool').length,
    [message.content],
  )
  const isUser = message.info.role === 'user'

  const handleInsert = useCallback(() => {
    if (!text.trim()) return
    onInsertToMain(text)
    setInserted(true)
    window.setTimeout(() => setInserted(false), 1500)
  }, [onInsertToMain, text])

  if (!text.trim() && toolCount === 0) return null

  return (
    <div className={cn('flex flex-col gap-1', isUser ? 'items-end' : 'items-start')}>
      <div
        className={cn(
          'max-w-[92%] rounded-lg px-2.5 py-2 text-ui-caption leading-relaxed break-words',
          isUser ? 'bg-accent-main-100/15 text-text-100' : 'w-full bg-bg-100/60 text-text-200 border border-edge-muted/75',
        )}
      >
        {isUser ? (
          <div className="whitespace-pre-wrap">{text}</div>
        ) : (
          <>
            {toolCount > 0 && (
              <div className="mb-1 text-ui-xs text-text-400">
                {t('sidechat.toolCallsCount', { count: toolCount })}
              </div>
            )}
            {text.trim() ? (
              <MarkdownRenderer content={text} isStreaming={Boolean(message.isStreaming)} />
            ) : null}
          </>
        )}
      </div>

      {!isUser && canInsertToMain && text.trim() && !message.isStreaming && (
        <button
          type="button"
          onClick={handleInsert}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs text-text-400 hover:bg-hover hover:text-text-100 transition-colors"
        >
          {inserted ? <CheckIcon size={11} className="text-success-100" /> : null}
          {inserted ? t('sidechat.insertedToMain') : t('sidechat.insertToMain')}
        </button>
      )}
    </div>
  )
}

export const SidechatPanel = memo(function SidechatPanel({
  sessionId,
  parentSessionId,
  title,
  directory,
  serverId,
  anchorMessageCount = 0,
  onOpenInMain,
}: SidechatPanelProps) {
  const { t } = useTranslation('components')
  const messages = useMessages(sessionId)
  const sessionStatus = useSessionStatus(sessionId)
  const isBusy = sessionStatus?.type === 'busy' || sessionStatus?.type === 'retry'

  const [loading, setLoading] = useState(false)
  const [showInherited, setShowInherited] = useState(false)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  // 加载分支会话历史消息到 messageStore，使后续 SSE 增量自然接管
  useEffect(() => {
    let cancelled = false
    const existing = messageStore.getSessionState(sessionId)
    if (existing && existing.messages.length > 0) return

    setLoading(true)
    void getSessionMessages(sessionId, undefined, directory, serverId)
      .then(apiMessages => {
        if (cancelled) return
        messageStore.setMessages(sessionId, apiMessages)
      })
      .catch(err => {
        if (!cancelled) uiErrorHandler('load sidechat messages', err)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [sessionId, directory, serverId])

  // 新消息到达时自动滚底
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages.length, isBusy])

  const effectiveAnchor = Math.min(anchorMessageCount, messages.length)
  const inheritedMessages = useMemo(
    () => (effectiveAnchor > 0 ? messages.slice(0, effectiveAnchor) : []),
    [effectiveAnchor, messages],
  )
  const branchMessages = useMemo(
    () => (effectiveAnchor > 0 ? messages.slice(effectiveAnchor) : messages),
    [effectiveAnchor, messages],
  )

  const handleSend = useCallback(async () => {
    const text = input.trim()
    if (!text || sending || isBusy) return
    setSending(true)
    setInput('')
    try {
      let model = { providerID: '', modelID: '' }
      for (let i = messages.length - 1; i >= 0; i--) {
        const info = messages[i].info
        if (info.role === 'assistant' && info.providerID && info.modelID) {
          model = { providerID: info.providerID, modelID: info.modelID }
          break
        }
        if (info.role === 'user' && info.model?.providerID && info.model?.modelID) {
          model = { providerID: info.model.providerID, modelID: info.model.modelID }
          break
        }
      }
      await sendMessageAsync(
        {
          sessionId,
          text,
          attachments: [],
          model,
          directory,
        },
        serverId,
      )
    } catch (err) {
      setInput(text)
      uiErrorHandler('send sidechat message', err)
    } finally {
      setSending(false)
    }
  }, [directory, input, isBusy, messages, sending, serverId, sessionId])

  const handleAbort = useCallback(() => {
    void abortSession(sessionId, directory, serverId).catch(err => uiErrorHandler('abort sidechat', err))
  }, [directory, serverId, sessionId])

  const handleInsertToMain = useCallback(
    (text: string) => {
      if (!parentSessionId) return
      insertTextIntoMainSession(parentSessionId, text)
    },
    [parentSessionId],
  )

  return (
    <div className="flex h-full flex-col overflow-hidden bg-input">
      {/* 顶部栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-edge-muted px-3 py-2 bg-bg-100/40">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={cn(
              'inline-block size-1.5 shrink-0 rounded-full',
              isBusy ? 'bg-accent-main-100 animate-pulse' : 'bg-text-400/50',
            )}
          />
          <span className="truncate text-ui-caption font-medium text-text-100" title={title || t('sidechat.title')}>
            {title || t('sidechat.title')}
          </span>
        </div>
        {onOpenInMain && (
          <button
            type="button"
            onClick={() => onOpenInMain(sessionId, directory, serverId)}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs text-text-400 hover:bg-hover hover:text-text-100 transition-colors"
            title={t('sidechat.openInMain')}
          >
            <ExternalLinkIcon size={11} />
            <span>{t('sidechat.openInMain')}</span>
          </button>
        )}
      </div>

      {/* 消息流 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 space-y-2.5">
        {loading && messages.length === 0 ? (
          <div className="py-8 text-center text-ui-caption text-text-400">{t('sidechat.loading')}</div>
        ) : (
          <>
            {inheritedMessages.length > 0 && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setShowInherited(v => !v)}
                  className="flex w-full items-center gap-2 text-ui-xs text-text-400 hover:text-text-200 transition-colors"
                >
                  <span className="h-px flex-1 bg-edge-muted" />
                  <span>
                    {showInherited
                      ? t('sidechat.hideInherited', { count: inheritedMessages.length })
                      : t('sidechat.showInherited', { count: inheritedMessages.length })}
                  </span>
                  <span className="h-px flex-1 bg-edge-muted" />
                </button>
                {showInherited && (
                  <div className="space-y-2 opacity-75">
                    {inheritedMessages.map(msg => (
                      <SidechatMessageBubble
                        key={msg.info.id}
                        message={msg}
                        canInsertToMain={false}
                        onInsertToMain={handleInsertToMain}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {branchMessages.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center text-text-400">
                <MessageSquareIcon size={18} className="opacity-50" />
                <p className="text-ui-caption">{t('sidechat.emptyHint')}</p>
              </div>
            ) : (
              branchMessages.map(msg => (
                <SidechatMessageBubble
                  key={msg.info.id}
                  message={msg}
                  canInsertToMain={Boolean(parentSessionId)}
                  onInsertToMain={handleInsertToMain}
                />
              ))
            )}
          </>
        )}
      </div>

      {/* 底部输入框 */}
      <div className="border-t border-edge-muted p-2.5 bg-bg-100/30">
        <div className="flex items-end gap-1.5 rounded-lg border border-edge bg-bg-000/60 px-2.5 py-1.5 focus-within:border-accent-main-100 transition-colors">
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSend()
              }
            }}
            rows={2}
            placeholder={t('sidechat.inputPlaceholder')}
            className="min-w-0 flex-1 resize-none bg-transparent text-ui-caption text-text-100 placeholder:text-text-400 outline-none"
          />
          {isBusy ? (
            <button
              type="button"
              onClick={handleAbort}
              aria-label={t('sidechat.stop')}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-danger-100/15 text-danger-100 hover:bg-danger-100/25 transition-colors"
            >
              <StopIcon size={13} />
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim() || sending}
              onClick={() => void handleSend()}
              aria-label={t('sidechat.send')}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-accent-main-100 text-oncolor-100 hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              <ArrowUpIcon size={13} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
})
