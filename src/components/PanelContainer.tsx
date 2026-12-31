// ============================================
// PanelContainer - 统一的面板容器组件
// 支持 tabs、右键菜单移动、拖拽排序
// ============================================

import { memo, useState, useCallback, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { NativeTooltip, IconButton, ContextMenuItem } from './ui'
import { createPortal } from 'react-dom'
import {
  CloseIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  TerminalIcon,
  FolderIcon,
  FileManagerIcon,
  GitCommitIcon,
  PlugIcon,
  TeachIcon,
  GitWorktreeIcon,
  PlusIcon,
  StatsIcon,
  TimelineIcon,
  MessageSquareIcon,
} from './Icons'
import { getMaterialIconUrl } from '../utils/materialIcons'
import { layoutStore, useLayoutStore, type PanelTab, type PanelPosition, type PanelTabType } from '../store/layoutStore'
import { updatePtySession } from '../api/pty'
import { getHarnessCapabilities } from '../api/harness/registry'
import { useIsMobile, useTheme } from '../hooks'
import { uiErrorHandler } from '../utils'
import {
  getInternalDragSnapshot,
  startInternalDrag,
  subscribeInternalDrag,
  subscribeInternalDrop,
} from '../lib/internalDragCore'
import { useDragEdgeAutoScroll } from '../hooks/useDragEdgeAutoScroll'
import { cn } from '../utils/cn'

// ============================================
// Types
// ============================================

interface PanelContainerProps {
  position: PanelPosition
  children: (activeTab: PanelTab | null) => React.ReactNode
  directory?: string
  /** 当前面板所属服务器，用于按 harness 判断可添加的标签 */
  serverId?: string
  onNewTerminal?: () => void // 仅 bottom 面板需要
  /** 当前 harness 是否支持创建终端；false 时只隐藏终端菜单项，保留其他标签入口 */
  canCreateTerminal?: boolean
  onCloseTerminal?: (ptyId: string) => void // Terminal 关闭回调
  forceOpen?: boolean
  /** 当前是否有活跃会话:决定「统计 / 时间线」这类会话相关标签能否新增 */
  hasSession?: boolean
}

// Tab 图标映射
const TAB_ICONS: Record<PanelTabType, React.ReactNode> = {
  terminal: <TerminalIcon size={12} />,
  files: <FolderIcon size={12} />,
  file: <FileManagerIcon size={12} />,
  changes: <GitCommitIcon size={12} />,
  mcp: <PlugIcon size={12} />,
  skill: <TeachIcon size={12} />,
  worktree: <GitWorktreeIcon size={12} />,
  stats: <StatsIcon size={12} />,
  timeline: <TimelineIcon size={12} />,
  sidechat: <MessageSquareIcon size={12} />,
}

// Tab 显示名称
function getTabLabel(tab: PanelTab, tabs: PanelTab[], t: (key: string) => string): string {
  if (tab.type === 'terminal') {
    return tab.title ?? t('terminal.terminal')
  }
  switch (tab.type) {
    case 'file':
      return tab.previewFile?.name ?? tab.title ?? t('panelContainer.files')
    case 'files': {
      if (tab.title) return tab.title
      const fileTabs = tabs.filter(item => item.type === 'files')
      if (fileTabs.length <= 1) return t('panelContainer.files')
      return `${t('panelContainer.files')} ${fileTabs.findIndex(item => item.id === tab.id) + 1}`
    }
    case 'changes': {
      if (tab.title) return tab.title
      const changesTabs = tabs.filter(item => item.type === 'changes')
      if (changesTabs.length <= 1) return t('panelContainer.changes')
      return `${t('panelContainer.changes')} ${changesTabs.findIndex(item => item.id === tab.id) + 1}`
    }
    case 'mcp':
      return t('panelContainer.mcp')
    case 'skill':
      return t('panelContainer.skills')
    case 'worktree':
      return t('panelContainer.worktrees')
    case 'stats':
      return t('panelContainer.stats')
    case 'timeline':
      return t('panelContainer.timeline')
    case 'sidechat':
      return tab.title || t('panelContainer.sidechat')
    default:
      return t('panelContainer.tab')
  }
}

// ============================================
// PanelContainer Component
// ============================================

export const PanelContainer = memo(function PanelContainer({
  position,
  children,
  directory,
  serverId,
  onNewTerminal,
  canCreateTerminal = true,
  onCloseTerminal,
  forceOpen = false,
  hasSession = false,
}: PanelContainerProps) {
  const { t } = useTranslation(['components', 'common'])
  const { manualTerminalTitles } = useTheme()
  const isMobile = useIsMobile()
  const layout = useLayoutStore()

  const isOpen = forceOpen || (position === 'bottom' ? layout.bottomPanelOpen : layout.rightPanelOpen)
  const tabs = layout.panelTabs.filter(t => t.position === position)
  const activeTabId = layout.activeTabId[position]
  const activeTab = tabs.find(t => t.id === activeTabId) ?? tabs[0] ?? null

  // 拖拽排序状态
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)

  // 右键菜单状态
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tabId: string } | null>(null)
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const renamePendingRef = useRef(false)

  // Tabs 容器 ref（用于水平滚动）
  const tabsContainerRef = useRef<HTMLDivElement>(null)

  useDragEdgeAutoScroll(tabsContainerRef, {
    payloadKind: 'panel-tab',
  })

  // Add 菜单状态
  const [addMenuPos, setAddMenuPos] = useState<{ x: number; y: number; align: 'left' | 'right' } | null>(null)
  const addMenuRef = useRef<HTMLDivElement>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)

  // 处理横向滚动
  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (tabsContainerRef.current) {
      tabsContainerRef.current.scrollLeft += e.deltaY
    }
  }, [])

  // 点击外部关闭 add 菜单
  useEffect(() => {
    if (!addMenuPos) return

    const handleClickOutside = (e: MouseEvent) => {
      if (
        addMenuRef.current &&
        !addMenuRef.current.contains(e.target as Node) &&
        addButtonRef.current &&
        !addButtonRef.current.contains(e.target as Node)
      ) {
        setAddMenuPos(null)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [addMenuPos])

  // 点击外部关闭右键菜单
  useEffect(() => {
    if (!contextMenu) return

    const handleClickOutside = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [contextMenu])

  useEffect(() => {
    if (!editingTabId) return
    if (!manualTerminalTitles) {
      setEditingTabId(null)
      return
    }
    if (!tabs.some(tab => tab.id === editingTabId && tab.type === 'terminal')) {
      setEditingTabId(null)
    }
  }, [editingTabId, manualTerminalTitles, tabs])

  useEffect(() => {
    if (!editingTabId) return
    renameInputRef.current?.focus()
    renameInputRef.current?.select()
  }, [editingTabId])

  // 折叠面板
  const handleCollapse = useCallback(() => {
    if (position === 'bottom') {
      layoutStore.closeBottomPanel()
    } else {
      layoutStore.closeRightPanel()
    }
  }, [position])

  // 选择 tab
  const handleSelectTab = useCallback(
    (tabId: string) => {
      layoutStore.setActiveTab(position, tabId)
    },
    [position],
  )

  // 关闭 tab
  const handleCloseTab = useCallback(
    (tabId: string, tab: PanelTab, e: React.MouseEvent) => {
      e.stopPropagation()
      // Terminal 需要先清理 PTY session
      if (tab.type === 'terminal' && onCloseTerminal) {
        onCloseTerminal(tabId)
      }
      layoutStore.removeTab(tabId)
    },
    [onCloseTerminal],
  )

  // 右键菜单
  const handleContextMenu = useCallback((e: React.MouseEvent, tabId: string) => {
    e.preventDefault()
    setContextMenu({ x: e.clientX, y: e.clientY, tabId })
  }, [])

  // 移动到另一个面板
  const handleMoveToOtherPanel = useCallback(() => {
    if (!contextMenu) return
    const targetPosition: PanelPosition = position === 'bottom' ? 'right' : 'bottom'
    layoutStore.moveTab(contextMenu.tabId, targetPosition)
    setContextMenu(null)
  }, [contextMenu, position])

  const startRename = useCallback(
    (tab: PanelTab) => {
      if (tab.type !== 'terminal' || !manualTerminalTitles) return
      setContextMenu(null)
      setEditingTabId(tab.id)
      setEditingValue(tab.customTitle ?? tab.title ?? '')
      layoutStore.setActiveTab(position, tab.id)
    },
    [manualTerminalTitles, position],
  )

  const cancelRename = useCallback(() => {
    renamePendingRef.current = false
    setEditingTabId(null)
    setEditingValue('')
  }, [])

  const submitRename = useCallback(
    async (tab: PanelTab) => {
      if (tab.type !== 'terminal' || renamePendingRef.current) return

      const nextTitle = editingValue.trim()
      if (!nextTitle || nextTitle === (tab.customTitle ?? tab.title ?? '')) {
        cancelRename()
        return
      }

      renamePendingRef.current = true
      try {
        await updatePtySession(tab.id, { title: nextTitle }, directory)
        layoutStore.updateTerminalCustomTitle(tab.id, nextTitle)
      } catch (error) {
        uiErrorHandler('rename terminal', error)
      } finally {
        cancelRename()
      }
    },
    [cancelRename, directory, editingValue],
  )

  const contextTab = contextMenu ? (tabs.find(tab => tab.id === contextMenu.tabId) ?? null) : null

  // 拖拽处理
  useEffect(() => {
    return subscribeInternalDrag(() => {
      const active = getInternalDragSnapshot().active
      if (!active || active.payload.kind !== 'panel-tab' || active.payload.position !== position) {
        setDraggedId(null)
        setDragOverId(null)
        return
      }

      setDraggedId(active.payload.tabId)
      const target = document
        .elementFromPoint(active.current.x, active.current.y)
        ?.closest<HTMLElement>('[data-panel-tab-id]')
      const targetId = target?.dataset.panelTabId
      setDragOverId(targetId && targetId !== active.payload.tabId ? targetId : null)
    })
  }, [position])

  useEffect(() => {
    return subscribeInternalDrop(event => {
      if (event.payload.kind !== 'panel-tab' || event.payload.position !== position) return
      const target = document
        .elementFromPoint(event.point.x, event.point.y)
        ?.closest<HTMLElement>('[data-panel-tab-id]')
      const targetId = target?.dataset.panelTabId
      if (targetId && targetId !== event.payload.tabId) {
        layoutStore.reorderTabs(position, event.payload.tabId, targetId)
      }
      setDraggedId(null)
      setDragOverId(null)
    })
  }, [position])

  if (!isOpen) {
    return null
  }

  const otherPanelLabel = position === 'bottom' ? t('panelContainer.moveToRight') : t('panelContainer.moveToBottom')

  return (
    <>
      {/* Header with Tabs：与外层圆角卡片同底色 bg-bg-100，p-1.5(6px) 与 rounded-xl(12px) + rounded-md(6px) 严格同心 */}
      <div
        data-panel-header
        className={`${isMobile && position === 'right' ? 'mobile-safe-topbar-14 px-2' : 'p-1.5'} relative z-20 flex shrink-0 items-center justify-between gap-1.5 border-b border-edge-muted bg-bg-100`}
      >
        {/* Tabs Container - 水平滚动 */}
        <div
          ref={tabsContainerRef}
          onWheel={handleWheel}
          className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto scrollbar-none"
        >
          {tabs.map(tab => (
            <PanelTabButton
              key={tab.id}
              tab={tab}
              label={getTabLabel(tab, tabs, t)}
              isActive={tab.id === activeTabId}
              isDragging={draggedId === tab.id}
              isDragOver={dragOverId === tab.id}
              onClick={() => handleSelectTab(tab.id)}
              onClose={e => handleCloseTab(tab.id, tab, e)}
              onContextMenu={e => handleContextMenu(e, tab.id)}
              onDoubleClick={() => startRename(tab)}
              position={position}
              canRename={manualTerminalTitles && tab.type === 'terminal'}
              isEditing={editingTabId === tab.id}
              editingValue={editingValue}
              editInputRef={renameInputRef}
              onEditingValueChange={setEditingValue}
              onEditSubmit={() => void submitRename(tab)}
              onEditCancel={cancelRename}
            />
          ))}

          {/* New Tab Button — 与顶栏按钮同尺寸正方形 IconButton */}
          {onNewTerminal && (
            <IconButton
              ref={addButtonRef}
              aria-label={t('panelContainer.addTab')}
              title={t('panelContainer.addTab')}
              onClick={() => {
                if (addMenuPos) {
                  setAddMenuPos(null)
                } else if (addButtonRef.current) {
                  const rect = addButtonRef.current.getBoundingClientRect()
                  const viewportWidth = window.innerWidth
                  // 如果右侧空间不足（预留 160px），则靠右对齐
                  const align = rect.left + 160 > viewportWidth ? 'right' : 'left'

                  setAddMenuPos({
                    x: align === 'left' ? rect.left : rect.right,
                    y: rect.bottom + 4,
                    align,
                  })
                }
              }}
              className={cn(
                'h-7 w-7',
                addMenuPos
                  ? 'bg-selected text-text-100 shadow-selected-inset'
                  : 'text-text-400 hover:text-text-100',
              )}
            >
              <PlusIcon size={14} />
            </IconButton>
          )}
        </div>

        {/* Actions — 与 Tab 行同高（h-7 28px），距上/右/下边框均为精确 6px */}
        <div className="flex items-center shrink-0">
          <span className="w-px h-3.5 bg-edge-muted mx-1" aria-hidden="true" />
          <IconButton
            aria-label={t('terminal.hidePanel')}
            title={t('terminal.hidePanel')}
            onClick={handleCollapse}
            className="h-7 w-7 hover:bg-hover text-text-400 hover:text-text-100"
          >
            {position === 'bottom' ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
          </IconButton>
        </div>

        {/* Smooth gradient transition to content - REMOVED */}
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 min-w-0 relative overflow-hidden">{children(activeTab)}</div>

      {/* Context Menu - Portal */}
      {contextMenu &&
        createPortal(
          <div
            ref={contextMenuRef}
            className="fixed z-[9999] bg-menu border border-popover-border rounded-xl shadow-floating p-1.5 min-w-[160px] overlay-context"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {manualTerminalTitles && contextTab?.type === 'terminal' && (
              <ContextMenuItem onClick={() => startRename(contextTab)}>
                {t('panelContainer.renameTerminal')}
              </ContextMenuItem>
            )}
            <ContextMenuItem onClick={handleMoveToOtherPanel}>{otherPanelLabel}</ContextMenuItem>
          </div>,
          document.body,
        )}

      {/* Add Menu - Portal */}
      {addMenuPos &&
        createPortal(
          <div
            ref={addMenuRef}
            className="fixed z-[9999] bg-menu border border-popover-border rounded-xl shadow-floating flex flex-col gap-0.5 p-1.5 min-w-[140px] overlay-context"
            style={{
              top: addMenuPos.y,
              left: addMenuPos.align === 'left' ? addMenuPos.x : undefined,
              right: addMenuPos.align === 'right' ? window.innerWidth - addMenuPos.x : undefined,
            }}
          >
            {canCreateTerminal && (
              <ContextMenuItem
                icon={<TerminalIcon size={12} />}
                onClick={() => {
                  onNewTerminal?.()
                  setAddMenuPos(null)
                }}
              >
                {t('terminal.terminal')}
              </ContextMenuItem>
            )}
            <ContextMenuItem
              icon={<FolderIcon size={12} />}
              onClick={() => {
                layoutStore.addFilesTab(position)
                setAddMenuPos(null)
              }}
            >
              {t('panelContainer.files')}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<GitCommitIcon size={12} />}
              onClick={() => {
                layoutStore.addChangesTab(position)
                setAddMenuPos(null)
              }}
            >
              {t('panelContainer.changes')}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<PlugIcon size={12} />}
              onClick={() => {
                layoutStore.addMcpTab(position)
                setAddMenuPos(null)
              }}
            >
              {t('panelContainer.mcpServers')}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<TeachIcon size={12} />}
              onClick={() => {
                layoutStore.addSkillTab(position)
                setAddMenuPos(null)
              }}
            >
              {t('panelContainer.skills')}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<GitWorktreeIcon size={12} />}
              onClick={() => {
                layoutStore.addWorktreeTab(position)
                setAddMenuPos(null)
              }}
            >
              {t('panelContainer.worktrees')}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<StatsIcon size={12} />}
              onClick={() => {
                layoutStore.addStatsTab(position)
                setAddMenuPos(null)
              }}
            >
              {t('panelContainer.stats')}
            </ContextMenuItem>
            {hasSession && getHarnessCapabilities(serverId).timeline && (
              <ContextMenuItem
                icon={<TimelineIcon size={12} />}
                onClick={() => {
                  layoutStore.addTimelineTab(position)
                  setAddMenuPos(null)
                }}
              >
                {t('panelContainer.timeline')}
              </ContextMenuItem>
            )}
          </div>,
          document.body,
        )}
    </>
  )
})

