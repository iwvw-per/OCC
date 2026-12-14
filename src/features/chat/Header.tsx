import { useState, useRef, useEffect, useLayoutEffect, Suspense, lazy } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PanelRightOpenIcon,
  PanelRightCloseIcon,
  PanelBottomOpenIcon,
  PanelBottomCloseIcon,
  SidebarIcon,
  SplitHorizontalIcon,
  MaximizeIcon,
  MinimizeIcon,
  McpIcon,
  SpinnerIcon,
  GaugeIcon,
} from '../../components/Icons'
import { Dialog, IconButton, NativeTooltip } from '../../components/ui'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { OpenDirectoryButton } from './OpenDirectoryButton'
import { HeaderRunningIndicator } from './HeaderRunningIndicator'
import { messageStore, useHeaderSessionMeta } from '../../store'
import { useLayoutSelector, layoutStore } from '../../store/layoutStore'
import { serverStore } from '../../store/serverStore'
import { workStatusStore, useWorkStatus } from '../../store/workStatusStore'
import { useSessionContext } from '../../contexts/useSessionContext'
import { updateSession } from '../../api'
import { useDirectory } from '../../contexts/useDirectory'
import { getDirectoryName, uiErrorHandler } from '../../utils'
import { sessionKeyToServerId } from '../../utils/sessionKey'
import { useChatViewport } from './chatViewport'
import { isTauri, isTauriMobile } from '../../utils/tauri'

interface HeaderProps {
  onOpenSidebar?: () => void
  onToggleRightPanel?: () => void
  onSplitPane?: () => void
  isPaneFullscreen?: boolean
  onTogglePaneFullscreen?: () => void
  onNewSession?: (target?: { serverId?: string; directory?: string }) => void
  /** 桌面端标题栏内嵌模式：不占独立行高，去掉背景/边框，嵌入 DesktopTitlebar */
  embedded?: boolean
}

/** MCP 面板较重（拉状态 + resources）：仅在打开弹窗时才加载 */
const McpPanel = lazy(() => import('../../components/McpPanel').then(module => ({ default: module.McpPanel })))

interface SessionTitleControlProps {
  compact: boolean
  isEditingTitle: boolean
  editTitle: string
  sessionTitle: string
  titleInputRef: React.RefObject<HTMLInputElement | null>
  setEditTitle: (value: string) => void
  setIsEditingTitle: (value: boolean) => void
  handleRename: () => void
  handleStartEdit: () => void
  clickToRenameTitle: string
}

