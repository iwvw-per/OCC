/**
 * 单轮分层步骤节点（TurnStepsNode）。
 *
 * 按用户配置的 StepDetail 分级策略将一轮的所有助手回复投影为单层可读时间线：
 * - 上下文折叠组（ContextStepGroupView）、纯读文件合并（ReadToolGroupView）
 * - 文件修改卡片组（FileToolGroup）、独立子代理行、过程说明穿插与最终正文
 * - 报错与待审批请求自动破壳直出；进行中隐藏底部复制/分叉操作栏
 */
import { memo, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Spinner, DisclosureRow } from '../../../components/ui'
import { AlertCircleIcon } from '../../../components/Icons'
import { useTurnElapsedMs } from '../../../hooks/useTurnElapsed'
import { useTheme } from '../../../hooks/useTheme'
import type { Message, ToolPart } from '../../../types/message'
import { formatProcessDuration } from '../../../utils/formatUtils'
import { AssistantMessageFooter } from '../../message/MessageActionBar'
import { getSubagentSessionId, isBackgroundSubagentRunning } from '../../message/subagentUtils'
import { isToolPartActive } from '../../message/toolStepsSummary'
import { DEFAULT_STEP_DETAIL } from '../../message/stepDetail'
import { projectTurnSteps } from '../../message/turnStepsProjection'
import {
  ContextStepGroupView,
  MessageErrorView,
  ReasoningPartView,
  ReadToolGroupView,
  TextPartView,
  ToolPartView,
} from '../../message/parts'
import { DiffChips } from '../../message/parts/DiffChips'
import type { ChangedFile } from '../../message/parts/changedFiles'
import { useUiDisclosureState } from '../../../utils/uiDisclosureState'
import { MessageExpandPanel } from '../../message/messageExpand'
import { useMessageExpandRender } from '../../message/messageExpandShared'
import { useCompositorExpand, useDisclosureScrollLock } from '../../../hooks'
import { processActiveLabel } from '../chatAreaTimeline'
import type { ProcessTimelineItem } from '../chatPageModel'
import {
  findPermissionRequestForTool,
  findQuestionRequestForTool,
  useInlineToolRequests,
} from '../InlineToolRequestContext'
import { FolderIcon } from '../../../components/Icons'
import { sessionKeyToServerId } from '../../../utils/sessionKey'

type TurnStepsItem = Extract<ProcessTimelineItem, { kind: 'turn-steps' }>

export interface TurnStepsNodeProps {
  item: TurnStepsItem
  turnFiles?: ChangedFile[]
  registerMessage?: (id: string, element: HTMLElement | null) => void
  onFork?: (message: Message, forkMessageId?: string) => void | Promise<void>
  forkMap: Map<string, string | undefined>
  turnDurationMap: Map<string, number>
  sessionId?: string | null
  alwaysShowActions?: boolean
}

const FileStepGroupView = memo(function FileStepGroupView({
  parts,
  stateKey,
  defaultExpanded,
  isTurnActive,
}: {
  parts: ToolPart[]
  stateKey: string
  defaultExpanded: boolean
  isTurnActive: boolean
}) {
  const { t } = useTranslation('message')
  const [expanded, setExpanded] = useUiDisclosureState(stateKey, defaultExpanded)
  const prevDefaultExpandedRef = useRef(defaultExpanded)
  useEffect(() => {
    if (prevDefaultExpandedRef.current === defaultExpanded) return
    prevDefaultExpandedRef.current = defaultExpanded
    setExpanded(defaultExpanded, { touched: false, respectUser: false })
  }, [defaultExpanded, setExpanded])
  const { rootRef, headerRef, withScrollLock } = useDisclosureScrollLock()
  const { contentRef, layoutOpen, keepMounted, panelClassName } = useCompositorExpand(expanded)
  const shouldRenderBody = useMessageExpandRender(keepMounted)

  if (parts.length === 1) {
    return (
      <ToolPartView part={parts[0]} descriptive compact defaultExpanded={defaultExpanded} isStreaming={isTurnActive} />
    )
  }

  const isActive = parts.some(isToolPartActive)

  return (
    <div ref={rootRef} className="flex flex-col" data-file-step-group>
      <DisclosureRow
        ref={headerRef}
        expanded={expanded}
        onClick={() => withScrollLock(() => setExpanded(prev => !prev))}
        size="sm"
        className="gap-2"
        labelTone={isActive ? 'active' : 'idle'}
        icon={<FolderIcon size={13} className={isActive ? 'text-accent-main-100' : 'text-text-500'} />}
        label={
          <span className="text-ui-caption leading-5 text-text-300">
            {t('toolSteps.editDone', { count: parts.length })}
          </span>
        }
      />
      <MessageExpandPanel
        open={layoutOpen}
        panelClassName={panelClassName}
        contentRef={contentRef}
        clip
        innerClassName="flex flex-col min-h-0 min-w-0 overflow-hidden -mx-1.5 px-1.5"
      >
        {shouldRenderBody && (
          <div className="ml-2 flex flex-col gap-0.5 sm:gap-1 border-l border-edge pl-2.5 sm:pl-3.5 pt-0.5 sm:pt-1 [&>*]:pt-0">
            {parts.map(part => (
              <ToolPartView
                key={part.id}
                part={part}
                descriptive
                compact
                defaultExpanded={defaultExpanded}
                isStreaming={isTurnActive}
              />
            ))}
          </div>
        )}
      </MessageExpandPanel>
    </div>
  )
})

