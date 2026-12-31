import { lazy, memo, Suspense, useCallback, useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useLayoutSelector, layoutStore, type PanelTab } from '../store/layoutStore'
import { PanelContainer } from './PanelContainer'
import { createPtySession, removePtySession } from '../api/pty'
import { getHarnessCapabilities } from '../api/harness/registry'
import type { TerminalTab } from '../store/layoutStore'
import { useKeybindingLabel } from '../hooks'
import { ShortcutBadge, ResizablePanel } from './ui'
import { FolderIcon, GitCommitIcon, GitWorktreeIcon, McpIcon, SkillsIcon, StatsIcon, TerminalIcon, TimelineIcon } from './Icons'
import { logger } from '../utils/logger'
import { normalizeToForwardSlash, uiErrorHandler } from '../utils'
import { useChatViewport } from '../features/chat/chatViewport'
import { ErrorBoundary } from './ErrorBoundary'

const SessionChangesPanel = lazy(() =>
  import('./SessionChangesPanel').then(module => ({ default: module.SessionChangesPanel })),
)
const FileExplorer = lazy(() => import('./FileExplorer').then(module => ({ default: module.FileExplorer })))
const FilePreviewTab = lazy(() => import('./FileExplorer').then(module => ({ default: module.FilePreviewTab })))
const Terminal = lazy(() => import('./Terminal').then(module => ({ default: module.Terminal })))
const McpPanel = lazy(() => import('./McpPanel').then(module => ({ default: module.McpPanel })))
const SkillPanel = lazy(() => import('./SkillPanel').then(module => ({ default: module.SkillPanel })))
const WorktreePanel = lazy(() => import('./WorktreePanel').then(module => ({ default: module.WorktreePanel })))
const SessionStatsPanel = lazy(() =>
  import('./SessionStatsPanel').then(module => ({ default: module.SessionStatsPanel })),
)
const TimelinePanel = lazy(() => import('./TimelinePanel').then(module => ({ default: module.TimelinePanel })))
const SidechatPanel = lazy(() => import('./SidechatPanel').then(module => ({ default: module.SidechatPanel })))

function PanelFallback() {
  const { t } = useTranslation(['components', 'common'])
  return (
    <div className="flex items-center justify-center h-full text-text-400 text-ui-caption">
      {t('rightPanel.loadingPanel')}
    </div>
  )
}

interface RightPanelEmptyStateProps {
  sessionId?: string | null
  onNewTerminal: () => void
  showTerminal?: boolean
  showTimeline?: boolean
}

/**
 * 右侧面板没有打开任何标签页时的初始页:
 * 用一组快捷入口代替空白,新开面板时也能直接进入常用视图。
 */
function RightPanelEmptyState({ sessionId, onNewTerminal, showTerminal = true, showTimeline = true }: RightPanelEmptyStateProps) {
  const { t } = useTranslation(['components', 'common'])
  const newTerminalShortcut = useKeybindingLabel('newTerminal')

  const actions = [
    sessionId
      ? {
          key: 'changes',
          icon: <GitCommitIcon size={14} />,
          label: t('panelContainer.changes'),
          shortcut: undefined,
          onClick: () => layoutStore.addChangesTab('right'),
        }
      : null,
    {
      key: 'files',
      icon: <FolderIcon size={14} />,
      label: t('panelContainer.files'),
      shortcut: undefined,
      onClick: () => layoutStore.addFilesTab('right'),
    },
    showTerminal
      ? {
          key: 'terminal',
          icon: <TerminalIcon size={14} />,
          label: t('terminal.terminal'),
          shortcut: newTerminalShortcut,
          onClick: onNewTerminal,
        }
      : null,
    {
      key: 'mcp',
      icon: <McpIcon size={14} />,
      label: t('panelContainer.mcpServers'),
      shortcut: undefined,
      onClick: () => layoutStore.addMcpTab('right'),
    },
    {
      key: 'skill',
      icon: <SkillsIcon size={14} />,
      label: t('panelContainer.skills'),
      shortcut: undefined,
      onClick: () => layoutStore.addSkillTab('right'),
    },
    {
      key: 'worktree',
      icon: <GitWorktreeIcon size={14} />,
      label: t('panelContainer.worktrees'),
      shortcut: undefined,
      onClick: () => layoutStore.addWorktreeTab('right'),
    },
    sessionId
      ? {
          key: 'stats',
          icon: <StatsIcon size={14} />,
          label: t('panelContainer.stats'),
          shortcut: undefined,
          onClick: () => layoutStore.addStatsTab('right'),
        }
      : null,
    sessionId && showTimeline
      ? {
          key: 'timeline',
          icon: <TimelineIcon size={14} />,
          label: t('panelContainer.timeline'),
          shortcut: undefined,
          onClick: () => layoutStore.addTimelineTab('right'),
        }
      : null,
  ].filter((action): action is NonNullable<typeof action> => action !== null)

  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <div className="flex w-full max-w-xs flex-col gap-0.5 rounded-xl border border-edge-muted/90 bg-card/80 p-1.5 shadow-inset-highlight">
        {actions.map(action => (
          <button
            key={action.key}
            type="button"
            onClick={action.onClick}
            className="flex h-8 w-full cursor-default-ui select-none items-center gap-2 rounded-md px-2.5 text-left text-ui-caption text-text-200 transition-colors duration-150 hover:bg-hover active:bg-selected"
          >
            <span className="shrink-0 text-text-400">{action.icon}</span>
            <span className="min-w-0 flex-1 truncate">{action.label}</span>
            {action.shortcut ? <ShortcutBadge>{action.shortcut}</ShortcutBadge> : null}
          </button>
        ))}
      </div>
    </div>
  )
}

