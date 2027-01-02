/**
 * 单轮「过程壳」节点渲染(Worked/Working 折叠块 + 壳外最终回答)。
 *
 * 外层保留「已处理 / 处理中」折叠壳，外部仅保留最终回复；
 * 壳内过程区直接使用单层语义步骤视图（TurnStepsBody），消除旧版双层套娃折叠。
 */
import { memo, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ProcessCollapseBlock } from '../../message'
import { AlertCircleIcon } from '../../../components/Icons'
import { processReasoningCount, processStepCount } from '../chatAreaTimeline'
import type { ProcessTimelineItem } from '../chatPageModel'
import type { ChangedFile } from '../../message/parts/changedFiles'
import { sessionKeyToServerId } from '../../../utils/sessionKey'
import { getHarnessId } from '../../../api/harness/registry'
import {
  OnionProjectionUnsupportedError,
  isOnionProjectionEnabled,
  peekOnionProjectionSupport,
  setOnionProjectionSupport,
} from '../../../api/onionProjection'
import { onionProjectionStore, useOnionTurn } from '../../../store/onionProjectionStore'
import { MessageBody } from './MessageBody'
import { TurnStepsBody } from './TurnStepsNode'
import { OnionTurnProcess } from '../OnionTurnProcess'

type ProcessShellItem = Extract<ProcessTimelineItem, { kind: 'process-shell' }>

export interface ProcessShellNodeProps {
  item: ProcessShellItem
  turnFiles?: ChangedFile[]
  registerMessage?: (id: string, element: HTMLElement | null) => void
  onUndo?: (userMessageId: string) => void
  onFork?: (message: import('../../../types/message').Message, forkMessageId?: string) => void | Promise<void>
  canUndo?: boolean
  forkMap: Map<string, string | undefined>
  turnDurationMap: Map<string, number>
  turnLatestAssistantIds: Set<string>
  allowStreamingLayoutAnimation: boolean
  sessionId?: string | null
  onHydrateTurn?: (turnUserMessageId: string) => void | Promise<void>
  alwaysShowActions?: boolean
}