const LiveTurnStatusLine = memo(function LiveTurnStatusLine({
  startedAt,
  activeLabel,
  serverId,
}: {
  startedAt?: number
  activeLabel?: string
  serverId?: string | null
}) {
  const { t } = useTranslation('message')
  const liveMs = useTurnElapsedMs(startedAt, true, serverId)

  return (
    <div className="flex min-w-0 items-center gap-2 py-1 text-ui-caption text-text-400" role="status">
      <Spinner size="sm" tone="accent" variant="spark" />
      <span className="shrink-0 text-accent-main-100">
        {liveMs != null && liveMs > 0
          ? t('processingWithDuration', { duration: formatProcessDuration(liveMs) })
          : t('processing')}
      </span>
      {activeLabel && <span className="min-w-0 truncate font-mono text-ui-xs text-text-500">{activeLabel}</span>}
    </div>
  )
})

export interface TurnStepsBodyProps {
  assistants: Message[]
  finalMessageIds: ReadonlySet<string>
  isTurnActive: boolean
  excludeFinalText?: boolean
  turnFiles?: ChangedFile[]
  startedAt?: number
  showLiveStatusFallback?: boolean
  interrupted?: boolean
  showFooter?: boolean
  anchorMessage?: Message
  turnDuration?: number
  onFork?: (message: Message, forkMessageId?: string) => void | Promise<void>
  forkMessageId?: string
  sessionId?: string | null
  serverId?: string | null
  alwaysShowActions?: boolean
}

export const TurnStepsBody = memo(function TurnStepsBody({
  assistants,
  finalMessageIds,
  isTurnActive,
  excludeFinalText = false,
  turnFiles,
  startedAt,
  showLiveStatusFallback = false,
  interrupted = false,
  showFooter = false,
  anchorMessage,
  turnDuration,
  onFork,
  forkMessageId,
  sessionId,
  serverId,
  alwaysShowActions = false,
}: TurnStepsBodyProps) {
  const { t } = useTranslation('message')
  const { stepDetail: rawStepDetail, inlineToolRequests } = useTheme()
  const stepDetail = rawStepDetail ?? DEFAULT_STEP_DETAIL
  const { pendingPermissions, pendingQuestions } = useInlineToolRequests()

  const pendingInteractionToolIds = useMemo(() => {
    const ids = new Set<string>()
    if (!inlineToolRequests) return ids
    for (const message of assistants) {
      for (const part of message.content) {
        if (part.type !== 'tool') continue
        const childSessionId = getSubagentSessionId(part)
        if (
          findPermissionRequestForTool(pendingPermissions, part.callID, childSessionId) ||
          findQuestionRequestForTool(pendingQuestions, part.callID, childSessionId)
        ) {
          ids.add(part.id)
        }
      }
    }
    return ids
  }, [assistants, inlineToolRequests, pendingPermissions, pendingQuestions])

  const { blocks } = useMemo(
    () =>
      projectTurnSteps({
        assistants,
        stepDetail,
        finalMessageIds,
        isTurnActive,
        pendingInteractionToolIds,
        excludeFinalText,
      }),
    [assistants, excludeFinalText, finalMessageIds, isTurnActive, pendingInteractionToolIds, stepDetail],
  )

  const hasErrorBlock = blocks.some(b => b.kind === 'error')
  const showActiveFallback = useMemo(() => {
    if (!showLiveStatusFallback || !isTurnActive) return false
    const last = blocks[blocks.length - 1]
    if (!last) return true
    if ((last.kind === 'final-text' || last.kind === 'commentary' || last.kind === 'reasoning') && last.isStreaming) {
      return false
    }
    if (last.kind === 'tool' || last.kind === 'subagent') {
      return !(isToolPartActive(last.part) || isBackgroundSubagentRunning(last.part))
    }
    if (last.kind === 'read-group' || last.kind === 'file-group') {
      return !last.parts.some(p => isToolPartActive(p) || isBackgroundSubagentRunning(p))
    }
    if (last.kind === 'context-group') {
      const hasVisibleActive = last.items.some(ci =>
        ci.kind === 'tool' ? isToolPartActive(ci.part) || isBackgroundSubagentRunning(ci.part) : ci.isStreaming,
      )
      return !hasVisibleActive
    }
    return true
  }, [blocks, isTurnActive, showLiveStatusFallback])

  const activeLabel = useMemo(
    () =>
      showLiveStatusFallback && isTurnActive
        ? processActiveLabel(assistants.map(message => ({ message, processContentScope: 'all' as const })))
        : undefined,
    [assistants, isTurnActive, showLiveStatusFallback],
  )

  return (
    <>
      {blocks.map(block => {
        switch (block.kind) {
          case 'context-group':
            return (
              <ContextStepGroupView
                key={block.key}
                items={block.items}
                stateKey={`turn-ctx:${block.key}`}
                isTurnActive={isTurnActive}
              />
            )
          case 'read-group':
            return <ReadToolGroupView key={block.key} parts={block.parts} isStreaming={isTurnActive} />
          case 'file-group':
            return (
              <FileStepGroupView
                key={block.key}
                parts={block.parts}
                stateKey={`turn-files:${block.key}`}
                defaultExpanded={block.defaultExpanded}
                isTurnActive={isTurnActive}
              />
            )
          case 'subagent':
            return <ToolPartView key={block.key} part={block.part} descriptive compact isStreaming={isTurnActive} />
          case 'tool':
            return (
              <ToolPartView
                key={block.key}
                part={block.part}
                descriptive
                compact
                defaultExpanded={block.defaultExpanded}
                elevated={block.elevated}
                isStreaming={isTurnActive}
              />
            )
          case 'reasoning':
            return (
              <ReasoningPartView
                key={block.key}
                part={block.part}
                isStreaming={block.isStreaming}
                defaultExpanded={block.defaultExpanded}
              />
            )
          case 'commentary':
            return (
              <div key={block.key} data-step-kind="commentary" className="py-0.5">
                <TextPartView part={block.part} isStreaming={block.isStreaming} variant="commentary" />
              </div>
            )
          case 'final-text':
            return (
              <div key={block.key} data-step-kind="final-answer" className="flex flex-col gap-2">
                <TextPartView part={block.part} isStreaming={block.isStreaming} />
                {block.isLatestFinal && turnFiles && turnFiles.length > 0 && (
                  <div className="pt-1">
                    <DiffChips files={turnFiles} variant="card" />
                  </div>
                )}
              </div>
            )
          case 'error':
            return (
              <MessageErrorView key={block.key} error={block.error} stateKey={`message:${block.messageId}:error`} />
            )
        }
      })}

      {showActiveFallback && <LiveTurnStatusLine startedAt={startedAt} activeLabel={activeLabel} serverId={serverId} />}

      {interrupted && !isTurnActive && !hasErrorBlock && (
        <div className="py-1" data-step-kind="interrupted">
          <div className="inline-flex items-center gap-2 rounded-lg border border-warning-100/20 bg-warning-bg/50 px-2.5 py-1.5 text-ui-xs text-warning-100/90">
            <AlertCircleIcon size={13} className="shrink-0 text-warning-100" />
            <span>{t('process.interrupted')}</span>
          </div>
        </div>
      )}

      {showFooter && !isTurnActive && anchorMessage && (
        <>
          {!blocks.some(b => b.kind === 'final-text' && b.isLatestFinal) && turnFiles && turnFiles.length > 0 && (
            <div className="pt-1">
              <DiffChips files={turnFiles} variant="card" />
            </div>
          )}
          <AssistantMessageFooter
            message={anchorMessage}
            turnDuration={turnDuration}
            isTurnLatestAssistant
            showActions
            alwaysShowActions={alwaysShowActions}
            onFork={onFork}
            forkMessageId={forkMessageId}
            sessionId={sessionId}
          />
        </>
      )}
    </>
  )
})

