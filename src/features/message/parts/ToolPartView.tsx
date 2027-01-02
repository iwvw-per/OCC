import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { diffLines } from 'diff'
import { DisclosureRow, NativeTooltip } from '../../../components/ui'
import { StopIcon, TaskDoneIcon } from '../../../components/Icons'
import { ToolParamChip } from './ToolParamChip'
import type { ToolPart } from '../../../types/message'
import { isSubagentToolName, getSubagentSessionId, isBackgroundSubagentOutput } from '../subagentUtils'
import { useCompositorExpand, useDisclosureScrollLock } from '../../../hooks'
import { useNow } from '../../../hooks/useNow'
import { useMinDurationActive } from '../../../hooks/useMinDurationActive'
import { serverStore } from '../../../store/serverStore'
import { childSessionStore, useChildSessionStatus } from '../../../store/childSessionStore'
import { messageStore } from '../../../store/messageStore'
import { useSessionNavigation } from '../../../contexts/SessionNavigationContext'
import { abortSession } from '../../../api'
import { makeSessionKey, splitSessionKey } from '../../../utils/sessionKey'
import { useTheme } from '../../../hooks/useTheme'
import { formatToolName, formatDuration } from '../../../utils/formatUtils'
import { getToolNameLocaleKey } from '../tools/toolIdentity'
import { useUiDisclosureState } from '../../../utils/uiDisclosureState'
import {
  useInlineToolRequests,
  findPermissionRequestForTool,
  findQuestionRequestForTool,
} from '../../chat/InlineToolRequestContext'
import { InlinePermission } from '../../chat/InlinePermission'
import { InlineQuestion } from '../../chat/InlineQuestion'
import {
  getToolIcon,
  extractToolCallsFromCode,
  getToolColorClass,
  extractToolData,
  getToolConfig,
  DefaultRenderer,
  TaskRenderer,
  TaskAgentBadge,
} from '../tools'
import { MSG_SPACING } from '../messageSpacing'
import { MessageExpandPanel } from '../messageExpand'
import { useMessageExpandRender } from '../messageExpandShared'
import { getToolDisplayName } from './toolDisplayName'
import { getToolTitle } from './toolTitle'
import { isQuestionToolName } from '../tools/toolIdentity'

// ============================================
// ToolPartView - 单个工具调用
// ============================================

/** 工具耗时不可能超过 30 天；超过说明 start 是坏值（0 或单位错），视为缺失，避免「两万天」读数。 */
const MAX_TOOL_DURATION_MS = 30 * 24 * 60 * 60 * 1000

interface ToolPartViewProps {
  part: ToolPart
  isFirst?: boolean
  isLast?: boolean
  /** Compact layout: icon inline with text (14px column), no timeline connectors.
   *  Used for single-tool groups to align with ReasoningPartView. */
  compact?: boolean
  /** Descriptive steps mode: no icon/timeline, flat rows aligned with step summary. */
  descriptive?: boolean
  /** Parent assistant message is still streaming. */
  isStreaming?: boolean
  /** 外部步骤分级策略显式指定的默认展开态；传入时优先生效。 */
  defaultExpanded?: boolean
  /** 错误/交互破壳提升展示时给出更醒目的边框高亮。 */
  elevated?: boolean
  /** 连续的同一文件编辑合并展示时传入全部 part，用于统计与展开内容。 */
  mergedParts?: ToolPart[]
}

