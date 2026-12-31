import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { invoke } from '@tauri-apps/api/core'
import { Sidebar } from './features/chat'
import { ChatPane } from './features/chat/ChatPane'
import { SplitContainer } from './features/chat/SplitContainer'
import { GlobalContextMenu } from './components/GlobalContextMenu'
import { ToastContainer } from './components/ToastContainer'
import { SessionAutoResumeCard } from './components/SessionAutoResumeCard'
import { RightPanel } from './components/RightPanel'
import { BottomPanel } from './components/BottomPanel'
import { DesktopTitlebar } from './components/DesktopTitlebar'
import { useDirectory, useGlobalEvents, useGlobalKeybindings, useIsMobile, useRouter } from './hooks'
import { useGlobalHaptics } from './hooks/useGlobalHaptics'
import { useInputCapabilities } from './hooks/useInputCapabilities'
import { useViewportHeight } from './hooks/useViewportHeight'
import { useWakeLock } from './hooks/useWakeLock'
import { useAppKeybindings, type AppKeybindingActions } from './hooks/useAppKeybindings'
import { useMainSwipe } from './hooks/useMainSwipe'
import { useAppDialogs } from './hooks/useAppDialogs'
import { useAppShell } from './hooks/useAppShell'
import { sessionAutoResumeStore, type AutoResumeItem } from './store/sessionAutoResumeStore'
import { sendMessageAsync } from './api/message'
import { usePaletteCommands, type PaletteCommandActions } from './hooks/usePaletteCommands'
import { getHarnessCapabilities } from './api/harness/registry'
import { useUnifiedSearchCommands } from './hooks/useUnifiedSearchCommands'
import {
  layoutStore,
  messageStore,
  paneLayoutStore,
  activeSessionStore,
  useLayoutSelector,
  usePaneController,
  usePaneControllers,
  usePaneLayout,
  useCurrentSessionId,
  updateStore,
} from './store'
import { useActiveSurface, closeSurface, getActiveSurface, openSurface } from './store/surfaceStore'
import {
  ChatViewportProvider,
  CHAT_SURFACE_MIN_WIDTH,
  canUseSplitPane,
  useChatViewportController,
} from './features/chat/chatViewport'
import { uiErrorHandler, isSameDirectory, collectActiveDirectoriesByServer } from './utils'
import { makeSessionKey, sessionKeyToServerId, splitSessionKey } from './utils/sessionKey'
import { multiServerStore } from './store/multiServerStore'
import { hostWorkspaceStore } from './store/hostWorkspaceStore'
import { serverStore } from './store/serverStore'
import { initNotificationSound } from './utils/notificationSoundBridge'
import { initLiveUpdateSync } from './utils/liveUpdateSync'
import { initWindowsNativeSync, syncWindowsJumpList } from './utils/windowsNative'
import { initGlobalHotkeySync } from './utils/globalHotkey'
import { initBackgroundMemoryTrim } from './utils/memoryTrim'
import { desktopAutoUpdate } from './utils/desktopAutoUpdate'
import { scheduleTunnelWarmup, rescheduleTunnelWarmup } from './utils/tunnelWarmup'
import { createPtySession } from './api/pty'
import type { TerminalTab } from './store/layoutStore'
import { isTauri, isTauriMobile, usesCustomDesktopTitlebar } from './utils/tauri'
import { DESKTOP_SIDEBAR_MIN_WIDTH, DESKTOP_SIDEBAR_RAIL_WIDTH } from './constants'
import { InternalDragLayer } from './components/InternalDragLayer'

const SettingsDialog = lazy(() =>
  import('./features/settings/SettingsDialog').then(module => ({ default: module.SettingsDialog })),
)
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then(module => ({ default: module.CommandPalette })),
)
const CloseServiceDialog = lazy(() =>
  import('./components/CloseServiceDialog').then(module => ({ default: module.CloseServiceDialog })),
)
const SurfacePage = lazy(() =>
  import('./features/surface/SurfacePage').then(module => ({ default: module.SurfacePage })),
)
/**
 * 惰性弹窗的「首次打开后保持挂载」闩锁。
 *
 * 无条件渲染 React.lazy 组件会让它在首次渲染时就 import(),把弹窗 chunk
 * 拉进启动关键路径(即使从未打开)。用本 hook 门控:未打开过就不渲染、
 * 不加载;打开过一次后保持挂载,保留开/关过渡动画与内部状态。
 */
function useLatchedOpen(open: boolean): boolean {
  const [latched, setLatched] = useState(false)
  if (open && !latched) setLatched(true)
  return latched || open
}