function SessionTitleControl({
  compact,
  isEditingTitle,
  editTitle,
  sessionTitle,
  titleInputRef,
  setEditTitle,
  setIsEditingTitle,
  handleRename,
  handleStartEdit,
  clickToRenameTitle,
}: SessionTitleControlProps) {
  // 编辑态宽度贴合文字：<input> 不会随 value 自动伸缩，用隐藏镜像 span 量测
  // 同字体的文字宽度，再作为 input 的宽度。纯 CSS 的 ch 单位在中文/中英混排下
  // 偏差明显，镜像法不依赖字体度量假设。
  const measureRef = useRef<HTMLSpanElement>(null)
  const [inputWidth, setInputWidth] = useState<number | null>(null)

  useLayoutEffect(() => {
    if (!isEditingTitle) return
    const node = measureRef.current
    if (!node) return
    // 量测的是「当前输入值」而非原始标题，这样删除/新增字符时宽度实时跟随。
    setInputWidth(node.getBoundingClientRect().width)
  }, [isEditingTitle, editTitle, compact])

  // 编辑态要同时对齐两件事，缺一都会让文字在切换时跳一下：
  //
  // 1. 盒高。<button> 在 height:auto 下按内容算 33px（行高 21px + 上下 padding 12px），
  //    <input> 固有高度只有 30px，不钉死的话容器会从 37px 塌到 34px。
  // 2. 文字墨迹。<input> 会把单行文字放在内容盒偏下 1px 的位置（浏览器内边距
  //    舍入），即使盒高一致，文字整体也比按钮态低 1px。把上内边距减 1px、
  //    下内边距加 1px 抵消，总高度不变但文字上移回原位。
  //
  // 实测（截图像素比对）：未补偿时文字墨迹低 1.00px，补偿后 0.00px。
  // 用行内样式而非 Tailwind 任意值：`calc()` 里的减法需要空格，
  // 而类名中的空格会被拆成多个类，写不出有效规则。
  const inputPad = compact ? '1px' : '1.5px'
  const inputClass = cn(
    'font-medium text-text-100 bg-transparent border-none outline-none',
    compact ? 'h-[calc(1.5em+0.5rem)] px-1.5 text-ui-caption' : 'h-[calc(1.5em+0.75rem)] px-3 text-ui-base',
  )
  const inputStyle = {
    paddingTop: `calc(${inputPad} - 1px)`,
    paddingBottom: `calc(${inputPad} + 1px)`,
  }
  const buttonClass = cn(
    'font-medium text-text-100 transition-colors truncate max-w-full text-left cursor-text select-none',
    compact ? 'py-1 px-1.5 text-ui-caption' : 'py-1.5 px-3 text-ui-base',
  )

  return (
    <div
      className={cn(
        'relative flex items-center rounded-lg transition-colors duration-150 p-0.5 min-w-0 max-w-full',
        // w-fit：宽度贴合标题内容（短标题不占满整行，避免大片空白热区）。
        // 编辑态同样不撑满，由量测出的 inputWidth 决定。
        'w-fit',
        // hover 只用底色，不用 border：border 占盒模型空间，悬停加边框会撑大 1~2px 推动相邻元素。
        isEditingTitle ? 'bg-bg-000 shadow-[inset_0_0_0_1px_hsl(var(--border-200)/0.65)]' : cn('bg-transparent', interactive.subtle),
      )}
    >
      {isEditingTitle ? (
        <>
          <input
            ref={titleInputRef}
            type="text"
            value={editTitle}
            onChange={e => setEditTitle(e.target.value)}
            onBlur={handleRename}
            onKeyDown={e => {
              if (e.key === 'Enter') handleRename()
              if (e.key === 'Escape') setIsEditingTitle(false)
            }}
            className={inputClass}
            style={{ ...inputStyle, ...(inputWidth === null ? {} : { width: `${Math.ceil(inputWidth)}px` }) }}
          />
          {/* 量测镜像：与 input 同字体同内边距，内容为当前输入值。
              absolute + invisible 使其不参与布局、不可见，但仍可被量测。
              内边距必须与 input 用同一份 inputStyle，否则量出的宽度会差 0.5px。 */}
          <span
            ref={measureRef}
            aria-hidden
            className={cn(inputClass, 'pointer-events-none invisible absolute whitespace-pre w-auto')}
            style={inputStyle}
          >
            {editTitle || ' '}
          </span>
        </>
      ) : (
        <NativeTooltip>
          <button type="button" onClick={handleStartEdit} className={buttonClass} title={clickToRenameTitle}>
            {sessionTitle}
          </button>
        </NativeTooltip>
      )}
    </div>
  )
}