export const ProcessShellNode = memo(function ProcessShellNode({
  item,
  turnFiles,
  registerMessage,
  onUndo,
  onFork,
  canUndo,
  forkMap,
  turnDurationMap,
  turnLatestAssistantIds: _turnLatestAssistantIds,
  allowStreamingLayoutAnimation,
  sessionId,
  onHydrateTurn,
  alwaysShowActions = false,
}: ProcessShellNodeProps) {
  const { t } = useTranslation('message')

  const needsHydrate =
    item.children.some(child => child.message.isCompressed) ||
    Boolean(item.finalMessage?.isCompressed) ||
    Boolean(item.finalMessages?.some(m => m.isCompressed))

  /**
   * 骨架中断占位（`skeletonSnapshot` 且 content 为空）只带 error 与压缩统计，
   * 本地没有任何过程可画；若把它按 `Boolean(error)` 算作本地内容，展开首帧会先
   * 渲染一条错误而不是加载占位，`needsHydrate` 对应的回拉流程也就被绕过了。
   */
  const hasLocalContent = item.children.some(
    child =>
      child.message.content.length > 0 ||
      (Boolean((child.message.info as { error?: unknown }).error) && !child.message.skeletonSnapshot),
  )

  const hasRawAll = item.children.some(child => child.processContentScope === 'all')

  const childAssistants = useMemo(() => item.children.map(child => child.message), [item.children])
  const childFinalIds = useMemo(
    () => new Set(item.children.filter(c => c.processContentScope === 'process').map(c => c.message.info.id)),
    [item.children],
  )
  const finalMessages = item.finalMessages ?? (item.finalMessage ? [item.finalMessage] : [])
  const quoteAnchorId =
    item.finalMessage?.info.id ??
    item.finalMessages?.[0]?.info.id ??
    item.children[0]?.message.info.id ??
    item.userMessageId ??
    null
  const serverId = sessionKeyToServerId(
    sessionId ?? item.finalMessage?.info.sessionID ?? item.children[0]?.message.info.sessionID ?? '',
  )
  const [onionFallback, setOnionFallback] = useState(false)
  const onionTurnKey = item.userMessageId ?? ''
  const onionEligible =
    !onionFallback &&
    isOnionProjectionEnabled() &&
    Boolean(sessionId) &&
    Boolean(onionTurnKey) &&
    !item.isActive &&
    needsHydrate &&
    getHarnessId(serverId) === 'mcode' &&
    peekOnionProjectionSupport(serverId) !== false
  const onionEntry = useOnionTurn(onionEligible ? sessionId : null, onionEligible ? onionTurnKey : null)
  const onionLoaded = Boolean(onionEligible && onionEntry?.data)
  const handleExpand = useCallback(async () => {
    if (!onionTurnKey) return
    if (onionEligible && sessionId) {
      try {
        await onionProjectionStore.ensureTurn(sessionId, serverId, onionTurnKey)
        return
      } catch (error) {
        if (error instanceof OnionProjectionUnsupportedError) {
          setOnionProjectionSupport(serverId, false)
          setOnionFallback(true)
          if (onHydrateTurn) await onHydrateTurn(onionTurnKey)
          return
        }
        throw error
      }
    }
    await onHydrateTurn?.(onionTurnKey)
  }, [onHydrateTurn, onionEligible, onionTurnKey, serverId, sessionId])

  return (
    <div
      className="flex justify-start"
      data-message-role="assistant"
      data-quote-message-id={quoteAnchorId ?? undefined}
    >
      <div className="message-renderer-shell min-w-0 w-full flex flex-col gap-2">
        <ProcessCollapseBlock
          stateKey={`turn-process:${item.userMessageId ?? item.key}`}
          startedAt={item.startedAt}
          durationMs={item.durationMs}
          isActive={item.isActive}
          forceExpanded={hasRawAll}
          hasFinalOutput={finalMessages.length > 0}
          serverId={serverId}
          stepCount={processStepCount(item.children)}
          reasoningCount={processReasoningCount(item.children)}
          onExpand={item.userMessageId && (onHydrateTurn || onionEligible) ? handleExpand : undefined}
          needsHydrate={onionEligible ? !onionLoaded : needsHydrate}
        >
          {onionEligible && onionLoaded && sessionId ? (
            <OnionTurnProcess sessionId={sessionId} serverId={serverId} turnKey={onionTurnKey} />
          ) : item.children.length > 0 && hasLocalContent ? (
            <div className="flex flex-col gap-2">
              <TurnStepsBody
                assistants={childAssistants}
                finalMessageIds={childFinalIds}
                isTurnActive={item.isActive}
                excludeFinalText={!hasRawAll}
              />
            </div>
          ) : null}
        </ProcessCollapseBlock>

        {finalMessages.map((finalMsg, finalIdx, finalList) => (
          <MessageBody
            key={finalMsg.info.id}
            message={finalMsg}
            registerMessage={registerMessage}
            onUndo={onUndo}
            onFork={onFork}
            canUndo={canUndo}
            forkMessageId={forkMap.get(finalMsg.info.id)}
            turnDuration={turnDurationMap.get(finalMsg.info.id)}
            isTurnLatestAssistant={finalIdx === finalList.length - 1}
            allowStreamingLayoutAnimation={allowStreamingLayoutAnimation}
            processContentScope="final"
            sessionId={sessionId}
            turnFiles={finalIdx === finalList.length - 1 ? turnFiles : undefined}
            alwaysShowActions={alwaysShowActions && finalIdx === finalList.length - 1}
          />
        ))}

        {item.interrupted && !item.isActive && finalMessages.length === 0 && (
          <div className="py-1" data-step-kind="interrupted">
            <div className="inline-flex items-center gap-2 rounded-lg border border-warning-100/20 bg-warning-bg/50 px-2.5 py-1.5 text-ui-xs text-warning-100/90">
              <AlertCircleIcon size={13} className="shrink-0 text-warning-100" />
              <span>{t('process.interrupted')}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
})
