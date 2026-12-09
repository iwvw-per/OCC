/**
 * 连续纯文件读取的紧凑合并行。
 *
 * 将连续多次 read 工具调用合并为单行摘要：
 * - 同一文件多次读取只列名一次，最多展示 4 个文件名，超出显示「N 个文件」；
 * - 只有 1 次读取时，点开直接展开该文件详情（避免点两下）；
 * - 多次读取时，展开后列出各自的可独立展开行。
 */
import { memo, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { DisclosureRow } from '../../../components/ui/DisclosureRow'
import { useSessionNavigation } from '../../../contexts/SessionNavigationContext'
import { useCompositorExpand, useDisclosureScrollLock, useIsMobile } from '../../../hooks'
import type { ToolPart } from '../../../types/message'
import { formatProcessDuration } from '../../../utils/formatUtils'
import { isRecord } from '../../../utils/typeGuards'
import { useUiDisclosureState } from '../../../utils/uiDisclosureState'
import { MessageExpandPanel } from '../messageExpand'
import { useMessageExpandRender } from '../messageExpandShared'
import { MSG_SPACING } from '../messageSpacing'
import { getToolColorClass, getToolIcon } from '../tools'
import { isToolPartActive } from '../toolStepsSummary'
import { ToolParamChip } from './ToolParamChip'
import { ToolPartView } from './ToolPartView'
import { getToolTitle } from './toolTitle'

export interface ReadToolGroupViewProps {
  parts: ToolPart[]
  isStreaming?: boolean
  defaultExpanded?: boolean
}

const MAX_INLINE_FILES = 4

function extractFileLabel(part: ToolPart, directory?: string): { dedupeKey: string; name: string; fullPath: string } {
  const input = isRecord(part.state.input) ? part.state.input : undefined
  const rawPath =
    (typeof input?.filePath === 'string' && input.filePath.trim()) ||
    (typeof input?.path === 'string' && input.path.trim()) ||
    ''
  const title = getToolTitle(part, directory)
  const candidate = rawPath || title.text
  if (!candidate) return { dedupeKey: part.id, name: part.tool, fullPath: part.tool }
  const normalized = candidate.replace(/\\/g, '/')
  const segments = normalized.split('/').filter(Boolean)
  const basename = segments[segments.length - 1] || candidate
  return { dedupeKey: normalized.toLowerCase(), name: basename, fullPath: title.full ?? candidate }
}

export const ReadToolGroupView = memo(function ReadToolGroupView({
  parts,
  isStreaming = false,
  defaultExpanded = false,
}: ReadToolGroupViewProps) {
  const { t } = useTranslation('message')
  const { currentDirectory } = useSessionNavigation()
  const isMobile = useIsMobile()

  const firstPart = parts[0]
  const stateKey = `read-group:${firstPart?.messageID || 'unknown'}:${firstPart?.id || 'empty'}`
  const [expanded, setExpanded] = useUiDisclosureState(stateKey, defaultExpanded)
  const { rootRef, headerRef, withScrollLock } = useDisclosureScrollLock()
  const { contentRef, layoutOpen, keepMounted, panelClassName } = useCompositorExpand(expanded)
  const shouldRenderBody = useMessageExpandRender(keepMounted)

  const toggleExpanded = useCallback(() => {
    withScrollLock(() => setExpanded(prev => !prev))
  }, [setExpanded, withScrollLock])

  const isActive = parts.some(isToolPartActive)

  const uniqueFiles = useMemo(() => {
    const seen = new Map<string, { name: string; fullPath: string }>()
    for (const part of parts) {
      const { dedupeKey, name, fullPath } = extractFileLabel(part, currentDirectory)
      if (!seen.has(dedupeKey)) seen.set(dedupeKey, { name, fullPath })
    }
    return [...seen.entries()].map(([key, value]) => ({ key, ...value }))
  }, [parts, currentDirectory])

  const totalDurationMs = useMemo(() => {
    let total = 0
    for (const part of parts) {
      const start = part.state.time?.start
      const end = part.state.time?.end
      if (start && end && end > start) total += end - start
    }
    return total > 0 ? total : null
  }, [parts])

  const maxInlineFiles = isMobile ? 2 : MAX_INLINE_FILES
  const visibleInlineFiles = uniqueFiles.slice(0, maxInlineFiles)
  const hiddenInlineCount = Math.max(0, uniqueFiles.length - maxInlineFiles)
  const showInlineChips = isMobile ? uniqueFiles.length > 0 : uniqueFiles.length <= MAX_INLINE_FILES
  const countSummaryText = t('readGroup.filesCount', { count: uniqueFiles.length })

  const icon = (
    <span
      className={`inline-flex items-center justify-center ${isActive ? 'text-accent-main-100' : getToolColorClass('read')}`}
    >
      {getToolIcon('read')}
    </span>
  )

  return (
    <div ref={rootRef} className={MSG_SPACING.item} data-read-group>
      <DisclosureRow
        ref={headerRef}
        expanded={expanded}
        onClick={toggleExpanded}
        size="sm"
        className="gap-2"
        labelTone={isActive ? 'active' : 'idle'}
        icon={icon}
        label={
          <span className="flex min-w-0 items-center gap-2 overflow-hidden">
            <span className="shrink-0 text-ui-caption font-medium leading-5 text-text-300">
              {t('readGroup.label')}
            </span>
            {showInlineChips ? (
              <span className="flex min-w-0 items-center gap-1 overflow-hidden">
                {visibleInlineFiles.map(file => (
                  <ToolParamChip key={file.key} text={file.name} titleText={file.fullPath} />
                ))}
                {hiddenInlineCount > 0 && (
                  <span
                    className="inline-flex h-5 shrink-0 items-center rounded-sm bg-bg-200/60 px-1.5 font-mono text-[11px] leading-none tabular-nums text-text-400"
                    title={uniqueFiles.map(f => f.name).join(', ')}
                  >
                    +{hiddenInlineCount}
                  </span>
                )}
              </span>
            ) : (
              <span
                className="min-w-0 truncate text-ui-caption leading-5 text-text-400"
                title={uniqueFiles.map(f => f.name).join(', ')}
              >
                {countSummaryText}
              </span>
            )}
          </span>
        }
        meta={
          !isActive && totalDurationMs != null ? (
            <span className="inline-flex h-5 items-center text-ui-xs leading-none tabular-nums text-text-500">
              {formatProcessDuration(totalDurationMs)}
            </span>
          ) : undefined
        }
      />

      <MessageExpandPanel
        open={layoutOpen}
        panelClassName={panelClassName}
        contentRef={contentRef}
        clip
        innerClassName="flex flex-col min-h-0 min-w-0 overflow-hidden -mx-1.5 px-1.5"
      >
        {shouldRenderBody &&
          (parts.length === 1 ? (
            <div className="ml-2 border-l border-edge pl-2.5 sm:pl-3.5 pt-0.5 sm:pt-1 [&>*]:pt-0">
              <ToolPartView part={parts[0]} descriptive compact defaultExpanded isStreaming={isStreaming} />
            </div>
          ) : (
            <div className="ml-2 flex flex-col gap-0.5 sm:gap-1 border-l border-edge pl-2.5 sm:pl-3.5 pt-0.5 sm:pt-1 [&>*]:pt-0">
              {parts.map(part => (
                <ToolPartView
                  key={part.id}
                  part={part}
                  descriptive
                  compact
                  defaultExpanded={false}
                  isStreaming={isStreaming}
                />
              ))}
            </div>
          ))}
      </MessageExpandPanel>
    </div>
  )
})
