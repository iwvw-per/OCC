import { useCallback, useMemo, useState, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { DESKTOP_TITLEBAR_HEIGHT } from '../../../constants/desktopWindow'
import { FolderRecentList, type FolderRecentProject } from './FolderRecentList'
import { HostQuickSwitcher } from './HostQuickSwitcher'
import { HostMetricsBar } from './HostMetricsBar'
import { SyncStatusIcon } from './SyncStatusRow'
import { syncNow } from '../../../api/preferencesSyncEngine'
import { hapticTap } from '../../../utils/haptics'
import { SessionSortMenu } from './SessionSortMenu'
import { SidebarUpdateBadge } from './SidebarUpdateBadge'
import { useServerStore } from '../../../hooks/useServerStore'
import { serverStore } from '../../../store/serverStore'
import { useHostSlideState } from './hostSwitchDirection'
import { ConfirmDialog, IconButton, NativeTooltip, Spinner } from '../../../components/ui'
import { SidebarFooter } from './SidebarFooter'
import {
  SidebarCloseIcon,
  SidebarOpenIcon,
  PlusIcon,
  NewChatIcon,
  TrashIcon,
  SearchIcon,
  CloseIcon,
  AppWindowIcon,
  ManageSessionsIcon,
  CollapseAllIcon,
  ExpandAllIcon,
  FolderMinusIcon,
  CheckIcon,
  ServerIcon,
} from '../../../components/Icons'
import { useDirectory, useKeybindingLabel } from '../../../hooks'
import { useSessionContext } from '../../../contexts/useSessionContext'
import { useLayoutSelector, childSessionStore } from '../../../store'
import { useBusySessions, usePendingRequestsList } from '../../../store/activeSessionStore'
import { WaitingOnYouSection } from './WaitingOnYouSection'
import { notificationStore, useNotifications } from '../../../store/notificationStore'
import { pinnedSessionsStore } from '../../../store/pinnedSessionsStore'
import {
  updateSession,
  deleteSession as apiDeleteSession,
  type ApiSession,
} from '../../../api'
import { isSameDirectory } from '../../../utils'
import { makeSessionKey, splitSessionKey } from '../../../utils/sessionKey'
import { uiErrorHandler } from '../../../utils'
import { useSessionSelection as useSessionSelection2 } from './useSessionSelection'
import { resolveSavedProjectPaths, useProjectGroups, type ProjectItem } from './useProjectGroups'
import { useMissingSessionFetch } from './useMissingSessionFetch'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'

// 侧边栏设计模式：
// - 按钮结构统一，不因 expanded/collapsed 改变 DOM
// - 按钮内容使用 -translate-x-2 让图标在收起时居中
// - 文字用 opacity 过渡，不改变布局
// - 收起宽度 49px，展开宽度 288px

interface SidePanelProps {
  /**
   * 新建会话。可传入目标服务器与目录（项目行的「新对话」按钮）：
   * 不传时沿用当前焦点服务器；传入时切到该服务器，避免点 A 项目的按钮
   * 却因焦点服务器是 B 而跳到 B。
   */
  onNewSession: (target?: { serverId?: string; directory?: string }) => void
  onSelectSession: (session: ApiSession) => void
  onCloseMobile?: () => void
  selectedSessionId: string | null
  onAddProject: () => void
  onOpenAutomations?: () => void
  isMobile?: boolean
  isExpanded?: boolean
  onToggleSidebar: () => void
  contextLimit?: number
  onOpenSettings?: () => void
  /** 桌面端标题栏已承载 logo 与开关：隐藏顶部 header 行 */
  hideHeader?: boolean
  /**
   * 顶栏自定义内容：传入时用它整行替换默认 header（折叠按钮 + Logo）。
   *
   * 用于让网页端与桌面端共用同一排导航控件（DesktopNavControls）——
   * 两端各写一套按钮必然在尺寸/间距/hover 上逐渐分叉。
   */
  headerContent?: ReactNode
  /**
   * 打开「关于」页。更新徽标点击后跳这里，那里才有重装 / 重启等完整操作。
   * 不传则不渲染徽标。
   */
  onOpenAbout?: () => void
}

/**
 * 侧栏搜索输入框(自持草稿 + 防抖提交)。
 *
 * `search` 存在顶层 SessionContext,而 Provider 包着整棵应用。若每次按键都
 * `setSearch`,Provider value 每帧变化 → 侧栏 23 个文件夹 section 及全部会话行
 * 一起重渲染,输入明显卡顿。这里把「即时文本」留在组件本地,防抖 180ms 后才提交
 * 到 context:只有用户暂歇时才触发一次列表过滤,输入本身始终跟手。
 */
export function SidebarSearchInput({
  value,
  onCommit,
  isLoading,
  inputRef,
  placeholder,
  searchingLabel,
  clearLabel,
}: {
  value: string
  onCommit: (next: string) => void
  isLoading: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  placeholder: string
  searchingLabel: string
  clearLabel: string
}) {
  const [draft, setDraft] = useState(value)
  const timerRef = useRef<number | null>(null)
  // 最新草稿 / 外部值的镜像:卸载补交时不依赖闭包即可读到最新值
  const draftRef = useRef(draft)
  draftRef.current = draft
  const valueRef = useRef(value)
  valueRef.current = value

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  // 外部值变化(清空、同步、切服务器等)时对齐草稿
  useEffect(() => {
    // 外部更新到来时同时取消尚未提交的防抖,否则那个迟到的 onCommit 会把外部值顶回去
    clearTimer()
    setDraft(value)
  }, [value])

  // 卸载时补交尚未提交的输入:输入框在收起侧栏时会卸载;若只清掉定时器,
  // 最后 180ms 内打的字会被静默丢弃(旧实现每次按键即提交,没有这个窗口)。
  useEffect(
    () => () => {
      const hadPending = timerRef.current !== null
      clearTimer()
      if (hadPending && draftRef.current !== valueRef.current) onCommit(draftRef.current)
    },
    // 仅卸载时执行;最新值经 ref 读取,onCommit(setSearch)身份稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const commit = (next: string) => {
    setDraft(next)
    clearTimer()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      onCommit(next)
    }, 180)
  }

  const clear = () => {
    clearTimer()
    setDraft('')
    onCommit('')
  }

  return (
    <>
      <input
        ref={inputRef}
        type="text"
        name="sidebar-chat-search"
        value={draft}
        onChange={e => commit(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="h-full w-full appearance-none rounded-lg border-0 bg-transparent pl-[33px] pr-[26px] text-ui-sm text-text-100 shadow-none outline-none ring-0 placeholder:text-text-400"
      />
      {draft && isLoading ? (
        <span
          className="absolute right-[6px] top-1/2 flex size-[14px] -translate-y-1/2 items-center justify-center"
          aria-label={searchingLabel}
        >
          <Spinner size="xs" tone="accent" variant="spark" />
        </span>
      ) : (
        draft && (
          <button
            type="button"
            onClick={clear}
            data-compact
            className="absolute right-[6px] top-1/2 flex size-[14px] -translate-y-1/2 items-center justify-center text-text-400 hover:text-text-100"
            aria-label={clearLabel}
          >
            <CloseIcon size={14} />
          </button>
        )
      )}
    </>
  )
}

export function SidePanel({
  onNewSession,
  onSelectSession,
  onCloseMobile,
  selectedSessionId,
  onAddProject,
  onOpenAutomations,
  isMobile = false,
  isExpanded = true,
  onToggleSidebar,
  contextLimit = 0,
  onOpenSettings,
  hideHeader = false,
  headerContent,
  onOpenAbout,
}: SidePanelProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { currentDirectory, setCurrentDirectory, removeDirectory, reorderDirectories, pathInfo } = useDirectory()
  const selectedSessionIdRef = useRef(selectedSessionId)
  const onNewSessionRef = useRef(onNewSession)
  useEffect(() => {
    selectedSessionIdRef.current = selectedSessionId
    onNewSessionRef.current = onNewSession
  }, [selectedSessionId, onNewSession])
  // 项目 tab 数据源 = 活动服务器（per-server 存储）里用户显式保存的项目。
  // 不做服务器侧自动发现：项目列表完全由同步的 saved-directories 决定，
  // 这样多端看到的是同一份，用户不必在每台设备上重复隐藏噪音目录。
  const { servers, activeServer } = useServerStore()
  const activeServerId = activeServer?.id ?? 'local'
  const activeHostStorageId = serverStore.getHostStorageServerId(activeServerId)
  const activeHostKey = serverStore.getHostKey(activeServerId)
  const activeHostName = serverStore.getHostDisplayName(activeServerId)
  const hostServerIds = useMemo(
    () => serverStore.getHostServerIds(activeServerId, { enabledOnly: true }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [servers, activeServerId],
  )
  // 切换主机时项目列表按方位平移：目标主机在切换条中更靠右则从右滑入，否则从左。
  const hostKeys = useMemo(() => {
    const keys: string[] = []
    for (const server of servers) {
      const key = serverStore.getHostKey(server.id)
      if (!keys.includes(key)) keys.push(key)
    }
    return keys
  }, [servers])
  const hostSlide = useHostSlideState(hostKeys, activeHostKey).className
  const sidebarChildSessions = useLayoutSelector(s => s.sidebarChildSessions)
  // all = 始终列出全部子会话；active = 只列活跃/正在查看；off = 不额外列出
  const showAllChildSessions = sidebarChildSessions === 'all'
  const showActiveChildSessions = sidebarChildSessions !== 'off'
  const selection = useSessionSelection2()
  const {
    isEditMode,
    selectedSessionIds,
    selectedProjectIds,
    toggleSessionSelection,
    toggleProjectSelection,
    enterEditMode,
    rootRef: selectionRootRef,
    exitEditMode,
    clearSessionSelection,
    clearProjectSelection,
  } = selection
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pendingFocusSearchRef = useRef(false)
  // 批量删除确认弹窗
  const [batchDeleteSessionConfirm, setBatchDeleteSessionConfirm] = useState(false)
  const [batchRemoveProjectConfirm, setBatchRemoveProjectConfirm] = useState(false)
  const [isBatchDeleting, setIsBatchDeleting] = useState(false)

  const showLabels = isExpanded || isMobile
  const newChatShortcut = useKeybindingLabel('newSession')

  // 底部主机资源条一旦显示过就保持挂载，折叠侧栏时只隐藏它。
  // 否则每次展开都会重新挂载 HostMetricsBar：重建 WebSocket 订阅、重拉 REST
  // 与实例列表，表现为「折叠/展开一次就重新加载一次」。
  // 用「渲染期调整状态」而不是 useEffect：后者在 effect 内同步 setState 会多触发一轮
  // 级联渲染（且被 react-hooks/set-state-in-effect 告警）。
  const [hostBarMounted, setHostBarMounted] = useState(showLabels)
  if (showLabels && !hostBarMounted) {
    setHostBarMounted(true)
  }

  // 收起态点搜索：展开后再聚焦输入框
  useEffect(() => {
    if (!showLabels) return

    if (pendingFocusSearchRef.current) {
      pendingFocusSearchRef.current = false
      const frameId = requestAnimationFrame(() => {
        searchInputRef.current?.focus()
      })
      return () => cancelAnimationFrame(frameId)
    }
  }, [showLabels])

  // Active sessions
  const busySessions = useBusySessions()
  const pendingRequestList = usePendingRequestsList()
  useSyncExternalStore(
    childSessionStore.subscribe.bind(childSessionStore),
    childSessionStore.getVersion,
    childSessionStore.getVersion,
  )
  // Notification history
  const notifications = useNotifications()

  const { sessions, search, setSearch, refresh, isLoading } = useSessionContext()

  const pinnedEntries = useSyncExternalStore(
    pinnedSessionsStore.subscribe,
    pinnedSessionsStore.getSnapshot,
    pinnedSessionsStore.getSnapshot,
  )
  // 补全不在当前列表里的会话（忙碌/通知/置顶/选中），返回 sessionId → ApiSession
  const { sessionLookup } = useMissingSessionFetch({
    sessions,
    busy: busySessions,
    notifications,
    pinned: pinnedEntries,
    selectedSessionId,
    currentDirectory,
  })

  const resolvedPinnedSessions = useMemo(
    () =>
      pinnedEntries
        .map(entry => sessionLookup.get(entry.sessionId))
        .filter((session): session is ApiSession => Boolean(session)),
    [pinnedEntries, sessionLookup],
  )
  // 当前 lookup 里没有的置顶：灰色展示，始终可取消
  const unavailablePinnedEntries = useMemo(
    () => pinnedEntries.filter(entry => !sessionLookup.has(entry.sessionId)),
    [pinnedEntries, sessionLookup],
  )

  // ---- 子 session 展示数据 ----
  const rootSessionIds = useMemo(() => new Set(sessions.map(s => s.id)), [sessions])

  const findParentId = useCallback(
    (id: string) => {
      // 输入可能是复合 key（serverId::sessionId）或原始 id；返回「原始 parentID」
      // （sessions/sessionLookup 以原始 id 存；childSessionStore 以复合 key 存）
      const { serverId, sessionId } = splitSessionKey(id)
      const s = sessionLookup.get(sessionId)
      if (s?.parentID) return s.parentID
      const childInfo = childSessionStore.getSessionInfo(id.includes('::') ? id : makeSessionKey(serverId, id))
      return childInfo ? splitSessionKey(childInfo.parentID).sessionId : undefined
    },
    [sessionLookup],
  )

  // all → 拉 /children 全量：选中的 root 或选中子 session 时保持其父展开
  const expandedChildSessionIds = useMemo(() => {
    if (search || !showAllChildSessions || !selectedSessionId) return undefined
    // 选中子 session → 展开其父；否则（root）展开自身，交给 SessionChildrenSlot
    // 走 fetchAll 拉 /children。不能依赖 childSessionStore 的内存注册来判断——
    // 历史子会话（本客户端连接之前创建）不在注册表里，按注册判断会永远不展开，
    // 「显示全部子会话」形同无效。
    const pid = findParentId(selectedSessionId)
    if (pid) return new Set([pid])
    return new Set([splitSessionKey(selectedSessionId).sessionId])
  }, [search, showAllChildSessions, selectedSessionId, findParentId])

  // active → 只挂活跃的 + 选中的子 session；off → 只挂选中的那个
  const inlineChildSessions = useMemo(() => {
    if (search) return undefined
    const map = new Map<string, ApiSession[]>()
    const add = (parentId: string, session: ApiSession) => {
      if (expandedChildSessionIds?.has(parentId)) return
      let arr = map.get(parentId)
      if (!arr) {
        arr = []
        map.set(parentId, arr)
      }
      if (!arr.some(s => s.id === session.id)) arr.push(session)
    }
    if (showActiveChildSessions) {
      for (const entry of busySessions) {
        const pid = findParentId(entry.sessionId)
        // 父可能在其它服务器的会话列表里，因此放宽为「只要解析出父 id 就挂上」，
        // 不再要求父在 rootSessionIds（那只是当前服务器的列表）
        if (pid) {
          const rawId = splitSessionKey(entry.sessionId).sessionId
          // sessionLookup 只含 active 服务器会话；其他服务器的子 session 用 entry 构造
          const s =
            sessionLookup.get(rawId) ??
            (entry.title || entry.directory
              ? ({ id: rawId, title: entry.title, directory: entry.directory } as ApiSession)
              : undefined)
          if (s) add(pid, s)
        }
      }
    }
    if (selectedSessionId && !rootSessionIds.has(splitSessionKey(selectedSessionId).sessionId)) {
      // 只挂「当前服务器列表里能确认是父」的，避免把别的服务器的会话误挂上来
      const pid = findParentId(selectedSessionId)
      if (pid && rootSessionIds.has(pid)) {
        const s = sessionLookup.get(splitSessionKey(selectedSessionId).sessionId)
        if (s) add(pid, s)
      }
    }
    return map.size > 0 ? map : undefined
  }, [
    search,
    busySessions,
    selectedSessionId,
    showActiveChildSessions,
    rootSessionIds,
    expandedChildSessionIds,
    sessionLookup,
    findParentId,
  ])

  const projects = useProjectGroups({
    activeServerId,
    storageServerId: activeHostStorageId,
    currentDirectory,
  })
  const {
    folderProjects,
    sortedFolderProjects,
    expandedProjectIds: expandedRecentProjectIds,
    setExpandedProjectIds: setExpandedRecentProjectIds,
    allProjectsCollapsed,
    projectLastUsedAt,
    savedDirectoryPaths,
    hideProjectDirectory,
    expandableProjectIds,
  } = projects

  // 需求 3：点击项目目录/名称不跳转（只展开/收起），只有点击会话才导航。
  // 保持签名兼容 FolderRecentList 的 onSelectProject 调用，但不再 setCurrentDirectory。
  const handleSelectFolderProject = useCallback((_project: ProjectItem) => {}, [])

  // 仅用于 git workspace 内部「工作区文件夹」的拖拽重排（项目行本身不再可拖拽）。
  const handleReorderProjectGroup = useCallback(
    (draggedId: string, targetId: string) => {
      const draggedIdx = folderProjects.findIndex(project => project.id === draggedId)
      const targetIdx = folderProjects.findIndex(project => project.id === targetId)
      if (draggedIdx === -1 || targetIdx === -1 || draggedIdx === targetIdx) return

      // 不展示「全局」文件夹，故不存在全局行拖拽分支
      const draggedReorderPath = folderProjects[draggedIdx].reorderPath
      const targetReorderPath = folderProjects[targetIdx].reorderPath
      if (!draggedReorderPath || !targetReorderPath) return
      reorderDirectories(draggedReorderPath, targetReorderPath)
    },
    [folderProjects, reorderDirectories],
  )

  const handleSelectActive = useCallback(
    (session: ApiSession & { serverId?: string }) => {
      // 只导航，不自动保存目录到项目列表：目录由 URL（?dir=）派生，currentDirectory 自动跟随；
      // 若在此 addDirectory，点一次会话就把项目塞进已保存列表，触发列表重建 + 自动展开级联。
      onSelectSession(session)
      if (window.innerWidth < 768 && onCloseMobile) {
        onCloseMobile()
      }
    },
    [onSelectSession, onCloseMobile],
  )

  const handleRenameFolderSession = useCallback(
    async (session: ApiSession, newTitle: string) => {
      try {
        const sessionServerId = (session as ApiSession & { serverId?: string }).serverId ?? activeServerId
        await updateSession(session.id, { title: newTitle }, session.directory, sessionServerId)
        pinnedSessionsStore.update(session.id, { title: newTitle })
        if (!currentDirectory || isSameDirectory(currentDirectory, session.directory)) {
          await refresh()
        }
      } catch (e) {
        uiErrorHandler('rename session', e)
        // 重新抛出让行内编辑态保持打开，用户可以原地重试
        throw e
      }
    },
    [activeServerId, currentDirectory, refresh],
  )

  const handleDeleteFolderSession = useCallback(
    async (session: ApiSession) => {
      const sessionServerId = (session as ApiSession & { serverId?: string }).serverId ?? activeServerId
      await apiDeleteSession(session.id, session.directory, sessionServerId)
      // 清掉该会话的通知：否则项目行会因孤儿通知一直亮未读点
      notificationStore.removeSessionNotifications(session.id)
      pinnedSessionsStore.unpin(session.id)

      if (!currentDirectory || isSameDirectory(currentDirectory, session.directory)) {
        await refresh()
      }

      const currentSelectedSessionId = selectedSessionIdRef.current
      if (
        currentSelectedSessionId &&
        splitSessionKey(currentSelectedSessionId).sessionId === session.id
      ) {
        onNewSessionRef.current()
      }
    },
    [activeServerId, currentDirectory, refresh],
  )

  // ---- 批量删除 session ----
  const handleBatchDeleteSessions = useCallback(async () => {
    if (selectedSessionIds.size === 0) return
    setIsBatchDeleting(true)

    // 文件夹模式下可能跨目录，需要按 session 逐个调用
    // 普通模式下也用 sessionLookup 获取目录信息
    const ids = Array.from(selectedSessionIds)
    await Promise.allSettled(
      ids.map(async id => {
        try {
          const s = sessionLookup.get(id)
          if (s) {
            await apiDeleteSession(id, s.directory)
          } else {
            await apiDeleteSession(id, currentDirectory)
          }
          notificationStore.removeSessionNotifications(id)
          pinnedSessionsStore.unpin(id)
        } catch (e) {
          uiErrorHandler('batch delete session', e)
        }
      }),
    )

    await refresh()
    const currentSelectedSessionId = selectedSessionIdRef.current
    const needSwitchSession = Boolean(
      currentSelectedSessionId &&
        selectedSessionIds.has(splitSessionKey(currentSelectedSessionId).sessionId),
    )
    clearSessionSelection()
    setBatchDeleteSessionConfirm(false)
    setIsBatchDeleting(false)

    if (needSwitchSession) {
      onNewSessionRef.current()
    }
  }, [
    selectedSessionIds,
    sessionLookup,
    currentDirectory,
    refresh,
    clearSessionSelection,
  ])

  const topFadeRef = useRef<HTMLDivElement>(null)
  const bottomFadeRef = useRef<HTMLDivElement>(null)
  const [pullDistance, setPullDistance] = useState(0)
  const [isPulling, setIsPulling] = useState(false)
  const [isPullRefreshing, setIsPullRefreshing] = useState(false)
  const pullStartYRef = useRef<number | null>(null)
  const pullArmedRef = useRef(false)
  const pullDistRef = useRef(0)

  const handleListTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!isMobile || e.touches.length !== 1) return
      // 触摸滚动侧栏列表时收起搜索输入法（对齐原生 iOS/Android 抽屉体验）
      if (document.activeElement === searchInputRef.current) {
        searchInputRef.current?.blur()
      }
      if (isPullRefreshing) return
      const root = selectionRootRef.current
      const scroller = root?.querySelector<HTMLElement>('.overflow-y-auto') ?? (root?.firstElementChild as HTMLElement | null)
      if (!scroller || scroller.scrollTop > 0) return
      pullStartYRef.current = e.touches[0].clientY
      pullArmedRef.current = false
      pullDistRef.current = 0
      setIsPulling(true)
    },
    [isMobile, isPullRefreshing, selectionRootRef],
  )

  const handleListTouchMove = useCallback((e: React.TouchEvent) => {
    if (pullStartYRef.current === null || e.touches.length !== 1) return
    const raw = e.touches[0].clientY - pullStartYRef.current
    if (raw <= 0) {
      if (pullDistRef.current > 0) {
        pullDistRef.current = 0
        setPullDistance(0)
      }
      return
    }
    const damped = Math.min(60, raw * 0.42)
    pullDistRef.current = damped
    setPullDistance(damped)
    if (damped >= 44 && !pullArmedRef.current) {
      pullArmedRef.current = true
      hapticTap('light')
    } else if (damped < 44 && pullArmedRef.current) {
      pullArmedRef.current = false
    }
  }, [])

  const handleListTouchEnd = useCallback(() => {
    if (pullStartYRef.current === null) return
    const shouldRefresh = pullDistRef.current >= 44
    pullStartYRef.current = null
    pullArmedRef.current = false
    pullDistRef.current = 0
    setIsPulling(false)
    if (!shouldRefresh) {
      setPullDistance(0)
      return
    }
    setIsPullRefreshing(true)
    setPullDistance(36)
    hapticTap('medium')
    const minDelay = new Promise(resolve => setTimeout(resolve, 380))
    void Promise.allSettled([Promise.resolve(refresh()), syncNow(), minDelay]).finally(() => {
      setIsPullRefreshing(false)
      setPullDistance(0)
    })
  }, [refresh])

  // 顶部/底部渐隐只在对应方向仍有可滚动内容时显现，避免列表在顶部/底部静止时把首尾条目压暗
  useEffect(() => {
    const root = selectionRootRef.current
    if (!root) return
    const scroller = root.querySelector<HTMLElement>('.overflow-y-auto') ?? (root.firstElementChild as HTMLElement | null)
    if (!scroller) return

    let lastHasTop: boolean | null = null
    let lastHasBottom: boolean | null = null
    const syncFade = () => {
      const { scrollTop, scrollHeight, clientHeight } = scroller
      const hasTop = scrollTop > 2
      const hasBottom = scrollHeight - clientHeight - scrollTop > 2
      if (hasTop !== lastHasTop) {
        lastHasTop = hasTop
        if (topFadeRef.current) topFadeRef.current.style.opacity = hasTop ? '1' : '0'
        scroller.setAttribute('data-scroll-fade-top', hasTop ? 'true' : 'false')
      }
      if (hasBottom !== lastHasBottom) {
        lastHasBottom = hasBottom
        if (bottomFadeRef.current) bottomFadeRef.current.style.opacity = hasBottom ? '1' : '0'
        scroller.setAttribute('data-scroll-fade-bottom', hasBottom ? 'true' : 'false')
      }
    }

    syncFade()
    scroller.addEventListener('scroll', syncFade, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncFade) : null
    ro?.observe(scroller)
    if (scroller.firstElementChild) ro?.observe(scroller.firstElementChild)
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(syncFade) : null
    mo?.observe(scroller, { childList: true, subtree: true })

    return () => {
      scroller.removeEventListener('scroll', syncFade)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [activeServerId, selectionRootRef, showLabels, sortedFolderProjects.length])

  // ---- 批量移除项目 ----
  const handleBatchRemoveProjects = useCallback(() => {
    if (selectedProjectIds.size === 0) return
    for (const projectId of selectedProjectIds) {
      const project = folderProjects.find(item => item.id === projectId)
      if (!project) continue
      const targets = resolveSavedProjectPaths(project, savedDirectoryPaths)
      let removed = false
      for (const directory of targets) {
        removeDirectory(directory)
        removed = true
      }
      // 派生项目（服务器当前 worktree 或当前目录）不在已保存列表里，或与服务器默认 worktree 重合：
      // 必须同步持久隐藏，否则从 savedDirectories 删掉后下一帧立刻又会被 serverCurrentProject 顶回第一行。
      const isServerWorktree = Boolean(project.worktree && isSameDirectory(project.worktree, pathInfo?.worktree))
      if ((!removed || isServerWorktree) && project.worktree) hideProjectDirectory(project.worktree)
      if (currentDirectory && project.worktree && isSameDirectory(currentDirectory, project.worktree)) {
        setCurrentDirectory(undefined)
      }
    }
    clearProjectSelection()
    setBatchRemoveProjectConfirm(false)
  }, [
    folderProjects,
    savedDirectoryPaths,
    selectedProjectIds,
    removeDirectory,
    clearProjectSelection,
    hideProjectDirectory,
    pathInfo?.worktree,
    currentDirectory,
    setCurrentDirectory,
  ])

  // 单个项目移除：二次点击防误触（按钮层），这里直接执行。
  //
  // 两种语义，按项目是否真的「已保存」分流：
  //   - 在 saved-directories 里 → 从列表移除（不动磁盘文件、不动会话）；
  //   - 不在（或同时命中服务器当前 worktree）→ 持久隐藏，并在当前目录重合时清空。
  const handleRemoveProjectClick = useCallback(
    (project: FolderRecentProject) => {
      const targets = resolveSavedProjectPaths(project, savedDirectoryPaths)
      let removed = false
      for (const directory of targets) {
        removeDirectory(directory)
        removed = true
      }
      const isServerWorktree = Boolean(project.worktree && isSameDirectory(project.worktree, pathInfo?.worktree))
      if ((!removed || isServerWorktree) && project.worktree) hideProjectDirectory(project.worktree)
      if (currentDirectory && project.worktree && isSameDirectory(currentDirectory, project.worktree)) {
        setCurrentDirectory(undefined)
      }
    },
    [removeDirectory, savedDirectoryPaths, hideProjectDirectory, pathInfo?.worktree, currentDirectory, setCurrentDirectory],
  )

  // 需求 4：在指定项目目录下新建会话。
  //
  // 必须带上项目所属服务器：onNewSession 默认切到「焦点服务器」，而焦点服务器
  // 可能是另一台（用户在别处点过会话），于是点 A 项目的「新对话」会跳到 B —— 表现为
  // 「随机跳服务器」。项目行属于活动服务器，这里显式指定即可。
  const handleNewSessionInDirectory = useCallback(
    (directory: string) => {
      if (!isSameDirectory(currentDirectory, directory)) {
        setCurrentDirectory(directory)
      }
      onNewSession({ serverId: activeServerId, directory })
    },
    [currentDirectory, setCurrentDirectory, onNewSession, activeServerId],
  )

  const commonFolderRecentListProps = {
    currentDirectory,
    selectedSessionId,
    // 项目 tab 的数据源是活动服务器；状态汇总（busy/未读）必须用同一个 serverId 收窄，
    // 否则另一台服务器同名路径的会话状态会挂到本服务器项目行上
    serverId: activeHostStorageId,
    serverIds: hostServerIds,
    // 搜索时强制展开所有项目：让各项目加载会话供就地筛选（否则折叠项目的会话未加载会被误隐藏）
    expandedProjectIds: search ? folderProjects.map(project => project.id) : expandedRecentProjectIds,
    onExpandedProjectIdsChange: setExpandedRecentProjectIds,
    onSelectProject: handleSelectFolderProject,
    onSelectSession: handleSelectActive,
    onRenameSession: handleRenameFolderSession,
    onDeleteSession: handleDeleteFolderSession,
    onArchivedSelectedSession: () => onNewSession(),
    onSessionChanged: () => void refresh(),
    onNewSessionInDirectory: handleNewSessionInDirectory,
    onRemoveProject: handleRemoveProjectClick,
    expandedChildSessionIds,
    inlineChildSessions,
    onSelectChildSession: handleSelectActive,
    search,
    isEditMode,
    selectedSessionIds,
    selectedProjectIds,
    onToggleSessionSelection: toggleSessionSelection,
    onToggleProjectSelection: toggleProjectSelection,
    projectLastUsedAt,
  }

  // 统一的结构，通过 CSS 控制显示/隐藏
  return (
    <div data-sidebar className="flex flex-col h-full overflow-hidden">
      {/* ===== Header（移动端抽屉已支持点击遮罩与左滑关闭，省去顶部 OCC + 关闭行） ===== */}
      {hideHeader || isMobile ? null : headerContent ? (
        <div
          className="shrink-0 flex items-center pl-2 pr-2 gap-1"
          style={{ height: DESKTOP_TITLEBAR_HEIGHT }}
        >
          {headerContent}
          {/* 更新徽标贴在最右侧，与左侧导航按钮分列两端；窄屏时先被挤掉的是它 */}
          {onOpenAbout && showLabels && (
            <SidebarUpdateBadge onOpenAbout={onOpenAbout} className="ml-auto" />
          )}
        </div>
      ) : (
        <div className="shrink-0 flex items-center gap-1 h-11 px-2">
          {/* 折叠按钮 - 最左侧，与下方各项目图标对齐（mx-2 + paddingLeft 6） */}
          <NativeTooltip>
            <button
              onClick={onToggleSidebar}
              aria-label={isExpanded ? t('sidebar.collapseSidebar') : t('sidebar.expandSidebar')}
              title={isExpanded ? t('sidebar.collapseSidebar') : t('sidebar.expandSidebar')}
              aria-pressed={isExpanded}
              className={cn(
                'h-8 w-8 flex items-center justify-center rounded-md shrink-0',
                interactive.subtle,
                isExpanded ? interactive.toggleActive : 'text-text-300 hover:text-text-100',
                'transition-[width,background-color,color,box-shadow] duration-200',
              )}
              style={{ paddingLeft: 6, paddingRight: 6 }}
            >
              {isExpanded ? <SidebarCloseIcon size={16} /> : <SidebarOpenIcon size={16} />}
            </button>
          </NativeTooltip>

          {/* Logo 区域 - 折叠按钮右侧，占满剩余宽度，展开时显示 */}
          <div
            className="flex-1 overflow-hidden transition-[opacity] duration-300 ease-out min-w-0"
            style={{ opacity: showLabels ? 1 : 0 }}
          >
            {/* 用 hash 路由跳 home：`href="/"` 会触发整页导航，丢掉当前 hash，
                未落盘的本地状态（如刚添加的项目）会因此看起来「消失」。 */}
            <a href="#/" className="flex items-center whitespace-nowrap h-full">
              <span className="text-ui-base font-semibold text-text-100 tracking-tight">{t('header.openCode')}</span>
            </a>
          </div>

          {/* 更新徽标 - 顶栏最右侧，与 Logo 分列两端；收起态不显示 */}
          {onOpenAbout && showLabels && <SidebarUpdateBadge onOpenAbout={onOpenAbout} />}
        </div>
      )}

      {/* ===== Navigation ===== */}
      {isMobile ? (
        <div
          className="flex flex-col gap-2 mx-3 mt-3 mb-2"
          style={{ paddingTop: 'var(--app-safe-top, 0px)' }}
        >
          {/* 移动端主操作按钮：高辨识度微光卡片按钮，与下方项目列表拉开层级 */}
          <button
            type="button"
            data-compact
            data-sidebar-primary-action
            onClick={() => onNewSession()}
            aria-label={t('sidebar.newChat')}
            className="h-10 w-full flex items-center justify-center gap-2 rounded-xl bg-bg-000 border border-edge-muted/90 text-text-100 text-ui-sm font-medium shadow-inset-raised hover:border-edge active:bg-selected active:shadow-none transition-[background-color,border-color,box-shadow] duration-150"
          >
            <NewChatIcon size={15} />
            <span>{t('sidebar.newChat')}</span>
          </button>

          {/* 快捷次级操作按钮：并排双列，浅透表面 + 细描边微光 */}
          <div className={cn('grid gap-1.5', onOpenAutomations ? 'grid-cols-2' : 'grid-cols-1')}>
            <button
              type="button"
              data-compact
              onClick={onAddProject}
              aria-label={t('sidebar.newProject')}
              className="h-9 flex items-center justify-center gap-1.5 rounded-md border border-edge-muted/70 bg-tint text-text-200 text-ui-xs font-medium shadow-inset-highlight hover:bg-hover hover:border-edge active:bg-selected transition-colors duration-150"
            >
              <PlusIcon size={14} className="text-text-300" />
              <span className="truncate">{t('sidebar.newProject')}</span>
            </button>
            {onOpenAutomations ? (
              <button
                type="button"
                data-compact
                onClick={() => {
                  onCloseMobile?.()
                  onOpenAutomations()
                }}
                aria-label={t('sidebar.automations')}
                className="h-9 flex items-center justify-center gap-1.5 rounded-md border border-edge-muted/70 bg-tint text-text-200 text-ui-xs font-medium shadow-inset-highlight hover:bg-hover hover:border-edge active:bg-selected transition-colors duration-150"
              >
                <AppWindowIcon size={14} className="text-text-300" />
                <span className="truncate">{t('sidebar.automations')}</span>
              </button>
            ) : null}
          </div>

          {/* 移动端搜索框 */}
          <div
            data-sidebar-search
            className="group relative h-9 w-full rounded-lg border border-edge-muted/80 bg-bg-000/55 hover:border-edge hover:bg-bg-000/85 focus-within:border-edge-strong focus-within:bg-bg-000 focus-within:hover:border-edge-strong focus-within:hover:bg-bg-000 transition-[background-color,border-color] duration-150"
          >
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-5 flex items-center justify-center text-text-400 group-focus-within:text-text-200 transition-colors">
              <SearchIcon size={15} />
            </span>
            <SidebarSearchInput
              value={search}
              onCommit={setSearch}
              isLoading={isLoading}
              inputRef={searchInputRef}
              placeholder={t('sidebar.searchChats')}
              searchingLabel={t('sidebar.searchingChats', { defaultValue: 'Searching' })}
              clearLabel={t('sidebar.clearSearch')}
            />
          </div>
        </div>
      ) : (
        <div className={`flex flex-col gap-1 mx-2 ${hideHeader ? 'mt-2' : 'mt-1'}`}>
          {/* New Chat - 展开态用微光轻卡片按钮突出主入口，收起态平滑退回 32px 图标 */}
          <NativeTooltip>
            <button
              type="button"
              data-sidebar-primary-action
              onClick={() => onNewSession()}
              aria-label={t('sidebar.newChat')}
              className={cn(
                'h-8 rounded-md flex items-center group overflow-hidden cursor-default-ui select-none',
                showLabels
                  ? 'bg-bg-000/85 border border-edge-muted/85 text-text-100 font-medium shadow-inset-raised hover:bg-bg-000 hover:border-edge active:bg-selected active:shadow-none'
                  : cn('text-text-200 font-medium', interactive.row),
                'transition-[width,background-color,border-color,box-shadow] duration-200',
              )}
              style={{
                width: showLabels ? '100%' : 32,
                paddingLeft: 6,
                paddingRight: 8,
              }}
              title={t('sidebar.newChat')}
            >
              <span className="size-5 flex items-center justify-center shrink-0">
                <NewChatIcon size={15} />
              </span>
              <span
                className="ml-2 text-ui-sm whitespace-nowrap transition-opacity duration-200"
                style={{ opacity: showLabels ? 1 : 0 }}
              >
                {t('sidebar.newChat')}
              </span>
              <span
                className="ml-auto text-ui-xs text-text-400 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap font-normal"
                style={{ opacity: showLabels ? undefined : 0 }}
              >
                {newChatShortcut}
              </span>
            </button>
          </NativeTooltip>

          {/* 新建项目 - 收起时仅图标 */}
          <NativeTooltip>
            <button
              type="button"
              onClick={onAddProject}
              aria-label={t('sidebar.newProject')}
              className={cn(
                'h-8 rounded-md flex items-center text-text-200 font-medium group overflow-hidden',
                interactive.row,
                'transition-[width,background-color,color] duration-200',
              )}
              style={{
                width: showLabels ? '100%' : 32,
                paddingLeft: 6,
                paddingRight: 6,
              }}
              title={t('sidebar.newProject')}
            >
              <span className="size-5 flex items-center justify-center shrink-0 text-text-300 group-hover:text-text-100 transition-colors">
                <PlusIcon size={15} />
              </span>
              <span
                className="ml-2 text-ui-sm whitespace-nowrap transition-opacity duration-200"
                style={{ opacity: showLabels ? 1 : 0 }}
              >
                {t('sidebar.newProject')}
              </span>
            </button>
          </NativeTooltip>

          {/* 工作台 - 新建项目下方 */}
          {onOpenAutomations ? (
            <NativeTooltip>
              <button
                type="button"
                onClick={() => {
                  onOpenAutomations?.()
                }}
                aria-label={t('sidebar.automations')}
                className={cn(
                  'h-8 rounded-md flex items-center text-text-200 font-medium group overflow-hidden',
                  interactive.row,
                  'transition-[width,background-color,color] duration-200',
                )}
                style={{
                  width: showLabels ? '100%' : 32,
                  paddingLeft: 6,
                  paddingRight: 6,
                }}
                title={t('sidebar.automations')}
              >
                <span className="size-5 flex items-center justify-center shrink-0 text-text-300 group-hover:text-text-100 transition-colors">
                  <AppWindowIcon size={15} />
                </span>
                <span
                  className="ml-2 text-ui-sm whitespace-nowrap transition-opacity duration-200"
                  style={{ opacity: showLabels ? 1 : 0 }}
                >
                  {t('sidebar.automations')}
                </span>
              </button>
            </NativeTooltip>
          ) : null}

          {/* Search — 与上方导航同列；展开/收起图标像素级零偏移对齐 */}
          {showLabels ? (
            <div
              data-sidebar-search
              className="group relative h-8 w-full mb-1.5 rounded-lg border border-edge-muted/80 bg-bg-000/55 hover:border-edge hover:bg-bg-000/85 focus-within:border-edge-strong focus-within:bg-bg-000 focus-within:hover:border-edge-strong focus-within:hover:bg-bg-000 transition-[background-color,border-color] duration-150"
            >
              <span className="pointer-events-none absolute left-[5px] top-1/2 -translate-y-1/2 size-5 flex items-center justify-center text-text-400 group-focus-within:text-text-200 transition-colors">
                <SearchIcon size={15} />
              </span>
              <SidebarSearchInput
                value={search}
                onCommit={setSearch}
                isLoading={isLoading}
                inputRef={searchInputRef}
                placeholder={t('sidebar.searchChats')}
                searchingLabel={t('sidebar.searchingChats', { defaultValue: 'Searching' })}
                clearLabel={t('sidebar.clearSearch')}
              />
            </div>
          ) : (
            <NativeTooltip>
              <button
                type="button"
                onClick={() => {
                  pendingFocusSearchRef.current = true
                  onToggleSidebar()
                }}
                aria-label={t('sidebar.searchChats')}
                className={cn(
                  'group h-8 mb-1.5 flex items-center rounded-md text-text-300 overflow-hidden',
                  interactive.row,
                  'transition-[width,background-color,color] duration-200',
                )}
                style={{ width: 32, paddingLeft: 6, paddingRight: 6 }}
                title={t('sidebar.searchChats')}
              >
                <span className="size-5 flex items-center justify-center shrink-0 text-text-300 group-hover:text-text-100 transition-colors">
                  <SearchIcon size={15} />
                </span>
              </button>
            </NativeTooltip>
          )}
        </div>
      )}

      {/* 顶部导航与下方主机/项目列表之间靠留白分组，不画全宽硬线 */}

      {/* ===== Main Content ===== */}
      <div
        className="flex-1 flex flex-col min-h-0 overflow-hidden transition-opacity duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{
          width: isMobile ? undefined : 'var(--sidebar-open-width, 100%)',
          contain: 'layout paint',
          opacity: showLabels ? 1 : 0,
          visibility: showLabels ? 'visible' : 'hidden',
        }}
      >
        {/* Tab Bar: Recents / Active */}
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* 分组表头条：左右两个独立胶囊（左为主机名，右为同步与列表工具操作），中间留白，
              与下方项目文件夹明显区隔；桌面/移动高度固定，管理态与普通态切换时不会跳高。 */}
          <div className="mx-2 mt-2 mb-1 flex h-8 md:h-7 shrink-0 items-center justify-between gap-2">
            {isEditMode ? (
              <>
                {/* 与 tab 同字号字重，左侧文案变成状态提示 */}
                <span className="inline-flex h-full min-w-0 items-center rounded-md bg-accent-main-100/[0.08] ring-1 ring-inset ring-accent-main-100/20 px-2 text-ui-xs font-semibold uppercase tracking-wider text-text-100">
                  <span className="truncate">
                    {selectedSessionIds.size === 0 && selectedProjectIds.size === 0
                      ? t('sidebar.selectItems')
                      : selectedSessionIds.size > 0 && selectedProjectIds.size > 0
                        ? t('sidebar.selectedMixed', {
                            sessions: selectedSessionIds.size,
                            projects: selectedProjectIds.size,
                          })
                        : selectedSessionIds.size > 0
                          ? t('sidebar.selectedSessions', { count: selectedSessionIds.size })
                          : t('sidebar.selectedProjects', { count: selectedProjectIds.size })}
                  </span>
                </span>
                <div className="shrink-0 flex h-full items-center gap-0.5 rounded-lg bg-tint p-0.5">
                  {selectedSessionIds.size > 0 && (
                    <NativeTooltip>
                      <button
                        type="button"
                        data-icon-button
                        onClick={() => setBatchDeleteSessionConfirm(true)}
                        className={cn(
                          'size-7 md:size-6 flex items-center justify-center rounded-md text-text-500 hover:text-danger-100',
                          interactive.danger,
                        )}
                        title={t('sidebar.deleteSessionsWithCount', { count: selectedSessionIds.size })}
                        aria-label={t('sidebar.deleteSessionsWithCount', { count: selectedSessionIds.size })}
                      >
                        <TrashIcon size={14} />
                      </button>
                    </NativeTooltip>
                  )}
                  {selectedProjectIds.size > 0 && (
                    <NativeTooltip>
                      <button
                        type="button"
                        data-icon-button
                        onClick={() => setBatchRemoveProjectConfirm(true)}
                        className={cn(
                          'size-7 md:size-6 flex items-center justify-center rounded-md text-text-500 hover:text-warning-100',
                          interactive.warning,
                          interactive.focusRingCompact,
                        )}
                        title={t('sidebar.removeProjectsWithCount', { count: selectedProjectIds.size })}
                        aria-label={t('sidebar.removeProjectsWithCount', { count: selectedProjectIds.size })}
                      >
                        <FolderMinusIcon size={14} />
                      </button>
                    </NativeTooltip>
                  )}
                  <NativeTooltip>
                    <button
                      type="button"
                      data-icon-button
                      onMouseDown={e => e.preventDefault()}
                      onClick={exitEditMode}
                      aria-label={t('sidebar.doneManaging')}
                      aria-pressed
                      className={cn(
                        'size-7 md:size-6 flex items-center justify-center rounded-md text-text-500 hover:text-text-100',
                        interactive.subtle,
                      )}
                      title={t('sidebar.doneManaging')}
                    >
                      <CheckIcon size={14} />
                    </button>
                  </NativeTooltip>
                </div>
              </>
            ) : (
              <>
                {/* 最左：主机图标 + 当前主机名 */}
                <div className="inline-flex h-full min-w-0 items-center gap-1.5 rounded-lg bg-tint px-2">
                  {activeHostName && (
                    <span className="inline-flex size-4 shrink-0 items-center justify-center text-text-400" aria-hidden="true">
                      <ServerIcon size={13} />
                    </span>
                  )}
                  <NativeTooltip>
                    <span
                      className="min-w-0 truncate text-ui-xs font-medium text-text-200"
                      title={activeHostName}
                    >
                      {activeHostName}
                    </span>
                  </NativeTooltip>
                </div>
                {/* 最右：同步状态图标 + 工具按钮组。
                    收起优先：默认先收起全部；全部收起后点击才展开全部。
                    判定与作用必须用同一批项目：此前判定只看非派生项目，展开却
                    用 folderProjects（含派生项目），于是「全部收起」后仍有一个
                    派生项目是展开的，按钮图标与实际状态对不上。 */}
                <div className="shrink-0 flex h-full items-center gap-0.5 rounded-lg bg-tint p-0.5">
                  <SyncStatusIcon />
                  <IconButton
                    size="sm"
                    data-compact
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => {
                      setExpandedRecentProjectIds(allProjectsCollapsed ? expandableProjectIds : [])
                    }}
                    className="rounded-md max-md:size-7 max-md:text-text-300"
                    aria-label={
                      allProjectsCollapsed ? t('sidebar.expandAllProjects') : t('sidebar.collapseAllProjects')
                    }
                    title={allProjectsCollapsed ? t('sidebar.expandAllProjects') : t('sidebar.collapseAllProjects')}
                  >
                    {allProjectsCollapsed ? <ExpandAllIcon size={14} /> : <CollapseAllIcon size={14} />}
                  </IconButton>
                  <SessionSortMenu compact />
                  <IconButton
                    size="sm"
                    data-compact
                    onMouseDown={e => e.preventDefault()}
                    onClick={enterEditMode}
                    className="rounded-md max-md:size-7 max-md:text-text-300"
                    aria-label={t('sidebar.manageSessions')}
                    title={t('sidebar.manageSessions')}
                  >
                    <ManageSessionsIcon size={14} />
                  </IconButton>
                </div>
              </>
            )}
          </div>

          {/* 项目列表：已保存项目文件夹树（统一按目录查询）。
              列表为空时由 FolderRecentList 渲染空状态；工作区解析的等待用文件夹内
              的局部 spinner 过渡，不做整列表转圈，避免打开会话导致侧栏整体重载。
              主机切换由底部 HostQuickSwitcher 承担，不再单独占一个 tab。 */}
          <div
            ref={selectionRootRef}
            key={activeHostKey}
            onTouchStart={isMobile ? handleListTouchStart : undefined}
            onTouchMove={isMobile ? handleListTouchMove : undefined}
            onTouchEnd={isMobile ? handleListTouchEnd : undefined}
            onTouchCancel={isMobile ? handleListTouchEnd : undefined}
            className={`relative flex-1 overflow-hidden ${hostSlide || 'animate-in fade-in duration-150'} ${isEditMode ? 'select-none' : ''}`}
          >
            {/* 移动端下拉刷新指示器：拉动过阈值触发轻震动并同步刷新 */}
            {isMobile && (pullDistance > 0 || isPullRefreshing) && (
              <div
                aria-hidden={!isPullRefreshing}
                className="pointer-events-none absolute inset-x-0 top-1 z-20 flex justify-center"
                style={{
                  opacity: Math.min(1, pullDistance / 32),
                  transform: `translateY(${Math.max(0, pullDistance - 32)}px)`,
                  transition: isPulling ? 'none' : 'opacity 200ms ease, transform 240ms cubic-bezier(0.32, 0.72, 0, 1)',
                }}
              >
                <div className="flex items-center gap-1.5 rounded-md border border-popover-border bg-menu/95 px-2.5 py-1 shadow-floating">
                  <Spinner size="xs" tone={isPullRefreshing || pullDistance >= 44 ? 'accent' : 'muted'} variant="spark" />
                  <span className="text-ui-xs font-medium text-text-200">
                    {isPullRefreshing ? '正在刷新…' : pullDistance >= 44 ? '松开刷新' : '下拉刷新'}
                  </span>
                </div>
              </div>
            )}
            {!search && (
              <WaitingOnYouSection
                requests={pendingRequestList}
                serverId={activeServerId}
                serverIds={hostServerIds}
                sessionLookup={sessionLookup}
                selectedSessionId={selectedSessionId}
                onSelectSession={handleSelectActive}
              />
            )}
            <FolderRecentList
              projects={sortedFolderProjects}
              {...commonFolderRecentListProps}
              onReorderProject={handleReorderProjectGroup}
              workspaceDirectoriesByProjectId={projects.workspaceDirectoriesByProjectId}
              pinnedSessions={resolvedPinnedSessions}
              unavailablePinnedEntries={unavailablePinnedEntries}
            />
            {/* 顶部与底部渐隐：仅在对应方向存在滚动溢出时淡入，首尾静止项保持清晰不压暗。 */}
            <div
              ref={topFadeRef}
              aria-hidden
              data-sidebar-fade="top"
              style={{ opacity: 0 }}
              className="pointer-events-none absolute inset-x-0 top-0 z-10 h-5 bg-gradient-to-b from-sidebar to-transparent transition-opacity duration-150"
            />
            <div
              ref={bottomFadeRef}
              aria-hidden
              data-sidebar-fade="bottom"
              style={{ opacity: 0 }}
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-sidebar to-transparent transition-opacity duration-150"
            />
          </div>
        </div>
      </div>

      {/* Spacer for collapsed */}
      {!showLabels && <div className="flex-1" />}

      {/* ===== 当前主机资源监控与主机快速切换条（统一卡片，仅展开显示；固定展开宽度避免动画期间逐帧重排）=====
          折叠态不卸载（只 display:none）：HostMetricsBar 的 WebSocket 订阅与指标数据
          都挂在组件实例上，卸载一次就重连一次；保持挂载后折叠/展开不再触发重新加载。 */}
      {hostBarMounted && (
        <div
          className={cn('shrink-0', !showLabels && 'hidden')}
          style={{
            width: isMobile ? undefined : 'var(--sidebar-open-width, 100%)',
            contain: 'layout paint',
          }}
        >
          <HostQuickSwitcher topSlot={<HostMetricsBar embedded />} />
        </div>
      )}

      {/* ===== Footer ===== */}
      <SidebarFooter
        showLabels={showLabels}
        contextLimit={contextLimit}
        onOpenSettings={onOpenSettings}
      />

      {/* 批量删除会话确认弹窗 */}
      <ConfirmDialog
        isOpen={batchDeleteSessionConfirm}
        onClose={() => setBatchDeleteSessionConfirm(false)}
        onConfirm={handleBatchDeleteSessions}
        title={t('sidebar.batchDeleteSessions', { count: selectedSessionIds.size })}
        description={
          <>
            {t('sidebar.batchDeleteSessionsConfirm', { count: selectedSessionIds.size })}
            {selectedSessionId && selectedSessionIds.has(selectedSessionId) && (
              <div className="mt-2 text-ui-caption text-warning-100">{t('sidebar.batchDeleteIncludesCurrent')}</div>
            )}
          </>
        }
        confirmText={t('common:delete')}
        variant="danger"
        isLoading={isBatchDeleting}
      />

      {/* 批量移除项目确认弹窗 */}
      <ConfirmDialog
        isOpen={batchRemoveProjectConfirm}
        onClose={() => setBatchRemoveProjectConfirm(false)}
        onConfirm={handleBatchRemoveProjects}
        title={t('sidebar.batchRemoveProjects', { count: selectedProjectIds.size })}
        description={t('sidebar.batchRemoveProjectsConfirm', { count: selectedProjectIds.size })}
        confirmText={t('common:remove')}
        variant="warning"
      />
    </div>
  )
}