export const ToolPartView = memo(function ToolPartView({
  part,
  isFirst = false,
  isLast = false,
  compact = false,
  descriptive = false,
  isStreaming = false,
  defaultExpanded,
  elevated = false,
  mergedParts,
}: ToolPartViewProps) {
  const { t } = useTranslation('message')
  const { state, tool: toolName } = part
  const { currentSessionId, currentDirectory } = useSessionNavigation()
  // part.tool 就是真实工具名（已由数据库实测确认）。个别 MCP 代理工具会显式
  // 提供 displayName，仅在存在时才覆盖。
  const toolDisplayName = getToolDisplayName(part) ?? toolName
  const toolNameLocaleKey = getToolNameLocaleKey(toolDisplayName)
  const formattedToolName = toolNameLocaleKey
    ? t(toolNameLocaleKey, { defaultValue: formatToolName(toolDisplayName) })
    : formatToolName(toolDisplayName)
  /**
   * 参数胶囊的文案。
   *
   * v2 的 tool part 不带 `state.title`（实测 session_message 里读/写/搜/shell
   * 全为空），也不带 `input.description`，只按这两个字段取会让工具行退化成
   * 只剩动作名。这里兜底到 input 里的关键参数（路径/搜索词/命令），
   * 并把绝对路径裁成相对会话目录的形式。
   */
  const toolTitle = useMemo(() => getToolTitle(part, currentDirectory), [part, currentDirectory])
  const title = toolTitle.text

  /**
   * execute（Code Mode）在 input.code 里通过 tools.xxx() 调用其它工具。
   * 只显示「Execute」等于什么都没说 —— 摘要里补上实际调用，例如
   * 「Execute · get_system_status, find_api」，一眼能看出做了什么。
   */
  const executeCallSummary = useMemo(() => {
    if (part.tool !== 'execute') return ''
    const code = (state.input as Record<string, unknown> | undefined)?.code
    if (typeof code !== 'string') return ''
    return extractToolCallsFromCode(code).slice(0, 3).join(', ')
  }, [part.tool, state.input])

  const isActive = state.status === 'running' || state.status === 'pending'
  const isError = state.status === 'error'
  const isInterrupted = state.status === 'interrupted'

  // 子代理（task/subagent）。v2 支持「后台子代理」：父工具调用已返回（completed），
  // 子会话仍在后台运行。此时按「后台运行中」呈现——保留转圈与停止按钮，
  // 否则用户会以为任务已经结束。子会话 id 从 metadata / 输出解析（含 v2 后台文本格式）。
  const childSessionId = getSubagentSessionId(part)
  const subagentChildKey = useMemo(() => {
    if (!childSessionId) return null
    if (childSessionId.includes('::')) return childSessionId
    const serverId = splitSessionKey(part.sessionID).serverId || serverStore.getActiveServerId()
    return makeSessionKey(serverId, childSessionId)
  }, [childSessionId, part.sessionID])
  const childStatus = useChildSessionStatus(subagentChildKey)
  // 「后台子代理」需同时满足：输出是后台回执、父工具已返回、子会话仍在跑。
  // 用后台回执文本作门控，避免前台子代理在「父工具已完成、子会话 idle 尚未到达」
  // 的窗口内被误标为后台运行。
  const backgroundRunning =
    isSubagentToolName(toolName) && isBackgroundSubagentOutput(state.output) && !isActive && childStatus === 'running'

  // 运行态视觉至少保持 300ms：工具跑得极快时扫光只闪一帧，看起来像界面在抖。
  // 计时读数仍用真实 isActive，只有视觉（扫光、图标旋转）用这个。
  const showRunningVisual = useMinDurationActive(isActive || backgroundRunning, 300)
  const now = useNow(250, isActive)
  const rawStart = state.time?.start
  const startTime = typeof rawStart === 'number' && rawStart > 0 ? rawStart : undefined
  const calibratedNow = isActive ? serverStore.getActiveCalibratedNow() : undefined
  const endTime = state.time?.end ?? (isActive ? (calibratedNow ?? now) : undefined)
  const rawDuration = startTime !== undefined && endTime !== undefined ? endTime - startTime : undefined
  const duration =
    rawDuration === undefined || rawDuration > MAX_TOOL_DURATION_MS
      ? undefined
      : isActive
        ? Math.max(0, rawDuration)
        : rawDuration

  const { inlineToolRequests, immersiveMode, compactInlinePermission } = useTheme()

  const { pendingPermissions, pendingQuestions, onPermissionReply, onQuestionReply, onQuestionReject, isReplying } =
    useInlineToolRequests()
  const permissionRequest = inlineToolRequests
    ? findPermissionRequestForTool(pendingPermissions, part.callID, childSessionId)
    : undefined
  const questionRequest = inlineToolRequests
    ? findQuestionRequestForTool(pendingQuestions, part.callID, childSessionId)
    : undefined

  const toolDone = state.status === 'completed' || state.status === 'error' || isInterrupted
  // 完成/中断/运行中都展示耗时读数；中断态 time.end 已由对账补齐
  const showDuration = duration !== undefined && (state.status === 'completed' || isActive || isInterrupted)
  // ── 延迟卸载 edit/write 权限组件 ──
  // 用户授权后 permissionRequest 会立即消失，但工具结果可能还没到，
  // 为了避免 "权限消失→空白→结果出现" 的跳动，缓存最后一次权限请求，
  // 在工具完成之前继续渲染（以 resolved 状态）
  const [cachedPermissionRequest, setCachedPermissionRequest] = useState(permissionRequest)
  useEffect(() => {
    let frameId: number | null = null

    if (permissionRequest) {
      frameId = requestAnimationFrame(() => {
        setCachedPermissionRequest(permissionRequest)
      })
    } else if (toolDone) {
      frameId = requestAnimationFrame(() => {
        setCachedPermissionRequest(undefined)
      })
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [permissionRequest, toolDone])

  const effectivePermissionRequest = permissionRequest || cachedPermissionRequest
  const isFilePermission =
    effectivePermissionRequest?.permission === 'edit' || effectivePermissionRequest?.permission === 'write'
  // 权限已批准但工具还没完成 → 保留渲染
  const permissionResolved = !permissionRequest && !!cachedPermissionRequest && isFilePermission && !toolDone

  const hasPendingInteraction = !!permissionRequest || !!questionRequest
  // 精简模式：非 edit/write 权限时不隐藏 ToolBody（ToolBody 已经渲染了命令内容）
  const isEditWritePermission =
    permissionRequest?.permission === 'edit' || permissionRequest?.permission === 'write' || permissionResolved
  const hideToolBodyForPermission = isEditWritePermission
  // 精简模式：ToolBody 已渲染时，InlinePermission 只显示按钮
  // task 工具除外：task renderer 无法显示详细的工具请求内容，需要完整展示权限信息
  const isTaskTool = isSubagentToolName(toolName)
  const permissionContentHidden =
    compactInlinePermission && !isEditWritePermission && !isTaskTool && !!permissionRequest
  const isReadable = isReadableTool(toolName)
  const shouldStartExpanded =
    defaultExpanded !== undefined
      ? defaultExpanded || hasPendingInteraction || permissionResolved
      : isActive ||
        hasPendingInteraction ||
        permissionResolved ||
        (immersiveMode && descriptive && isStreaming && isReadable)

  const [expanded, setExpanded] = useUiDisclosureState(`message:${part.messageID}:tool:${part.id}`, shouldStartExpanded)
  const prevDefaultExpandedRef = useRef(defaultExpanded)
  const hasAutoExpandedReadableRef = useRef(shouldStartExpanded && immersiveMode && descriptive && isReadable)
  const [isChildFullscreen, setIsChildFullscreen] = useState(false)
  const { rootRef, headerRef, withScrollLock } = useDisclosureScrollLock()
  const effectiveExpanded = expanded || hasPendingInteraction || permissionResolved || isChildFullscreen
  // Android expand: instant layout + max-height fake; collapse: original grid-rows.
  const {
    contentRef: expandContentRef,
    layoutOpen,
    keepMounted,
    panelClassName,
  } = useCompositorExpand(effectiveExpanded)
  // 展开即挂 body：默认展开的工具 header/body 同帧，不再先 header 后 body
  const shouldRenderBody = useMessageExpandRender(keepMounted)
  const toggleExpanded = useCallback(() => {
    withScrollLock(() => setExpanded(!expanded))
  }, [expanded, setExpanded, withScrollLock])

  useEffect(() => {
    if (prevDefaultExpandedRef.current === defaultExpanded) return
    prevDefaultExpandedRef.current = defaultExpanded
    if (defaultExpanded === undefined) return
    setExpanded(defaultExpanded || hasPendingInteraction || permissionResolved, {
      touched: false,
      respectUser: false,
    })
  }, [defaultExpanded, hasPendingInteraction, permissionResolved, setExpanded])

  useEffect(() => {
    let frameId: number | null = null

    if (defaultExpanded !== undefined) {
      if (hasPendingInteraction || permissionResolved || (defaultExpanded && isActive)) {
        frameId = requestAnimationFrame(() => {
          setExpanded(true, { touched: false, respectUser: true })
        })
      }
      return () => {
        if (frameId !== null) cancelAnimationFrame(frameId)
      }
    }

    if (isActive || hasPendingInteraction || permissionResolved) {
      if (immersiveMode && descriptive && isReadable) {
        hasAutoExpandedReadableRef.current = true
      }
      frameId = requestAnimationFrame(() => {
        setExpanded(true, { touched: false, respectUser: true })
      })
    } else if (immersiveMode && descriptive && !isReadable) {
      frameId = requestAnimationFrame(() => {
        setExpanded(false, { touched: false, respectUser: true })
      })
    } else if (immersiveMode && descriptive && isStreaming && isReadable && !hasAutoExpandedReadableRef.current) {
      hasAutoExpandedReadableRef.current = true
      frameId = requestAnimationFrame(() => {
        setExpanded(true, { touched: false, respectUser: true })
      })
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [
    defaultExpanded,
    isActive,
    isError,
    hasPendingInteraction,
    permissionResolved,
    immersiveMode,
    descriptive,
    isStreaming,
    isReadable,
    setExpanded,
  ])

  // Shared icon element
  // 子代理（task）的图标语义是「正在跑」，运行时让它真的转；
  // 其它工具图标代表类型，不旋转（转一个文件/终端图标没有意义）。
  // task 完成后换成绿色空心圆对勾，明确表达「子任务已结束」。
  // 已完成的中性态按工具类别着色（多彩），运行中/失败仍用语义色。
  const isTaskDone = isSubagentToolName(toolName) && state.status === 'completed' && !backgroundRunning
  const iconSpins = showRunningVisual && isSubagentToolName(toolName)
  const neutralColorClass =
    !isActive && !backgroundRunning && !isError && !isInterrupted && !isTaskDone ? getToolColorClass(toolName) : ''
  const toolIcon = (
    <div
      className={`
      relative flex items-center justify-center transition-colors duration-200
      ${isActive || backgroundRunning ? 'text-accent-main-100' : ''}
      ${isError ? 'text-danger-100/85' : ''}
      ${isInterrupted ? 'text-warning-100' : ''}
      ${isTaskDone ? 'text-success-100' : ''}
      ${neutralColorClass}
      ${iconSpins ? 'animate-spin' : ''}
    `}
    >
      {isTaskDone ? <TaskDoneIcon size={16} /> : getToolIcon(toolName)}
    </div>
  )

  // 需要渲染权限组件的请求对象：优先用活跃的，否则用缓存的（resolved 态）
  const displayPermission = permissionRequest || (permissionResolved ? cachedPermissionRequest : undefined)

  // Memoize once — shared by both the descriptive header (diffStats) and ToolBody.
  const toolData = useMemo(() => extractToolData(part), [part])
  const mergedEntries = useMemo(() => {
    if (!mergedParts || mergedParts.length <= 1) return null
    return mergedParts.map(entry => {
      const data = extractToolData(entry)
      return { part: entry, data, stats: data.diffStats || computeDiffStatsFromData(data) }
    })
  }, [mergedParts])

  // ── task 工具的合并表头 ──
  // task 就是「派生子代理」这个动作本身，它和被派起的子代理不是两个东西，
  // 所以这一行直接显示「子代理徽标 + 描述」，而不是「Task + 描述」再另起一行。
  const taskSubagentType =
    isTaskTool && part.state.input ? ((part.state.input as Record<string, unknown>).subagent_type as string) : undefined
  const taskAgentLabel = taskSubagentType || (isTaskTool ? 'general' : undefined)
  const taskBadgeTone = isError
    ? 'danger'
    : isActive || backgroundRunning
      ? 'accent'
      : state.status === 'completed'
        ? 'success'
        : 'neutral'
  const taskTitle = taskAgentLabel ? (
    <span className="flex items-center gap-2">
      <TaskAgentBadge agentType={taskAgentLabel} tone={taskBadgeTone} sessionId={childSessionId} />
      {title && <span className="min-w-0 truncate text-ui-caption">{title}</span>}
      {backgroundRunning && (
        <span className="shrink-0 text-ui-xs font-medium text-accent-main-100">{t('task.backgroundRunning')}</span>
      )}
    </span>
  ) : null

  // 合并表头后，原来挂在 TaskRenderer 表头里的「停止」按钮要移到这里，
  // 否则运行中无法中止子代理。
  const handleStopTask = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (!childSessionId) return
      const serverId = currentSessionId ? splitSessionKey(currentSessionId).serverId : undefined
      const childScoped = childSessionId.includes('::')
        ? childSessionId
        : makeSessionKey(serverId ?? serverStore.getActiveServerId(), childSessionId)
      const childInfo = childSessionStore.getSessionInfo(childScoped)
      const parentSessionId = childInfo?.parentID || currentSessionId || null
      const parentState = parentSessionId ? messageStore.getSessionState(parentSessionId) : null
      const directory = parentState?.directory || ''
      void abortSession(childSessionId, directory, serverId)
    },
    [childSessionId, currentSessionId],
  )
  const taskStopButton =
    isTaskTool && (isActive || backgroundRunning) && childSessionId ? (
      <NativeTooltip>
        <button
          type="button"
          onClick={handleStopTask}
          aria-label={t('task.stop')}
          title={t('task.stop')}
          className="flex size-5 items-center justify-center rounded-sm border-none bg-transparent p-0 text-text-400 transition-colors hover:text-danger-100 hover:bg-danger-100/10 active:bg-danger-100/20"
        >
          <StopIcon size={10} />
        </button>
      </NativeTooltip>
    ) : null

  const handleFullscreenChange = useCallback((isFullscreen: boolean) => {
    setIsChildFullscreen(isFullscreen)
  }, [])

  const bodyContent = (
    <>
      {mergedEntries ? (
        <div className="flex flex-col gap-2">
          {mergedEntries.map(entry => (
            <ToolBody
              key={entry.part.id}
              part={entry.part}
              data={entry.data}
              onFullscreenChange={handleFullscreenChange}
            />
          ))}
        </div>
      ) : (
        !hideToolBodyForPermission && (
          <ToolBody part={part} data={toolData} onFullscreenChange={handleFullscreenChange} />
        )
      )}
      {displayPermission && (
        <div className={hideToolBodyForPermission && !permissionContentHidden ? '' : MSG_SPACING.inner}>
          <InlinePermission
            request={displayPermission}
            onReply={onPermissionReply}
            isReplying={isReplying}
            resolved={permissionResolved}
            contentHidden={permissionContentHidden}
          />
        </div>
      )}
      {questionRequest && (
        <div className={MSG_SPACING.inner}>
          <InlineQuestion
            request={questionRequest}
            onReply={onQuestionReply}
            onReject={onQuestionReject}
            isReplying={isReplying}
          />
        </div>
      )}
    </>
  )

  const expandBody = (padClass: string) => (
    <MessageExpandPanel
      open={layoutOpen}
      panelClassName={panelClassName}
      contentRef={expandContentRef}
      innerClassName="overflow-hidden min-h-0"
      contentClassName={padClass}
    >
      {shouldRenderBody && bodyContent}
    </MessageExpandPanel>
  )

  if (descriptive) {
    const hasDiffFiles = mergedEntries
      ? mergedEntries.some(entry => !!entry.data.files?.length)
      : !!toolData.files?.length
    // diffStats 可能从 metadata 来，也可能需要从 diff 数据计算
    const mergedStats = mergedEntries?.reduce(
      (total, entry) => {
        if (!entry.stats) return total
        return {
          additions: total.additions + (entry.stats.additions || 0),
          deletions: total.deletions + (entry.stats.deletions || 0),
        }
      },
      { additions: 0, deletions: 0 },
    )
    const diffStats = mergedStats?.additions || mergedStats?.deletions
      ? mergedStats
      : toolData.diffStats || computeDiffStatsFromData(toolData)

    return (
      <div
        ref={rootRef}
        data-elevated={elevated ? 'true' : undefined}
        className={`group ${MSG_SPACING.item}`}
      >
        <DisclosureRow
          ref={headerRef}
          expanded={effectiveExpanded}
          onClick={toggleExpanded}
          size="sm"
          hasNestedInteractive={taskTitle != null || taskStopButton != null}
          className="group/header gap-2"
          truncateLabel={false}
          labelTone={showRunningVisual ? 'active' : isError ? 'error' : isInterrupted ? 'warning' : 'idle'}
          icon={toolIcon}
          label={
            <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
              {taskTitle ?? (
                <>
                  <span className="shrink-0 font-medium text-ui-caption leading-5">
                    {formattedToolName}
                  </span>

                  {title && <ToolParamChip text={title} titleText={toolTitle.full} error={isError} />}
                  {!title && executeCallSummary && <ToolParamChip text={executeCallSummary} error={isError} />}
                </>
              )}

              {/* Diff stats — 紧跟 title，收起时且非失败时显示 */}
              {!effectiveExpanded && !isActive && !isError && (diffStats || hasDiffFiles) && (
                <span className="inline-flex h-5 shrink-0 items-center gap-1 text-ui-xs font-medium leading-none tabular-nums">
                  {(diffStats?.additions ?? 0) > 0 && <span className="text-success-100">+{diffStats!.additions}</span>}
                  {(diffStats?.deletions ?? 0) > 0 && <span className="text-danger-100">-{diffStats!.deletions}</span>}
                </span>
              )}
            </span>
          }
          meta={
            <>
              {isError && (
                <span className="inline-flex h-5 items-center rounded-sm bg-danger-100/10 px-1.5 text-ui-xs font-medium leading-none text-danger-100/85">
                  {t('toolPart.failed')}
                </span>
              )}
              {showDuration && (
                <span
                  className={`inline-flex h-5 items-center text-ui-xs leading-none tabular-nums ${isActive ? 'reasoning-shimmer-text' : 'text-text-500'}`}
                >
                  {formatDuration(duration!)}
                </span>
              )}
            </>
          }
        />

        {expandBody(MSG_SPACING.body)}
      </div>
    )
  }

  // ── Compact layout (single-tool, no timeline) ──
  // Grid: [14px icon] [gap 6px] [content] — mirrors ReasoningPartView alignment
  if (compact) {
    return (
      <div
        ref={rootRef}
        className={`group relative grid grid-cols-[16px_minmax(0,1fr)] gap-x-1.5 items-start ${MSG_SPACING.item}`}
      >
        {/* Icon column — fixed, outside of interactive area */}
        <span className="inline-flex h-9 w-4 items-center justify-center shrink-0">{toolIcon}</span>

        {/* Content column */}
        <div className="min-w-0">
          <DisclosureRow
            ref={headerRef}
            expanded={effectiveExpanded}
            onClick={toggleExpanded}
            size="lg"
            inset={false}
            hasNestedInteractive={taskTitle != null || taskStopButton != null}
            className="group/header pl-2 pr-0"
            truncateLabel={false}
            labelTone={showRunningVisual ? 'active' : isError ? 'error' : isInterrupted ? 'warning' : 'idle'}
            label={
              <span className="flex items-center gap-2 overflow-hidden flex-1 min-w-0">
                {taskTitle ?? (
                  <>
                    <span className="font-medium text-ui-base leading-tight transition-colors duration-300 shrink-0">
                      {formattedToolName}
                    </span>
                    {title && <ToolParamChip text={title} titleText={toolTitle.full} error={isError} />}
                    {!title && executeCallSummary && <ToolParamChip text={executeCallSummary} error={isError} />}
                  </>
                )}
              </span>
            }
            meta={
              <>
                {showDuration && (
                  <span className={`text-ui-xs tabular-nums ${isActive ? 'reasoning-shimmer-text' : 'text-text-500'}`}>
                    {formatDuration(duration!)}
                  </span>
                )}
                <span
                  className={`text-ui-xs font-medium transition-colors duration-200 ${
                    isActive ? 'opacity-100 text-text-400' : 'opacity-0 w-0 overflow-hidden'
                  }`}
                >
                  {t('toolPart.running')}
                </span>
                <span
                  className={`text-ui-xs font-medium transition-colors duration-200 ${
                    isError ? 'opacity-100 text-danger-100' : 'opacity-0 w-0 overflow-hidden'
                  }`}
                >
                  {t('toolPart.failed')}
                </span>
              </>
            }
          />

          {expandBody(MSG_SPACING.toolBodyInset)}
        </div>
      </div>
    )
  }

  // ── Timeline layout (multi-tool groups) ──
  // 根节点不加垂直 padding，连接线要贴 icon
  return (
    <div ref={rootRef} className="group relative flex min-w-0">
      {/* Timeline Column */}
      <div className="w-8 shrink-0 relative">
        {/* Top connector — 留 4px gap 到 icon */}
        {!isFirst && <div className="absolute left-1/2 -translate-x-1/2 top-0 h-[7px] w-px bg-border-300/40" />}

        {/* Tool icon — h-9 和右侧 header 等高，flex 自然居中 */}
        <div className="h-9 flex items-center justify-center relative z-10">{toolIcon}</div>

        {/* Bottom connector — 留 4px gap 到 icon */}
        {!isLast && <div className="absolute left-1/2 -translate-x-1/2 top-[29px] bottom-0 w-px bg-border-300/40" />}
      </div>

      {/* Content Column */}
      <div className="flex-1 min-w-0">
        {/* Header - h-9 和 timeline 图标行等高 */}
        <DisclosureRow
          ref={headerRef}
          expanded={effectiveExpanded}
          onClick={toggleExpanded}
          size="lg"
          inset={false}
          // label 里含可点的子代理徽标、meta 里含停止按钮，外层必须避免 <button> 嵌套
          hasNestedInteractive={taskTitle != null || taskStopButton != null}
          className="group/header gap-2.5 pl-2 pr-0"
          truncateLabel={false}
          labelTone={showRunningVisual ? 'active' : isError ? 'error' : isInterrupted ? 'warning' : 'idle'}
          label={
            <span className="flex items-center gap-2 overflow-hidden flex-1 min-w-0">
              {taskTitle ?? (
                <>
                  <span className="font-medium text-ui-base leading-tight transition-colors duration-300 shrink-0">
                    {formattedToolName}
                  </span>

                  {title && <ToolParamChip text={title} titleText={toolTitle.full} error={isError} />}
                  {!title && executeCallSummary && <ToolParamChip text={executeCallSummary} error={isError} />}
                </>
              )}
            </span>
          }
          meta={
            <>
              {taskStopButton}
              {showDuration && (
                <span
                  className={`text-ui-xs tabular-nums transition-opacity duration-300 ${
                    isActive ? 'reasoning-shimmer-text' : 'text-text-500'
                  }`}
                >
                  {formatDuration(duration!)}
                </span>
              )}
              <span
                className={`text-ui-xs font-medium transition-colors duration-200 ${
                  isActive ? 'opacity-100 text-text-400' : 'opacity-0 w-0 overflow-hidden'
                }`}
              >
                {t('toolPart.running')}
              </span>
              <span
                className={`text-ui-xs font-medium transition-colors duration-200 ${
                  isError ? 'opacity-100 text-danger-100' : 'opacity-0 w-0 overflow-hidden'
                }`}
              >
                {t('toolPart.failed')}
              </span>
            </>
          }
        />

        {expandBody(MSG_SPACING.toolBodyInset)}
      </div>
    </div>
  )
})

// ============================================
// Helpers
// ============================================

/** 用户需要阅读/交互的工具 */
const READABLE_TOOL_PATTERN = /bash|\bsh\b|cmd|terminal|shell|write|save|edit|replace|patch|todo/i

function isReadableTool(toolName: string): boolean {
  return READABLE_TOOL_PATTERN.test(toolName.toLowerCase()) || isQuestionToolName(toolName)
}

/** 从 diff 数据计算 diffStats（当 metadata 没给 diffStats 时用） */
function computeDiffStatsFromData(data: {
  diff?: { before: string; after: string } | string
  files?: Array<{ before?: string; after?: string; additions?: number; deletions?: number }>
}): { additions: number; deletions: number } | undefined {
  // 多文件
  if (data.files?.length) {
    let additions = 0,
      deletions = 0
    for (const f of data.files) {
      if (f.additions !== undefined) additions += f.additions
      if (f.deletions !== undefined) deletions += f.deletions
      if (f.additions === undefined && f.before !== undefined && f.after !== undefined) {
        const s = computeDiffPair(f.before, f.after)
        additions += s.additions
        deletions += s.deletions
      }
    }
    return additions || deletions ? { additions, deletions } : undefined
  }

  // 单个 diff
  if (data.diff && typeof data.diff === 'object') {
    const s = computeDiffPair(data.diff.before, data.diff.after)
    return s.additions || s.deletions ? s : undefined
  }

  // 统一 diff 字符串（mcode edit/patch 的 metadata.diff 就是这种 patch）：
  // 之前只处理 { before, after } 对象，导致收起态编辑行不显示 +N -M。
  if (typeof data.diff === 'string') {
    let additions = 0
    let deletions = 0
    for (const line of data.diff.split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('Index:') || line.startsWith('===')) {
        continue
      }
      if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) deletions++
    }
    return additions || deletions ? { additions, deletions } : undefined
  }

  return undefined
}

