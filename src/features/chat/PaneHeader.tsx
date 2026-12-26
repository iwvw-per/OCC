/**
 * PaneHeader — Compact header bar for each split pane.
 *
 * Shows: session title (editable) | split H | split V | close
 * Supports drag-to-swap via native drag & drop between pane headers.
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CloseIcon,
  SplitHorizontalIcon,
  SplitVerticalIcon,
  PanelBottomIcon,
  PanelRightIcon,
  SidebarIcon,
  MaximizeIcon,
  MinimizeIcon,
  SearchIcon,
} from '../../components/Icons'
import { IconButton, NativeTooltip } from '../../components/ui'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { paneLayoutStore } from '../../store/paneLayoutStore'
import { useSessionState } from '../../store'
import { layoutStore, useLayoutSelector } from '../../store/layoutStore'
import { messageStore } from '../../store'
import { updateSession } from '../../api'
import { useDirectory } from '../../contexts/useDirectory'
import { uiErrorHandler } from '../../utils'
import { useChatViewport, canUseSplitPane } from './chatViewport'
import {
  getInternalDragSnapshot,
  isPointInsideElement,
  startInternalDrag,
  subscribeInternalDrag,
  subscribeInternalDrop,
} from '../../lib/internalDragCore'

interface PaneHeaderProps {
  paneId: string
  sessionId: string | null
  isFocused: boolean
  paneCount: number
  canSplitPane?: boolean
  isPaneFullscreen?: boolean
  showSidebarButton?: boolean
  onOpenSidebar?: () => void
  onToggleRightPanel?: () => void
  onOpenSearch?: () => void
  onTogglePaneFullscreen?: () => void
  /** 网页/Linux 桌面端：pane 顶栏顶在最上方，需与侧栏 logo 区（h-11）等高对齐。
   *  Windows/macOS 桌面（顶栏在标题栏之下）与移动端（另有 3.5rem 顶部栏）不适用。 */
  alignHeaderWithSidebar?: boolean
  onFocus: () => void
}

