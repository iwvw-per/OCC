/**
 * 消息底部共享操作栏与耗时页脚（Fork / Pin / Copy / Export Image + Turn Duration / CompletedAt）。
 *
 * 由 MessageRenderer 与 TurnStepsNode 共同复用。
 */
import { memo, useCallback, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ImageIcon, MessageSquareIcon, PinIcon, SplitIcon, CheckIcon } from '../../components/Icons'
import { CopyButton, NativeTooltip, Spinner } from '../../components/ui'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { ForkMessageDialog } from './ForkMessageDialog'
import { getHarnessId } from '../../api/harness/registry'
import { sessionKeyToServerId } from '../../utils/sessionKey'
import { useTheme } from '../../hooks/useTheme'
import { forkSession } from '../../api/session'
import { layoutStore } from '../../store/layoutStore'
import { messageStore } from '../../store/messageStore'
import { messageCompletedAt } from '../../store/messagePartMerge'
import { messageSelectionStore, useMessageSelection } from '../../store/messageSelectionStore'
import { notificationStore } from '../../store/notificationStore'
import { buildPinnedMessageExcerpt, pinnedMessagesStore, usePinnedMessage } from '../../store/pinnedMessagesStore'
import { getMessageText, isMessageActionAllowed, type Message } from '../../types/message'
import { uiErrorHandler } from '../../utils/errorHandling'
import { formatCompletedAt, formatDetailedDateTime, formatDuration } from '../../utils/formatUtils'
import { exportNodeAsImage } from '../../utils/imageExport'

/** 统一消息底部操作按钮样式：28×28 正方命中区 + 14px 图标，无外框干扰。 */
export const MESSAGE_ACTION_BUTTON_CLASS =
  'inline-flex size-7 items-center justify-center rounded-md text-text-400 transition-colors duration-150 hover:bg-hover hover:text-text-100 active:bg-selected disabled:cursor-default disabled:opacity-40'

export const MessageSelectToggle = memo(function MessageSelectToggle({
  messageId,
  sessionId,
}: {
  messageId: string
  sessionId?: string | null
}) {
  const { t } = useTranslation('message')
  const selection = useMessageSelection(sessionId)
  const checked = selection.selectedIds.includes(messageId)
  return (
    <NativeTooltip>
      <button
        type="button"
        onClick={() => {
          if (sessionId !== undefined) messageSelectionStore.ensureSession(sessionId ?? null)
          messageSelectionStore.toggle(messageId)
        }}
        className={
          checked
            ? 'inline-flex size-7 items-center justify-center rounded-md text-accent-brand bg-accent-brand/10 transition-colors duration-150 hover:bg-accent-brand/15 active:bg-accent-brand/20'
            : MESSAGE_ACTION_BUTTON_CLASS
        }
        title={checked ? t('deselectMessage') : t('selectMessage')}
        aria-label={checked ? t('deselectMessage') : t('selectMessage')}
        aria-pressed={checked}
        data-message-select-toggle
      >
        <CheckIcon size={14} />
      </button>
    </NativeTooltip>
  )
})

interface ForkActionButtonProps {
  message: Message
  onFork?: (message: Message, forkMessageId?: string) => Promise<void> | void
  forkMessageId?: string
}

export const ForkActionButton = memo(function ForkActionButton({
  message,
  onFork,
  forkMessageId,
}: ForkActionButtonProps) {
  const { t } = useTranslation('message')
  const [isForking, setIsForking] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const serverId = sessionKeyToServerId(message.info.sessionID)
  const isMcode = getHarnessId(serverId) === 'mcode'

  const handleFork = useCallback(async () => {
    if (isForking) return
    if (isMcode) {
      setDialogOpen(true)
      return
    }
    if (!onFork) return

    setIsForking(true)

    try {
      await onFork(message, forkMessageId)
    } catch {
      // 业务错误由上层统一处理
    } finally {
      setIsForking(false)
    }
  }, [forkMessageId, isForking, isMcode, message, onFork])

  if ((!onFork && !isMcode) || !isMessageActionAllowed(message.info, 'fork')) return null

  return (
    <>
      <NativeTooltip>
        <button
          onClick={() => void handleFork()}
          disabled={isForking}
          className={MESSAGE_ACTION_BUTTON_CLASS}
          title={isForking ? t('forkingFromHere') : t('forkFromHere')}
          aria-label={isForking ? t('forkingFromHere') : t('forkFromHere')}
        >
          {isForking ? <Spinner size="xs" tone="current" /> : <SplitIcon size={14} />}
        </button>
      </NativeTooltip>
      {isMcode ? (
        <ForkMessageDialog
          isOpen={dialogOpen}
          onClose={() => setDialogOpen(false)}
          sessionId={message.info.sessionID}
          message={message}
          messageId={forkMessageId ?? message.info.id}
          serverId={serverId}
        />
      ) : null}
    </>
  )
})