function computeDiffPair(before: string, after: string): { additions: number; deletions: number } {
  const changes = diffLines(before, after)
  let additions = 0,
    deletions = 0
  for (const c of changes) {
    if (c.added) additions += c.count || 0
    if (c.removed) deletions += c.count || 0
  }
  return { additions, deletions }
}

// ============================================
// ToolBody - 根据工具类型选择渲染器
// ============================================

const ToolBody = memo(function ToolBody({
  part,
  data,
  onFullscreenChange,
}: {
  part: ToolPart
  data: ReturnType<typeof extractToolData>
  onFullscreenChange?: (isFullscreen: boolean) => void
}) {
  const { tool } = part
  const lowerTool = tool.toLowerCase()

  if (isSubagentToolName(lowerTool)) {
    return <TaskRenderer part={part} data={data} onFullscreenChange={onFullscreenChange} />
  }

  /**
   * todowrite 不在对话里渲染。
   *
   * 待办列表已经在两个更合适的位置常驻：输入框下方的信息栏（一行进度 + 可展开
   * 明细）与右侧工作状态面板（Tasks 板块，完整视图）。在对话流里再画一张卡片
   * 属于第三份重复，而且会把正文推远。
   *
   * 返回 null 而不是走 DefaultRenderer：默认渲染器会画成一张工具调用卡片
   * （图标 + 「Updated tasks」+ 折叠箭头），仍然是同一份信息。
   */
  if (lowerTool.includes('todo')) {
    return null
  }

  const config = getToolConfig(tool)
  if (config?.renderer) {
    const CustomRenderer = config.renderer
    return <CustomRenderer part={part} data={data} onFullscreenChange={onFullscreenChange} />
  }

  return <DefaultRenderer part={part} data={data} onFullscreenChange={onFullscreenChange} />
})

// ============================================
// Helpers
// ============================================