export function Header({
  onOpenSidebar,
  onToggleRightPanel,
  onSplitPane,
  isPaneFullscreen = false,
  onTogglePaneFullscreen,
  onNewSession,
  embedded = false,
}: HeaderProps) {
  const { t } = useTranslation('chat')
  const { sessionId, sessionDirectory, sessionTitle: currentSessionTitle } = useHeaderSessionMeta()
  const rightPanelOpen = useLayoutSelector(s => s.rightPanelOpen)
  const bottomPanelOpen = useLayoutSelector(s => s.bottomPanelOpen)
  const workStatus = useWorkStatus()
  const { refresh } = useSessionContext()
  const { currentDirectory } = useDirectory()
  const { presentation, interaction } = useChatViewport()

  // 移动端（overlay）下右栏与底栏都是全屏 sheet，且同层；开一个前先关另一个，
  // 避免两个全屏面板叠在一起、关掉上面那个才露出下面那个。
  const handleToggleBottomPanel = () => {
    if (interaction.bottomPanelBehavior === 'overlay' && !bottomPanelOpen && rightPanelOpen) {
      layoutStore.closeRightPanel()
    }
    layoutStore.toggleBottomPanel()
  }

  const [mcpDialogOpen, setMcpDialogOpen] = useState(false)
  const [isEditingTitle, setIsEditingTitle] = useState(false)
  const [editTitle, setEditTitle] = useState('')
  const titleInputRef = useRef<HTMLInputElement>(null)

  const sessionTitle = currentSessionTitle || t('header.newChat')
  const isCompact = presentation.isCompact
  // 移动端：顶栏只保留会话标题与面板开关，
  // 隐藏分享、MCP、工作状态三个按钮，避免窄屏顶栏过于拥挤。
  // 用 overlay 布局判定（覆盖 Tauri 移动端 + 手机浏览器/PWA），
  // 而非 isTauriMobile()——后者只看 Tauri UA，会让手机浏览器仍渲染全部按钮。
  const isMobileLayout = interaction.sidebarBehavior === 'overlay'

  useEffect(() => {
    document.title = currentSessionTitle ? `${currentSessionTitle} - OCC` : 'OCC'
    return () => {
      document.title = 'OCC'
    }
  }, [currentSessionTitle])

  useEffect(() => {
    setIsEditingTitle(false)
  }, [sessionId])

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus()
      titleInputRef.current.select()
    }
  }, [isEditingTitle])

  const handleStartEdit = () => {
    if (!sessionId) return
    setEditTitle(sessionTitle)
    setIsEditingTitle(true)
  }

  const handleRename = async () => {
    if (!sessionId || !editTitle.trim() || editTitle === sessionTitle) {
      setIsEditingTitle(false)
      return
    }
    try {
      const updated = await updateSession(sessionId, { title: editTitle.trim() }, sessionDirectory || currentDirectory)
      messageStore.updateSessionMetadata(sessionId, { title: updated.title })
      refresh()
    } catch (e) {
      uiErrorHandler('rename session', e)
    } finally {
      setIsEditingTitle(false)
    }
  }

  const targetDirectory = sessionDirectory || currentDirectory
  const canOpenDirectory = isTauri() && !isTauriMobile() && !!targetDirectory
  // 系统文件管理器只能打开本机磁盘。远程服务器（经网关访问）的目录通常在本机
  // 不存在；但 AI Agent 实例可能就跑在本机，此时该路径确实存在，仍应直接用本机
  // 程序打开。OpenDirectoryButton 内部用 canOpenDirectoryNatively 判定，本机不
  // 存在的远程路径退回应用内右侧面板的文件树（走 listDirectory(serverId) 远程读取）。
  const targetServerId = sessionId ? sessionKeyToServerId(sessionId) : serverStore.getActiveServerId()

  const titleControl = (
    <SessionTitleControl
      compact={isCompact || embedded}
      isEditingTitle={isEditingTitle}
      editTitle={editTitle}
      sessionTitle={sessionTitle}
      titleInputRef={titleInputRef}
      setEditTitle={setEditTitle}
      setIsEditingTitle={setIsEditingTitle}
      handleRename={handleRename}
      handleStartEdit={handleStartEdit}
      clickToRenameTitle={t('header.clickToRename')}
    />
  )

  // 桌面端标题栏内嵌：不占独立行高，去掉背景/边框，与 DesktopTitlebar 同排。
  // data-chat-header-shadow 锚点由 ChatPane 在 pane 内保留占位（斜杠/提及菜单按 pane root 查找）。
  if (embedded) {
    const projectBreadcrumb = targetDirectory ? getDirectoryName(targetDirectory) : null
    const embeddedBtnClass = cn('h-7 w-7 text-text-200 hover:text-text-100', interactive.subtle)

    return (
      <div className="flex h-full w-full items-center min-w-0">
        {/* 会话标题在顶部左侧（带项目面包屑前缀）；标题与右侧按钮之间为拖拽区。
            空间分配：标题组按内容宽度自适应（max-w 限制不超过可用空间），
            拖拽区 flex-1 占满剩余 —— 拖拽区必须尽可能大，否则窗口无法拖动。
            注意：标题容器不能用 flex-1 撑满，那会吃掉拖拽区（曾导致拖拽失效）。 */}
        <div className="flex items-center gap-1 min-w-0 max-w-full z-20 pl-1">
          {interaction.sidebarBehavior === 'overlay' && onOpenSidebar && (
            <IconButton
              aria-label={t('header.openSidebar')}
              onClick={onOpenSidebar}
              className={embeddedBtnClass}
            >
              <SidebarIcon size={15} />
            </IconButton>
          )}
          {projectBreadcrumb && (
            <span className="hidden sm:inline-flex items-center gap-0.5 text-ui-caption font-medium text-text-300 shrink-0 max-w-[180px] select-none">
              {onNewSession ? (
                <NativeTooltip>
                  <button
                    type="button"
                    onClick={() => onNewSession({ serverId: targetServerId, directory: targetDirectory })}
                    className={cn(
                      'min-w-0 truncate rounded-lg py-1 px-1.5 text-left transition-colors duration-150',
                      interactive.subtle,
                      interactive.focusRingCompact,
                    )}
                    title={t('sidebar.newTaskInDirectory')}
                    aria-label={`${projectBreadcrumb} · ${t('sidebar.newTaskInDirectory')}`}
                  >
                    {projectBreadcrumb}
                  </button>
                </NativeTooltip>
              ) : (
                <span className="truncate pl-1.5 pr-0.5">{projectBreadcrumb}</span>
              )}
              <span className="text-text-400 font-normal px-0.5" aria-hidden="true">
                /
              </span>
            </span>
          )}
          {/* min-w-0 允许收缩；宽度贴合标题内容，不撑满容器。 */}
          <div className="min-w-0 shrink">{titleControl}</div>
          <HeaderRunningIndicator
            sessionId={sessionId}
            directory={targetDirectory}
            serverId={targetServerId}
            compact
          />
        </div>

        <div data-tauri-drag-region className="h-full min-w-0 flex-1" />

        {sessionId && (
          <div className="flex items-center gap-0.5 pointer-events-auto shrink-0 z-20 pr-1">
          {canOpenDirectory && (
            <OpenDirectoryButton
              directory={targetDirectory}
              serverId={targetServerId}
              onOpenInApp={() => layoutStore.openRightPanel('files')}
            />
          )}

          {onTogglePaneFullscreen && (
            <IconButton
              aria-label={isPaneFullscreen ? t('header.exitFullscreenPane') : t('header.enterFullscreenPane')}
              title={isPaneFullscreen ? t('header.exitFullscreenPane') : t('header.enterFullscreenPane')}
              aria-pressed={isPaneFullscreen}
              onClick={onTogglePaneFullscreen}
              className={cn(
                'h-7 w-7',
                isPaneFullscreen ? interactive.toggleActive : 'text-text-200 hover:text-text-100',
                interactive.subtle,
              )}
            >
              {isPaneFullscreen ? <MinimizeIcon size={15} /> : <MaximizeIcon size={15} />}
            </IconButton>
          )}

          {onSplitPane && (
            <IconButton
              aria-label={t('header.splitPane')}
              title={t('header.splitPane')}
              onClick={onSplitPane}
              className={embeddedBtnClass}
            >
              <SplitHorizontalIcon size={15} />
            </IconButton>
          )}

          <IconButton
            aria-label={bottomPanelOpen ? t('header.closeBottomPanel') : t('header.openBottomPanel')}
            title={bottomPanelOpen ? t('header.closeBottomPanel') : t('header.openBottomPanel')}
            aria-pressed={bottomPanelOpen}
            onClick={handleToggleBottomPanel}
            className={cn(
              'h-7 w-7',
              bottomPanelOpen ? interactive.toggleActive : 'text-text-200 hover:text-text-100',
              interactive.subtle,
            )}
          >
            {bottomPanelOpen ? <PanelBottomCloseIcon size={15} /> : <PanelBottomOpenIcon size={15} />}
          </IconButton>

          <IconButton
            aria-label={rightPanelOpen ? t('header.closePanel') : t('header.openPanel')}
            title={rightPanelOpen ? t('header.closePanel') : t('header.openPanel')}
            aria-pressed={rightPanelOpen}
            onClick={onToggleRightPanel ?? (() => layoutStore.toggleRightPanel())}
            className={cn(
              'h-7 w-7',
              rightPanelOpen ? interactive.toggleActive : 'text-text-200 hover:text-text-100',
              interactive.subtle,
            )}
          >
            {rightPanelOpen ? <PanelRightCloseIcon size={15} /> : <PanelRightOpenIcon size={15} />}
          </IconButton>

          <IconButton
            aria-label={t('workStatus.railToggle')}
            title={t('workStatus.railToggle')}
            aria-pressed={workStatus.enabled}
            onClick={() => workStatusStore.toggleEnabled()}
            className={cn(
              'h-7 w-7',
              workStatus.enabled ? interactive.toggleActive : 'text-text-200 hover:text-text-100',
              interactive.subtle,
            )}
          >
            <GaugeIcon size={15} />
          </IconButton>

          <IconButton
            aria-label={t('header.mcpStatus')}
            title={t('header.mcpStatus')}
            onClick={() => setMcpDialogOpen(true)}
            className={embeddedBtnClass}
          >
            <McpIcon size={15} />
          </IconButton>

            <span className="h-3.5 w-px bg-edge-muted ml-1" aria-hidden="true" />
          </div>
        )}

        <Dialog
          isOpen={mcpDialogOpen}
          onClose={() => setMcpDialogOpen(false)}
          title={t('header.mcpStatus')}
          width="min(560px, calc(100vw - 24px))"
          className="max-h-[70vh]!"
          rawContent
        >
          {mcpDialogOpen && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-12 text-text-400">
                  <SpinnerIcon size={16} className="animate-spin" />
                </div>
              }
            >
              <McpPanel onClose={() => setMcpDialogOpen(false)} />
            </Suspense>
          )}
        </Dialog>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'chat-topbar flex justify-between items-center z-20 transition-colors duration-200 relative border-b',
        isMobileLayout
          ? 'bg-bg-100/82 backdrop-blur-md border-edge-muted/70'
          : 'bg-header border-edge-muted',
        isCompact ? 'px-2' : 'px-4',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 z-20">
        {interaction.sidebarBehavior === 'overlay' && onOpenSidebar && (
          <IconButton
            aria-label={t('header.openSidebar')}
            onClick={onOpenSidebar}
            className={cn(
              isMobileLayout ? 'h-10 w-10' : '',
              'text-text-300 hover:text-text-100',
              interactive.subtle,
            )}
          >
            <SidebarIcon size={17} />
          </IconButton>
        )}

        <div
          className={cn(
            'min-w-0 flex-1 flex items-center gap-1.5',
            isMobileLayout ? '' : 'max-w-[min(720px,72%)]',
          )}
        >
          <div className="min-w-0 shrink">{titleControl}</div>
          <HeaderRunningIndicator
            sessionId={sessionId}
            directory={targetDirectory}
            serverId={targetServerId}
            compact={isCompact || isMobileLayout}
          />
        </div>
      </div>

      {sessionId && (
        <div className="flex items-center gap-1 pointer-events-auto shrink-0 z-20">
        <div className="flex items-center gap-0.5">
          {!isMobileLayout && canOpenDirectory && (
            <OpenDirectoryButton
              directory={targetDirectory}
              serverId={targetServerId}
              onOpenInApp={() => layoutStore.openRightPanel('files')}
            />
          )}

          {!isMobileLayout && onTogglePaneFullscreen && (
            <IconButton
              aria-label={isPaneFullscreen ? t('header.exitFullscreenPane') : t('header.enterFullscreenPane')}
              onClick={onTogglePaneFullscreen}
              className={cn(
                isPaneFullscreen
                  ? interactive.toggleActive
                  : 'text-text-300 hover:text-text-100 border border-transparent',
                interactive.subtle,
              )}
            >
              {isPaneFullscreen ? <MinimizeIcon size={16} /> : <MaximizeIcon size={16} />}
            </IconButton>
          )}

          {!isMobileLayout && onSplitPane && (
            <IconButton
              aria-label={t('header.splitPane')}
              title={t('header.splitPane')}
              onClick={onSplitPane}
              className={cn('text-text-300 hover:text-text-100', interactive.subtle)}
            >
              <SplitHorizontalIcon size={16} />
            </IconButton>
          )}

          {/* 移动端合并工作区入口：RightPanel 已集成改动/文件/终端，隐藏冗余的底部面板开关 */}
          {!isMobileLayout && (
            <IconButton
              aria-label={bottomPanelOpen ? t('header.closeBottomPanel') : t('header.openBottomPanel')}
              title={bottomPanelOpen ? t('header.closeBottomPanel') : t('header.openBottomPanel')}
              aria-pressed={bottomPanelOpen}
              onClick={handleToggleBottomPanel}
              className={cn(
                bottomPanelOpen
                  ? interactive.toggleActive
                  : 'text-text-300 hover:text-text-100 border border-transparent',
                interactive.subtle,
              )}
            >
              {bottomPanelOpen ? <PanelBottomCloseIcon size={16} /> : <PanelBottomOpenIcon size={16} />}
            </IconButton>
          )}

          <IconButton
            aria-label={rightPanelOpen ? t('header.closePanel') : t('header.openPanel')}
            title={rightPanelOpen ? t('header.closePanel') : t('header.openPanel')}
            aria-pressed={rightPanelOpen}
            onClick={onToggleRightPanel ?? (() => layoutStore.toggleRightPanel())}
            className={cn(
              isMobileLayout ? 'h-10 w-10' : '',
              rightPanelOpen ? interactive.toggleActive : 'text-text-300 hover:text-text-100',
              interactive.subtle,
            )}
          >
            {rightPanelOpen ? <PanelRightCloseIcon size={17} /> : <PanelRightOpenIcon size={17} />}
          </IconButton>

          {!isMobileLayout && (
            <IconButton
              aria-label={t('workStatus.railToggle')}
              title={t('workStatus.railToggle')}
              aria-pressed={workStatus.enabled}
              onClick={() => workStatusStore.toggleEnabled()}
              className={cn(
                workStatus.enabled
                  ? interactive.toggleActive
                  : 'text-text-300 hover:text-text-100 border border-transparent',
                interactive.subtle,
              )}
            >
              <GaugeIcon size={16} />
            </IconButton>
          )}

          {/* MCP 连接状态与开关：弹窗内嵌 McpPanel（懒加载）。移动端隐藏。 */}
          {!isMobileLayout && (
            <IconButton
              aria-label={t('header.mcpStatus')}
              title={t('header.mcpStatus')}
              onClick={() => setMcpDialogOpen(true)}
              className={cn('text-text-300 hover:text-text-100', interactive.subtle)}
            >
              <McpIcon size={16} />
            </IconButton>
          )}

          </div>
        </div>
      )}

      {/* MCP 服务器状态与开关。
          高度：McpPanel 根节点是 h-full，弹窗必须给出确定高度，否则内部列表的 overflow-auto 不生效；
          这里让它按内容自适应、上限 70vh（Dialog 的 inline max-height:100% 需用 important 覆盖）。 */}
      <Dialog
        isOpen={mcpDialogOpen}
        onClose={() => setMcpDialogOpen(false)}
        title={t('header.mcpStatus')}
        width="min(560px, calc(100vw - 24px))"
        className="max-h-[70vh]!"
        rawContent
      >
        {mcpDialogOpen && (
          <Suspense
            fallback={
              <div className="flex items-center justify-center py-12 text-text-400">
                <SpinnerIcon size={16} className="animate-spin" />
              </div>
            }
          >
            <McpPanel onClose={() => setMcpDialogOpen(false)} />
          </Suspense>
        )}
      </Dialog>

      {/* 测量锚点，不是装饰：斜杠菜单 / @ 提及菜单用它的底边作为弹出层
          不可越过的上边界（见 SlashCommandMenu / MentionMenu）。
          底边由 Header 自身的 border-b 表达，这里保持透明、只负责留出缓冲高度。 */}
      <div data-chat-header-shadow className="absolute top-full left-0 right-0 h-8 pointer-events-none" />
    </div>
  )
}