export const TurnStepsNode = memo(function TurnStepsNode({
  item,
  turnFiles,
  registerMessage,
  onFork,
  forkMap,
  turnDurationMap,
  sessionId,
  alwaysShowActions = false,
}: TurnStepsNodeProps) {
  const finalMessageIds = useMemo(() => new Set(item.finalMessageIds), [item.finalMessageIds])

  const anchorMessage = useMemo(() => {
    if (item.finalMessageIds.length > 0) {
      const targetId = item.finalMessageIds[item.finalMessageIds.length - 1]
      const found = item.assistants.find(m => m.info.id === targetId)
      if (found) return found
    }
    return item.assistants[item.assistants.length - 1]
  }, [item.assistants, item.finalMessageIds])

  const anchorId = anchorMessage?.info.id
  const turnDuration = anchorId ? turnDurationMap.get(anchorId) : item.durationMs
  const serverId = sessionKeyToServerId(sessionId ?? item.assistants[0]?.info.sessionID ?? '')

  return (
    <div
      ref={node => {
        if (anchorId) registerMessage?.(anchorId, node)
      }}
      data-message-id={anchorId}
      data-anchor-source-id={anchorId ? (forkMap.get(anchorId) ?? anchorId) : undefined}
      data-message-root
      className="flex justify-start"
    >
      <div className="message-renderer-shell group flex w-full min-w-0 flex-col gap-2">
        <TurnStepsBody
          assistants={item.assistants}
          finalMessageIds={finalMessageIds}
          isTurnActive={item.isActive}
          turnFiles={turnFiles}
          startedAt={item.startedAt}
          showLiveStatusFallback
          interrupted={item.interrupted}
          showFooter
          anchorMessage={anchorMessage}
          turnDuration={turnDuration}
          onFork={onFork}
          forkMessageId={anchorId ? forkMap.get(anchorId) : undefined}
          sessionId={sessionId}
          serverId={serverId}
          alwaysShowActions={alwaysShowActions}
        />
      </div>
    </div>
  )
})