function App() {
  const { t } = useTranslation(['commands', 'chat', 'common', 'components'])
  const router = useRouter()
  const {
    sessionId: routeSessionId,
    serverId: routeServerId,
    directory: routeDirectory,
    navigateToSession: navigateRouteToSession,
    navigateHome: navigateRouteHome,
    replaceSession,
    restoreWorkspace,
  } = router
  // 路由里 sessionId 直接是「服务器作用域复合 key」（serverId::sessionId）；
  // 旧书签（无 :: 前缀）视为活动服务器，合成复合 key
  const routeSessionKey = useMemo(() => {
    if (!routeSessionId) return null
    if (routeSessionId.includes('::')) return routeSessionId
    return makeSessionKey(serverStore.getActiveServerId(), routeSessionId)
  }, [routeSessionId])
  const { currentDirectory, savedDirectories, sidebarExpanded, setSidebarExpanded, setCurrentDirectory } =
    useDirectory()
  const rightPanelOpen = useLayoutSelector(s => s.rightPanelOpen)
  const rightPanelWidth = useLayoutSelector(s => s.rightPanelWidth)
  const wakeLock = useLayoutSelector(s => s.wakeLock)
  const { surfaceRef, value: chatViewport } = useChatViewportController({
    sidebarExpanded,
    rightPanelOpen,
    requestedRightPanelWidth: rightPanelWidth,
    // 网页端与 Windows 全高侧栏共用同一排导航控件，因此 rail 与拖拽下限
    // 必须一致 —— 否则同样的按钮在一端放得下、另一端被挤压。
    sidebarRailWidth: DESKTOP_SIDEBAR_RAIL_WIDTH,
    sidebarHardMinWidth: DESKTOP_SIDEBAR_MIN_WIDTH,
  })
  const splitPaneEnabled = canUseSplitPane(chatViewport)
  const paneLayout = usePaneLayout()
  const focusedController = usePaneController(paneLayout.focusedPaneId)
  const paneControllers = usePaneControllers()
  const syncingFromRouteRef = useRef(false)
  const lastRouteSessionIdRef = useRef<string | null | undefined>(undefined)
  // 当 currentDirectory 为 undefined 时表示全局模式，
  // 不应 fallback 到 session 自身的 directory，否则 replaceSession 会把 dir 参数写回 URL
  const focusedRouteDirectory =
    currentDirectory !== undefined
      ? paneLayout.focusedSessionId === routeSessionId
        ? routeDirectory || focusedController?.effectiveDirectory || currentDirectory
        : focusedController?.effectiveDirectory || currentDirectory
      : undefined

  useEffect(() => {
    const cleanup = initNotificationSound()
    return cleanup
  }, [])

  // Android 实况通知（ColorOS 流体云）：会话进行中时发布/更新，结束时取消。
  useEffect(() => initLiveUpdateSync(), [])
  // Windows 桌面端原生特性：Mica/Acrylic 材质、主题同步、任务栏进度、系统托盘与全局热键。
  useEffect(() => initWindowsNativeSync(), [])
  useEffect(() => initGlobalHotkeySync(), [])
  useEffect(() => {
    syncWindowsJumpList(savedDirectories.map(d => d.path))
  }, [savedDirectories])
  useEffect(() => initBackgroundMemoryTrim(), [])

  /**
   * 预热主机隧道池。
   *
   * 网关到主机的数据通道每次新建要 700-900ms 反向握手（面板源码
   * aiagent_runtime.go 的实现注释）。池子是「用到才建」，所以用户点开会话的
   * 那一刻池子还是空的，首屏几个关键请求各自要等一次握手。
   *
   * 这里在空闲时提前并发建好几条隧道放进池子，用户点会话时直接命中。
   * 失败静默，不影响任何功能。
   */
  useEffect(() => {
    scheduleTunnelWarmup()
    // 池子会随空闲/断线收缩:回前台补热一次,避免长时间挂着后首屏又要等握手
    const onVisible = () => {
      if (document.visibilityState === 'visible') rescheduleTunnelWarmup()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  useEffect(() => {
    if (!isTauri() || isTauriMobile()) return

    void invoke('desktop_window_ready').catch(() => {
      // best effort only
    })
  }, [])

  useEffect(() => {
    if (import.meta.env.DEV) return
    void updateStore.checkForUpdates()
  }, [])

  /**
   * 桌面端自动更新：定时检测 → 静默安装 → 空闲后重启。
   *
   * 与上面那次启动检查分工不同：这里按用户设定的间隔（默认 30 分钟）持续轮询，
   * 并在装完后等会话空闲才重启。Web 端没有安装能力，协调器内部会自行跳过。
   */
  useEffect(() => {
    if (import.meta.env.DEV) return
    desktopAutoUpdate.start()
    return () => desktopAutoUpdate.stop()
  }, [])

  useViewportHeight()
  useWakeLock(wakeLock)

  // 移动端全局触觉反馈：一处 document 级监听覆盖全站可交互操作。
  // 仅在触摸优先设备启用，桌面/混合设备不震。
  const { preferTouchUi } = useInputCapabilities()
  useGlobalHaptics(preferTouchUi)

  const activeDirectories = useMemo(
    () =>
      collectActiveDirectoriesByServer({
        activeServerId: serverStore.getActiveServerId(),
        routeServerId,
        routeDirectory,
        currentDirectory,
        panes: paneControllers.map(controller => ({
          serverId: controller.sessionId ? sessionKeyToServerId(controller.sessionId) : undefined,
          directory: controller.effectiveDirectory,
        })),
        projectDirectories: (Array.isArray(savedDirectories) ? savedDirectories : []).map(directory => directory.path),
      }),
    [routeServerId, routeDirectory, currentDirectory, paneControllers, savedDirectories],
  )

  // 全局唯一 SSE 连接。所有 pane 通过 consumer 机制接收自己的 session 事件。
  useGlobalEvents(activeDirectories)

  // 活动服务器：home 态下焦点服务器要跟随它（见下方 effect）
  const activeServerId = useSyncExternalStore(
    cb => serverStore.subscribe(cb),
    () => serverStore.getActiveServerId(),
    () => serverStore.getActiveServerId(),
  )
  // 同一主机内切换 harness 不视为换主机：工作区按主机键保存与恢复
  const activeHostKey = serverStore.getHostKey(activeServerId)

  // ── 每主机工作区快照 ──
  // 让「主机」成为顶层上下文：每台主机各记住自己当前打开的会话与目录，
  // 切主机时整体切换、切回来恢复。避免旧主机的会话/项目泄漏到新主机。
  // 用 ref 追踪「最近一次已知的活动主机」，以便在 server-switch 时
  // 判断「刚刚离开的是哪台」并把它的工作区先存下来。
  const lastActiveHostRef = useRef<string | null>(null)
  const workspaceRef = useRef<{ sessionKey: string | null; directory: string | undefined }>({
    sessionKey: null,
    directory: undefined,
  })

  useEffect(() => {
    workspaceRef.current = { sessionKey: routeSessionKey, directory: currentDirectory }
  }, [routeSessionKey, currentDirectory])

  useEffect(() => {
    // 首次挂载：只记录当前主机，不做切换
    if (lastActiveHostRef.current === null) {
      lastActiveHostRef.current = activeHostKey
      return
    }
    if (lastActiveHostRef.current === activeHostKey) return

    const previousHost = lastActiveHostRef.current
    // 1) 快照刚离开的主机（它的会话与目录）
    hostWorkspaceStore.set(previousHost, workspaceRef.current)
    lastActiveHostRef.current = activeHostKey

    // 2) 恢复目标主机的快照：有会话则打开，无则回它的 home
    const target = hostWorkspaceStore.get(activeHostKey)
    restoreWorkspace(activeServerId, target.sessionKey, target.directory)
  }, [activeHostKey, activeServerId, restoreWorkspace])

  // URL -> focused pane session
  useEffect(() => {
    if (lastRouteSessionIdRef.current === routeSessionKey) return
    lastRouteSessionIdRef.current = routeSessionKey
    if (paneLayoutStore.getFocusedSessionId() === routeSessionKey) return
    syncingFromRouteRef.current = true
    paneLayoutStore.setFocusedSession(routeSessionKey)
  }, [routeSessionKey])

  useLayoutEffect(() => {
    if (!paneLayout.focusedSessionId && routeSessionKey) return
    layoutStore.syncRightPanelSession(paneLayout.focusedSessionId)
  }, [paneLayout.focusedSessionId, routeSessionKey])

  // home（无 session）且 URL 指定了服务器：同步 active server（恢复链接/新建会话的服务器上下文）
  useEffect(() => {
    if (routeSessionKey || !routeServerId) return
    if (serverStore.getActiveServerId() === routeServerId) return
    serverStore.setActiveServer(routeServerId)
  }, [routeSessionKey, routeServerId])

  // 项目选择器焦点跟随当前聚焦 pane 的 session（切换 pane / 分屏聚焦时同步）。
  // 始终生效：多服务器是默认行为，不再由模式开关门控。
  useEffect(() => {
    const focusedSessionKey = paneLayout.focusedSessionId
    if (!focusedSessionKey) return
    // 只同步焦点服务器；目录由 URL 派生（pane -> URL 同步会写入对应 dir，不再手动 setCurrentDirectory
    // 以免清掉 session 路由）
    multiServerStore.setFocusedServerId(splitSessionKey(focusedSessionKey).serverId)
  }, [paneLayout.focusedSessionId])

  // home（没有聚焦会话）时，焦点服务器跟随活动服务器。
  //
  // 否则在底部主机条切换主机只会改 active、不改 focus：项目列表已按新主机展示，
  // 点「新建项目」打开的却是旧主机的目录选择器。有聚焦会话时焦点由上面的
  // effect 跟随会话，这里不介入。
  useEffect(() => {
    multiServerStore.syncFocusToActiveServerWhenIdle(!!paneLayout.focusedSessionId)
  }, [paneLayout.focusedSessionId, activeServerId])

  // focused pane session -> URL（路由只反映当前 focused pane）
  useEffect(() => {
    if (syncingFromRouteRef.current) {
      syncingFromRouteRef.current = false
      return
    }
    if (paneLayoutStore.getFocusedSessionId() !== paneLayout.focusedSessionId) return
    const focusedSessionKey = paneLayout.focusedSessionId
    if (focusedSessionKey === routeSessionKey && isSameDirectory(routeDirectory, focusedRouteDirectory)) return
    // 复合 key 直接写入 URL（本身携带服务器身份）
    replaceSession(focusedSessionKey, focusedRouteDirectory)
  }, [
    paneLayout.focusedPaneId,
    paneLayout.focusedSessionId,
    routeSessionKey,
    routeDirectory,
    replaceSession,
    focusedRouteDirectory,
  ])

  const navigatePaneToSession = useCallback(
    (paneId: string, sessionKey: string, directory?: string) => {
      paneLayoutStore.focusPane(paneId)
      paneLayoutStore.setPaneSession(paneId, sessionKey)
      // 项目选择器焦点跟随打开的 session：服务器 + 工作区目录
      // （注意：不用 setCurrentDirectory——它会把 URL 清成 #/?dir= 导致 session 路由丢失；
      //  目录通过 navigateRouteToSession 写入 URL，currentDirectory 由 URL 派生自动跟随）
      const { serverId } = splitSessionKey(sessionKey)
      multiServerStore.setFocusedServerId(serverId)
      navigateRouteToSession(sessionKey, directory)
    },
    [navigateRouteToSession],
  )

  const navigatePaneHome = useCallback(
    (paneId: string, targetServerId?: string) => {
      paneLayoutStore.focusPane(paneId)
      paneLayoutStore.setPaneSession(paneId, null)
      // 多服务器模式：进入 home（新建对话）时切到焦点服务器。
      // 切到不同服务器：server-switch 会清掉 currentDirectory/目录参数（新服务器不一定有旧目录）；
      // 同一服务器内新建：保留当前工作区目录。
      // targetServerId 用于新建对话时在主机内切换 harness，保留当前项目目录。
      const focusedServerId = targetServerId ?? multiServerStore.getFocusedServerId()
      if (targetServerId) multiServerStore.setFocusedServerId(targetServerId)
      if (serverStore.getActiveServerId() !== focusedServerId) {
        serverStore.setActiveServer(focusedServerId)
      }
      navigateRouteHome(focusedServerId)
    },
    [navigateRouteHome],
  )

  const handleSelectSession = useCallback(
    (session: { id: string; serverId?: string; directory?: string }) => {
      const paneId = paneLayout.focusedPaneId ?? paneLayoutStore.getFocusedPaneId()
      if (!paneId) return
      const sessionKey = makeSessionKey(session.serverId ?? serverStore.getActiveServerId(), session.id)
      navigatePaneToSession(paneId, sessionKey, session.directory)
    },
    [paneLayout.focusedPaneId, navigatePaneToSession],
  )

  useEffect(() => {
    const syncAutoResume = () => {
      if (!activeSessionStore.getSnapshot().initialized) return
      const serverId = serverStore.getActiveServerId()
      const running = activeSessionStore.getBusySessions().filter(entry => entry.source === 'server')
      const runningIds = new Set(running.map(entry => entry.sessionId))
      sessionAutoResumeStore.reconcileOnStartup(runningIds, serverId)
      sessionAutoResumeStore.clearAwaitingForRunning(runningIds, serverId)
      sessionAutoResumeStore.recordRunningSessions(running, serverId)
    }
    syncAutoResume()
    return activeSessionStore.subscribe(syncAutoResume)
  }, [])

  const handleOpenAutoResumeSession = useCallback(
    (targetSessionId: string, targetDirectory?: string, targetServerId?: string) => {
      const parsed = splitSessionKey(targetSessionId)
      handleSelectSession({
        id: parsed.sessionId,
        serverId: targetServerId ?? parsed.serverId,
        directory: targetDirectory,
      })
    },
    [handleSelectSession],
  )

  const handleResumeInterruptedSession = useCallback(async (item: AutoResumeItem, continuationText: string) => {
    const sessionKey = item.sessionId.includes('::')
      ? item.sessionId
      : makeSessionKey(item.serverId, item.sessionId)
    const msgs = messageStore.getSessionState(sessionKey)?.messages ?? []
    let model = { providerID: '', modelID: '' }
    for (let i = msgs.length - 1; i >= 0; i--) {
      const info = msgs[i].info
      if (info.role === 'assistant' && info.providerID && info.modelID) {
        model = { providerID: info.providerID, modelID: info.modelID }
        break
      }
      if (info.role === 'user' && info.model?.providerID && info.model?.modelID) {
        model = { providerID: info.model.providerID, modelID: info.model.modelID }
        break
      }
    }
    await sendMessageAsync(
      {
        sessionId: item.sessionId,
        text: continuationText,
        attachments: [],
        model,
        directory: item.directory,
      },
      item.serverId,
    )
  }, [])

  const handleNewSession = useCallback(
    (target?: { serverId?: string; directory?: string }) => {
      const paneId = paneLayout.focusedPaneId ?? paneLayoutStore.getFocusedPaneId()
      if (!paneId) return
      // 项目行的「新对话」会带上该项目所属服务器与目录：此时必须切到它，
      // 否则会沿用「焦点服务器」，在焦点与项目所属服务器不同时跳到别的主机。
      if (target?.serverId) {
        paneLayoutStore.focusPane(paneId)
        paneLayoutStore.setPaneSession(paneId, null)
        multiServerStore.setFocusedServerId(target.serverId)
        if (serverStore.getActiveServerId() !== target.serverId) {
          serverStore.setActiveServer(target.serverId)
        }
        navigateRouteHome(target.serverId)
        // navigateHome 只带服务器，目录需单独写入（项目行的按钮要求落到该项目目录）。
        // 此时本就进入 home（无 session 路由），不存在「清掉 session 路由」的问题。
        if (target.directory) setCurrentDirectory(target.directory)
        return
      }
      navigatePaneHome(paneId)
    },
    [paneLayout.focusedPaneId, navigatePaneHome, navigateRouteHome, setCurrentDirectory],
  )

  const handleEnterSplitMode = useCallback(() => {
    paneLayoutStore.enterSplitMode(paneLayout.focusedSessionId)
  }, [paneLayout.focusedSessionId])

  const handleToggleFocusedPaneFullscreen = useCallback(() => {
    const paneId = paneLayout.focusedPaneId ?? paneLayoutStore.getFocusedPaneId()
    if (!paneId) return
    paneLayoutStore.togglePaneFullscreen(paneId)
  }, [paneLayout.focusedPaneId])

  const shell = useAppShell({
    chatViewport,
    sidebarExpanded,
    setSidebarExpanded,
    splitEnabled: splitPaneEnabled,
    isSplit: paneLayout.isSplit,
    fullscreenPaneId: paneLayout.fullscreenPaneId,
    focusedPaneId: paneLayout.focusedPaneId,
    onOpenSidebar: () => {},
    onToggleRightPanelRaw: () => layoutStore.toggleRightPanel(),
    onSplitPane: () => paneLayoutStore.enterSplitMode(paneLayout.focusedSessionId),
    onNewSession: handleNewSession,
    onToggleFocusedPaneFullscreen: () => {
      const paneId = paneLayout.focusedPaneId ?? paneLayoutStore.getFocusedPaneId()
      if (paneId) paneLayoutStore.togglePaneFullscreen(paneId)
    },
  })
  const {
    isMobilePanelLayout,
    desktopFullHeightSidebar,
    webMainAreaTopBar,
    rightPanelDrawerWidth,
    desktopTitlebarHeaderProps,
    toggleSidebar: handleToggleSidebar,
    toggleRightPanel: handleToggleRightPanel,
    openSidebar: handleOpenSidebar,
    closeSidebar: handleCloseSidebar,
    openRightPanel: handleOpenRightPanel,
  } = shell

  const mainSwipe = useMainSwipe({
    enabled: isMobilePanelLayout,
    sidebarExpanded,
    rightPanelOpen,
    onOpenSidebar: handleOpenSidebar,
    onOpenRightPanel: handleOpenRightPanel,
  })

  const focusedDirectory = focusedRouteDirectory || ''

  // 右侧面板（文件/diff/终端）绑定焦点 session 的服务器：
  // 切换焦点 session 到另一服务器时，右侧面板内容跟随该服务器而不是活动服务器
  const focusedServerId = useMemo(() => {
    if (!paneLayout.focusedSessionId) return undefined
    return sessionKeyToServerId(paneLayout.focusedSessionId)
  }, [paneLayout.focusedSessionId])

  const dialogs = useAppDialogs()
  const isMobileLayout = useIsMobile()
  const closeSettings = dialogs.settings.close
  const openSettingsDefault = dialogs.settings.openDefault
  const openSettingsTabRaw = dialogs.settings.openTab
  const openAboutSettingsRaw = dialogs.settings.openAbout
  const showProjectDialog = dialogs.project.show
  const openSettings = useCallback(() => {
    // 承载页与设置页互斥:打开设置时收起承载页
    closeSurface()
    openSettingsDefault()
  }, [openSettingsDefault])
  const openSettingsTab = useCallback(
    (tab: Parameters<typeof openSettingsTabRaw>[0]) => {
      closeSurface()
      openSettingsTabRaw(tab)
    },
    [openSettingsTabRaw],
  )
  const openAboutSettings = useCallback(() => {
    closeSurface()
    openAboutSettingsRaw()
  }, [openAboutSettingsRaw])
  const openProject = useCallback(() => {
    closeSurface()
    closeSettings()
    showProjectDialog()
  }, [closeSettings, showProjectDialog])
  const closeProjectDialog = dialogs.project.close
  const currentSessionId = useCurrentSessionId()
  const activeSurface = useActiveSurface()
  const openAutomations = useCallback(() => {
    // 承载页与设置页互斥:打开自动化时收起设置
    closeSettings()
    openSurface('automations')
  }, [closeSettings])
  const openUsageStats = useCallback(() => {
    closeSettings()
    openSurface('usage')
  }, [closeSettings])
  // 侧栏按钮的「再点一下关闭」:当前就在自动化页时点它 = 关闭
  const toggleAutomations = useCallback(() => {
    if (getActiveSurface() === 'automations') {
      closeSurface()
      return
    }
    closeSettings()
    openSurface('automations')
  }, [closeSettings])
  // 侧栏齿轮同理:设置已打开时再点 = 关闭
  const toggleSettings = useCallback(() => {
    if (dialogs.settings.open) {
      closeSettings()
      return
    }
    closeSurface()
    openSettingsDefault()
  }, [dialogs.settings.open, closeSettings, openSettingsDefault])

  // 侧栏/路由切到别的会话或目录时,自动收起盖住主区的承载页与设置页,
  // 让用户立刻看到主界面的变化(点击项目、会话或新建对话都走路由变化)。
  useEffect(() => {
    closeSurface()
    closeSettings()
  }, [routeSessionKey, routeDirectory, closeSettings])

  const renderPaneLeaf = useCallback(
    (paneId: string, paneSessionId: string | null) => (
      <ChatPane
        key={paneId}
        paneId={paneId}
        sessionId={paneSessionId}
        isFocused={paneLayout.focusedPaneId === paneId}
        paneCount={paneLayout.paneCount}
        displayMode={paneLayout.isSplit && paneLayout.fullscreenPaneId !== paneId ? 'split' : 'single'}
        isPaneFullscreen={paneLayout.fullscreenPaneId === paneId}
        onOpenSidebar={handleOpenSidebar}
        onToggleRightPanel={handleToggleRightPanel}
        showSidebarButton={chatViewport.interaction.sidebarBehavior === 'overlay'}
        onSplitPane={splitPaneEnabled && !paneLayout.fullscreenPaneId ? handleEnterSplitMode : undefined}
        onTogglePaneFullscreen={paneLayout.isSplit ? handleToggleFocusedPaneFullscreen : undefined}
        onOpenSettings={openSettings}
        onOpenProject={openProject}
        navigatePaneToSession={navigatePaneToSession}
        navigatePaneHome={navigatePaneHome}
      />
    ),
    [
      paneLayout.focusedPaneId,
      paneLayout.paneCount,
      paneLayout.isSplit,
      paneLayout.fullscreenPaneId,
      chatViewport.interaction.sidebarBehavior,
      splitPaneEnabled,
      handleOpenSidebar,
      handleToggleRightPanel,
      handleEnterSplitMode,
      handleToggleFocusedPaneFullscreen,
      openSettings,
      openProject,
      navigatePaneToSession,
      navigatePaneHome,
    ],
  )

  // 桌面标题栏通过 CustomEvent 触发打开项目/设置
  useEffect(() => {
    const onOpenProject = () => openProject()
    const onOpenSettings = () => openSettings()
    window.addEventListener('titlebar:open-project', onOpenProject)
    window.addEventListener('titlebar:open-settings', onOpenSettings)
    return () => {
      window.removeEventListener('titlebar:open-project', onOpenProject)
      window.removeEventListener('titlebar:open-settings', onOpenSettings)
    }
  }, [openProject, openSettings])

  const commandPaletteOpen = dialogs.commandPalette.open
  const { show: showCommandPalette, close: closeCommandPalette } = dialogs.commandPalette

  const handleNewTerminal = useCallback(async () => {
    if (!getHarnessCapabilities().pty) return
    try {
      const pty = await createPtySession({ cwd: focusedDirectory }, focusedDirectory)
      const tab: TerminalTab = {
        id: pty.id,
        title: pty.title || t('components:terminal.terminal'),
        status: 'connecting',
      }
      layoutStore.addTerminalTab(tab, true)
    } catch (error) {
      uiErrorHandler('create terminal', error)
    }
  }, [focusedDirectory, t])

  const appKeybindingActions = useMemo<AppKeybindingActions>(
    () => ({
      openSettings,
      openProject,
      openCommandPalette: showCommandPalette,
      toggleSidebar: handleToggleSidebar,
      toggleRightPanel: handleToggleRightPanel,
      newTerminal: handleNewTerminal,
      toggleFocusedPaneFullscreen: handleToggleFocusedPaneFullscreen,
    }),
    [
      openSettings,
      openProject,
      handleToggleSidebar,
      handleToggleRightPanel,
      handleNewTerminal,
      handleToggleFocusedPaneFullscreen,
      showCommandPalette,
    ],
  )

  const keybindingHandlers = useAppKeybindings(
    appKeybindingActions,
    {
      focusedPaneId: paneLayout.focusedPaneId,
      isSplit: paneLayout.isSplit,
      splitEnabled: splitPaneEnabled,
    },
    focusedController,
  )

  useGlobalKeybindings(keybindingHandlers)

  const paletteActions = useMemo<PaletteCommandActions>(
    () => ({
      openSettings,
      openProject,
      openSettingsTab,
      openAutomations,
      openUsageStats,
      toggleSidebar: handleToggleSidebar,
      toggleRightPanel: handleToggleRightPanel,
      newTerminal: handleNewTerminal,
      toggleTerminal: () => layoutStore.toggleBottomPanel(),
    }),
    [
      openSettings,
      openProject,
      openSettingsTab,
      openAutomations,
      openUsageStats,
      handleToggleSidebar,
      handleToggleRightPanel,
      handleNewTerminal,
    ],
  )

  const baseCommands = usePaletteCommands(
    paletteActions,
    focusedController,
    useMemo(
      () => ({
        splitEnabled: splitPaneEnabled,
        toggleFocusedPaneFullscreen: handleToggleFocusedPaneFullscreen,
      }),
      [splitPaneEnabled, handleToggleFocusedPaneFullscreen],
    ),
  )

  const unifiedSearchActions = useMemo(
    () => ({
      openSession: handleSelectSession,
      openProject: (directory: string) => setCurrentDirectory(directory),
      openArchived: handleSelectSession,
    }),
    [handleSelectSession, setCurrentDirectory],
  )

  const unifiedSearchItems = useUnifiedSearchCommands(unifiedSearchActions, commandPaletteOpen)

  const commands = useMemo(
    () => [...baseCommands, ...unifiedSearchItems],
    [baseCommands, unifiedSearchItems],
  )

  const { showCloseDialog, handleCloseDialogConfirm, handleCloseDialogCancel } = dialogs.closeService

  // 惰性弹窗的挂载闩锁:未打开过就不渲染,避免把它们的 chunk 拉进启动路径
  const settingsMounted = useLatchedOpen(dialogs.settings.open)
  const surfaceMounted = useLatchedOpen(activeSurface !== null)
  const commandPaletteMounted = useLatchedOpen(commandPaletteOpen)
  const closeServiceMounted = useLatchedOpen(showCloseDialog)

  // 主区：surface + RightPanel 并排。Windows 全高侧栏模式下右侧列已有标题栏横跨整个宽度
  // （覆盖 RightPanel 上方），RightPanel 天然位于标题栏下方；网页/非全高模式没有全局标题栏，
  // 需用一条与主区 chat-topbar 同高同框的顶栏线横跨主区和右侧面板上方，并将 RightPanel
  // 整体下移到该顶栏下方，视觉上和桌面端保持一致。
  // 网页/Linux 桌面端没有固定的全宽顶栏：右侧面板以浮层从右侧滑入顶栏下方。
  // 为避免盖住工作状态面板（会话信息卡片）与对话内容，把主区内容让出面板宽度，
  // 通过 --right-drawer-width 下发给对话区与底部面板；Windows/macOS 桌面走 docked，
  // 移动端右栏是覆盖式 overlay（不挤压主区），二者都恒为 0。
  // 宽屏内嵌画布模式（桌面客户端 + Web 宽屏同步）：侧栏与 36px 顶托栏组成连续 bg-sidebar 底托，
  // 主对话区与右侧面板融合在同一张 rounded-xl 圆角大卡片内（中间用 1px 分割线分隔、无空隙）。
  const isDesktopInsetShell = !isMobileLayout

  const chatSurfaceNode = (
    <div
      ref={surfaceRef}
      data-desktop-inset-shell={isDesktopInsetShell && !desktopFullHeightSidebar ? '' : undefined}
      className={`relative flex-1 flex flex-col min-w-0 overflow-hidden ${webMainAreaTopBar ? 'z-20' : ''} ${
        isDesktopInsetShell && !desktopFullHeightSidebar
          ? 'rounded-xl border border-edge-muted bg-bg-100 shadow-[0_1px_2px_0_rgb(0_0_0/0.03)]'
          : ''
      }`}
      style={{ minWidth: `${CHAT_SURFACE_MIN_WIDTH}px` }}
    >
      <div
        data-chat-surface-stack=""
        data-covered={activeSurface ? '' : undefined}
        className="flex-1 min-h-0"
      >
        <div className={`h-full ${activeSurface ? 'invisible pointer-events-none' : ''}`}>
          <SplitContainer
            node={paneLayout.root}
            renderLeaf={renderPaneLeaf}
            fullscreenPaneId={paneLayout.fullscreenPaneId}
          />
        </div>
      </div>

      <BottomPanel
        directory={focusedDirectory}
        serverId={focusedServerId}
        className={`transition-[padding] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] ${activeSurface ? 'invisible pointer-events-none' : ''}`}
        style={{ paddingRight: 'var(--right-drawer-width, 0px)' }}
      />

      {/* 承载页:盖住聊天主区(不含侧栏/标题栏/右侧面板),承载自动化、
          后台任务等大块功能。 */}
      {surfaceMounted ? (
        <Suspense fallback={null}>
          <SurfacePage
            active={activeSurface}
            onClose={closeSurface}
            automationsDirectory={routeDirectory || currentDirectory || ''}
            automationsSessionId={currentSessionId}
          />
        </Suspense>
      ) : null}
    </div>
  )

  const desktopMainArea = (
    <div
      className={`flex-1 flex min-w-0 h-full overflow-hidden relative ${
        isDesktopInsetShell ? 'bg-sidebar pr-2 pb-2' : 'bg-background'
      }`}
      style={{ '--right-drawer-width': `${rightPanelDrawerWidth}px` } as React.CSSProperties}
    >
      {!desktopFullHeightSidebar && !isDesktopInsetShell && (
        <div
          className="absolute top-0 left-0 right-0 z-10 pointer-events-none bg-header border-b border-edge"
          style={{ height: 'var(--chat-header-height, 2.75rem)' }}
        />
      )}

      {desktopFullHeightSidebar ? (
        <div
          data-desktop-inset-shell={isDesktopInsetShell ? '' : undefined}
          className={`flex-1 flex min-w-0 h-full overflow-hidden ${
            isDesktopInsetShell
              ? 'rounded-xl border border-edge-muted bg-bg-100 shadow-[0_1px_2px_0_rgb(0_0_0/0.03)]'
              : ''
          }`}
        >
          {chatSurfaceNode}
          <RightPanel
            directory={focusedDirectory}
            sessionId={paneLayout.focusedSessionId}
            serverId={focusedServerId}
            inset={false}
            onOpenSession={(targetId, targetDir, targetServerId) =>
              handleSelectSession({ id: targetId, directory: targetDir, serverId: targetServerId })
            }
          />
        </div>
      ) : (
        <>
          {chatSurfaceNode}
          {usesCustomDesktopTitlebar() ? (
            // Windows/macOS 桌面：标题栏已横跨面板上方且固定，面板 docked 在其下方
            <div className="flex flex-col min-w-0 h-full" style={{ paddingTop: 'var(--chat-header-height, 2.75rem)' }}>
              <div className="flex-1 min-h-0 min-w-0">
                <RightPanel
                  directory={focusedDirectory}
                  sessionId={paneLayout.focusedSessionId}
                  serverId={focusedServerId}
                  inset={false}
                  onOpenSession={(targetId, targetDir, targetServerId) =>
                    handleSelectSession({ id: targetId, directory: targetDir, serverId: targetServerId })
                  }
                />
              </div>
            </div>
          ) : (
            // 网页/Linux：没有固定的全宽顶栏，右侧面板作为浮层从右边滑入顶栏下方，
            // 顶栏（对话区 Header）保持全宽不动，主区宽度也不被面板挤压。
            <div
              className={`absolute top-0 bottom-0 right-0 z-30 flex flex-col pointer-events-none ${
                isDesktopInsetShell ? 'pr-2 pb-2' : ''
              }`}
              style={{
                paddingTop: isDesktopInsetShell
                  ? 'calc(var(--chat-header-height, 2.75rem) + 0.5rem)'
                  : 'var(--chat-header-height, 2.75rem)',
              }}
            >
              <div className="flex-1 min-h-0 min-w-0 pointer-events-auto">
                <RightPanel
                  directory={focusedDirectory}
                  sessionId={paneLayout.focusedSessionId}
                  serverId={focusedServerId}
                  inset={false}
                  onOpenSession={(targetId, targetDir, targetServerId) =>
                    handleSelectSession({ id: targetId, directory: targetDir, serverId: targetServerId })
                  }
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )

  return (
    <div className={`relative flex h-full flex-col overflow-hidden ${isDesktopInsetShell ? 'bg-sidebar' : 'bg-bg-100'}`}>
      <InternalDragLayer />
      <ChatViewportProvider value={chatViewport}>
        {desktopFullHeightSidebar ? (
          // Windows 桌面：侧栏全高贯穿（竖线延伸到顶部），标题栏只覆盖主内容区上方
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <Sidebar
              isOpen={sidebarExpanded}
              selectedSessionId={paneLayout.focusedSessionId}
              onSelectSession={handleSelectSession}
              onNewSession={handleNewSession}
              onOpen={handleOpenSidebar}
              onClose={handleCloseSidebar}
              contextLimit={focusedController?.contextLimit}
              onOpenSettings={toggleSettings}
              onOpenAbout={openAboutSettings}
              projectDialogOpen={dialogs.project.open}
              onProjectDialogClose={closeProjectDialog}
              onOpenAutomations={toggleAutomations}
            />
            <div className="flex flex-col min-w-0 flex-1 h-full overflow-hidden">
              <DesktopTitlebar headerProps={desktopTitlebarHeaderProps} showNav={false} renderInWeb />
              {desktopMainArea}
            </div>
          </div>
        ) : (
          <>
            <DesktopTitlebar headerProps={desktopTitlebarHeaderProps} />
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              {/* 侧栏：移动端为覆盖式 overlay 抽屉（主界面不缩放、无 3D）；
                  桌面端为 docked 常驻列。 */}
              <Sidebar
                isOpen={sidebarExpanded}
                selectedSessionId={paneLayout.focusedSessionId}
                onSelectSession={handleSelectSession}
                onNewSession={handleNewSession}
                onOpen={handleOpenSidebar}
                onClose={handleCloseSidebar}
                contextLimit={focusedController?.contextLimit}
                onOpenSettings={toggleSettings}
                projectDialogOpen={dialogs.project.open}
                onProjectDialogClose={closeProjectDialog}
                onOpenAutomations={toggleAutomations}
              />

              {/* 主界面：移动端挂滑动手势（右滑开侧栏、从右边缘左滑开右栏）。 */}
              {isMobilePanelLayout ? (
                <div
                  className="relative flex min-h-0 min-w-0 flex-1"
                  onTouchStart={mainSwipe.onTouchStart}
                  onTouchMove={mainSwipe.onTouchMove}
                  onTouchEnd={mainSwipe.onTouchEnd}
                  onTouchCancel={mainSwipe.onTouchCancel}
                >
                  {desktopMainArea}
                </div>
              ) : (
                desktopMainArea
              )}
            </div>
          </>
        )}
        <ToastContainer onOpenAbout={openAboutSettings} />
        <GlobalContextMenu />
        <SessionAutoResumeCard
          onOpenSession={handleOpenAutoResumeSession}
          onResumeSession={handleResumeInterruptedSession}
        />

        <Suspense fallback={null}>
          {settingsMounted ? (
            <SettingsDialog
              isOpen={dialogs.settings.open}
              onClose={closeSettings}
              initialTab={dialogs.settings.initialTab}
            />
          ) : null}
          {commandPaletteMounted ? (
            <CommandPalette isOpen={commandPaletteOpen} onClose={closeCommandPalette} commands={commands} />
          ) : null}
        </Suspense>

        <Suspense fallback={null}>
          {closeServiceMounted ? (
            <CloseServiceDialog
              isOpen={showCloseDialog}
              onConfirm={handleCloseDialogConfirm}
              onCancel={handleCloseDialogCancel}
            />
          ) : null}
        </Suspense>
      </ChatViewportProvider>
    </div>
  )
}

export default App
