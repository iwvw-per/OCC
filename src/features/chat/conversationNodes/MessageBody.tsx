/**
 * 单条消息的渲染壳(virtual row 内部使用)。
 *
 * 从 `ChatArea` 抽出:它只依赖 props 与 `MessageRenderer`,是纯展示组件;抽到
 * `conversationNodes/` 后 `ChatArea` 只负责虚拟化与分派。
 */
import { memo } from 'react'
import { MessageRenderer } from '../../message'
import type { ChangedFile } from '../../message/parts/changedFiles'
import type { Message } from '../../../types/message'

export interface MessageBodyProps {
  message: Message
  registerMessage?: (id: string, element: HTMLElement | null) => void
  onUndo?: (userMessageId: string) => void
  onFork?: (message: Message, forkMessageId?: string) => void | Promise<void>
  canUndo?: boolean
  forkMessageId?: string
  turnDuration?: number
  isTurnLatestAssistant?: boolean
  allowStreamingLayoutAnimation: boolean
  processContentScope?: 'all' | 'process' | 'final' | 'inline'
  onEntryGrowComplete?: (messageId: string) => void
  sessionId?: string | null
  /** 本回合聚合的改动文件,仅在最终回复(final)消息上渲染 */
  turnFiles?: ChangedFile[]
  /** 最新一轮对话始终保留底部操作栏可见 */
  alwaysShowActions?: boolean
}

export const MessageBody = memo(function MessageBody({
  message,
  registerMessage,
  onUndo,
  onFork,
  canUndo,
  forkMessageId,
  turnDuration,
  isTurnLatestAssistant,
  allowStreamingLayoutAnimation,
  processContentScope = 'all',
  onEntryGrowComplete,
  sessionId,
  turnFiles,
  alwaysShowActions,
}: MessageBodyProps) {
  const messageId = message.info.id
  const isUser = message.info.role === 'user'
  return (
    <div
      ref={node => registerMessage?.(messageId, node as HTMLDivElement | null)}
      data-testid="message-row"
      data-message-id={messageId}
      data-message-role={isUser ? 'user' : 'assistant'}
      data-anchor-source-id={forkMessageId ?? messageId}
    >
      <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
        <div className={`message-renderer-shell min-w-0 group ${!isUser ? 'w-full' : ''}`}>
          <MessageRenderer
            message={message}
            allowStreamingLayoutAnimation={message.isStreaming ? allowStreamingLayoutAnimation : false}
            turnDuration={turnDuration}
            isTurnLatestAssistant={isTurnLatestAssistant}
            processContentScope={processContentScope}
            onUndo={isUser ? onUndo : undefined}
            onFork={onFork}
            forkMessageId={forkMessageId}
            canUndo={isUser ? canUndo : undefined}
            onEntryGrowComplete={isUser ? onEntryGrowComplete : undefined}
            sessionId={sessionId}
            turnFiles={turnFiles}
            alwaysShowActions={alwaysShowActions}
          />
        </div>
      </div>
    </div>
  )
})
