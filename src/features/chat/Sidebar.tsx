import { useState, useCallback, useEffect, useRef, memo } from 'react'
import { useTranslation } from 'react-i18next'
import { SidePanel } from './sidebar/SidePanel'
import { SidebarUpdateBadge } from './sidebar/SidebarUpdateBadge'
import { ProjectDialog } from './ProjectDialog'
import { useMultiServerStore } from '../../store/multiServerStore'
import { notificationStore } from '../../store/notificationStore'
import { useDirectory, useOverlayDialogA11y } from '../../hooks'
import { isAbsoluteDirectory, isSameDirectory, normalizeToForwardSlash } from '../../utils'
import { canUseNativeDirectoryPicker } from '../../utils/nativeFileIntegration'
import { getDesktopPlatform, usesCustomDesktopTitlebar } from '../../utils/tauri'
import { DESKTOP_TITLEBAR_HEIGHT } from '../../constants/desktopWindow'
import { DesktopNavControls } from '../../components/DesktopNavControls'
import { type ApiSession } from '../../api'
import { useChatViewport } from './chatViewport'

function clampSidebarWidth(width: number, minWidth: number, maxWidth: number) {
  return Math.min(Math.max(width, minWidth), maxWidth)
}

const SIDEBAR_TRANSITION_MS = 300
const SIDEBAR_SWIPE_LOCK_PX = 10
const SIDEBAR_SWIPE_HORIZONTAL_BIAS = 1.25
const SIDEBAR_SWIPE_CLOSE_PX = 80

type SidebarSwipeAxis = 'pending' | 'horizontal' | 'vertical'

interface SidebarProps {
  isOpen: boolean
  selectedSessionId: string | null
  onSelectSession: (session: ApiSession) => void
  onNewSession: (target?: { serverId?: string; directory?: string }) => void
  onOpen: () => void
  onClose: () => void
  contextLimit?: number
  onOpenSettings?: () => void
  /** 打开「关于」页：侧栏更新徽标点击后跳这里 */
  onOpenAbout?: () => void
  projectDialogOpen?: boolean
  onProjectDialogClose?: () => void
  onOpenAutomations?: () => void
}