interface RightPanelProps {
  directory?: string
  sessionId?: string | null
  /** 数据所属服务器（跟随焦点 session；缺省用活动服务器） */
  serverId?: string
  inline?: boolean
  renderPanelContent?: boolean
  /** 桌面端伴随圆角嵌板模式 */
  inset?: boolean
  /** 侧边对话点击「在主窗口打开」时回调 */
  onOpenSession?: (sessionId: string, directory?: string, serverId?: string) => void
}

export const RightPanel = memo(function RightPanel({
  directory,
  sessionId,
  serverId,
  inline = false,
  renderPanelContent = true,
  inset = false,
  onOpenSession,
}: RightPanelProps) {
  const { t } = useTranslation(['components', 'common'])
  const rightPanelOpen = useLayoutSelector(s => s.rightPanelOpen)
  const rightPanelWidth = useLayoutSelector(s => s.rightPanelWidth)
  const { interaction, layout } = useChatViewport()
  const normalizedDirectory = directory ? normalizeToForwardSlash(directory) : undefined

  // 追踪面板 resize 状态
  const [isPanelResizing, setIsPanelResizing] = useState(false)
  useEffect(() => {
    const onStart = () => setIsPanelResizing(true)
    const onEnd = () => setIsPanelResizing(false)
    window.addEventListener('panel-resize-start', onStart)
    window.addEventListener('panel-resize-end', onEnd)
    return () => {
      window.removeEventListener('panel-resize-start', onStart)
      window.removeEventListener('panel-resize-end', onEnd)
    }
  }, [])

  // 关闭终端时清理 PTY 会话
  const handleCloseTerminal = useCallback(
    async (ptyId: string) => {
      try {
        await removePtySession(ptyId, normalizedDirectory, serverId)
      } catch {
        // ignore cleanup errors
      }
    },
    [normalizedDirectory, serverId],
  )

  const capabilities = getHarnessCapabilities(serverId)
  const supportsPty = capabilities.pty

  // 创建新终端
  const handleNewTerminal = useCallback(async () => {
    if (!supportsPty) return
    try {
      logger.log('[RightPanel] Creating PTY session, directory:', normalizedDirectory, 'server:', serverId)
      const pty = await createPtySession({ cwd: normalizedDirectory }, normalizedDirectory, serverId)
      logger.log('[RightPanel] PTY created:', pty)
      const tab: TerminalTab = {
        id: pty.id,
        title: pty.title || t('terminal.terminal'),
        status: 'connecting',
        serverId,
      }
      layoutStore.addTerminalTab(tab, true, 'right')
    } catch (error) {
      uiErrorHandler('create terminal', error)
    }
  }, [normalizedDirectory, serverId, supportsPty, t])

  // 渲染内容
  const renderContent = useCallback(
    (activeTab: PanelTab | null) => {
      if (!activeTab) {
        return <RightPanelEmptyState sessionId={sessionId} onNewTerminal={handleNewTerminal} showTerminal={supportsPty} showTimeline={capabilities.timeline} />
      }

      return (
        <ErrorBoundary variant="panel" scope="right-panel" resetKeys={[serverId, sessionId]}>
          <>
            {/* Keep files mounted so expanded folders and previews survive tab switches.
              切换服务器（serverId 变化）时重挂载：文件树展开/选中/预览整体重置，
              与单服务器模式切换工作区的"侧边栏整个变"体验一致 */}
            <div className={activeTab.type === 'files' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PanelFallback />}>
                <FilesContent
                  key={serverId ?? 'default'}
                  activeTab={activeTab}
                  directory={normalizedDirectory}
                  isPanelResizing={isPanelResizing}
                  sessionId={sessionId}
                  serverId={serverId}
                />
              </Suspense>
            </div>

            {sessionId ? (
              <div className={activeTab.type === 'changes' ? 'h-full' : 'hidden'}>
                <Suspense fallback={<PanelFallback />}>
                  <ChangesContent
                    key={serverId ?? 'default'}
                    activeTab={activeTab}
                    directory={normalizedDirectory}
                    sessionId={sessionId}
                    isPanelResizing={isPanelResizing}
                    serverId={serverId}
                  />
                </Suspense>
              </div>
            ) : activeTab.type === 'changes' ? (
              <div className="flex items-center justify-center h-full text-text-400 text-ui-caption">
                {t('rightPanel.noActiveSession')}
              </div>
            ) : null}

            {activeTab.type === 'file' && activeTab.previewFile ? (
              <Suspense fallback={<PanelFallback />}>
                <FilePreviewTab
                  key={`${serverId ?? 'default'}:${activeTab.id}`}
                  file={activeTab.previewFile}
                  directory={normalizedDirectory}
                  serverId={serverId}
                  sessionId={sessionId}
                  isPanelResizing={isPanelResizing}
                />
              </Suspense>
            ) : null}

            {activeTab.type === 'terminal' ? (
              <Suspense fallback={<PanelFallback />}>
                <TerminalContent activeTab={activeTab} directory={normalizedDirectory} serverId={serverId} />
              </Suspense>
            ) : null}

            {activeTab.type === 'mcp' ? (
              <Suspense fallback={<PanelFallback />}>
                <McpPanel isResizing={isPanelResizing} />
              </Suspense>
            ) : null}

            {activeTab.type === 'skill' ? (
              <Suspense fallback={<PanelFallback />}>
                <SkillPanel isResizing={isPanelResizing} />
              </Suspense>
            ) : null}

            {activeTab.type === 'worktree' ? (
              <Suspense fallback={<PanelFallback />}>
                <WorktreePanel isResizing={isPanelResizing} directory={normalizedDirectory} serverId={serverId} />
              </Suspense>
            ) : null}

            {activeTab.type === 'stats' ? (
              <Suspense fallback={<PanelFallback />}>
                <SessionStatsPanel sessionId={sessionId} isResizing={isPanelResizing} />
              </Suspense>
            ) : null}

            {activeTab.type === 'timeline' ? (
              <Suspense fallback={<PanelFallback />}>
                <TimelinePanel sessionId={sessionId} serverId={serverId} isResizing={isPanelResizing} />
              </Suspense>
            ) : null}

            {activeTab.type === 'sidechat' && activeTab.sidechatSessionId ? (
              <Suspense fallback={<PanelFallback />}>
                <SidechatPanel
                  key={activeTab.sidechatSessionId}
                  sessionId={activeTab.sidechatSessionId}
                  parentSessionId={activeTab.sidechatParentSessionId}
                  title={activeTab.title}
                  directory={activeTab.sidechatDirectory ?? normalizedDirectory}
                  serverId={activeTab.serverId ?? serverId}
                  anchorMessageCount={activeTab.sidechatAnchorMessageCount}
                  onOpenInMain={onOpenSession}
                />
              </Suspense>
            ) : null}
          </>
        </ErrorBoundary>
      )
    },
    [normalizedDirectory, sessionId, isPanelResizing, t, serverId, handleNewTerminal, onOpenSession, supportsPty, capabilities.timeline],
  )

  if (inline) {
    return (
      <div
        data-panel-shell
        className="flex h-full w-full flex-col overflow-hidden bg-input [contain:layout_paint]"
      >
        {renderPanelContent ? (
          <PanelContainer
            position="right"
            directory={normalizedDirectory}
            serverId={serverId}
            onNewTerminal={handleNewTerminal}
            canCreateTerminal={supportsPty}
            onCloseTerminal={handleCloseTerminal}
            forceOpen
            hasSession={!!sessionId}
          >
            {renderContent}
          </PanelContainer>
        ) : null}
      </div>
    )
  }

  return (
    <ResizablePanel
      position="right"
      isOpen={rightPanelOpen}
      overlay={interaction.rightPanelBehavior === 'overlay'}
      inset={inset}
      size={layout.rightPanel.dockedWidth || rightPanelWidth}
      minSize={layout.rightPanel.hardMinWidth}
      maxSize={layout.rightPanel.resizeMaxWidth}
      onSizeChange={w => layoutStore.setRightPanelWidth(w)}
      onClose={() => layoutStore.closeRightPanel()}
    >
      <PanelContainer
        position="right"
        directory={normalizedDirectory}
        serverId={serverId}
        onNewTerminal={handleNewTerminal}
        canCreateTerminal={supportsPty}
        onCloseTerminal={handleCloseTerminal}
        hasSession={!!sessionId}
      >
        {renderContent}
      </PanelContainer>
    </ResizablePanel>
  )
})