// ============================================
// PanelTabButton Component
// ============================================

interface PanelTabButtonProps {
  tab: PanelTab
  label: string
  isActive: boolean
  isDragging: boolean
  isDragOver: boolean
  onClick: () => void
  onClose?: (e: React.MouseEvent) => void
  onContextMenu: (e: React.MouseEvent) => void
  onDoubleClick: () => void
  position: PanelPosition
  canRename: boolean
  isEditing: boolean
  editingValue: string
  editInputRef: React.RefObject<HTMLInputElement | null>
  onEditingValueChange: (value: string) => void
  onEditSubmit: () => void
  onEditCancel: () => void
}

const PanelTabButton = memo(function PanelTabButton({
  tab,
  label,
  isActive,
  isDragging,
  isDragOver,
  onClick,
  onClose,
  onContextMenu,
  onDoubleClick,
  position,
  canRename,
  isEditing,
  editingValue,
  editInputRef,
  onEditingValueChange,
  onEditSubmit,
  onEditCancel,
}: PanelTabButtonProps) {
  const { t } = useTranslation(['components', 'common'])
  // Terminal 状态颜色
  const statusColor =
    tab.type === 'terminal' && tab.status
      ? {
          connecting: 'bg-warning-100',
          connected: 'bg-success-100',
          disconnected: 'bg-text-500',
          exited: 'bg-danger-100',
        }[tab.status]
      : null

  const handlePointerDragStart = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (isEditing) return
      const target = event.target as HTMLElement
      if (target.closest('button, input')) return
      startInternalDrag(event, { kind: 'panel-tab', position, tabId: tab.id })
    },
    [isEditing, position, tab.id],
  )

  const handleMiddleClose = useCallback(
    (event: React.MouseEvent) => {
      if (event.button !== 1 || !onClose) return
      event.preventDefault()
      event.stopPropagation()
      onClose(event)
    },
    [onClose],
  )

  return (
    <div
      data-tab-id={tab.id}
      data-panel-tab-id={tab.id}
      data-haptic="light"
      title={tab.type === 'file' ? (tab.previewFile?.path ?? label) : tab.type === 'terminal' ? label : undefined}
      aria-label={tab.type === 'file' || tab.type === 'terminal' ? label : undefined}
      onPointerDown={handlePointerDragStart}
      onMouseDown={handleMiddleClose}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDoubleClick={canRename ? onDoubleClick : undefined}
      className={cn(
        'group flex h-7 items-center gap-1.5 px-2 rounded-md text-ui-caption shrink-0',
        'cursor-default-ui select-none transition-colors duration-150',
        isActive
          ? 'bg-selected text-text-100 font-medium shadow-selected-inset'
          : 'text-text-300 hover:bg-hover active:bg-selected',
        isDragging && 'opacity-40',
        isDragOver && 'bg-accent-brand/12',
      )}
    >
      {/* Status indicator for terminals */}
      {statusColor && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusColor}`} />}

      {/* Icon */}
      {tab.type === 'file' && tab.previewFile?.path ? (
        <img
          src={getMaterialIconUrl(tab.previewFile.path, 'file', false)}
          alt=""
          width={13}
          height={13}
          draggable={false}
          className="shrink-0"
          onError={e => {
            e.currentTarget.style.visibility = 'hidden'
          }}
        />
      ) : (
        <span className="opacity-60 shrink-0">{TAB_ICONS[tab.type]}</span>
      )}

      {/* Label */}
      {isEditing ? (
        <input
          ref={editInputRef}
          type="text"
          value={editingValue}
          onChange={e => onEditingValueChange(e.target.value)}
          onBlur={onEditSubmit}
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onEditSubmit()
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              onEditCancel()
            }
          }}
          className="truncate max-w-[140px] bg-transparent border-none outline-none text-ui-caption text-text-100"
        />
      ) : (
        <span className={tab.type === 'file' ? 'truncate max-w-[140px]' : 'truncate max-w-[100px]'}>{label}</span>
      )}

      {/* Close Button (only for closeable tabs like terminal) */}
      {onClose && (
        <NativeTooltip>
          <button
            type="button"
            onClick={e => {
              e.stopPropagation()
              onClose(e)
            }}
            onMouseDown={e => e.stopPropagation()}
            aria-label={t('common:close')}
            className={`
            touch-target-sm
            relative p-1 -mr-0.5 rounded-sm shrink-0
            after:absolute after:-inset-1.5 after:content-['']
            transition-[opacity,background-color,color] duration-150 ease-out
            hover:bg-danger-100/20 text-text-400 hover:text-danger-100
            ${isActive ? '' : 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100'}
          `}
            title={t('common:close')}
          >
            <CloseIcon size={12} />
          </button>
        </NativeTooltip>
      )}
    </div>
  )
})