interface SidechatActionButtonProps {
  message: Message
  sessionId?: string | null
  forkMessageId?: string
  enabled?: boolean
}

export const SidechatActionButton = memo(function SidechatActionButton({
  message,
  sessionId,
  forkMessageId,
  enabled = true,
}: SidechatActionButtonProps) {
  const { t } = useTranslation('message')
  const [isOpening, setIsOpening] = useState(false)

  const handleOpenSidechat = useCallback(async () => {
    if (!sessionId || !enabled || isOpening) return
    setIsOpening(true)
    try {
      const targetMessageId = forkMessageId ?? message.info.id
      const sessionState = messageStore.getSessionState(sessionId)
      const anchorIdx = sessionState?.messages.findIndex(m => m.info.id === targetMessageId) ?? -1
      const anchorMessageCount = anchorIdx >= 0 ? anchorIdx + 1 : (sessionState?.messages.length ?? 0)
      const forked = await forkSession(sessionId, targetMessageId)
      layoutStore.openSidechatTab({
        sessionId: forked.id,
        parentSessionId: sessionId,
        title: forked.title,
        directory: forked.directory,
        anchorMessageCount,
      })
    } catch (err) {
      uiErrorHandler('open sidechat', err)
    } finally {
      setIsOpening(false)
    }
  }, [enabled, forkMessageId, isOpening, message.info.id, sessionId])

  if (!enabled || !sessionId || !isMessageActionAllowed(message.info, 'fork')) return null

  return (
    <NativeTooltip>
      <button
        onClick={() => void handleOpenSidechat()}
        disabled={isOpening}
        className={MESSAGE_ACTION_BUTTON_CLASS}
        title={isOpening ? t('openingSidechat') : t('sidechatFromHere')}
        aria-label={isOpening ? t('openingSidechat') : t('sidechatFromHere')}
      >
        {isOpening ? <Spinner size="xs" tone="current" /> : <MessageSquareIcon size={14} />}
      </button>
    </NativeTooltip>
  )
})

interface PinActionButtonProps {
  message: Message
  sessionId?: string | null
}

/**
 * 固定的是消息本身，面板里点击可跳回。
 * 无 sessionId 时不渲染：固定项要挂在具体会话下才有意义。
 */
export const PinActionButton = memo(function PinActionButton({ message, sessionId }: PinActionButtonProps) {
  const { t } = useTranslation(['message', 'chat'])
  const pinned = usePinnedMessage(sessionId, message.info.id)

  const handleToggle = useCallback(() => {
    if (!sessionId) return
    pinnedMessagesStore.toggle({
      sessionId,
      messageId: message.info.id,
      role: message.info.role === 'user' ? 'user' : 'assistant',
      excerpt: buildPinnedMessageExcerpt(getMessageText(message)),
      createdAt: message.info.time?.created ?? 0,
    })
  }, [message, sessionId])

  if (!sessionId) return null

  return (
    <NativeTooltip>
      <button
        onClick={handleToggle}
        className={
          pinned
            ? 'inline-flex size-7 items-center justify-center rounded-md text-accent-main-100 bg-accent-main-100/10 transition-colors duration-150 hover:bg-accent-main-100/15 active:bg-accent-main-100/20'
            : MESSAGE_ACTION_BUTTON_CLASS
        }
        title={pinned ? t('chat:workStatus.pinned.unpin') : t('chat:workStatus.pinned.pin')}
        aria-label={pinned ? t('chat:workStatus.pinned.unpin') : t('chat:workStatus.pinned.pin')}
        aria-pressed={pinned}
      >
        <PinIcon size={14} />
      </button>
    </NativeTooltip>
  )
})

interface ExportImageActionButtonProps {
  fileName: string
  sessionId?: string | null
}