// ============================================
// Terminal Content - 渲染所有终端实例 (右侧面板)
// ============================================

interface TerminalContentProps {
  activeTab: PanelTab
  directory?: string
  serverId?: string
}

const TerminalContent = memo(function TerminalContent({ activeTab, directory, serverId }: TerminalContentProps) {
  const panelTabs = useLayoutSelector(s => s.panelTabs)

  // 获取所有 right 位置的 terminal tabs
  const terminalTabs = panelTabs.filter(t => t.position === 'right' && t.type === 'terminal')

  return (
    <>
      {terminalTabs.map(tab => (
        <Terminal
          key={tab.id}
          ptyId={tab.id}
          directory={directory}
          serverId={tab.serverId ?? serverId}
          isActive={tab.id === activeTab.id}
        />
      ))}
    </>
  )
})

interface FilesContentProps {
  activeTab: PanelTab
  directory?: string
  isPanelResizing?: boolean
  sessionId?: string | null
  serverId?: string
}

const FilesContent = memo(function FilesContent({
  activeTab,
  directory,
  isPanelResizing = false,
  sessionId,
  serverId,
}: FilesContentProps) {
  const panelTabs = useLayoutSelector(s => s.panelTabs)
  const fileTabs = panelTabs.filter(t => t.position === 'right' && t.type === 'files')

  return (
    <>
      {fileTabs.map(tab => (
        <div key={tab.id} className={tab.id === activeTab.id ? 'h-full' : 'hidden'}>
          <FileExplorer
            panelTabId={tab.id}
            directory={directory}
            serverId={serverId}
            previewFile={tab.previewFile ?? null}
            previewFiles={tab.previewFiles ?? []}
            position="right"
            isPanelResizing={isPanelResizing}
            sessionId={sessionId}
          />
        </div>
      ))}
    </>
  )
})

interface ChangesContentProps {
  activeTab: PanelTab
  directory?: string
  sessionId: string
  isPanelResizing?: boolean
  serverId?: string
}

const ChangesContent = memo(function ChangesContent({
  activeTab,
  directory,
  sessionId,
  isPanelResizing = false,
  serverId,
}: ChangesContentProps) {
  const panelTabs = useLayoutSelector(s => s.panelTabs)
  const changeTabs = panelTabs.filter(t => t.position === 'right' && t.type === 'changes')

  return (
    <>
      {changeTabs.map(tab => (
        <div key={tab.id} className={tab.id === activeTab.id ? 'h-full' : 'hidden'}>
          <SessionChangesPanel
            sessionId={sessionId}
            directory={directory}
            serverId={serverId}
            position="right"
            isResizing={isPanelResizing}
            revealFile={tab.revealFile ?? null}
            onRevealConsumed={() => layoutStore.consumeRevealFile(tab.id)}
          />
        </div>
      ))}
    </>
  )
})