export function PaneHeader({
  paneId,
  sessionId,
  isFocused,
  paneCount,
  canSplitPane,
  isPaneFullscreen = false,
  showSidebarButton = false,
  onOpenSidebar,
  onToggleRightPanel,
  onOpenSearch,
  onTogglePaneFullscreen,
  alignHeaderWithSidebar = false,
  onFocus,
}: PaneHeaderProps) {
  const { t } = useTranslation('chat')
  const viewport = useChatViewport()
  const sessionState = useSessionState(sessionId)
  const { currentDirectory } = useDirectory()
  const rightPanelOpen = useLayoutSelector(s => s.rightPanelOpen)
  const bottomPanelOpen = useLayoutSelector(s => s.bottomPanelOpen)
  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)

  // Drag state for swap
  const [isDragOver, setIsDragOver] = useState(false)

  const title = sessionState?.title || t('header.newChat')
  const splitEnabled = canSplitPane ?? canUseSplitPane(viewport)

  // Reset editing when session changes
  useEffect(() => {
    setIsEditing(false)
  }, [sessionId])

  // Focus input when editing starts
  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditing])

  const handleStartEdit = useCallback(() => {
    if (!sessionId) return
    setEditValue(title)
    setIsEditing(true)
  }, [sessionId, title])

  const handleRename = useCallback(async () => {
    if (!sessionId || !editValue.trim() || editValue === title) {
      setIsEditing(false)
      return
    }
    try {
      const dir = sessionState?.directory || currentDirectory
      const updated = await updateSession(sessionId, { title: editValue.trim() }, dir)
      messageStore.updateSessionMetadata(sessionId, { title: updated.title })
    } catch (e) {
      uiErrorHandler('rename session', e)
    } finally {
      setIsEditing(false)
    }
  }, [sessionId, editValue, title, sessionState?.directory, currentDirectory])

  // ---- Split actions ----
  const handleSplitH = useCallback(() => {
    paneLayoutStore.splitPane(paneId, 'horizontal')
  }, [paneId])

  const handleSplitV = useCallback(() => {
    paneLayoutStore.splitPane(paneId, 'vertical')
  }, [paneId])

  const handleClose = useCallback(() => {
    paneLayoutStore.closePane(paneId)
  }, [paneId])

  // ---- Drag & Drop (swap panes) ----
  const handlePointerDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement
      if (target.closest('button, input')) return
      startInternalDrag(e, { kind: 'pane', paneId })
    },
    [paneId],
  )

  useEffect(() => {
    return subscribeInternalDrag(() => {
      const active = getInternalDragSnapshot().active
      setIsDragOver(
        Boolean(
          active?.payload.kind === 'pane' &&
          active.payload.paneId !== paneId &&
          isPointInsideElement(active.current, headerRef.current),
        ),
      )
    })
  }, [paneId])

  useEffect(() => {
    return subscribeInternalDrop(event => {
      if (event.payload.kind !== 'pane') return
      setIsDragOver(false)
      if (event.payload.paneId !== paneId && isPointInsideElement(event.point, headerRef.current)) {
        paneLayoutStore.swapPanes(event.payload.paneId, paneId)
      }
    })
  }, [paneId])

  const actionBtnClass = cn('h-7 w-7 text-text-300 hover:text-text-100', interactive.subtle)

  return (
    <div
      ref={headerRef}
      className={cn(
        'relative flex items-center justify-between gap-1.5 select-none transition-colors duration-150 shrink-0 z-20 border-b border-edge-muted',
        // 与右侧 PanelContainer 顶栏（p-1.5 + h-7 = 41px）保持像素级等高与统一底色，
        // 避免分屏标题栏与右侧面板标签栏接缝出现台阶或色差。
        alignHeaderWithSidebar ? 'pane-header px-2' : 'p-1.5',
        isDragOver ? 'bg-accent-main-100/10' : 'bg-bg-100',
      )}
      onClick={onFocus}
      onPointerDown={handlePointerDragStart}
    >
      {/* Left: Title */}
      <div className="flex items-center min-w-0 flex-1 pl-0.5">
        {isEditing ? (
          <input
            ref={inputRef}
            type="text"
            value={editValue}
            onChange={e => setEditValue(e.target.value)}
            onBlur={handleRename}
            onKeyDown={e => {
              if (e.key === 'Enter') handleRename()
              if (e.key === 'Escape') setIsEditing(false)
            }}
            // 用 inset 阴影画边框而不是 border：border 会占盒模型空间，
            // 静态态（无边框按钮）与编辑态切换时会多出 2px 高度抖动。
            className="h-7 px-2 text-ui-caption font-medium text-text-100 bg-bg-000 rounded-md outline-none w-[160px] shadow-inset-border"
          />
        ) : (
          <NativeTooltip>
            <button
              onClick={handleStartEdit}
              className={cn(
                'h-7 px-2 text-ui-caption font-medium rounded-md transition-colors truncate max-w-full cursor-text select-none',
                interactive.subtle,
                isFocused ? 'text-text-100' : 'text-text-300',
              )}
              title={t('header.clickToRename')}
            >
              {title}
            </button>
          </NativeTooltip>
        )}
      </div>

      {/* Right: Actions（布局/分屏按钮居中偏左，关闭按钮收在最右端并加细竖线分隔） */}
      <div className="flex items-center gap-0.5 shrink-0">
        {onTogglePaneFullscreen && (
          <IconButton
            aria-label={isPaneFullscreen ? t('header.exitFullscreenPane') : t('header.enterFullscreenPane')}
            onClick={e => {
              e.stopPropagation()
              onTogglePaneFullscreen()
            }}
            className={cn(
              'h-7 w-7',
              isPaneFullscreen ? interactive.toggleActive : 'text-text-300 hover:text-text-100',
              interactive.subtle,
            )}
          >
            {isPaneFullscreen ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
          </IconButton>
        )}

        {splitEnabled && (
          <>
            <IconButton
              aria-label={t('header.splitHorizontal')}
              onClick={e => {
                e.stopPropagation()
                handleSplitH()
              }}
              className={actionBtnClass}
            >
              <SplitHorizontalIcon size={14} />
            </IconButton>

            <IconButton
              aria-label={t('header.splitVertical')}
              onClick={e => {
                e.stopPropagation()
                handleSplitV()
              }}
              className={actionBtnClass}
            >
              <SplitVerticalIcon size={14} />
            </IconButton>
          </>
        )}

        {onOpenSearch && sessionId && (
          <IconButton
            aria-label={t('header.searchInSession')}
            title={t('header.searchInSession')}
            onClick={e => {
              e.stopPropagation()
              onOpenSearch()
            }}
            className={actionBtnClass}
          >
            <SearchIcon size={14} />
          </IconButton>
        )}

        {/* 面板类按钮作用于整个布局而非当前 pane，未聚焦时降低不透明度以保留层级提示 */}
        <div className={cn('flex items-center gap-0.5 shrink-0', !isFocused && 'opacity-55')}>
          {showSidebarButton && onOpenSidebar && (
            <IconButton
              aria-label={t('header.openSidebar')}
              onClick={e => {
                e.stopPropagation()
                onOpenSidebar()
              }}
              className={actionBtnClass}
            >
              <SidebarIcon size={14} />
            </IconButton>
          )}

          <IconButton
            aria-label={bottomPanelOpen ? t('header.closeBottomPanel') : t('header.openBottomPanel')}
            onClick={e => {
              e.stopPropagation()
              layoutStore.toggleBottomPanel()
            }}
            className={cn(
              'h-7 w-7',
              bottomPanelOpen ? interactive.toggleActive : 'text-text-300 hover:text-text-100',
              interactive.subtle,
            )}
          >
            <PanelBottomIcon size={14} />
          </IconButton>

          <IconButton
            aria-label={rightPanelOpen ? t('header.closePanel') : t('header.openPanel')}
            onClick={e => {
              e.stopPropagation()
              if (onToggleRightPanel) {
                onToggleRightPanel()
              } else {
                layoutStore.toggleRightPanel()
              }
            }}
            className={cn(
              'h-7 w-7',
              rightPanelOpen ? interactive.toggleActive : 'text-text-300 hover:text-text-100',
              interactive.subtle,
            )}
          >
            <PanelRightIcon size={14} />
          </IconButton>
        </div>

        {paneCount > 1 && (
          <>
            <span className="w-px h-3.5 bg-edge-muted mx-0.5" aria-hidden="true" />
            <IconButton
              aria-label={t('header.closePane')}
              onClick={e => {
                e.stopPropagation()
                handleClose()
              }}
              className={cn('h-7 w-7 text-text-300 hover:text-danger-100', interactive.danger)}
            >
              <CloseIcon size={14} />
            </IconButton>
          </>
        )}
      </div>

      <div data-chat-header-shadow className="absolute top-full left-0 right-0 h-8 pointer-events-none" />
    </div>
  )
}