export const Sidebar = memo(function Sidebar({
  isOpen,
  selectedSessionId,
  onSelectSession,
  onNewSession,
  onOpen,
  onClose,
  contextLimit,
  onOpenSettings,
  onOpenAbout,
  projectDialogOpen,
  onProjectDialogClose,
  onOpenAutomations,
}: SidebarProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [isProjectDialogOpen, setIsProjectDialogOpen] = useState(false)
  const [projectDialogKey, setProjectDialogKey] = useState(0)
  const { addDirectory, pruneInvalidDirectories, pathInfo, currentDirectory, savedDirectories } = useDirectory()
  // 已在项目里时，从当前项目路径起步，方便加相邻目录；否则回落 home。
  // 只接受绝对路径：URL 里可能是外部链接带来的 `../code/OCC`，不能带进弹窗。
  const projectDialogInitialPath = currentDirectory || pathInfo?.home

  // 历史版本可能把相对路径存进项目列表，后端会拒绝并导致项目「消失」。
  // 路径信息（home）就绪后清理一次；没有合法起点时宁可不动，避免误删。
  const hasInvalidSavedDirectories = savedDirectories.some(
    directory => !isAbsoluteDirectory(normalizeToForwardSlash(directory.path)),
  )
  useEffect(() => {
    if (!hasInvalidSavedDirectories) return
    if (!pathInfo?.home) return
    pruneInvalidDirectories()
  }, [hasInvalidSavedDirectories, pathInfo?.home, pruneInvalidDirectories])

  const { interaction, layout, actions } = useChatViewport()
  const isOverlay = interaction.sidebarBehavior === 'overlay'
  const touchCapable = interaction.touchCapable
  const isProjectDialogVisible = isProjectDialogOpen || !!projectDialogOpen

  const [isResizing, setIsResizing] = useState(false)
  const sidebarRef = useRef<HTMLDivElement>(null)
  const currentWidthRef = useRef(layout.sidebar.openWidth)
  const rafRef = useRef<number>(0)
  const transitionResizeTimerRef = useRef<number | null>(null)
  const overlayPanelRef = useRef<HTMLDivElement>(null)

  useOverlayDialogA11y({ isOpen: isOverlay && isOpen, onClose, containerRef: overlayPanelRef })

  // 移动端覆盖式侧栏打开或关闭时自动收起软键盘：
  // 防止对话输入框仍持有焦点导致打开侧栏时输入法顶起压缩列表，或关闭侧栏后搜索输入法残留。
  useEffect(() => {
    if (!isOverlay) return
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)
    ) {
      active.blur()
    }
  }, [isOverlay, isOpen])

  // 订阅多服务器焦点：focusedServerId 变化时本组件需重渲染，
  // 下方 ProjectDialog 的 serverId 才能跟着更新
  const { focusedServerId } = useMultiServerStore()
  const handleAddProject = useCallback(
    (path: string) => {
      // 项目列表按服务器分桶（srv:{serverId}:opencode-saved-directories），
      // 这里只写入当前活动主机的桶；切主机后各自看到自己的列表。
      const alreadySaved = savedDirectories.some(d => isSameDirectory(d.path, path))
      const added = addDirectory(path)
      if (!added) {
        notificationStore.toast('error', t('projectDialog.invalidPathTitle'), t('projectDialog.invalidPath'))
        return
      }
      // 已存在时 addDirectory 只切换当前目录、不改列表，界面上几乎没有反馈，
      // 用户会以为「添加没生效」。这里明确提示，而不是静默吞掉。
      if (alreadySaved) {
        notificationStore.toast('completed', t('projectDialog.alreadyInListTitle'), t('projectDialog.alreadyInList'))
      }
      if (!isOverlay) {
        onOpen()
      }
    },
    [addDirectory, isOverlay, onOpen, savedDirectories, t],
  )

  const openProjectDialog = useCallback(async () => {
    // 系统文件夹选择器只能浏览本机磁盘，仅当焦点服务器是本地服务器时使用；
    // 远程服务器必须用内置 ProjectDialog 通过 listDirectory(serverId) 远程浏览，
    // 否则会把本机路径当成远程项目的目录。
    if (canUseNativeDirectoryPicker(focusedServerId)) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog')
        const selected = await open({
          directory: true,
          multiple: false,
          title: t('sidebar.addProject', { defaultValue: 'Add project…' }),
        })
        if (typeof selected === 'string' && selected) {
          handleAddProject(selected)
        }
        return
      } catch {
        // 回退到内置 ProjectDialog
      }
    }
    setProjectDialogKey(key => key + 1)
    setIsProjectDialogOpen(true)
  }, [focusedServerId, handleAddProject, t])

  const closeProjectDialog = useCallback(() => {
    setIsProjectDialogOpen(false)
    onProjectDialogClose?.()
  }, [onProjectDialogClose])

  const persistSidebarWidth = useCallback(
    (nextWidth: number) => {
      const finalWidth = clampSidebarWidth(nextWidth, layout.sidebar.hardMinWidth, layout.sidebar.resizeMaxWidth)
      actions.setSidebarRequestedWidth(finalWidth)
      setIsResizing(false)
      return finalWidth
    },
    [actions, layout.sidebar.hardMinWidth, layout.sidebar.resizeMaxWidth],
  )

  const startResizing = useCallback(
    (e: React.MouseEvent) => {
      if (isOverlay) return
      e.preventDefault()

      const sidebar = sidebarRef.current
      if (!sidebar) return

      setIsResizing(true)
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(() => {
          const newWidth = clampSidebarWidth(
            moveEvent.clientX,
            layout.sidebar.hardMinWidth,
            layout.sidebar.resizeMaxWidth,
          )
          sidebar.style.width = `${newWidth}px`
          sidebar.style.setProperty('--sidebar-open-width', `${newWidth}px`)
          currentWidthRef.current = newWidth
        })
      }

      const handleMouseUp = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        document.removeEventListener('mousemove', handleMouseMove)
        document.removeEventListener('mouseup', handleMouseUp)
        persistSidebarWidth(currentWidthRef.current)
      }

      document.addEventListener('mousemove', handleMouseMove)
      document.addEventListener('mouseup', handleMouseUp)
    },
    [isOverlay, layout.sidebar.hardMinWidth, layout.sidebar.resizeMaxWidth, persistSidebarWidth],
  )

  const startTouchResizing = useCallback(
    (e: React.TouchEvent) => {
      if (isOverlay || !touchCapable || e.touches.length !== 1) return
      e.preventDefault()

      const sidebar = sidebarRef.current
      if (!sidebar) return

      setIsResizing(true)
      document.body.style.userSelect = 'none'

      const handleTouchMove = (moveEvent: TouchEvent) => {
        if (moveEvent.touches.length !== 1) return
        moveEvent.preventDefault()
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(() => {
          const newWidth = clampSidebarWidth(
            moveEvent.touches[0].clientX,
            layout.sidebar.hardMinWidth,
            layout.sidebar.resizeMaxWidth,
          )
          sidebar.style.width = `${newWidth}px`
          sidebar.style.setProperty('--sidebar-open-width', `${newWidth}px`)
          currentWidthRef.current = newWidth
        })
      }

      const handleTouchEnd = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        document.body.style.userSelect = ''
        document.removeEventListener('touchmove', handleTouchMove)
        document.removeEventListener('touchend', handleTouchEnd)
        document.removeEventListener('touchcancel', handleTouchEnd)
        persistSidebarWidth(currentWidthRef.current)
      }

      document.addEventListener('touchmove', handleTouchMove, { passive: false })
      document.addEventListener('touchend', handleTouchEnd)
      document.addEventListener('touchcancel', handleTouchEnd)
    },
    [isOverlay, layout.sidebar.hardMinWidth, layout.sidebar.resizeMaxWidth, persistSidebarWidth, touchCapable],
  )

  useEffect(() => {
    currentWidthRef.current = layout.sidebar.openWidth
  }, [layout.sidebar.openWidth])

  const handleBackdropClick = useCallback(() => {
    if (isOverlay && isOpen) {
      onClose()
    }
  }, [isOverlay, isOpen, onClose])

  const handleToggle = useCallback(() => {
    if (!isOverlay) {
      if (transitionResizeTimerRef.current !== null) window.clearTimeout(transitionResizeTimerRef.current)
      window.dispatchEvent(new CustomEvent('panel-resize-start'))
      transitionResizeTimerRef.current = window.setTimeout(() => {
        transitionResizeTimerRef.current = null
        window.dispatchEvent(new CustomEvent('panel-resize-end'))
      }, SIDEBAR_TRANSITION_MS + 50)
    }

    if (isOpen) {
      onClose()
    } else {
      onOpen()
    }
  }, [isOverlay, isOpen, onClose, onOpen])

  useEffect(() => {
    return () => {
      if (transitionResizeTimerRef.current !== null) {
        window.clearTimeout(transitionResizeTimerRef.current)
        window.dispatchEvent(new CustomEvent('panel-resize-end'))
      }
    }
  }, [])

  const handleSelectSession = useCallback(
    (session: ApiSession) => {
      onSelectSession(session)
      if (isOverlay) {
        onClose()
      }
    },
    [onClose, onSelectSession, isOverlay],
  )

  const touchStartX = useRef(0)
  const touchStartY = useRef(0)
  const touchDeltaX = useRef(0)
  const lastTouchX = useRef(0)
  const lastTouchTime = useRef(0)
  const touchVelocityX = useRef(0)
  const touchSwipeAxis = useRef<SidebarSwipeAxis>('pending')
  const [swipeX, setSwipeX] = useState(0)
  const isSwiping = useRef(false)
  const [isSwipingActive, setIsSwipingActive] = useState(false)

  const handleSidebarTouchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length !== 1) return
    const x = e.touches[0].clientX
    touchStartX.current = x
    touchStartY.current = e.touches[0].clientY
    lastTouchX.current = x
    lastTouchTime.current = performance.now()
    touchVelocityX.current = 0
    touchDeltaX.current = 0
    touchSwipeAxis.current = 'pending'
    isSwiping.current = false
    setIsSwipingActive(false)
  }, [])

  const handleSidebarTouchMove = useCallback((e: TouchEvent) => {
    if (e.touches.length !== 1) return

    const x = e.touches[0].clientX
    const deltaX = x - touchStartX.current
    const deltaY = e.touches[0].clientY - touchStartY.current
    const absX = Math.abs(deltaX)
    const absY = Math.abs(deltaY)

    const now = performance.now()
    const dt = now - lastTouchTime.current
    if (dt > 0) touchVelocityX.current = (x - lastTouchX.current) / dt
    lastTouchX.current = x
    lastTouchTime.current = now

    if (touchSwipeAxis.current === 'pending') {
      if (Math.max(absX, absY) < SIDEBAR_SWIPE_LOCK_PX) return

      touchSwipeAxis.current = absX > absY * SIDEBAR_SWIPE_HORIZONTAL_BIAS ? 'horizontal' : 'vertical'
      if (touchSwipeAxis.current === 'vertical') {
        isSwiping.current = false
        setIsSwipingActive(false)
        touchDeltaX.current = 0
        setSwipeX(0)
        return
      }
    }

    if (touchSwipeAxis.current !== 'horizontal') return

    if (e.cancelable) e.preventDefault()
    isSwiping.current = true
    setIsSwipingActive(true)
    const nextDeltaX = Math.min(0, deltaX)
    touchDeltaX.current = nextDeltaX
    setSwipeX(nextDeltaX)
  }, [])

  // React 的 onTouchMove 默认 passive，无法真正 preventDefault 且会报控制台警告；
  // 改为原生 { passive: false } 监听，只在水平左滑收起抽屉时拦截默认滚动。
  useEffect(() => {
    if (!isOverlay) return
    const el = overlayPanelRef.current
    if (!el) return
    el.addEventListener('touchmove', handleSidebarTouchMove, { passive: false })
    return () => el.removeEventListener('touchmove', handleSidebarTouchMove)
  }, [isOverlay, handleSidebarTouchMove])

  const handleSidebarTouchEnd = useCallback(() => {
    if (
      touchSwipeAxis.current === 'horizontal' &&
      isSwiping.current &&
      (touchDeltaX.current < -SIDEBAR_SWIPE_CLOSE_PX ||
        (touchDeltaX.current < -24 && touchVelocityX.current < -0.45))
    ) {
      onClose()
    }
    touchSwipeAxis.current = 'pending'
    isSwiping.current = false
    setIsSwipingActive(false)
    touchDeltaX.current = 0
    touchVelocityX.current = 0
    setSwipeX(0)
  }, [onClose])

  if (isOverlay) {
    const backdropProgress = isOpen
      ? Math.max(0, Math.min(1, 1 + Math.min(0, swipeX) / Math.max(1, layout.sidebar.overlayWidth)))
      : 0
    return (
      <>
        <div
          className={`
            fixed left-0 right-0 bg-[hsl(var(--always-black)/0.38)] backdrop-blur-[2px] z-30
            ${isSwipingActive ? '' : 'transition-opacity duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)]'}
            ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}
          `}
          style={{
            opacity: backdropProgress,
            top: 'calc(var(--overlay-safe-top, 0px) + var(--desktop-titlebar-height, 0px))',
            height: 'calc(100% - var(--overlay-safe-top, 0px) - var(--desktop-titlebar-height, 0px))',
          }}
          onClick={handleBackdropClick}
        />

        <div
          ref={overlayPanelRef}
          role="dialog"
          aria-modal={isOpen || undefined}
          aria-hidden={!isOpen || undefined}
          inert={!isOpen || undefined}
          onTouchStart={handleSidebarTouchStart}
          onTouchEnd={handleSidebarTouchEnd}
          onTouchCancel={handleSidebarTouchEnd}
          className={`
            fixed left-0 z-40
            flex flex-col bg-sidebar rounded-r-2xl border-r border-edge-muted shadow-floating overflow-hidden
            ${isSwipingActive ? '' : 'transition-transform duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)]'}
            ${isOpen ? 'translate-x-0' : '-translate-x-full'}
          `}
          style={{
            width: `${layout.sidebar.overlayWidth}px`,
            transform: isOpen ? `translateX(${Math.min(0, swipeX)}px)` : 'translateX(-100%)',
            top: 'calc(var(--overlay-safe-top, 0px) + var(--desktop-titlebar-height, 0px))',
            height: 'calc(100% - var(--overlay-safe-top, 0px) - var(--desktop-titlebar-height, 0px))',
          }}
        >
          <SidePanel
            onNewSession={onNewSession}
            onSelectSession={handleSelectSession}
            onCloseMobile={onClose}
            selectedSessionId={selectedSessionId}
            onAddProject={openProjectDialog}
            onOpenAutomations={onOpenAutomations}
            isMobile={true}
            isExpanded={true}
            onToggleSidebar={onClose}
            contextLimit={contextLimit}
            onOpenSettings={onOpenSettings}
            onOpenAbout={onOpenAbout}
            hideHeader={usesCustomDesktopTitlebar()}
          />
        </div>

        <ProjectDialog
          key={`mobile-${projectDialogKey}-${Number(isProjectDialogVisible)}`}
          isOpen={isProjectDialogVisible}
          onClose={closeProjectDialog}
          onSelect={handleAddProject}
          initialPath={projectDialogInitialPath}
          serverId={focusedServerId ?? undefined}
        />
      </>
    )
  }

  return (
    <>
      <div
        ref={sidebarRef}
        style={
          {
            width: `${layout.sidebar.dockedWidth}px`,
            '--sidebar-open-width': `${layout.sidebar.openWidth}px`,
          } as React.CSSProperties
        }
        className={`
          relative flex flex-col h-full bg-sidebar shrink-0 min-w-0
          ${isOpen ? 'overflow-visible' : 'overflow-hidden'}
          ${isResizing ? 'transition-none' : 'transition-[width] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none'}
        `}
      >
        <div className="flex flex-col h-full w-full overflow-hidden">
        {/* Windows 桌面与 Web 宽屏：侧边栏顶部 36px 工具栏 —— 承载侧栏开关 + 导航控件，
            与右侧顶托栏同高无缝衔接（无硬横线）。 */}
        {(getDesktopPlatform() === 'windows' || !usesCustomDesktopTitlebar()) && (
          <div
            data-sidebar-topbar
            className="flex items-center shrink-0 pl-2 pr-2 gap-1 select-none"
            style={{ height: DESKTOP_TITLEBAR_HEIGHT }}
          >
            <DesktopNavControls sidebarOpen={isOpen} onToggleSidebar={handleToggle} showExtra={isOpen} />
            <div data-tauri-drag-region={usesCustomDesktopTitlebar() || undefined} className="h-full min-w-0 flex-1" />
            {/* 更新徽标贴顶栏最右：下载/安装/就绪阶段常驻可见，不占额外行高。
                Windows 桌面走这条 topbar（hideHeader=true），macOS 走 SidePanel 的 headerContent。 */}
            {onOpenAbout && isOpen && <SidebarUpdateBadge onOpenAbout={onOpenAbout} />}
          </div>
        )}

        <SidePanel
          onNewSession={onNewSession}
          onSelectSession={onSelectSession}
          onCloseMobile={onClose}
          selectedSessionId={selectedSessionId}
          onAddProject={openProjectDialog}
          onOpenAutomations={onOpenAutomations}
          isMobile={false}
          isExpanded={isOpen}
          onToggleSidebar={handleToggle}
          contextLimit={contextLimit}
          onOpenSettings={onOpenSettings}
          onOpenAbout={onOpenAbout}
          hideHeader={getDesktopPlatform() === 'windows' || !usesCustomDesktopTitlebar()}
          headerContent={<DesktopNavControls sidebarOpen={isOpen} onToggleSidebar={handleToggle} showExtra={isOpen} />}
        />
        </div>

        {isOpen && (
          <div
            className={`
              group/resize absolute cursor-col-resize z-50 touch-none bg-transparent
              ${touchCapable ? '-right-[9px] w-[17px]' : '-right-[5px] w-[9px]'}
            `}
            style={{
              top: DESKTOP_TITLEBAR_HEIGHT,
              bottom: 8,
            }}
            onMouseDown={startResizing}
            onTouchStart={startTouchResizing}
          >
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-0 bottom-0 w-3.5 rounded-l-xl border-y-2 border-l-2 transition-[opacity,border-color] duration-200 ease-out ${
                touchCapable ? 'left-[8px]' : 'left-[4px]'
              } ${
                isResizing
                  ? 'opacity-100 border-accent-brand/70'
                  : 'opacity-0 border-text-100/28 group-hover/resize:opacity-100'
              }`}
              style={{
                maskImage: 'linear-gradient(to right, black 0px, black 3px, transparent 12px)',
                WebkitMaskImage: 'linear-gradient(to right, black 0px, black 3px, transparent 12px)',
              }}
            />
          </div>
        )}
      </div>

      <ProjectDialog
        key={`desktop-${projectDialogKey}-${Number(isProjectDialogVisible)}`}
        isOpen={isProjectDialogVisible}
        onClose={closeProjectDialog}
        onSelect={handleAddProject}
        initialPath={projectDialogInitialPath}
        serverId={focusedServerId ?? undefined}
      />
    </>
  )
})
