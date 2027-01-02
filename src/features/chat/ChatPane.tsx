/**
 * ChatPane — The single chat surface primitive.
 *
 * Single-pane and split-pane both render ChatPane. The only difference is displayMode:
 * single mode uses the full header and app viewport, split mode uses PaneHeader and a
 * compact viewport wrapper.
 */

import {
  memo,
  useRef,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useDeferredValue,
  useSyncExternalStore,
  type ComponentProps,
} from 'react'
import { useTranslation } from 'react-i18next'

import { ChatArea, Header, PermissionDialog, QuestionDialog, type ChatAreaHandle } from '.'
import { CanonicalProjectionView } from './projection/CanonicalProjectionView'
import { useCanonicalSnapshot } from './projection/useCanonicalRows'
import { buildOutlineEntriesFromSummaries, toOutlineSourceEntries } from './projection/outlineFromSummaries'
import { buildTurnSummaries } from '../../api/conversation/normalize'
import { isCanonicalProjectionEnabled } from './projection/projectionFlag'
import { editTransactionStore, useEditTransaction } from '../../store/editTransactionStore'
import { type ModelSelectorHandle } from './ModelSelector'
import type { ModelInfo } from '../../api'
import { modelVisibilityStore } from '../../store/modelVisibilityStore'
import { OutlineIndex } from '../../components/OutlineIndex'
import { ChevronUpIcon, PermissionListIcon, QuestionIcon } from '../../components/Icons'
import { LoadingState, ConfirmDialog } from '../../components/ui'
import { previewSessionRewind } from '../../api/session'
import { useResumeRefresh, RESUME_UPDATED_HINT_MS } from '../../hooks/useResumeRefresh'
import { useSessionStatus } from '../../store/activeSessionStore'
import { PaneHeader } from './PaneHeader'
import { ChatSearchBar } from './search/ChatSearchBar'
import { PaneDropOverlay, resolveDropZone, type DropZone, type PaneDropOverlayHandle } from './PaneDropOverlay'
import { useFolderProjectDrop } from './useFolderProjectDrop'
import { FolderProjectDropOverlay } from './FolderProjectDropOverlay'
import {
  ensureModelsLoaded,
  refreshModels,
  useChatSession,
  useModels,
  useModelSelection,
  useTurnOutlineEntries,
  useMergeTurnOutline,
  useBackfillTurnOutline,
  useSessionRunning,
  useEffectiveContextLimit,
} from '../../hooks'
import { useServerStore } from '../../hooks/useServerStore'
import { useHostSlideState } from './sidebar/hostSwitchDirection'
import { useCancelHint } from '../../hooks/useCancelHint'
import { makeSessionKey, sessionKeyToServerId, sessionKeyToSessionId } from '../../utils/sessionKey'
import { summarizeHeavyContent, formatHeavyBytes } from './heavyContent'
import { heavyContextDismissedStore } from '../../store/heavyContextDismissedStore'
import { serverStore } from '../../store/serverStore'
import {
  InlineToolRequestContext,
  findUnmatchedPermissions,
  findUnmatchedQuestions,
  type InlineToolRequestContextValue,
} from './InlineToolRequestContext'
import { ChatViewportProvider, canUseSplitPane, useChatViewportMaybe, type ChatViewportValue } from './chatViewport'
import { ChatWidthControls } from './ChatWidthControls'
import { useChatPageViewModel } from './useChatPageViewModel'
import { PaneInputDock } from './PaneInputDock'
import { QueuedInboxBar } from './QueuedInboxBar'
import { BackgroundShellsStrip } from './BackgroundShellsStrip'
import { MessageSelectionBar } from './MessageSelectionBar'
import { useVisibleQueuedInbox } from './useVisibleQueuedInbox'
import { GoalBar } from './GoalBar'
import { PermissionManagerDock } from './PermissionManagerCard'
import { getHarness, getHarnessId } from '../../api/harness/registry'
import { useSessionInteractionMode } from '../../hooks/useSessionInteractionMode'
import {
  ensureMcodeSessionObserver,
  isMcodeLocalStreamActive,
  nativeReorderMcodeQueue,
} from '../../api/harness/mcode/native'
import { getHarnessPermissionPolicy } from '../../api/permission'
import { useSessionGoal } from '../../hooks/useSessionGoal'
import { TimelineActiveBar } from './TimelineActiveBar'
import { useSessionTimeline } from '../../hooks/useSessionTimeline'
import { activeLeafTasks, pickTree } from '../workStatus/taskTreeProgress'
import { SessionNavigationContext } from '../../contexts/SessionNavigationContext'
import { useDirectory } from '../../contexts/useDirectory'
import { usesCustomDesktopTitlebar } from '../../utils/tauri'
import { paneLayoutStore } from '../../store/paneLayoutStore'
import { autoApproveStore } from '../../store/autoApproveStore'
import { messageStore, paneControllerStore, useHiddenModelKeys, useHiddenProviderNames } from '../../store'
import { resolveSelectableModels } from './chatPaneModels'
import { restoreModelSelection } from '../../utils/sessionHelpers'
import { findModelByKey } from '../../utils/modelUtils'
import { attachTodoBridge, detachTodoBridge } from '../../utils/todoSyncBridge'
import { useTheme } from '../../hooks/useTheme'
import { useWorkStatus } from '../../store/workStatusStore'
import { layoutStore, useLayoutSelector } from '../../store/layoutStore'
import {
  WORK_STATUS_PANEL_TRANSITION_EASING,
  WORK_STATUS_PANEL_TRANSITION_MS,
  WORK_STATUS_RESERVED_WIDTH,
  WorkStatusPanel,
} from '../workStatus/WorkStatusPanel'
import { useWorkStatusVisibility } from '../workStatus/useWorkStatusVisibility'
import { setWorkStatusPanelVisible, clearWorkStatusPanelVisible } from '../workStatus/workStatusVisibilityStore'
import type { Attachment, QuestionAnswer } from '../../api'
import type { MessageError } from '../../types/message'
import { isHumanUserMessage } from '../../types/message'
import { getInternalDragSnapshot, subscribeInternalDrag, subscribeInternalDrop } from '../../lib/internalDragCore'
import { ErrorBoundary } from '../../components/ErrorBoundary'
import { harnessLabel, resolveHarnessBrand } from '../../components/harnessBrand'

interface ChatPaneProps {
  paneId: string
  sessionId: string | null
  isFocused: boolean
  paneCount: number
  displayMode: 'single' | 'split'
  isPaneFullscreen?: boolean
  onOpenSidebar?: () => void
  onToggleRightPanel?: () => void
  onOpenSettings?: () => void
  onOpenProject?: () => void
  showSidebarButton?: boolean
  onSplitPane?: () => void
  onTogglePaneFullscreen?: () => void
  navigatePaneToSession: (paneId: string, sessionId: string, directory?: string) => void
  navigatePaneHome: (paneId: string, targetServerId?: string) => void
}

// ============================================
// Compact viewport shell for split panes.
// Layout/presentation stay fixed; enableCollapsedInputDock is inherited from the
// app viewport so the desktop "collapse input dock" setting still works in split.
// ============================================
/** 稳定的空提问列表:避免每次 render 新建 [] 击穿 ChatArea 的 memo。 */
const EMPTY_INLINE_QUESTIONS: NonNullable<ComponentProps<typeof ChatArea>['inlineQuestions']> = []
const EMPTY_INLINE_PERMISSIONS: NonNullable<ComponentProps<typeof ChatArea>['inlinePermissions']> = []

const PANE_VIEWPORT: ChatViewportValue = {
  presentation: {
    surfaceVariant: 'compact',
    isCompact: true,
  },
  interaction: {
    mode: 'pointer',
    touchCapable: false,
    sidebarBehavior: 'overlay',
    rightPanelBehavior: 'overlay',
    bottomPanelBehavior: 'overlay',
    outlineInteraction: 'pointer',
    enableCollapsedInputDock: false,
  },
  layout: {
    viewportWidth: 800,
    viewportHeight: 600,
    surfaceWidth: 800,
    surfaceMinWidth: 380,
    sidebar: {
      railWidth: 0,
      requestedWidth: 0,
      openWidth: 0,
      dockedWidth: 0,
      overlayWidth: 0,
      hardMinWidth: 0,
      preferredMinWidth: 0,
      maxWidth: 0,
      resizeMaxWidth: 0,
    },
    rightPanel: {
      requestedWidth: 0,
      dockedWidth: 0,
      hardMinWidth: 0,
      maxWidth: 0,
      resizeMaxWidth: 0,
    },
    bottomPanel: {
      maxHeight: 0,
    },
  },
  actions: {
    setSidebarRequestedWidth: () => {},
  },
}

let splitSessionNavigationToken = 0

function scheduleSplitSessionNavigation(callback: () => void) {
  const token = ++splitSessionNavigationToken

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (token !== splitSessionNavigationToken) return
      splitSessionNavigationToken = 0
      callback()
    })
  })
}

function cancelPendingSplitSessionNavigation() {
  if (splitSessionNavigationToken !== 0) {
    splitSessionNavigationToken += 1
  }
}