export const ExportImageActionButton = memo(function ExportImageActionButton({
  fileName,
  sessionId,
}: ExportImageActionButtonProps) {
  const { t } = useTranslation('message')
  const [isExporting, setIsExporting] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const handleExport = useCallback(async () => {
    if (isExporting) return
    const root = buttonRef.current?.closest('[data-message-root]')
    if (!(root instanceof HTMLElement)) return
    setIsExporting(true)
    try {
      await exportNodeAsImage(root, { fileName })
    } catch (e) {
      uiErrorHandler('export message image', e)
      notificationStore.push('error', t('exportImageFailed'), '', sessionId ?? '')
    } finally {
      setIsExporting(false)
    }
  }, [fileName, isExporting, sessionId, t])

  return (
    <NativeTooltip>
      <button
        ref={buttonRef}
        onClick={() => void handleExport()}
        disabled={isExporting}
        className={MESSAGE_ACTION_BUTTON_CLASS}
        title={isExporting ? t('exportingImage') : t('exportImage')}
        aria-label={isExporting ? t('exportingImage') : t('exportImage')}
      >
        {isExporting ? <Spinner size="xs" tone="current" /> : <ImageIcon size={14} />}
      </button>
    </NativeTooltip>
  )
})

/** PC 精细指针：默认隐藏，悬浮消息/聚焦时显示；触控优先设备或最新一轮始终显示 */
export function MessageActionBar({
  children,
  alwaysVisible = false,
}: {
  children: ReactNode
  alwaysVisible?: boolean
}) {
  const { preferTouchUi } = useInputCapabilities()
  const baseClass = 'inline-flex items-center gap-0.5 transition-opacity duration-150'
  const actionBarClass =
    preferTouchUi || alwaysVisible
      ? baseClass
      : `${baseClass} opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto focus-within:pointer-events-auto`
  return (
    <div className={actionBarClass} data-message-actions>
      {children}
    </div>
  )
}

export interface AssistantMessageFooterProps {
  message: Message
  turnDuration?: number
  isTurnLatestAssistant?: boolean
  showActions?: boolean
  /** 最新一轮对话始终保留操作栏可见 */
  alwaysShowActions?: boolean
  copyText?: string
  onFork?: (message: Message, forkMessageId?: string) => Promise<void> | void
  forkMessageId?: string
  sessionId?: string | null
}

export const AssistantMessageFooter = memo(function AssistantMessageFooter({
  message,
  turnDuration,
  isTurnLatestAssistant = true,
  showActions = true,
  alwaysShowActions = false,
  copyText,
  onFork,
  forkMessageId,
  sessionId,
}: AssistantMessageFooterProps) {
  const { t } = useTranslation('message')
  const { stepFinishDisplay, completedAtFormat } = useTheme()

  const allowStepFinish = !stepFinishDisplay.latestOnly || isTurnLatestAssistant
  const completed = messageCompletedAt(message)
  const isStreaming = !!message.isStreaming
  const showTurnDurationFooter =
    allowStepFinish && !isStreaming && stepFinishDisplay.turnDuration && turnDuration != null && turnDuration > 0
  const showCompletedAtFooter =
    allowStepFinish && !isStreaming && stepFinishDisplay.completedAt && completed != null

  const resolvedCopyText = copyText ?? getMessageText(message)
  const hasCopyableText = resolvedCopyText.trim().length > 0
  const showActionBar = showActions
  const showMeta = showTurnDurationFooter || showCompletedAtFooter

  if (!showActionBar && !showMeta) return null

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-0.5">
      {showActionBar && (
        <MessageActionBar alwaysVisible={alwaysShowActions}>
          <MessageSelectToggle messageId={message.info.id} sessionId={sessionId} />
          <ForkActionButton message={message} onFork={onFork} forkMessageId={forkMessageId} />
          <SidechatActionButton
            message={message}
            sessionId={sessionId}
            forkMessageId={forkMessageId}
            enabled={Boolean(onFork)}
          />
          <PinActionButton message={message} sessionId={sessionId} />
          {hasCopyableText && <CopyButton text={resolvedCopyText} position="static" />}
          <ExportImageActionButton fileName={`message-${message.info.id}`} sessionId={sessionId} />
        </MessageActionBar>
      )}

      {showMeta && (
        <div className="inline-flex items-center gap-1.5 text-ui-xs tabular-nums text-text-400">
          {showTurnDurationFooter && (
            <span>{t('stepFinish.totalDuration', { duration: formatDuration(turnDuration!) })}</span>
          )}
          {showTurnDurationFooter && showCompletedAtFooter && (
            <span aria-hidden="true" className="text-text-500">
              ·
            </span>
          )}
          {showCompletedAtFooter && (
            <NativeTooltip>
              <span title={formatDetailedDateTime(completed!)}>{formatCompletedAt(completed!, completedAtFormat)}</span>
            </NativeTooltip>
          )}
        </div>
      )}
    </div>
  )
})
