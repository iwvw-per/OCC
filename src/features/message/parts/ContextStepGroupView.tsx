/**
 * 单层轻量上下文步骤组（ContextStepGroup）。
 *
 * 将处于 grouped 策略的思考链、工具调用与过程说明合并为单层可展开摘要行：
 * - 折叠态直接展示自然语言摘要 + 工具图标条 + diff 统计；
 * - 仅思考流式进行中时，显示「思考中 · Xs」；
 * - 展开后仅有一层（不再嵌套过程壳），且相邻纯读工具自动合并成 ReadToolGroupView。
 */
import { memo, useCallback, useMemo, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { LayersIcon, LightbulbIcon } from '../../../components/Icons'
import { DisclosureRow } from '../../../components/ui'
import { useCompositorExpand, useDisclosureScrollLock, useIsMobile } from '../../../hooks'
import { useNow } from '../../../hooks/useNow'
import { childSessionStore } from '../../../store/childSessionStore'
import type { ToolPart } from '../../../types/message'
import { formatProcessDuration } from '../../../utils/formatUtils'
import { useUiDisclosureState } from '../../../utils/uiDisclosureState'
import { MessageExpandPanel } from '../messageExpand'
import { useMessageExpandRender } from '../messageExpandShared'
import { classifyToolCategory, isPlainReadTool } from '../stepDetail'
import { isBackgroundSubagentRunning } from '../subagentUtils'
import { buildDescriptiveToolStepsSummary, isToolPartActive } from '../toolStepsSummary'
import type { ContextGroupItem } from '../turnStepsProjection'
import { getEditToolFilePath, isMergeableEditTool, normalizeEditFilePath } from './editToolMerging'
import { FileStepGroupView } from './FileStepGroupView'
import { ReasoningPartView } from './ReasoningPartView'
import { ReadToolGroupView } from './ReadToolGroupView'
import { TextPartView } from './TextPartView'
import { ToolPartView } from './ToolPartView'
import { RollingNumber, ToolSummaryText } from './ToolSummaryText'
import { collectChangedFiles, sumChangedFiles } from './changedFiles'

export interface ContextStepGroupViewProps {
  items: ContextGroupItem[]
  stateKey: string
  isTurnActive: boolean
}

type ExpandedNode =
  | { kind: 'read-group'; key: string; parts: ToolPart[] }
  | { kind: 'file-group'; key: string; fileKey: string; parts: ToolPart[]; defaultExpanded: boolean }
  | { kind: 'item'; key: string; item: ContextGroupItem }

export const ContextStepGroupView = memo(function ContextStepGroupView({
  items,
  stateKey,
  isTurnActive,
}: ContextStepGroupViewProps) {
  const { t } = useTranslation('message')
  const isMobile = useIsMobile()

  useSyncExternalStore(
    useCallback(cb => childSessionStore.subscribe(cb), []),
    childSessionStore.getVersion,
    childSessionStore.getVersion,
  )

  const [expanded, setExpanded] = useUiDisclosureState(stateKey, false)
  const { rootRef, headerRef, withScrollLock } = useDisclosureScrollLock()
  const { contentRef, layoutOpen, keepMounted, panelClassName } = useCompositorExpand(expanded)
  const shouldRenderBody = useMessageExpandRender(keepMounted)

  const toggleExpanded = useCallback(() => {
    withScrollLock(() => setExpanded(prev => !prev))
  }, [setExpanded, withScrollLock])

  const toolParts = useMemo(
    () => items.filter((item): item is Extract<ContextGroupItem, { kind: 'tool' }> => item.kind === 'tool').map(i => i.part),
    [items],
  )
  const reasoningItems = useMemo(
    () => items.filter((item): item is Extract<ContextGroupItem, { kind: 'reasoning' }> => item.kind === 'reasoning'),
    [items],
  )

  const hasActiveTools = toolParts.some(part => isToolPartActive(part) || isBackgroundSubagentRunning(part))
  const hasStreamingReasoning = reasoningItems.some(item => item.isStreaming)
  const isThinkingOnly = isTurnActive && toolParts.length === 0 && reasoningItems.length > 0 && hasStreamingReasoning

  const now = useNow(1000, isThinkingOnly)
  const thinkingStartedAt = reasoningItems[0]?.part.time?.start
  const thinkingDurationLabel =
    isThinkingOnly && thinkingStartedAt != null && thinkingStartedAt > 0
      ? formatProcessDuration(Math.max(0, now - thinkingStartedAt))
      : null

  const changedFiles = useMemo(() => collectChangedFiles(toolParts), [toolParts])
  const totalDiffStats = useMemo(() => sumChangedFiles(changedFiles), [changedFiles])

  const summarySegments = useMemo(() => {
    if (isThinkingOnly) {
      return [
        {
          text: thinkingDurationLabel
            ? t('reasoning.thinkingWithDuration', { duration: thinkingDurationLabel })
            : t('reasoning.thinking'),
          type: 'active' as const,
        },
      ]
    }
    if (toolParts.length > 0) {
      const toolSummary = buildDescriptiveToolStepsSummary(toolParts, t)
      if (reasoningItems.length > 0) {
        return [
          {
            text: t('contextGroup.thoughtPrefix', { count: reasoningItems.length }),
            type: 'normal' as const,
            category: 'think' as const,
            count: reasoningItems.length,
          },
          ...toolSummary,
        ]
      }
      return toolSummary
    }
    if (reasoningItems.length > 0) {
      return [
        {
          text: hasStreamingReasoning
            ? t('reasoning.thinking')
            : t('toolSteps.thinkDone', { count: reasoningItems.length }),
          type: hasStreamingReasoning ? ('active' as const) : ('normal' as const),
          ...(hasStreamingReasoning ? {} : { count: reasoningItems.length }),
        },
      ]
    }
    return [{ text: t('contextGroup.commentaryCount', { count: items.length }), type: 'normal' as const, count: items.length }]
  }, [
    hasActiveTools,
    hasStreamingReasoning,
    isThinkingOnly,
    items.length,
    reasoningItems.length,
    t,
    thinkingDurationLabel,
    toolParts,
    totalDiffStats,
  ])

  const expandedNodes = useMemo<ExpandedNode[]>(() => {
    if (!shouldRenderBody) return []
    const nodes: ExpandedNode[] = []
    for (const item of items) {
      if (item.kind === 'tool' && isPlainReadTool(item.part)) {
        const prev = nodes[nodes.length - 1]
        if (prev?.kind === 'read-group') {
          prev.parts.push(item.part)
        } else {
          nodes.push({
            kind: 'read-group',
            key: `read-group:${item.part.messageID}:${item.part.id}`,
            parts: [item.part],
          })
        }
        continue
      }
      if (item.kind === 'tool' && classifyToolCategory(item.part.tool) === 'edit' && isMergeableEditTool(item.part)) {
        const defaultExpanded = !!item.defaultExpanded
        const fileKey = normalizeEditFilePath(getEditToolFilePath(item.part))
        const prev = nodes[nodes.length - 1]
        if (prev?.kind === 'file-group' && prev.defaultExpanded === defaultExpanded && prev.fileKey === fileKey) {
          prev.parts.push(item.part)
        } else {
          nodes.push({
            kind: 'file-group',
            key: `file-group:${item.part.messageID}:${item.part.id}`,
            fileKey,
            parts: [item.part],
            defaultExpanded,
          })
        }
        continue
      }
      const key =
        item.kind === 'tool' ? `${item.part.messageID}:${item.part.id}` : `${item.messageId}:${item.part.id}`
      nodes.push({ kind: 'item', key, item })
    }
    return nodes
  }, [items, shouldRenderBody])

  const isRunning = hasActiveTools || isThinkingOnly || hasStreamingReasoning
  const icon = isThinkingOnly || hasStreamingReasoning ? (
    <LightbulbIcon size={13} className="animate-pulse text-text-300" />
  ) : hasActiveTools ? (
    <LayersIcon size={13} className="animate-pulse text-accent-main-100" />
  ) : toolParts.length === 0 && reasoningItems.length > 0 ? (
    <LightbulbIcon size={13} className="text-text-500" />
  ) : (
    <LayersIcon size={13} className="text-text-500" />
  )

  return (
    <div ref={rootRef} className="flex flex-col" data-context-step-group>
      <DisclosureRow
        ref={headerRef}
        expanded={expanded}
        onClick={toggleExpanded}
        size="sm"
        className="items-center"
        truncateLabel={false}
        labelTone={isRunning ? 'active' : 'idle'}
        growLabel={false}
        icon={icon}
        label={
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <ToolSummaryText segments={summarySegments} inlineIcons={!isMobile} />
            {!expanded && totalDiffStats && (
              <span className="inline-flex h-5 shrink-0 items-center gap-1 text-ui-xs font-medium leading-none tabular-nums">
                {totalDiffStats.additions > 0 && (
                  <span className="inline-flex h-5 items-center text-success-100">
                    +<RollingNumber value={String(totalDiffStats.additions)} className="text-success-100" />
                  </span>
                )}
                {totalDiffStats.deletions > 0 && (
                  <span className="inline-flex h-5 items-center text-danger-100">
                    -<RollingNumber value={String(totalDiffStats.deletions)} className="text-danger-100" />
                  </span>
                )}
              </span>
            )}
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
            {expandedNodes.map(node => {
              if (node.kind === 'read-group') {
                return <ReadToolGroupView key={node.key} parts={node.parts} isStreaming={isTurnActive} />
              }
              if (node.kind === 'file-group') {
                return (
                  <FileStepGroupView
                    key={node.key}
                    parts={node.parts}
                    defaultExpanded={node.defaultExpanded}
                    isTurnActive={isTurnActive}
                  />
                )
              }
              const item = node.item
              if (item.kind === 'reasoning') {
                return (
                  <ReasoningPartView
                    key={node.key}
                    part={item.part}
                    isStreaming={item.isStreaming}
                    defaultExpanded={item.defaultExpanded}
                  />
                )
              }
              if (item.kind === 'tool') {
                return (
                  <ToolPartView
                    key={node.key}
                    part={item.part}
                    descriptive
                    compact
                    defaultExpanded={item.defaultExpanded}
                    isStreaming={isTurnActive}
                  />
                )
              }
              return (
                <div key={node.key} className="py-0.5">
                  <TextPartView part={item.part} isStreaming={item.isStreaming} variant="commentary" />
                </div>
              )
            })}
          </div>
        )}
      </MessageExpandPanel>
    </div>
  )
})