export const ChatPane = memo(function ChatPane({
  paneId,
  sessionId,
  isFocused,
  paneCount,
  displayMode,
  isPaneFullscreen = false,
  onOpenSidebar,
  onToggleRightPanel,
  onOpenSettings,
  onOpenProject,
  showSidebarButton = false,
  onSplitPane,
  onTogglePaneFullscreen,
  navigatePaneToSession,
  navigatePaneHome,
}: ChatPaneProps) {
  const { t } = useTranslation(['chat', 'common'])
  const showCompactShell = displayMode === 'split' && !isPaneFullscreen

  // Read the outer (App-level) viewport BEFORE this component's own Provider shadows it.
  // When fullscreen we pass this through so children keep the real desktop viewport;
  // in normal split mode we use the static PANE_VIEWPORT instead.
  const outerViewport = useChatViewportMaybe()
  const splitPaneEnabled = canUseSplitPane(outerViewport ?? PANE_VIEWPORT)

  // 分屏 pane 顶栏的高度是否要与侧栏 logo 区（h-11 = 2.75rem）对齐。
  // 判据必须取外层（App 级）视口：分屏时 PaneHeader 读到的是 PANE_VIEWPORT，
  // 它的 sidebarBehavior 固定为 overlay，无法区分「移动端」与「网页桌面端」。
  // Windows/macOS 桌面 pane 顶栏位于标题栏之下，移动端另有 3.5rem 顶部栏，
  // 两者都保持 2.5rem，仅网页/Linux 桌面端需要对齐。
  const alignHeaderWithSidebar =
    !usesCustomDesktopTitlebar() && (outerViewport?.interaction.sidebarBehavior ?? 'docked') !== 'overlay'

  // ============================================
  // Refs
  // ============================================
  const chatAreaRef = useRef<ChatAreaHandle>(null)
  const modelSelectorRef = useRef<ModelSelectorHandle>(null)
  const [chatContentEl, setChatContentEl] = useState<HTMLDivElement | null>(null)
  const setChatContentRef = useCallback((node: HTMLDivElement | null) => setChatContentEl(node), [])
  const [chatColumnEl, setChatColumnEl] = useState<HTMLDivElement | null>(null)
  const setChatColumnRef = useCallback((node: HTMLDivElement | null) => setChatColumnEl(node), [])
  const { addDirectory, registerDirectory, setCurrentDirectory } = useDirectory()

  // 当前 pane 绑定的服务器（sessionId 为复合 key，split 出 serverId；home 状态跟随 active server 实时变化）
  const activeServerId = useSyncExternalStore(
    cb => serverStore.subscribe(cb),
    () => serverStore.getActiveServerId(),
    () => serverStore.getActiveServerId(),
  )
  const paneServerId = useMemo(
    () => (sessionId ? sessionKeyToServerId(sessionId) : activeServerId),
    [sessionId, activeServerId],
  )

  // ============================================
  // Models（per-server：模型列表跟随当前 pane 绑定的服务器）
  // ============================================
  const { models, isLoading: modelsLoading, error: modelsError, refetch: refetchModels } = useModels(paneServerId)
  const { servers, activeServer, getHealth } = useServerStore()
  const activeServerHealth = activeServer ? getHealth(activeServer.id) : null
  const activeHostKey = serverStore.getHostKey(activeServerId)
  const hostKeys = useMemo(() => {
    const keys: string[] = []
    for (const server of servers) {
      const key = serverStore.getHostKey(server.id)
      if (!keys.includes(key)) keys.push(key)
    }
    return keys
  }, [servers])
  // 切换主机时主聊天区同样按方位平移，与侧栏项目列表方向一致。
  // switching 为真时抑制输入框停靠与欢迎层的入场过渡，避免与平移打架。
  const hostSlideState = useHostSlideState(hostKeys, activeHostKey)
  const hostSlide = hostSlideState.className
  const hostHarnessOptions = useMemo(() => {
    if (sessionId) return undefined
    const hostServers = serverStore.getHostServers(paneServerId).filter(server => server.enabled !== false)
    if (hostServers.length <= 1) return undefined
    return hostServers.map(server => {
      const provider = server.aiagent?.provider ?? server.backend ?? 'opencode'
      return {
        serverId: server.id,
        harness: provider,
        label: server.aiagent?.providerLabel || harnessLabel(resolveHarnessBrand(provider)),
      }
    })
    // servers 变化时重新计算主机内实例列表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, paneServerId, servers])
  const handleHarnessChange = useCallback(
    (nextServerId: string) => {
      if (sessionId) return
      if (serverStore.getHostKey(nextServerId) !== serverStore.getHostKey(paneServerId)) return
      navigatePaneHome(paneId, nextServerId)
    },
    [sessionId, paneServerId, paneId, navigatePaneHome],
  )
  const hiddenModelKeys = useHiddenModelKeys(paneServerId)
  const hiddenProviderNames = useHiddenProviderNames(paneServerId)
  const { selectableModels } = useMemo(
    () => resolveSelectableModels(models, hiddenProviderNames, hiddenModelKeys),
    [models, hiddenModelKeys, hiddenProviderNames],
  )
  const {
    selectedModelKey,
    selectedVariant,
    currentModel,
    handleModelChange: applyModelChange,
    handleVariantChange,
    restoreFromMessage,
  } = useModelSelection({ models: selectableModels, sessionId })

  // ============================================
  // Full Auto Hint
  // ============================================
  const [fullAutoHint, setFullAutoHint] = useState<string | null>(null)
  const fullAutoHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return autoApproveStore.onFullAutoChange((mode, changePaneId) => {
      // 只响应全局变更（changePaneId 为 undefined）或本 pane 的变更
      if (changePaneId && changePaneId !== paneId) return
      if (fullAutoHintTimerRef.current) clearTimeout(fullAutoHintTimerRef.current)
      const label =
        mode === 'global'
          ? t('chat:hints.autoApproveAll')
          : mode === 'session'
            ? t('chat:hints.autoApproveSession')
            : t('chat:hints.autoApproveOffHint')
      setFullAutoHint(label)
      fullAutoHintTimerRef.current = setTimeout(() => setFullAutoHint(null), 2000)
    })
  }, [t, paneId])

  // ============================================
  // Pane-local navigation
  // ============================================
  /** 规范化 session 标识为复合 key：已是复合 key 则原样，原始 id 用 pane 的服务器合成 */
  const normalizeSessionKey = useCallback(
    (sid: string): string => {
      return sid.includes('::') ? sid : makeSessionKey(paneServerId, sid)
    },
    [paneServerId],
  )

  const navigateToSession = useCallback(
    (sid: string, directory?: string) => {
      navigatePaneToSession(paneId, normalizeSessionKey(sid), directory)
    },
    [paneId, navigatePaneToSession, normalizeSessionKey],
  )

  /**
   * 发送成功后把当前工作目录登记为侧栏项目。
   *
   * 修的是「欢迎页点『不在项目中工作』后开聊，目录不出现在侧栏」：
   * `setCurrentDirectory` 只写 URL + 最近使用，**不会**往 savedDirectories 里加，
   * 而侧栏列表只来自 savedDirectories。于是从欢迎页临时选的目录（没有先
   * 「添加项目」）发完消息后，会话在侧栏里找不到任何归属行。
   *
   * 时机：第一条消息真的发出去之后才登记，避免「只是点进去看看」就污染
   * 项目列表；已有项目本来就在 savedDirectories 里，登记对重复路径幂等，
   * 不会打乱用户已隐藏/已排序的列表。
   */
  const registerWorkDirectory = useCallback(
    (directory: string | undefined) => {
      if (!directory) return
      // 只能用 registerDirectory：addDirectory 会 setCurrentDirectory，
      // 而它写的是 sessionId=null 的 hash —— 发送成功那一刻 URL 里已经有
      // 新会话的 session 路由，用 addDirectory 会把它当场清掉。
      registerDirectory(directory)
    },
    [registerDirectory],
  )

  /**
   * 子任务「在分屏中打开」：
   * 1. 若已有 pane 正在展示该子会话，直接聚焦它，避免同一子会话重复出现；
   * 2. 已经存在一个子代理 pane 时，复用它（替换内容），不再新开——
   *    子代理是「辅助查看」，点多个时应该互相覆盖，而不是堆满屏幕；
   * 3. 没有子代理 pane 且视口支持分屏时，向右侧新开一个；
   * 4. 不支持分屏 / 无 pane 时返回 false，调用方回退到 navigateToSession。
   */
  const openSessionInSplit = useCallback(
    (sid: string, directory?: string): boolean => {
      if (!splitPaneEnabled) return false

      const sessionKey = normalizeSessionKey(sid)

      // 同一子会话只占一个 pane：已存在则聚焦，不重复打开
      const existing = paneLayoutStore.findPaneBySession(sessionKey)
      if (existing) {
        paneLayoutStore.markSubtaskSession(sessionKey)
        paneLayoutStore.focusPane(existing.id)
        return true
      }

      // 已有子代理 pane → 复用最靠后的那个，替换其内容。
      // 这样连续点击多个子代理只占一个 pane，后点到的覆盖先前的。
      const reusablePane = paneLayoutStore
        .allLeaves()
        .filter(leaf => leaf.id !== paneId && leaf.sessionId && paneLayoutStore.isSubtaskSession(leaf.sessionId))
        .pop()
      if (reusablePane) {
        paneLayoutStore.markSubtaskSession(sessionKey)
        navigatePaneToSession(reusablePane.id, sessionKey, directory)
        return true
      }

      const previousFocusedPaneId = paneLayoutStore.getFocusedPaneId()
      const newPaneId = paneLayoutStore.splitPaneToSide(paneId, 'right', null)
      if (!newPaneId) return false
      paneLayoutStore.markSubtaskSession(sessionKey)

      // 焦点保持在原 pane（用户在主任务视图继续操作）；新 pane 只负责展示子会话
      if (previousFocusedPaneId && paneLayoutStore.findLeaf(previousFocusedPaneId)) {
        paneLayoutStore.focusPane(previousFocusedPaneId)
      }

      scheduleSplitSessionNavigation(() => {
        if (!paneLayoutStore.findLeaf(newPaneId)) return
        navigatePaneToSession(newPaneId, sessionKey, directory)
      })
      return true
    },
    [splitPaneEnabled, paneId, normalizeSessionKey, navigatePaneToSession],
  )

  const navigateHome = useCallback(() => {
    navigatePaneHome(paneId)
  }, [paneId, navigatePaneHome])

  // ============================================
  // Visible Message IDs (for outline index)
  // ============================================
  const [visibleMessageIds, setVisibleMessageIds] = useState<string[]>([])
  const visibleMessageIdsRef = useRef<string[]>([])
  const setVisibleMessageIdsStable = useCallback((ids: string[]) => {
    const prev = visibleMessageIdsRef.current
    if (prev.length === ids.length && prev.every((id, i) => id === ids[i])) return
    visibleMessageIdsRef.current = ids
    setVisibleMessageIds(ids)
  }, [])
  const [isAtBottom, setIsAtBottom] = useState(true)

  // ============================================
  // Input Box Height
  // ============================================
  const [inputBoxHeight, setInputBoxHeight] = useState(0)
  const inputBoxWrapperRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = inputBoxWrapperRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        setInputBoxHeight(entry.contentRect.height)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 对话区可用高度：欢迎态输入框需要垂直居中，用整数像素 top 定位避免
  // translateY(50%) 造成的半像素位移（会让文字子像素模糊）。
  const [chatContentHeight, setChatContentHeight] = useState(0)
  useEffect(() => {
    if (!chatContentEl) return
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        setChatContentHeight(entry.contentRect.height)
      }
    })
    ro.observe(chatContentEl)
    return () => ro.disconnect()
  }, [chatContentEl])

  // ============================================
  // Chat Session
  // ============================================
  const [searchOpen, setSearchOpen] = useState(false)
  const [permissionManagerOpen, setPermissionManagerOpen] = useState(false)
  const [permissionMode, setPermissionMode] = useState<string | undefined>(undefined)
  const supportsPermissionManager = Boolean(getHarness(paneServerId).agent.getPermissionPolicy)
  const handlePermissionPolicyChange = useCallback((policy: { mode?: string } | null) => {
    setPermissionMode(policy?.mode)
  }, [])
  useEffect(() => {
    if (!supportsPermissionManager) {
      setPermissionMode(undefined)
      return
    }
    let cancelled = false
    void getHarnessPermissionPolicy(paneServerId)
      .then(policy => {
        if (!cancelled) setPermissionMode(policy.mode)
      })
      .catch(() => {
        if (!cancelled) setPermissionMode(undefined)
      })
    return () => {
      cancelled = true
    }
  }, [paneServerId, supportsPermissionManager])
  const handleOpenSearch = useCallback(() => setSearchOpen(true), [])
  const handleSearchOpenChange = useCallback((open: boolean) => setSearchOpen(open), [])
  const {
    messages,
    isStreaming, // session busy（statusMap busy/retry || message streaming）
    canUndo,
    canRedo,
    redoSteps,
    revertedContent,
    agents,
    selectedAgent,
    setSelectedAgent,
    routeSessionId,
    sessionModel,
    loadState,
    loadError,
    hasMoreHistory,
    hasTrimmedHistory,
    compactedAt,
    compactions,
    compactionRunning,
    compactionDelta,
    queuedInbox,
    handleCancelQueued,
    handlePromoteQueued,
    retryStatus,
    effectiveDirectory,
    sessionLoadedFromSkeleton,

    pendingPermissionRequests,
    pendingQuestionRequests,
    handlePermissionReply,
    handleQuestionReply,
    handleQuestionReject,
    isReplying,

    loadMoreHistory,
    loadUntilMessage,
    hydrateTurn,
    handleRedoAll,
    clearRevert,
    reloadSession,
    refreshOnResume,

    registerMessage,
    registerInputBox,

    handleSend,
    handleAbort,
    handleCommand,
    handleUndoWithAnimation,
    handleRedoWithAnimation,
    handleForkMessage,
    handleNewSession,
    handleArchiveSession,
    handlePreviousSession,
    handleNextSession,
    handleCopyLastResponse,
    restoreAgentFromMessage,
  } = useChatSession({
    paneId,
    chatAreaRef,
    currentModel,
    refetchModels,
    sessionId,
    navigateToSession,
    navigateHome,
    onWorkDirectoryUsed: registerWorkDirectory,
  })

  const visibleQueuedInbox = useVisibleQueuedInbox(routeSessionId, queuedInbox)

  const [rewindConfirm, setRewindConfirm] = useState<{
    messageID: string
    turnCount: number
    fileCount: number
  } | null>(null)

  /**
   * mcode 撤销前先取 rewind preview，列出将被回退的轮次与文件数供用户确认；
   * preview 失败或没有可展示内容时直接走原撤销流程，不阻断用户操作。
   */
  const handleUndoRequested = useCallback(
    async (userMessageID: string) => {
      if (routeSessionId && getHarnessId(paneServerId) === 'mcode') {
        try {
          const preview = await previewSessionRewind(routeSessionId, userMessageID, paneServerId)
          const rawTurns = Array.isArray(preview.turns) ? (preview.turns as Array<Record<string, unknown>>) : []
          let fileCount = 0
          for (const turn of rawTurns) {
            if (Array.isArray(turn.files)) fileCount += turn.files.length
          }
          if (rawTurns.length > 0 || fileCount > 0) {
            setRewindConfirm({ messageID: userMessageID, turnCount: rawTurns.length, fileCount })
            return
          }
        } catch {
          // preview 是可选增强；失败时保持原有直接撤销体验
        }
      }
      await handleUndoWithAnimation(userMessageID)
    },
    [handleUndoWithAnimation, paneServerId, routeSessionId],
  )

  const handleRetryUndo = useCallback(() => {
    if (!routeSessionId) return
    const tx = editTransactionStore.get(routeSessionId)
    if (!tx) return
    editTransactionStore.retry(routeSessionId, tx.revertTxId)
    void handleUndoRequested(tx.target.messageId)
  }, [routeSessionId, handleUndoRequested])

  const handleCancelUndo = useCallback(() => {
    if (!routeSessionId) return
    const tx = editTransactionStore.get(routeSessionId)
    if (tx) editTransactionStore.cancel(routeSessionId, tx.revertTxId)
    clearRevert()
  }, [routeSessionId, clearRevert])

  useEffect(() => {
    void ensureModelsLoaded(paneServerId, effectiveDirectory || undefined)
  }, [paneServerId, routeSessionId, loadState, effectiveDirectory])

  /**
   * 统一的「这一轮是否还在跑」。
   *
   * `isStreaming`（会话级标志）与渲染层判据（末条 assistant 是否定稿）可能
   * 不同步，各自为政就会出现「同一会话在不同位置表现不一致」。这里统一走
   * `useSessionRunning`，优先级：服务端权威 > 消息是否定稿 > 会话标志。
   */
  const sessionRunning = useSessionRunning(routeSessionId ?? null)

  const sessionInteractionMode = useSessionInteractionMode(routeSessionId, paneServerId)
  const [planIntent, setPlanIntent] = useState<'plan-entry' | 'plan-exit' | null>(null)
  const mcodePlanAvailable = getHarnessId(paneServerId) === 'mcode'
  useEffect(() => {
    setPlanIntent(null)
  }, [routeSessionId])
  const planModeActive = sessionInteractionMode === 'plan' || planIntent === 'plan-entry'
  const handleTogglePlanMode = useCallback(() => {
    setPlanIntent(prev => {
      if (prev) return null
      return sessionInteractionMode === 'plan' ? 'plan-exit' : 'plan-entry'
    })
  }, [sessionInteractionMode])
  const handleSendWithPlan = useCallback(
    async (
      text: string,
      attachments: Parameters<typeof handleSend>[1],
      options?: Parameters<typeof handleSend>[2],
    ) => {
      const intent = planIntent
      const ok = await handleSend(text, attachments, {
        ...(options ?? {}),
        ...(intent ? { clientIntent: intent } : {}),
      })
      if (ok && intent) setPlanIntent(null)
      return ok
    },
    [handleSend, planIntent],
  )

  /**
   * mcode 的实时正文只走发起消息的那条 POST /message 流，全局 /events 不带
   * 消息增量。刷新页面、换标签页/设备，或这一轮由其它客户端发起时，本端
   * 接不上任何流，界面就会停在旧快照（典型表现：卡在「查看后台输出」，刷新
   * 才看到后续回复）。会话运行中时接上 /resume 观察流，离开运行态后延迟
   * 3 秒再断开，避免工具步骤切换的短暂空档把观察流断掉而漏掉下一步。
   */
  const mcodeObserverRef = useRef<{ key: string; dispose: () => void } | null>(null)
  const mcodeObserverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const rawSessionId = routeSessionId ? sessionKeyToSessionId(routeSessionId) : ''
    const key = getHarnessId(paneServerId) === 'mcode' && rawSessionId ? `${paneServerId}::${rawSessionId}` : null
    if (mcodeObserverRef.current && mcodeObserverRef.current.key !== key) {
      mcodeObserverRef.current.dispose()
      mcodeObserverRef.current = null
    }
    if (mcodeObserverTimerRef.current) {
      clearTimeout(mcodeObserverTimerRef.current)
      mcodeObserverTimerRef.current = null
    }
    if (!key || !rawSessionId) return
    if (sessionRunning) {
      if (!mcodeObserverRef.current) {
        mcodeObserverRef.current = {
          key,
          dispose: ensureMcodeSessionObserver(paneServerId, rawSessionId),
        }
      }
      return
    }
    mcodeObserverTimerRef.current = setTimeout(() => {
      mcodeObserverRef.current?.dispose()
      mcodeObserverRef.current = null
      mcodeObserverTimerRef.current = null
    }, 3000)
  }, [paneServerId, routeSessionId, sessionRunning])
  useEffect(
    () => () => {
      if (mcodeObserverTimerRef.current) clearTimeout(mcodeObserverTimerRef.current)
      mcodeObserverRef.current?.dispose()
      mcodeObserverRef.current = null
    },
    [],
  )

  /**
   * 其它设备在本端空闲时发起 mcode 新轮次：全局事件只有 session.start，没有正文；
   * 本端观察流只能看到接入后的后续帧，会漏掉用户消息和早期步骤。这里在运行态
   * 从空闲变忙且不是本端本地流发起时，强制回拉一次消息快照对齐起始状态；
   * 轮次结束由 idle 回调再回拉最终快照。
   */
  const mcodeRunningSyncRef = useRef<{ key: string; running: boolean } | null>(null)
  useEffect(() => {
    const rawSessionId = routeSessionId ? sessionKeyToSessionId(routeSessionId) : ''
    const key = getHarnessId(paneServerId) === 'mcode' && rawSessionId ? `${paneServerId}::${rawSessionId}` : null
    if (!key) {
      mcodeRunningSyncRef.current = null
      return
    }
    const previous = mcodeRunningSyncRef.current?.key === key ? mcodeRunningSyncRef.current.running : sessionRunning
    mcodeRunningSyncRef.current = { key, running: sessionRunning }
    if (!previous && sessionRunning && !isMcodeLocalStreamActive(paneServerId, rawSessionId)) {
      reloadSession()
    }
  }, [paneServerId, routeSessionId, sessionRunning, reloadSession])

  /**
   * 会话的持久目标(`/goal`)。
   *
   * 服务端目标只能通过插件 RPC 读(`opencode.goal/get`),写走 `/goal` 命令。
   * RPC 不存在(旧服务端)时 `goal` 恒为 null,不渲染任何东西。
   */
  const { goal: sessionGoal } = useSessionGoal(routeSessionId ?? null, effectiveDirectory, paneServerId)
  const { state: sessionTimeline } = useSessionTimeline(routeSessionId ?? null, effectiveDirectory, paneServerId)
  const hasActiveTimelineTask = useMemo(() => {
    if (!sessionTimeline) return false
    const tree = pickTree(sessionTimeline.trees, sessionTimeline.selected)
    return tree !== null && activeLeafTasks(tree.tasks).length > 0
  }, [sessionTimeline])
  const timelinePanelOpen = useLayoutSelector(s => {
    if (!s.rightPanelOpen) return false
    const activeId = s.activeTabId.right
    return s.panelTabs.some(tab => tab.id === activeId && tab.position === 'right' && tab.type === 'timeline')
  })
  const toggleTimelinePanel = useCallback(() => {
    if (timelinePanelOpen) {
      layoutStore.closeRightPanel()
      return
    }
    layoutStore.addTimelineTab('right')
  }, [timelinePanelOpen])

  const handleOutlineScrollToMessage = useCallback(
    (messageId: string) => {
      /**
       * 补拉完成后不能立刻滚。
       *
       * `loadUntilMessage` 只保证消息进了 messageStore；ChatArea 的 timeline /
       * 虚拟行映射要到**下一次渲染**才包含它，`scrollToMessageId` 在那之前
       * 查不到索引，直接 return —— 表现成「点了未加载的历史轮次，什么都没发生」。
       * 所以补拉成功后等两帧（渲染提交 + 行测量）再滚。
       */
      const scroll = () => chatAreaRef.current?.scrollToMessageId(messageId)
      const scrollAfterRender = () => {
        requestAnimationFrame(() => {
          requestAnimationFrame(scroll)
        })
      }
      const state = routeSessionId ? messageStore.getSessionState(routeSessionId) : undefined
      if (state?.messages.some(m => m.info.id === messageId)) {
        scroll()
        return
      }
      void loadUntilMessage(messageId).then(loaded => {
        if (loaded) scrollAfterRender()
      })
    },
    [routeSessionId, loadUntilMessage],
  )

  // 分屏时把重派生降到低优先级渲染车道。聚焦 pane 在流式期间必须保持实时，
  // 不能延迟（用户正在看）；非聚焦 pane 即使正在流式也走延迟：多对话并发时
  // 让未在看的那个把 CPU 让给聚焦 pane，聚焦切换或流式结束后自然追平。
  const handleCompactFromPanel = useCallback(() => {
    void handleCommand('/compact')
  }, [handleCommand])

  const shouldDeferMessages = displayMode === 'split' && messages.length > 20 && (!isStreaming || !isFocused)
  const messageView = useMemo(() => ({ sessionId: routeSessionId, messages }), [routeSessionId, messages])
  const deferredMessageView = useDeferredValue(shouldDeferMessages ? messageView : null)
  const renderedMessagesView = shouldDeferMessages && deferredMessageView ? deferredMessageView : messageView
  const renderedMessages = useMemo(
    () => (renderedMessagesView.sessionId === routeSessionId ? renderedMessagesView.messages : []),
    [renderedMessagesView, routeSessionId],
  )
  const isRenderingDeferredMessages = renderedMessages !== messages
  const renderedLoadState = loadState === 'loaded' && isRenderingDeferredMessages ? 'loading' : loadState
  // 对齐 oc：session 消息 ready 后再 mount ChatArea，避免空 virtualizer 先建再跳
  const messagesReady = !routeSessionId || loadState === 'loaded' || loadState === 'error'
  const chatAreaMountKey = messagesReady ? (routeSessionId ?? 'home') : null
  const inputDisabled = !!routeSessionId && loadState === 'error' && messages.length === 0
  // 子代理 pane：只读展示子代理会话，不提供输入框
  const isSubtaskPane = !!routeSessionId && paneLayoutStore.isSubtaskSession(routeSessionId)
  const chatPageViewModel = useChatPageViewModel(renderedMessages)

  // 独立轮次大纲：把已加载可见消息里的轮次合并/校正进持久化 store（同步裁剪已撤销重编辑的旧条目），
  // 并用 store 的完整大纲渲染侧边轴，历史未加载完也能显示全部轮次。
  const routeRawSessionId = routeSessionId ? sessionKeyToSessionId(routeSessionId) : null
  const isFullSessionLoaded = renderedLoadState === 'loaded' && !hasMoreHistory && !hasTrimmedHistory
  useMergeTurnOutline(paneServerId, routeRawSessionId, renderedMessages, {
    ready: renderedLoadState === 'loaded',
    fullSession: isFullSessionLoaded,
  })
  /**
   * 后台补全完整轮次大纲（侧边轴据此显示**全部**轮次，而不只是已加载的）。
   *
   * 只在会话已加载完成后再触发：这条请求可能十几 MB（见 useTurnOutline 说明），
   * 必须等首屏渲染完、应用空闲时再做，绝不能和首屏抢带宽。
   *
   * 走骨架路径时跳过：骨架本身就是整段全部轮次（含用户正文），
   * `useMergeTurnOutline` 一次就把轴上的点补齐了，再发这条 18MB 请求纯属浪费。
   * 判定用 `sessionLoadedFromSkeleton`（由 messageStore 记录加载来源），
   * 比「有没有更早历史」准确 —— 小会话在分页路径下同样没有更早历史。
   */
  useBackfillTurnOutline(paneServerId, routeRawSessionId, loadState === 'loaded', {
    // 骨架摘要现在是分页读取的，轴仍需要轻量 meta / input-summaries 补全；
    // 旧 Agent 没有 outline 投影时不要退回昂贵的原始 user 分页。
    allowLegacyFallback: !sessionLoadedFromSkeleton,
  })
  const turnOutlineEntries = useTurnOutlineEntries(paneServerId, routeRawSessionId)

  /**
   * 上下文过重预警。
   *
   * 真实故障：用户只发「继续」两个字却收到 413。原因是 agent 读了 5 张截图，
   * base64 累计 8MB+ 留在服务端上下文里，转发给模型时超过上游 16MB 上限。
   * 前端无法减小它，但提前说明能让用户理解并主动脱困。
   */
  const heavyContent = useMemo(() => summarizeHeavyContent(renderedMessages), [renderedMessages])
  const dismissedHeavySessions = useSyncExternalStore(
    heavyContextDismissedStore.subscribe,
    heavyContextDismissedStore.getSnapshot,
    heavyContextDismissedStore.getSnapshot,
  )
  const dismissHeavyWarning = useCallback(() => {
    if (routeSessionId) heavyContextDismissedStore.dismiss(routeSessionId)
  }, [routeSessionId])
  const heavyWarning = useMemo(() => {
    if (!heavyContent.shouldWarn) return undefined
    if (routeSessionId && dismissedHeavySessions.includes(routeSessionId)) return undefined
    /**
     * 用字符串拼接而不是 i18next 插值。
     *
     * 实测 `t('chat:inputBox.heavyContext', { size })` 在这里会原样渲染出
     * `{size}` —— 该命名空间的插值在本项目的 i18next 配置下不生效
     * （同类 key 在 InputBox 里能生效，是因为那里用的是不带 `chat:` 前缀的
     * 默认命名空间解析路径）。这里只需要拼一个数字，不值得去动全局配置。
     */
    const sizeLabel = formatHeavyBytes(heavyContent.totalBytes)
    return {
      label: t('chat:inputBox.heavyContextLabel', { defaultValue: 'heavy' }).replace('{{size}}', sizeLabel),
      onDismiss: dismissHeavyWarning,
    }
  }, [heavyContent, routeSessionId, dismissedHeavySessions, dismissHeavyWarning, t])

  const outlineSourceEntries = useMemo(() => {
    /**
     * 已加载轮次的标记。
     *
     * 侧边轴现在包含**全部**轮次（含尚未加载进内存的），所以必须让用户能看出
     * 哪些点一下就到、哪些需要先补拉。判定依据就是 messageStore 里当前有哪些
     * 消息 id —— 这与「点击时走 scroll 还是 loadUntilMessage」用的是同一判据
     * （见 handleOutlineScrollToMessage），不会出现「看起来已加载、点下去却在转圈」。
     */
    const loadedIds = new Set(renderedMessages.map(message => message.info.id))
    const withLoaded = (entry: { messageId: string; title: string }) => ({
      messageId: entry.messageId,
      title: entry.title,
      loaded: loadedIds.has(entry.messageId),
    })
    // 整段会话已在内存时直接以可见消息为准，撤销/重编辑当帧即刻同步无残影；
    // 仍有更早未加载历史时以 store 完整大纲为准
    if (isFullSessionLoaded) {
      return chatPageViewModel.outlineSourceEntries.map(withLoaded)
    }
    if (turnOutlineEntries.length >= chatPageViewModel.outlineSourceEntries.length && turnOutlineEntries.length > 0) {
      return turnOutlineEntries.map(withLoaded)
    }
    return chatPageViewModel.outlineSourceEntries.map(withLoaded)
  }, [isFullSessionLoaded, turnOutlineEntries, chatPageViewModel.outlineSourceEntries, renderedMessages])

  const canonicalProjectionPreview = useMemo(() => isCanonicalProjectionEnabled(), [])
  const canonicalSnapshot = useCanonicalSnapshot(routeSessionId ?? null, canonicalProjectionPreview)
  const canonicalOutlineEntries = useMemo(() => {
    if (!canonicalProjectionPreview || !canonicalSnapshot) return null
    const summaries = buildTurnSummaries(canonicalSnapshot)
    return toOutlineSourceEntries(buildOutlineEntriesFromSummaries(summaries))
  }, [canonicalProjectionPreview, canonicalSnapshot])
  // 预览 flag 下定位条消费 TurnSummary 模型；默认仍走旧 sourceEntries 路径
  const resolvedOutlineSourceEntries = canonicalOutlineEntries ?? outlineSourceEntries

  // 切 session remount 时默认视为贴底，避免回底按钮闪一下
  useEffect(() => {
    if (chatAreaMountKey == null) return
    setIsAtBottom(true)
    setVisibleMessageIdsStable([])
  }, [chatAreaMountKey, setVisibleMessageIdsStable])

  const connectionError = useMemo<MessageError | undefined>(() => {
    if (!activeServer) {
      return {
        name: 'APIError',
        data: {
          message: t('connectionError.noActiveServer'),
          isRetryable: false,
        },
      }
    }

    if (!activeServerHealth || activeServerHealth.status === 'checking' || activeServerHealth.status === 'online') {
      return undefined
    }

    const lines = [
      t('connectionError.serverLine', { name: activeServer.name }),
      `URL: ${activeServer.url}`,
      t('connectionError.statusLine', { status: activeServerHealth.status }),
      activeServerHealth.error ? t('connectionError.errorLine', { error: activeServerHealth.error }) : '',
      activeServerHealth.status === 'error' || activeServerHealth.status === 'offline'
        ? t('connectionError.expectedHealth')
        : '',
    ].filter(Boolean)

    // Summary only: raw headers/body/stack must not be part of the always-rendered
    // error text. They stay in metadata for the explicit "view raw diagnostics" disclosure.
    const responseBody = lines.join('\n')

    return {
      name: 'APIError',
      data: {
        message: activeServerHealth.error || t('connectionError.unableToConnect', { name: activeServer.name }),
        statusCode: activeServerHealth.status === 'unauthorized' ? 401 : undefined,
        isRetryable: activeServerHealth.status !== 'unauthorized',
        responseBody,
        metadata: activeServerHealth.details ? { rawDiagnostics: activeServerHealth.details } : undefined,
      },
    }
  }, [activeServer, activeServerHealth, t])

  const navigationCtx = useMemo(
    () => ({
      navigateToSession,
      openSessionInSplit,
      currentSessionId: routeSessionId,
      currentDirectory: effectiveDirectory,
    }),
    [navigateToSession, openSessionInSplit, routeSessionId, effectiveDirectory],
  )

  // ============================================
  // Protect session from eviction while this pane is viewing it
  // ============================================
  useEffect(() => {
    if (routeSessionId) {
      messageStore.protectSession(routeSessionId)
    }
    return () => {
      if (routeSessionId) {
        messageStore.unprotectSession(routeSessionId)
      }
    }
  }, [routeSessionId])

  // ============================================
  // Todo 投影桥
  // ============================================
  // v2 没有 todo 的数据通道（无 todo.updated 事件、无查询端点），todo 只存在于
  // agent 的 todowrite 工具调用里。这里订阅该会话的消息流，把「最后一条
  // todowrite」投影进 todoStore —— 历史加载完成与流式增量都走这条路径。
  useEffect(() => {
    if (!routeSessionId) return
    attachTodoBridge(routeSessionId)
    return () => detachTodoBridge(routeSessionId)
  }, [routeSessionId])

  // ============================================
  // Cancel Hint
  // ============================================
  const { showCancelHint, handleCancelMessage } = useCancelHint(sessionRunning, handleAbort)

  // ============================================
  // Agent Change with Model Sync
  // ============================================
  const manualModelChangeScopeRef = useRef<string | null>(null)
  const handleModelChange = useCallback(
    (modelKey: string, model: ModelInfo) => {
      manualModelChangeScopeRef.current = `${paneServerId}::${routeSessionId ?? 'home'}`
      applyModelChange(modelKey, model)
    },
    [applyModelChange, paneServerId, routeSessionId],
  )

  const syncModelForAgent = useCallback(
    (agentName: string) => {
      const agent = agents.find(a => a.name === agentName)
      if (agent?.model) {
        const modelKey = `${agent.model.providerID}:${agent.model.modelID}`
        const model = findModelByKey(selectableModels, modelKey)
        if (model) {
          handleModelChange(modelKey, model)
        }
      }
    },
    [agents, selectableModels, handleModelChange],
  )

  const handleAgentChange = useCallback(
    (agentName: string) => {
      setSelectedAgent(agentName)
      syncModelForAgent(agentName)
    },
    [setSelectedAgent, syncModelForAgent],
  )

  const handleToggleAgentWithSync = useCallback(() => {
    const primaryAgents = agents.filter(a => a.mode !== 'subagent' && !a.hidden)
    if (primaryAgents.length <= 1) return
    const currentIndex = primaryAgents.findIndex(a => a.name === selectedAgent)
    const nextIndex = (currentIndex + 1) % primaryAgents.length
    handleAgentChange(primaryAgents[nextIndex].name)
  }, [agents, selectedAgent, handleAgentChange])

  // ============================================
  // Model Restoration Effect
  // --
  // 只在 session 切换（routeSessionId 变化）或 revert/undo 恢复时执行一次。
  // 流式输出期间 messages 变化不会触发，避免覆盖用户的模型选择。
  // ============================================
  // 刷新后从 EditTransaction 草稿恢复：服务端 revertState 缺失时仍回填编辑稿并保留隐藏边界
  const editTransaction = useEditTransaction(routeSessionId ?? null)
  useEffect(() => {
    if (routeSessionId) void editTransactionStore.restore(routeSessionId)
  }, [routeSessionId])
  const restoredDraftFromTransaction = editTransaction?.target.history[0]
  const inputRestoreContent = revertedContent ?? restoredDraftFromTransaction

  // revert/undo 恢复：inputRestoreContent 变化时立即恢复
  useEffect(() => {
    if (!inputRestoreContent?.model) return
    const modelSelection = restoreModelSelection(
      inputRestoreContent.model,
      inputRestoreContent.variant ?? null,
      selectableModels,
    )
    if (modelSelection) {
      restoreFromMessage(inputRestoreContent.model, inputRestoreContent.variant)
    }
  }, [inputRestoreContent, selectableModels, restoreFromMessage])

  // session 切换：只在 routeSessionId 变化时，从消息里恢复模型
  //
  // ⚠️ v2 的 user 消息**没有 model 字段**（实测只有 time/text），
  // 模型记在 assistant 消息的 `model: { id, providerID, variant }` 上。
  // 原实现只找 user 消息的 model，必然拿到 undefined，于是「新开无痕页面/
  // 换一台设备打开同一会话」时显示的是全局默认（models[0]），
  // 看起来就是「会话没有绑定模型」。
  //
  // 现在优先取最近一条**带 model 的 assistant 消息**；user 消息仍作兜底
  // （v1 形状或未来版本可能回填）。
  const restoredSessionRef = useRef<string | null>(null)
  useEffect(() => {
    if (!routeSessionId) return
    const scopeKey = `${paneServerId}::${routeSessionId}`
    if (restoredSessionRef.current === scopeKey) return
    if (manualModelChangeScopeRef.current === scopeKey) {
      restoredSessionRef.current = scopeKey
      return
    }

    type ModelCarrier = { model?: { providerID: string; modelID: string; variant?: string }; variant?: string }
    const candidates: Array<{ model: { providerID: string; modelID: string }; variant: string | null }> = []

    if (sessionModel?.providerID && sessionModel?.modelID) {
      candidates.push({ model: sessionModel, variant: sessionModel.variant ?? null })
    }

    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message.info.role !== 'assistant') continue
      const info = message.info as ModelCarrier & { modelID?: string; providerID?: string }
      const model =
        info.model ??
        (info.modelID && info.providerID ? { providerID: info.providerID, modelID: info.modelID } : undefined)
      if (model?.providerID && model?.modelID) {
        candidates.push({ model, variant: info.variant ?? model.variant ?? null })
        break
      }
    }

    if (candidates.length === 0) {
      const lastUserMsg = [...messages].reverse().find(m => isHumanUserMessage(m.info))
      if (lastUserMsg && 'model' in lastUserMsg.info) {
        const userInfo = lastUserMsg.info as ModelCarrier
        if (userInfo.model?.providerID && userInfo.model?.modelID) {
          candidates.push({ model: userInfo.model, variant: userInfo.variant ?? userInfo.model.variant ?? null })
        }
      }
    }

    for (const candidate of candidates) {
      if (restoreFromMessage(candidate.model, candidate.variant)) {
        restoredSessionRef.current = scopeKey
        return
      }
    }
  }, [paneServerId, routeSessionId, messages, sessionModel, selectableModels, restoreFromMessage])

  // ============================================
  // Agent Restoration Effect
  // ============================================
  useEffect(() => {
    if (inputRestoreContent?.agent) {
      restoreAgentFromMessage(inputRestoreContent.agent)
    }
  }, [inputRestoreContent, restoreAgentFromMessage])

  const restoredAgentSessionRef = useRef<string | null>(null)
  useEffect(() => {
    if (!routeSessionId || restoredAgentSessionRef.current === routeSessionId) return
    if (messages.length === 0) return

    restoredAgentSessionRef.current = routeSessionId
    const lastUserMsg = [...messages].reverse().find(m => isHumanUserMessage(m.info))
    if (lastUserMsg && 'agent' in lastUserMsg.info) {
      restoreAgentFromMessage((lastUserMsg.info as { agent?: string }).agent)
    }
    // Streaming only changes message content; agent restoration follows session/load boundaries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeSessionId, messages.length, restoreAgentFromMessage])

  // ============================================
  // Focus handling
  // ============================================
  const handlePaneFocus = useCallback(() => {
    paneLayoutStore.focusPane(paneId)
  }, [paneId])

  // ============================================
  // Drag & Drop — receive a session dragged from the sidebar list
  // Center drop → replace current session; edge drops → split in that direction
  //
  // IMPORTANT: zone state lives in PaneDropOverlay (imperative handle). We do
  // NOT put it in ChatPane state — dragover fires every mouse move, and
  // re-rendering ChatPane on each move is very expensive once several panes
  // exist (ChatArea / messages / hooks). rAF also throttles DOM writes to one
  // per frame for smoothness.
  //
  // Zone resolution has two refs on purpose:
  //   - pendingZoneRef: written synchronously by every dragover (most recent)
  //   - currentZoneRef: what the overlay is actually showing (written by rAF)
  // drop() prefers the pending value so it never loses a last-frame move.
  // ============================================
  const overlayRef = useRef<PaneDropOverlayHandle>(null)
  const paneRootRef = useRef<HTMLDivElement>(null)
  // 桌面端：文件夹拖到信息流 → 添加项目（输入框区域让给附件逻辑）
  const isFolderDropActive = useFolderProjectDrop(paneRootRef, addDirectory)
  const currentZoneRef = useRef<DropZone | null>(null)
  const pendingZoneRef = useRef<DropZone | null>(null)
  const dropRafRef = useRef<number | null>(null)

  const writeZone = useCallback((zone: DropZone | null) => {
    if (currentZoneRef.current === zone) return
    currentZoneRef.current = zone
    overlayRef.current?.setZone(zone)
  }, [])

  const cancelPendingZone = useCallback(() => {
    if (dropRafRef.current !== null) {
      cancelAnimationFrame(dropRafRef.current)
      dropRafRef.current = null
    }
    pendingZoneRef.current = null
  }, [])

  const resetDropState = useCallback(() => {
    cancelPendingZone()
    writeZone(null)
  }, [cancelPendingZone, writeZone])

  useEffect(() => {
    return () => {
      if (dropRafRef.current !== null) cancelAnimationFrame(dropRafRef.current)
    }
  }, [])

  const updateSessionDropZoneAt = useCallback(
    (clientX: number, clientY: number) => {
      if (!splitPaneEnabled) return null
      const element = paneRootRef.current
      if (!element) return null
      const rect = element.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return null
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null

      const xRel = (clientX - rect.left) / rect.width
      const yRel = (clientY - rect.top) / rect.height
      const zone = resolveDropZone({ xRel, yRel })
      pendingZoneRef.current = zone

      if (dropRafRef.current === null) {
        dropRafRef.current = requestAnimationFrame(() => {
          dropRafRef.current = null
          writeZone(pendingZoneRef.current)
        })
      }

      return zone
    },
    [splitPaneEnabled, writeZone],
  )

  const clearSessionDropZoneAt = useCallback(
    (clientX: number, clientY: number) => {
      const element = paneRootRef.current
      if (!element) return resetDropState()
      const rect = element.getBoundingClientRect()
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
        resetDropState()
      }
    },
    [resetDropState],
  )

  const handleSessionDrop = useCallback(
    (payload: { sessionId: string; serverId?: string; directory?: string }, zone: DropZone) => {
      resetDropState()
      cancelPendingSplitSessionNavigation()

      // 拖拽 payload 带源服务器：用它合成复合 key（否则会用目标 pane 的服务器，拖错服务器）
      const sessionKey = payload.serverId
        ? makeSessionKey(payload.serverId, payload.sessionId)
        : normalizeSessionKey(payload.sessionId)
      if (sessionKey === routeSessionId && zone === 'center') return

      if (zone === 'center') {
        navigatePaneToSession(paneId, sessionKey, payload.directory)
        return
      }

      const previousFocusedPaneId = paneLayoutStore.getFocusedPaneId()
      const newPaneId = paneLayoutStore.splitPaneToSide(paneId, zone, null)
      if (newPaneId) {
        if (previousFocusedPaneId && paneLayoutStore.findLeaf(previousFocusedPaneId)) {
          paneLayoutStore.focusPane(previousFocusedPaneId)
        }

        scheduleSplitSessionNavigation(() => {
          if (!paneLayoutStore.findLeaf(newPaneId)) return
          navigatePaneToSession(newPaneId, sessionKey, payload.directory)
        })
      }
    },
    [paneId, routeSessionId, navigatePaneToSession, resetDropState, normalizeSessionKey],
  )

  useEffect(() => {
    return subscribeInternalDrag(() => {
      const active = getInternalDragSnapshot().active
      if (!active || active.payload.kind !== 'session') {
        resetDropState()
        return
      }

      const zone = updateSessionDropZoneAt(active.current.x, active.current.y)
      if (!zone) clearSessionDropZoneAt(active.current.x, active.current.y)
    })
  }, [clearSessionDropZoneAt, resetDropState, updateSessionDropZoneAt])

  useEffect(() => {
    return subscribeInternalDrop(event => {
      if (event.payload.kind !== 'session') return
      const zone = updateSessionDropZoneAt(event.point.x, event.point.y)
      if (!zone) {
        resetDropState()
        return
      }

      handleSessionDrop(
        {
          sessionId: event.payload.sessionId,
          serverId: event.payload.serverId,
          directory: event.payload.directory,
        },
        zone,
      )
    })
  }, [handleSessionDrop, resetDropState, updateSessionDropZoneAt])

  const handleToggleFullAuto = useCallback(() => {
    autoApproveStore.cyclePaneFullAutoMode(paneId)
  }, [paneId])

  const openModelSelector = useCallback(() => {
    modelSelectorRef.current?.openMenu()
  }, [])

  /**
   * 上下文窗口大小：与服务端压缩判据保持同一口径，并收敛到实测上界。
   *
   * 服务端用 `limit.input || limit.context`（opencode 的
   * `SessionCompaction.calculateCeiling`），而很多模型的 input 明显小于
   * context（models.dev 快照中有 789/1563 个 < 0.9，最低 0.25）。此前这里
   * 只传 context，导致圆环分母偏大、百分比偏低 —— 表现为「圆圈在但不涨」，
   * 同时服务端早就按更小的窗口压缩了。
   *
   * 声明值本身也可能是错的（实测有站点把所有模型写死 1000000），所以再与
   * 「provider 报溢出时观测到的用量上界」取较小者（见 utils/contextWindowObservation）。
   */
  const observedContextWindow = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const info = messages[i].info as { role?: string; contextWindow?: number }
      if (info.role === 'assistant' && typeof info.contextWindow === 'number' && info.contextWindow > 0) {
        return info.contextWindow
      }
    }
    return 0
  }, [messages])
  const contextLimit = useEffectiveContextLimit(currentModel, paneServerId, observedContextWindow)

  const controllerActionsRef = useRef({
    newSession: handleNewSession,
    archiveSession: handleArchiveSession,
    previousSession: handlePreviousSession,
    nextSession: handleNextSession,
    toggleAgent: handleToggleAgentWithSync,
    copyLastResponse: handleCopyLastResponse,
    cancelMessage: handleCancelMessage,
    openModelSelector,
    toggleFullAuto: handleToggleFullAuto,
  })

  useEffect(() => {
    controllerActionsRef.current = {
      newSession: handleNewSession,
      archiveSession: handleArchiveSession,
      previousSession: handlePreviousSession,
      nextSession: handleNextSession,
      toggleAgent: handleToggleAgentWithSync,
      copyLastResponse: handleCopyLastResponse,
      cancelMessage: handleCancelMessage,
      openModelSelector,
      toggleFullAuto: handleToggleFullAuto,
    }
  }, [
    handleNewSession,
    handleArchiveSession,
    handlePreviousSession,
    handleNextSession,
    handleToggleAgentWithSync,
    handleCopyLastResponse,
    handleCancelMessage,
    openModelSelector,
    handleToggleFullAuto,
  ])

  const stableControllerActions = useMemo(
    () => ({
      newSession: () => controllerActionsRef.current.newSession(),
      archiveSession: () => controllerActionsRef.current.archiveSession(),
      previousSession: () => controllerActionsRef.current.previousSession(),
      nextSession: () => controllerActionsRef.current.nextSession(),
      toggleAgent: () => controllerActionsRef.current.toggleAgent(),
      copyLastResponse: () => controllerActionsRef.current.copyLastResponse(),
      cancelMessage: () => controllerActionsRef.current.cancelMessage(),
      openModelSelector: () => controllerActionsRef.current.openModelSelector(),
      toggleFullAuto: () => controllerActionsRef.current.toggleFullAuto(),
    }),
    [],
  )

  useEffect(() => {
    return () => {
      paneControllerStore.removeController(paneId)
    }
  }, [paneId])

  useEffect(() => {
    paneControllerStore.setController(paneId, {
      paneId,
      sessionId: routeSessionId,
      effectiveDirectory: effectiveDirectory || '',
      contextLimit,
      newSession: stableControllerActions.newSession,
      archiveSession: stableControllerActions.archiveSession,
      previousSession: stableControllerActions.previousSession,
      nextSession: stableControllerActions.nextSession,
      toggleAgent: stableControllerActions.toggleAgent,
      copyLastResponse: stableControllerActions.copyLastResponse,
      cancelMessage: stableControllerActions.cancelMessage,
      openModelSelector: stableControllerActions.openModelSelector,
      toggleFullAuto: stableControllerActions.toggleFullAuto,
      isStreaming,
    })
  }, [paneId, routeSessionId, effectiveDirectory, contextLimit, stableControllerActions, isStreaming])

  // ============================================
  // Dialog Collapsed State
  // ============================================
  const [permissionCollapsed, setPermissionCollapsed] = useState(false)
  const [questionCollapsed, setQuestionCollapsed] = useState(false)

  const permissionRequestId = pendingPermissionRequests[0]?.id
  const questionRequestId = pendingQuestionRequests[0]?.id
  useEffect(() => {
    if (permissionRequestId) setPermissionCollapsed(false)
  }, [permissionRequestId])
  useEffect(() => {
    if (questionRequestId) setQuestionCollapsed(false)
  }, [questionRequestId])

  const { inlineToolRequests, outlineCurrentHighlight } = useTheme()

  // 工作状态面板：用户开关 + 视口宽度共同决定是否占位。
  // 分屏 pane 不显示（宽度不够，且信息会和主视图重复）。
  // 欢迎层(home 空态)判定:无 session、无消息、未流式。放在这里是因为
  // 「是否欢迎页」同时决定工作状态面板要不要占位。
  const showWelcome = !routeSessionId && renderedMessages.length === 0 && !sessionRunning && chatAreaMountKey !== null
  /**
   * 输入框内浮层(斜杠命令 / @ 提及)是否打开。
   *
   * 这两个菜单从输入框顶边向上展开,在欢迎页会盖住居中的欢迎语;而它们是
   * 半透明毛玻璃,欢迎语会透出来形成「重叠」。菜单打开时让欢迎层退场。
   * 注意只影响欢迎层的可见性,showWelcome 本身不变 —— 输入框仍需保持居中。
   */
  const [inputPopupOpen, setInputPopupOpen] = useState(false)

  const rightPanelOpen = useLayoutSelector(s => s.rightPanelOpen)
  const workStatus = useWorkStatus()
  const { rowRef: workStatusRowRef, visible: workStatusVisible } = useWorkStatusVisibility({
    // 移动端 / 欢迎页 / 打开右侧栏（文件、变更、终端等）时自动收起工作状态面板，避免多栏夹击；
    // 关闭右侧栏且对话区宽度足够（>= 864px）时自动平滑恢复。
    disabled: showCompactShell || showWelcome || rightPanelOpen,
    enabled: workStatus.enabled,
  })

  // 把面板占位状态广播给顶栏：顶栏的上下文圆环在面板可见时隐藏，避免重复。
  // 分屏 pane 的 PaneHeader 不渲染圆环，这里只在单视图 pane 发布。
  const workStatusPanelVisible = workStatusVisible && !showCompactShell
  useEffect(() => {
    setWorkStatusPanelVisible(paneId, workStatusPanelVisible)
    return () => clearWorkStatusPanelVisible(paneId)
  }, [paneId, workStatusPanelVisible])

  const inlineToolRequestCtx = useMemo<InlineToolRequestContextValue>(
    () => ({
      pendingPermissions: pendingPermissionRequests,
      pendingQuestions: pendingQuestionRequests,
      onPermissionReply: (requestId, reply) => {
        const request = pendingPermissionRequests.find(r => r.id === requestId)
        return handlePermissionReply(requestId, reply, effectiveDirectory, request?.sessionID)
      },
      onQuestionReply: (requestId, answers) => handleQuestionReply(requestId, answers, effectiveDirectory),
      onQuestionReject: requestId => handleQuestionReject(requestId, effectiveDirectory),
      isReplying,
    }),
    [
      pendingPermissionRequests,
      pendingQuestionRequests,
      handlePermissionReply,
      handleQuestionReply,
      handleQuestionReject,
      isReplying,
      effectiveDirectory,
    ],
  )

  // 内嵌模式下，如果请求没能匹配到任何已渲染的工具部件（子 session 关系还没注册、
  // 工具部件不在当前会话、v2 表单没有工具关联等），内嵌卡片不会出现。这里挑出这些
  // 「落空」的请求，直接渲染在消息流末尾（ChatArea 内），而不是浮层弹窗。
  const unmatchedPendingPermissions = useMemo(
    () => (inlineToolRequests ? findUnmatchedPermissions(pendingPermissionRequests, renderedMessages) : []),
    [inlineToolRequests, renderedMessages, pendingPermissionRequests],
  )
  const inlinePermissionEntries = useMemo(
    () =>
      unmatchedPendingPermissions.map(request => ({
        request,
        onReply: (requestId: string, reply: import('../../api').PermissionReply) =>
          handlePermissionReply(requestId, reply, effectiveDirectory, request.sessionID),
        isReplying,
      })),
    [unmatchedPendingPermissions, handlePermissionReply, effectiveDirectory, isReplying],
  )
  const unmatchedPendingQuestions = useMemo(
    () => (inlineToolRequests ? findUnmatchedQuestions(pendingQuestionRequests, renderedMessages) : []),
    [inlineToolRequests, renderedMessages, pendingQuestionRequests],
  )
  const inlineQuestionEntries = useMemo(
    () =>
      unmatchedPendingQuestions.map(request => ({
        request,
        onReply: (answers: QuestionAnswer[]) => handleQuestionReply(request.id, answers, effectiveDirectory),
        onReject: () => handleQuestionReject(request.id, effectiveDirectory),
        isReplying,
      })),
    [unmatchedPendingQuestions, handleQuestionReply, handleQuestionReject, effectiveDirectory, isReplying],
  )

  const revertedMessage = inputRestoreContent
    ? {
        text: inputRestoreContent.text,
        attachments: inputRestoreContent.attachments as Attachment[],
      }
    : undefined
  const fileCapabilities = useMemo(
    () =>
      currentModel
        ? {
            image: currentModel.supportsImages,
            pdf: currentModel.supportsPdf,
            audio: currentModel.supportsAudio,
            video: currentModel.supportsVideo,
          }
        : undefined,
    [currentModel],
  )
  const handleScrollToBottom = useCallback(() => {
    chatAreaRef.current?.scrollToBottom()
  }, [])

  useEffect(() => {
    setSearchOpen(false)
  }, [routeSessionId])

  // ============================================
  // Render
  // ============================================
  // 顶栏横跨整个 pane 宽度（含工作状态卡片上方），与参考布局一致：
  // 卡片在顶栏下方，而不是和顶栏并排。
  // 桌面端（Windows/macOS）与 Web 宽屏 single 模式：Header 已并入顶部 36px 托盘栏，
  // 这里只留锚点占位，供斜杠/提及菜单按 pane root 查找 data-chat-header-shadow 计算上边界。
  const desktopMergedTitlebar =
    displayMode === 'single' &&
    (usesCustomDesktopTitlebar() || (outerViewport?.interaction.sidebarBehavior ?? 'docked') !== 'overlay')
  const header =
    displayMode === 'single' &&
    (desktopMergedTitlebar ? (
      <div className="absolute top-0 left-0 right-0 z-20 pointer-events-none">
        <div data-chat-header-shadow className="absolute top-0 left-0 right-0 h-8" />
      </div>
    ) : (
      <div className="absolute top-0 left-0 right-0 z-20 pointer-events-none">
        <div className="pointer-events-auto">
          <Header
            onOpenSidebar={onOpenSidebar}
            onToggleRightPanel={onToggleRightPanel}
            onOpenSearch={handleOpenSearch}
            onSplitPane={onSplitPane}
            isPaneFullscreen={isPaneFullscreen}
            onTogglePaneFullscreen={onTogglePaneFullscreen}
          />
        </div>
      </div>
    ))

  // ============================================
  // 欢迎层（home 空态）
  // ============================================
  const handleWelcomeSelectProject = useCallback(
    (path: string) => {
      // 欢迎页主动选项目 = 用户明确的「我要用这个项目」，登记进侧栏。
      // registerDirectory 不写 URL，setCurrentDirectory 会写；先落列表再切目录。
      registerDirectory(path)
      setCurrentDirectory(path)
    },
    [registerDirectory, setCurrentDirectory],
  )
  const handleWelcomeClearProject = useCallback(() => {
    setCurrentDirectory(undefined)
  }, [setCurrentDirectory])
  const handleWelcomeAddProject = useCallback(() => {
    onOpenProject?.()
  }, [onOpenProject])

  /**
   * 移动端从后台返回时补拉 + 反馈。
   *
   * 墓碑机制下切后台会冻结 JS：期间服务端继续产出消息，但 SSE 事件没人消费；
   * 而连接靠心跳仍显示存活、不触发 onReconnected。于是界面停在离开那一刻，
   * 用户要等很久才「一股脑刷新」。这里在回前台时主动补一次，并给出反馈。
   */
  const resume = useResumeRefresh({
    onResume: refreshOnResume,
    enabled: !!routeSessionId,
  })

  /**
   * 「已更新」提示自动消失。
   *
   * 「正在更新」是有意义的持续状态（请求还在进行），但「已更新」是个瞬时
   * 反馈 —— 不清理就会一直挂在输入框里，看起来像坏掉了（实测用户反馈
   * 「不会自动消失」）。
   */
  useEffect(() => {
    if (!resume.updated) return
    const timer = window.setTimeout(resume.clearUpdated, RESUME_UPDATED_HINT_MS)
    return () => window.clearTimeout(timer)
  }, [resume.updated, resume.clearUpdated])

  /**
   * 服务端权威运行状态。
   *
   * `isStreaming` 来自本地消息（刷新后的瞬间全是快照完成态 → false），
   * 这个值来自 SSE 的 `session.active` 与回前台的主动对齐，反映服务端实况。
   * 两者取并集才能消除「快照到手但增量还没推来」那段盲区。
   */
  const sessionStatus = useSessionStatus(routeSessionId ?? null)
  // busy = 正在生成；retry = 正在自动重试（同样属于「这一轮还没结束」）
  const rawServerRunning = sessionStatus?.type === 'busy' || sessionStatus?.type === 'retry'
  /**
   * ⚠️ 不能把 `/session/active` 的原始结果直接下发给渲染层。
   *
   * 该接口会残留已结束的会话（实测：一个 `succeeded`、`time.idle` 早 10 分钟
   * 的会话仍被报成 running）。渲染层拿它做 `isTurnSettled` 的权威判据时，
   * 折叠块永远不收、header 一直「Working for …」—— 而正文其实早就写完了。
   *
   * `sessionRunning` 已经用「末条 assistant 是否定稿」把这个残留过滤掉了，
   * 这里与它保持一致，避免同一屏上出现「正文已结束 + 状态还在跑」的分裂。
   */
  /**
   * 手动压缩期间不把「乐观 busy」当成「最后一轮还在生成」。
   *
   * 压缩是后台任务:`/compact` 会 applyOptimisticBusy 让停止按钮/侧栏立刻有反馈,
   * 但消息流拿 serverRunning 判断「这一轮是否还在跑」,会把刚结束的最后一轮重新
   * 翻成「处理中」。真正在跑的轮次仍由末条 assistant 的 live 工作兜住
   * (assistantHasLiveWork / sessionIsStreaming),这里只摘掉压缩带来的假 busy。
   */
  const serverRunning = sessionRunning && rawServerRunning && !compactionRunning

  const workStatusGutterPx = workStatusPanelVisible ? WORK_STATUS_RESERVED_WIDTH : 0

  const chatContent = (
    <div ref={setChatContentRef} className="flex-1 relative overflow-hidden flex flex-col min-h-0">
      <ChatSearchBar
        key={routeSessionId ?? 'home'}
        open={searchOpen}
        onOpenChange={handleSearchOpenChange}
        messages={chatPageViewModel.visibleMessages}
        chatAreaRef={chatAreaRef}
        isActivePane={isFocused || displayMode === 'single'}
        sessionId={routeSessionId}
      />
      <div key={activeServerId} className={`absolute inset-0 ${hostSlide}`}>
        <InlineToolRequestContext.Provider value={inlineToolRequestCtx}>
          <ErrorBoundary scope="chat" onOpenSettings={onOpenSettings} resetKeys={[routeSessionId]}>
            {chatAreaMountKey == null ? (
              <div className="h-full flex items-center justify-center" style={{ paddingRight: workStatusGutterPx }}>
                <div className="session-loading-indicator">
                  <LoadingState />
                </div>
              </div>
            ) : canonicalProjectionPreview ? (
              <div
                className="h-full overflow-y-auto"
                style={{ paddingRight: workStatusGutterPx }}
                data-testid="canonical-projection-scroll"
              >
                <div className="mx-auto h-full w-full max-w-3xl px-4 py-4">
                  <CanonicalProjectionView sessionKey={routeSessionId} virtualized />
                </div>
              </div>
            ) : (
              <ChatArea
                key={chatAreaMountKey}
                ref={chatAreaRef}
                messages={renderedMessages}
                visibleMessageEntries={chatPageViewModel.visibleMessageEntries}
                visibleMessages={chatPageViewModel.visibleMessages}
                forkTargetIdMap={chatPageViewModel.forkTargetIdMap}
                turnDurationMap={chatPageViewModel.turnDurationMap}
                turnLatestAssistantIds={chatPageViewModel.turnLatestAssistantIds}
                sessionId={routeSessionId}
                isStreaming={sessionRunning}
                serverRunning={serverRunning}
                allowStreamingLayoutAnimation={false}
                loadState={renderedLoadState}
                loadError={loadError}
                connectionError={connectionError}
                onOpenSettings={onOpenSettings}
                onReloadSession={reloadSession}
                hasMoreHistory={hasMoreHistory}
                hasTrimmedHistory={hasTrimmedHistory}
                compactedAt={compactedAt}
                compactions={compactions}
                compactionRunning={compactionRunning}
                compactionDelta={compactionDelta}
                onLoadMore={loadMoreHistory}
                onHydrateTurn={hydrateTurn}
                onUndo={id => void handleUndoRequested(id)}
                onFork={handleForkMessage}
                canUndo={canUndo}
                registerMessage={registerMessage}
                retryStatus={retryStatus}
                bottomPadding={inputBoxHeight}
                rightPadding={workStatusGutterPx}
                onVisibleMessageIdsChange={setVisibleMessageIdsStable}
                onAtBottomChange={setIsAtBottom}
                inlinePermissions={inlineToolRequests ? inlinePermissionEntries : EMPTY_INLINE_PERMISSIONS}
                inlineQuestions={inlineToolRequests ? inlineQuestionEntries : EMPTY_INLINE_QUESTIONS}
              />
            )}
          </ErrorBoundary>
        </InlineToolRequestContext.Provider>
      </div>

      {/* 左侧对话列覆盖层：大纲索引、输入区与宽度拖拽手柄随工作状态面板让出右侧空间，
          但外层 ChatArea 滚动容器保持 100% 宽度，使主滚动条始终留在主区最右侧 */}
      <div
        ref={setChatColumnRef}
        className="pointer-events-none absolute inset-y-0 left-0 motion-reduce:transition-none"
        style={{
          right: workStatusGutterPx,
          transition: `right ${WORK_STATUS_PANEL_TRANSITION_MS}ms ${WORK_STATUS_PANEL_TRANSITION_EASING}`,
        }}
      >
        <OutlineIndex
          sourceEntries={resolvedOutlineSourceEntries}
          ownerByMessageId={chatPageViewModel.outlineOwnerByMessageId}
          visibleMessageIds={visibleMessageIds}
          currentHighlightEnabled={outlineCurrentHighlight}
          onScrollToMessageId={handleOutlineScrollToMessage}
        />

        <PaneInputDock
          dockOverlayOpen={
            !inlineToolRequests &&
            ((pendingPermissionRequests.length > 0 && !permissionCollapsed) ||
              (pendingPermissionRequests.length === 0 && pendingQuestionRequests.length > 0 && !questionCollapsed))
          }
          dockOverlay={
            !inlineToolRequests && pendingPermissionRequests.length > 0 ? (
              <PermissionDialog
                key={pendingPermissionRequests[0].id}
                request={pendingPermissionRequests[0]}
                onReply={reply =>
                  handlePermissionReply(
                    pendingPermissionRequests[0].id,
                    reply,
                    effectiveDirectory,
                    pendingPermissionRequests[0].sessionID,
                  )
                }
                queueLength={pendingPermissionRequests.length}
                isReplying={isReplying}
                currentSessionId={routeSessionId}
                collapsed={permissionCollapsed}
                onCollapsedChange={setPermissionCollapsed}
              />
            ) : !inlineToolRequests && pendingPermissionRequests.length === 0 && pendingQuestionRequests.length > 0 ? (
              <QuestionDialog
                key={pendingQuestionRequests[0].id}
                request={pendingQuestionRequests[0]}
                onReply={answers => handleQuestionReply(pendingQuestionRequests[0].id, answers, effectiveDirectory)}
                onReject={() => handleQuestionReject(pendingQuestionRequests[0].id, effectiveDirectory)}
                queueLength={pendingQuestionRequests.length}
                isReplying={isReplying}
                collapsed={questionCollapsed}
                onCollapsedChange={setQuestionCollapsed}
              />
            ) : undefined
          }
          topAccessory={
            <>
              {supportsPermissionManager && (
                <PermissionManagerDock
                  open={permissionManagerOpen}
                  serverId={paneServerId}
                  onClose={() => setPermissionManagerOpen(false)}
                  onPolicyChange={handlePermissionPolicyChange}
                />
              )}
              <MessageSelectionBar sessionId={routeSessionId} messages={messages} />
              <BackgroundShellsStrip
                sessionId={routeSessionId}
                directory={effectiveDirectory}
                serverId={paneServerId}
              />
              {!inlineToolRequests && pendingPermissionRequests.length > 0 && permissionCollapsed ? (
                <button
                  type="button"
                  onClick={() => setPermissionCollapsed(false)}
                  className="pointer-events-auto flex min-h-11 w-full min-w-0 items-center gap-2 rounded-composer-dock border border-edge-muted/90 bg-bg-000/80 px-3.5 py-2 text-left shadow-inset-raised transition-colors duration-150 hover:bg-hover active:bg-selected"
                >
                  <PermissionListIcon size={13} className="shrink-0 text-warning-100" />
                  <span className="min-w-0 flex-1 truncate text-ui-caption font-medium text-text-200">
                    {t('chat:permissionDialog.permission', {
                      permission: pendingPermissionRequests[0].permission,
                    })}
                  </span>
                  {pendingPermissionRequests.length > 1 && (
                    <span className="shrink-0 rounded-md bg-bg-200 px-1.5 py-0.5 text-ui-xs text-text-400 tabular-nums">
                      +{pendingPermissionRequests.length - 1}
                    </span>
                  )}
                  <ChevronUpIcon size={13} className="shrink-0 text-text-400" />
                </button>
              ) : !inlineToolRequests &&
                pendingPermissionRequests.length === 0 &&
                pendingQuestionRequests.length > 0 &&
                questionCollapsed ? (
                <button
                  type="button"
                  onClick={() => setQuestionCollapsed(false)}
                  className="pointer-events-auto flex min-h-11 w-full min-w-0 items-center gap-2 rounded-composer-dock border border-edge-muted/90 bg-bg-000/80 px-3.5 py-2 text-left shadow-inset-raised transition-colors duration-150 hover:bg-hover active:bg-selected"
                >
                  <QuestionIcon size={13} className="shrink-0 text-info-100" />
                  <span className="shrink-0 text-ui-caption font-medium text-text-200">
                    {t('chat:questionDialog.title')}
                  </span>
                  {pendingQuestionRequests[0]?.questions?.[0]?.question && (
                    <span className="min-w-0 flex-1 truncate text-ui-caption text-text-400">
                      {pendingQuestionRequests[0].questions[0].question}
                    </span>
                  )}
                  {pendingQuestionRequests.length > 1 && (
                    <span className="shrink-0 rounded-md bg-bg-200 px-1.5 py-0.5 text-ui-xs text-text-400 tabular-nums">
                      +{pendingQuestionRequests.length - 1}
                    </span>
                  )}
                  <ChevronUpIcon size={13} className="ml-auto shrink-0 text-text-400" />
                </button>
              ) : visibleQueuedInbox && visibleQueuedInbox.length > 0 ? (
                <QueuedInboxBar
                  items={visibleQueuedInbox}
                  onCancel={handleCancelQueued}
                  onPromote={id => void handlePromoteQueued(id, { agent: selectedAgent, variant: selectedVariant })}
                  onEdit={item => {
                    // 编辑排队消息：取消原排队项并把文本放回输入框（mcode 同样走这条路径）。
                    handleCancelQueued(item.id)
                    if (routeSessionId) {
                      window.dispatchEvent(
                        new CustomEvent('occ:insert-draft', {
                          detail: { sessionId: routeSessionId, text: item.text },
                        }),
                      )
                    }
                  }}
                  onReorder={(fromId, toId) => {
                    if (!routeSessionId) return
                    messageStore.reorderQueuedInbox(routeSessionId, fromId, toId)
                    if (getHarnessId(paneServerId) === 'mcode') {
                      const ordered = messageStore.getSessionState(routeSessionId)?.queuedInbox?.map(i => i.id) ?? []
                      void nativeReorderMcodeQueue(
                        paneServerId,
                        sessionKeyToSessionId(routeSessionId),
                        ordered,
                      ).catch(() => {})
                    }
                  }}
                />
              ) : sessionGoal || hasActiveTimelineTask ? (
                <div className="flex w-full min-w-0 flex-col gap-1.5">
                  {hasActiveTimelineTask && (
                    <TimelineActiveBar
                      state={sessionTimeline}
                      open={timelinePanelOpen}
                      onToggle={toggleTimelinePanel}
                    />
                  )}
                  {sessionGoal && <GoalBar goal={sessionGoal} onCommand={handleCommand} />}
                </div>
              ) : undefined}
            </>
          }
          inputBoxWrapperRef={inputBoxWrapperRef}
          hostSlideSwitching={hostSlideState.switching}
          showCompactShell={showCompactShell}
          showWelcome={showWelcome}
          welcomeHeroActive={showWelcome && !inputPopupOpen}
          chatContentHeight={chatContentHeight}
          inputBoxHeight={inputBoxHeight}
          showCancelHint={showCancelHint}
          fullAutoHint={fullAutoHint}
          isSubtaskPane={isSubtaskPane}
          welcomeDirectory={effectiveDirectory || ''}
          onWelcomeSelectProject={handleWelcomeSelectProject}
          onWelcomeClearProject={handleWelcomeClearProject}
          onWelcomeAddProject={handleWelcomeAddProject}
          inputBoxProps={{
            paneId,
            onInputPopupOpenChange: setInputPopupOpen,
            onSend: handleSendWithPlan,
            hasQueuedMessages: (visibleQueuedInbox?.length ?? 0) > 0,
            onPromoteQueued: () => handlePromoteQueued(undefined, { agent: selectedAgent, variant: selectedVariant }),
            onAbort: handleAbort,
            onCommand: handleCommand,
            disabled: inputDisabled,
            isStreaming,
            agents,
            selectedAgent,
            variants: currentModel?.variants ?? [],
            selectedVariant,
            onVariantChange: handleVariantChange,
            fileCapabilities,
            models: selectableModels,
            selectedModelKey,
            onModelChange: handleModelChange,
            modelsLoading,
            modelsError: modelsError ? modelsError.message : null,
            allModelsHidden: models.length > 0 && selectableModels.length === 0,
            onShowAllModels: () => {
              for (const name of hiddenProviderNames) modelVisibilityStore.setProviderVisible(name, true, paneServerId)
              modelVisibilityStore.setManyVisible(models, true, paneServerId)
            },
            onRefreshModels: () => refreshModels(paneServerId),
            modelSelectorRef,
            rootPath: effectiveDirectory,
            sessionId: routeSessionId,
            contextLimit: contextLimit ?? 0,
            modelOutputLimit: currentModel?.outputLimit ?? 0,
            showPlanMode: mcodePlanAvailable,
            planMode: planModeActive,
            planModeArmed: planIntent !== null,
            onTogglePlanMode: handleTogglePlanMode,
            serverId: paneServerId,
            harnessOptions: hostHarnessOptions,
            onHarnessChange: handleHarnessChange,
            showPermissionManager: supportsPermissionManager,
            permissionManagerOpen,
            permissionMode,
            onTogglePermissionManager: () => setPermissionManagerOpen(prev => !prev),
            revertedText: revertedMessage?.text,
            revertedMessageId: inputRestoreContent?.messageId,
            revertedAttachments: revertedMessage?.attachments,
            canRedo,
            revertSteps: redoSteps,
            onRedo: handleRedoWithAnimation,
            onRedoAll: handleRedoAll,
            onClearRevert: clearRevert,
            onRetryUndo: handleRetryUndo,
            onCancelUndo: handleCancelUndo,
            registerInputBox,
            isAtBottom,
            onScrollToBottom: handleScrollToBottom,
            onScrollToMessage: handleOutlineScrollToMessage,
            heavyContent: heavyWarning,
            // 回前台补拉的实时状态:替代原先消息区顶部的浮层提示,改由输入框展示
            resumeStatus: resume.refreshing ? 'refreshing' : resume.updated ? 'updated' : 'idle',
          }}
        />

        {/* 内容列宽拖拽手柄：只在非紧凑视图启用，两条手柄对称加宽 */}
        <ChatWidthControls container={chatColumnEl} publishTarget={chatContentEl} enabled={!showCompactShell} />
      </div>

      {!showCompactShell && (
        <WorkStatusPanel
          sessionId={routeSessionId}
          directory={effectiveDirectory}
          serverId={paneServerId}
          contextLimit={contextLimit ?? 0}
          visible={workStatusVisible}
          onScrollToMessage={handleOutlineScrollToMessage}
          onCompact={handleCompactFromPanel}
        />
      )}
    </div>
  )

  const content = (
    <SessionNavigationContext.Provider value={navigationCtx}>
      <div
        ref={paneRootRef}
        data-chat-pane-root="true"
        data-pane-id={paneId}
        className={
          showCompactShell
            ? `relative h-full flex flex-col overflow-hidden transition-colors duration-200 ${
                isFocused ? 'bg-background' : 'bg-background/95'
              }`
            : 'relative h-full flex flex-col overflow-hidden bg-background'
        }
        onClick={handlePaneFocus}
        // 分屏 pane 的 PaneHeader 是常规流内元素，已经占据真实行高。
        // --chat-header-height 是给「绝对覆盖式 Header」预留空间用的（消息区
        // paddingTop、工作状态卡片上边距、右面板下移都读它）。分屏下若不置零，
        // 这些消费方会再让出一份顶栏高度，顶栏被顶出可视区、消息区顶部出现重叠。
        // 在这里局部覆盖，只影响本 pane 子树，不影响主视图与其它 pane。
        style={
          {
            ...(showCompactShell ? { '--chat-header-height': '0px' } : {}),
            ...(inputBoxHeight > 0 ? { '--chat-input-dock-height': `${Math.round(inputBoxHeight)}px` } : {}),
          } as React.CSSProperties
        }
      >
        {showCompactShell && (
          <PaneHeader
            paneId={paneId}
            sessionId={routeSessionId}
            isFocused={isFocused}
            paneCount={paneCount}
            showSidebarButton={showSidebarButton}
            onOpenSidebar={onOpenSidebar}
            onToggleRightPanel={onToggleRightPanel}
            onOpenSearch={handleOpenSearch}
            canSplitPane={splitPaneEnabled}
            isPaneFullscreen={isPaneFullscreen}
            onTogglePaneFullscreen={onTogglePaneFullscreen}
            alignHeaderWithSidebar={alignHeaderWithSidebar}
            onFocus={handlePaneFocus}
          />
        )}
        {/* 顶栏横跨整个 pane 宽度（含工作状态卡片上方），卡片因此落在顶栏下方，
            而不是与顶栏并排。Header 自身是 absolute 覆盖式布局，所以这里只作占位锚点。 */}
        {header}
        {/* 工作状态卡片是对话列的兄弟节点，不是浮层：它占自己的宽度把对话挤窄。
            data-chat-area 标记的这一层宽度不受卡片显隐影响，供可见性测量使用。
            右侧浮层工具面板滑入时（--right-drawer-width），整行让出面板宽度：
            对话与工作状态卡片都随之左移，既不盖住卡片，顶栏（absolute 覆盖式）
            也保持全宽不动。 */}
        <div
          ref={workStatusRowRef}
          data-chat-area="true"
          className="flex flex-1 min-h-0 min-w-0 overflow-hidden transition-[padding] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)]"
          style={{ paddingRight: 'var(--right-drawer-width, 0px)' }}
        >
          {chatContent}
        </div>
        <PaneDropOverlay ref={overlayRef} />
        <FolderProjectDropOverlay active={isFolderDropActive} />
        <ConfirmDialog
          isOpen={rewindConfirm !== null}
          onClose={() => setRewindConfirm(null)}
          onConfirm={() => {
            const target = rewindConfirm
            setRewindConfirm(null)
            if (target) void handleUndoWithAnimation(target.messageID)
          }}
          title={t('rewindConfirm.title', { defaultValue: '回退到这条消息之前？' })}
          description={t('rewindConfirm.description', {
            defaultValue: '将回退 {{turns}} 轮对话{{files}}，并恢复对应轮次的文件改动。',
            turns: rewindConfirm?.turnCount ?? 0,
            files:
              rewindConfirm && rewindConfirm.fileCount > 0
                ? t('rewindConfirm.files', { count: rewindConfirm.fileCount })
                : '',
          })}
          confirmText={t('rewindConfirm.confirm', { defaultValue: '回退' })}
          variant="warning"
        />
      </div>
    </SessionNavigationContext.Provider>
  )

  // Always wrap with ChatViewportProvider to keep the React tree structure stable
  // across fullscreen toggles. Only the value changes — compact pane vs full viewport.
  // Split shell keeps compact presentation, but must inherit the input-dock setting
  // from the outer viewport (previously hardcoded false, so PC split never collapsed).
  const viewportValue = useMemo((): ChatViewportValue => {
    if (!showCompactShell) return outerViewport ?? PANE_VIEWPORT
    const enableCollapsedInputDock = outerViewport?.interaction.enableCollapsedInputDock ?? false
    if (enableCollapsedInputDock === PANE_VIEWPORT.interaction.enableCollapsedInputDock) {
      return PANE_VIEWPORT
    }
    return {
      ...PANE_VIEWPORT,
      interaction: {
        ...PANE_VIEWPORT.interaction,
        enableCollapsedInputDock,
      },
    }
  }, [showCompactShell, outerViewport])

  return <ChatViewportProvider value={viewportValue}>{content}</ChatViewportProvider>
})
