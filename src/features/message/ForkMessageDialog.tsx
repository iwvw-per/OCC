import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog, Input } from '../../components/ui'
import { forkSession, getSessionForkOptions } from '../../api/session'
import { extractUserMessageContent } from '../../api/message'
import { useSessionNavigation } from '../../contexts/SessionNavigationContext'
import { messageStore } from '../../store/messageStore'
import { editTransactionStore } from '../../store/editTransactionStore'
import { isHumanUserMessage, type Message } from '../../types/message'

interface ForkMessageDialogProps {
  isOpen: boolean
  onClose: () => void
  sessionId: string
  message: Message
  messageId?: string
  serverId?: string
}

interface ForkOptions {
  canFork: boolean
  unavailableReason?: string
  suggestedTitle?: string
  worktreeEligible: boolean
  worktreeUnavailableReason?: string
}

const UNAVAILABLE_REASON_KEYS: Record<string, string> = {
  'conversation-mutation-not-supported': 'forkDialog.reasonUnsupported',
  'message-boundary-not-found': 'forkDialog.reasonBoundaryNotFound',
  'message-boundary-invalid': 'forkDialog.reasonBoundaryInvalid',
  'source-not-found': 'forkDialog.reasonSourceNotFound',
}

function normalizeForkOptions(raw: Record<string, unknown>): ForkOptions {
  return {
    canFork: raw.canFork !== false,
    ...(typeof raw.unavailableReason === 'string' ? { unavailableReason: raw.unavailableReason } : {}),
    ...(typeof raw.suggestedTitle === 'string' ? { suggestedTitle: raw.suggestedTitle } : {}),
    worktreeEligible: raw.worktreeEligible === true,
    ...(typeof raw.worktreeUnavailableReason === 'string'
      ? { worktreeUnavailableReason: raw.worktreeUnavailableReason }
      : {}),
  }
}

/**
 * mcode fork 只能落在已持久化的 assistant 消息上；OCC 的用户消息分叉语义是
 * 「在该用户消息之前分叉」，因此查询选项时锚定到它之前最近的 assistant。
 * 首条用户消息之前没有 assistant，此时 native 会新建空会话，选项只用于标题/工作区元信息。
 */
function resolveOptionsAnchorId(sessionId: string, message: Message): string | undefined {
  if (message.info.role !== 'user') return undefined
  const messages = messageStore.getSessionState(sessionId)?.messages ?? []
  const idx = messages.findIndex(item => item.info.id === message.info.id)
  for (let i = idx - 1; i >= 0; i--) {
    if (messages[i].info.role === 'assistant') return messages[i].info.id
  }
  return undefined
}

export function ForkMessageDialog({
  isOpen,
  onClose,
  sessionId,
  message,
  messageId,
  serverId,
}: ForkMessageDialogProps) {
  const { t } = useTranslation('message')
  const { navigateToSession } = useSessionNavigation()
  const [options, setOptions] = useState<ForkOptions | null>(null)
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [worktree, setWorktree] = useState(false)

  const isUserMessage = message.info.role === 'user'
  const targetMessageId = messageId ?? message.info.id

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setOptions(null)
    setLoading(true)
    setError(null)
    setTitle('')
    setWorktree(false)
    const anchorId = isUserMessage ? resolveOptionsAnchorId(sessionId, message) : targetMessageId
    void getSessionForkOptions(sessionId, anchorId, serverId)
      .then(raw => {
        if (cancelled) return
        const next = normalizeForkOptions(raw)
        if (isUserMessage) {
          // 用户消息分叉走 native 的「之前一条 assistant」退化逻辑，不能被 assistant 边界校验拦住。
          next.canFork = true
          if (!anchorId) next.worktreeEligible = false
        }
        setOptions(next)
        setTitle(next.suggestedTitle ?? '')
      })
      .catch(err => {
        if (cancelled) return
        setOptions({ canFork: true, worktreeEligible: false })
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, isUserMessage, message, serverId, sessionId, targetMessageId])

  const handleSubmit = async () => {
    if (submitting || options?.canFork === false) return
    setSubmitting(true)
    setError(null)
    try {
      const trimmed = title.trim()
      const forked = await forkSession(sessionId, targetMessageId, undefined, serverId, {
        ...(trimmed ? { title: trimmed } : {}),
        useSuggestedTitle: !trimmed && Boolean(options?.suggestedTitle),
        createIsolatedWorktree: worktree && options?.worktreeEligible === true,
      })
      if (isUserMessage && isHumanUserMessage(message.info)) {
        const content = extractUserMessageContent(message)
        const userInfo = message.info
        const forkDraftTx = editTransactionStore.start(forked.id, {
          target: {
            messageId: userInfo.id,
            createdAt: userInfo.time?.created ?? Date.now(),
            boundaryIndex: 0,
            hiddenMessageIds: [],
            history: [
              {
                messageId: userInfo.id,
                text: content.text,
                attachments: content.attachments,
                model: userInfo.model,
                variant: userInfo.model.variant,
                agent: userInfo.agent,
              },
            ],
            ...(userInfo.turnId ? { turnId: userInfo.turnId } : {}),
          },
        }).transaction
        editTransactionStore.markSynced(forked.id, forkDraftTx.revertTxId)
      }
      onClose()
      navigateToSession(forked.id, forked.directory)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const unavailableText = options?.unavailableReason
    ? t(UNAVAILABLE_REASON_KEYS[options.unavailableReason] ?? 'forkDialog.unavailable', {
        defaultValue: options.unavailableReason,
      })
    : t('forkDialog.unavailable')

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('forkDialog.title')}
      width={460}
      className="w-full"
    >
      <div className="flex flex-col gap-3" data-testid="fork-message-dialog">
        {loading ? (
          <div className="text-ui-caption text-text-400">{t('forkDialog.loading')}</div>
        ) : null}
        {options && !options.canFork ? (
          <div className="rounded-md border border-warning-100/40 bg-warning-100/10 px-2.5 py-2 text-ui-caption text-warning-100">
            {unavailableText}
          </div>
        ) : null}
        <label className="flex flex-col gap-1 text-ui-caption text-text-300">
          {t('forkDialog.titleLabel')}
          <Input
            value={title}
            disabled={loading || submitting || options?.canFork === false}
            placeholder={t('forkDialog.titlePlaceholder')}
            onChange={event => setTitle(event.target.value)}
            data-testid="fork-message-title"
          />
        </label>
        <label className="flex items-start gap-2 text-ui-caption text-text-300">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={worktree}
            disabled={loading || submitting || !options?.worktreeEligible}
            onChange={event => setWorktree(event.target.checked)}
            data-testid="fork-message-worktree"
          />
          <span className="flex flex-col gap-0.5">
            <span>{t('forkDialog.worktree')}</span>
            {options && !options.worktreeEligible ? (
              <span className="text-ui-xs text-text-500">
                {options.worktreeUnavailableReason ?? t('forkDialog.worktreeUnavailable')}
              </span>
            ) : null}
          </span>
        </label>
        {error ? (
          <div role="alert" className="text-ui-caption text-danger-100">{error}</div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={submitting} onClick={onClose}>
            {t('forkDialog.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={loading || submitting || options?.canFork === false}
            onClick={() => void handleSubmit()}
            data-testid="fork-message-submit"
          >
            {submitting ? t('forkDialog.forking') : t('forkDialog.confirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
