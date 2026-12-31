import { useRef, useEffect, useCallback, useState, useMemo, memo, useSyncExternalStore, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PencilIcon,
  TrashIcon,
  PinIcon,
  ArchiveIcon,
  MenuDotsIcon,
  QuestionIcon,
} from '../../components/Icons'
import { IconButton, Spinner, NativeTooltip } from '../../components/ui'
import { useLongPress } from '../../hooks/useLongPress'
import { useSessionActiveEntry } from '../../store/activeSessionStore'
import { notificationStore, useHasUnreadCompletedNotification } from '../../store/notificationStore'
import type { ApiSession } from '../../api'
import { formatRelativeTime } from '../../utils/dateUtils'
import { startInternalDrag } from '../../lib/internalDragCore'
import { makeSessionKey, splitSessionKey } from '../../utils/sessionKey'
import { pinnedSessionsStore } from '../../store/pinnedSessionsStore'
import { prefetchSessionMessages } from '../../utils/sessionPrefetch'
import { serverStore } from '../../store/serverStore'
import { interactive } from '../../utils/interaction'
import { cn } from '../../utils/cn'
import { hapticTap } from '../../utils/haptics'
import { SessionContextMenu } from './SessionContextMenu'
import { HarnessIcon } from '../../components/HarnessIcon'

// ============================================
// Session Item
// ============================================

export interface SessionListItemProps {
  session: ApiSession
  isSelected: boolean
  onSelect: () => void
  onDelete: () => void
  /** 重命名保存。返回 Promise 时行内显示保存中态，失败则留在编辑态 */
  onRename: (newTitle: string) => void | Promise<void>
  /** 归档按钮（项目模式会话行尾部）；缺省不显示。可返回 Promise 以便按钮显示归档中动画 */
  onArchive?: () => void | Promise<void>
  preferTouchUi: boolean
  density?: 'default' | 'compact' | 'minimal'
  showStats?: boolean
  showDirectory?: boolean
  /** 活跃标记查询用复合 key（serverId::sessionId，多服务器模式传入；缺省用 session.id） */
  activeSessionKey?: string
  // ---- 编辑模式 ----
  isEditMode?: boolean
  isChecked?: boolean
  onToggleCheck?: (options?: { shiftKey?: boolean }) => void
  // ---- 右键菜单 ----
  /** 标题变更后刷新（AI 重命名成功后调用） */
  onChanged?: () => void
  /** 是否允许右键菜单（编辑模式下关闭） */
  contextMenuEnabled?: boolean
}

function SessionListItemComponent({
  session,
  isSelected,
  onSelect,
  onDelete,
  onRename,
  onArchive,
  preferTouchUi,
  density = 'default',
  showStats = true,
  showDirectory = false,
  activeSessionKey,
  isEditMode = false,
  isChecked = false,
  onToggleCheck,
  onChanged,
  contextMenuEnabled = true,
}: SessionListItemProps) {
  const { t } = useTranslation(['commands', 'common', 'chat'])
  const [isEditing, setIsEditing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [editTitle, setEditTitle] = useState(session.title || '')
  const [showActions, setShowActions] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // 回调经 ref 转发：memo 比较忽略回调身份（父级每次重渲都会重建行内闭包），
  // 这里始终读取最新一版，避免 memo 命中时拿到过期闭包。
  const callbacksRef = useRef({ onSelect, onDelete, onRename, onArchive, onToggleCheck })
  callbacksRef.current = { onSelect, onDelete, onRename, onArchive, onToggleCheck }

  // 活跃状态标记（activeSessionStore / notificationStore 的 key 是复合 serverId::sessionId；
  // 单服务器模式 session.id 是原始 id，需用活动服务器合成复合 key 查询）
  const activeQueryKey = activeSessionKey ?? makeSessionKey(serverStore.getActiveServerId(), session.id)
  const activeEntry = useSessionActiveEntry(activeQueryKey)
  const activeStatus = activeEntry
    ? activeEntry.pendingAction?.type === 'permission'
      ? { kind: 'permission' as const, dot: 'bg-warning-100', label: t('chat:activeSession.awaitingPermission'), pulse: false }
      : activeEntry.pendingAction?.type === 'question'
        ? { kind: 'question' as const, dot: 'bg-info-100', label: t('chat:activeSession.awaitingAnswer'), pulse: false }
        : activeEntry.status.type === 'retry'
          ? { kind: 'retry' as const, dot: 'bg-warning-100', label: t('chat:activeSession.retrying'), pulse: false }
          : { kind: 'working' as const, dot: 'bg-success-100', label: t('chat:activeSession.working'), pulse: true }
    : null
  const hasUnreadCompletedNotification = useHasUnreadCompletedNotification(activeQueryKey)
  const itemRef = useRef<HTMLDivElement>(null)
  const isCompact = density === 'compact'
  const isMinimal = density === 'minimal'
  const hasSummaryStats = Boolean(
    showStats &&
    session.summary &&
    (session.summary.additions > 0 || session.summary.deletions > 0 || session.summary.files > 0),
  )
  const itemPaddingClass = isCompact ? 'pl-1.5 pr-3 py-2' : 'px-3 py-2.5'
  const pinnedEntries = useSyncExternalStore(
    pinnedSessionsStore.subscribe,
    pinnedSessionsStore.getSnapshot,
    pinnedSessionsStore.getSnapshot,
  )
  const isPinned = useMemo(
    () => pinnedEntries.some(entry => entry.sessionId === session.id),
    [pinnedEntries, session.id],
  )

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation()
    setShowActions(false)
    callbacksRef.current.onDelete()
  }

  const handleStartEdit = (e: React.MouseEvent) => {
    e.stopPropagation()
    setShowActions(false)
    setEditTitle(session.title || '')
    setIsEditing(true)
  }

  // 右键菜单触发的重命名：无鼠标事件，直接进入编辑态
  const startEditFromMenu = useCallback(() => {
    setShowActions(false)
    setEditTitle(session.title || '')
    setIsEditing(true)
  }, [session.title])

  const handlePin = (e: React.MouseEvent) => {
    e.stopPropagation()
    ;(e.currentTarget as HTMLElement).blur()
    if (isPinned) {
      pinnedSessionsStore.unpin(session.id)
    } else {
      pinnedSessionsStore.pin({
        sessionId: session.id,
        directory: session.directory || '',
        title: session.title || t('sessions.untitledChat'),
      })
    }
  }

  const handleSaveEdit = async () => {
    const trimmed = editTitle.trim()
    if (!trimmed) {
      setIsEditing(false)
      return
    }
    if (trimmed === session.title) {
      setIsEditing(false)
      return
    }
    setIsSaving(true)
    try {
      await callbacksRef.current.onRename(trimmed)
      setIsEditing(false)
    } catch {
      // 保存失败：留在编辑态，用户可重试（错误提示由调用方 toast）
    } finally {
      setIsSaving(false)
    }
  }

  // 归档：调用方负责 updateSession({ time: { archived } })，返回 Promise 以便失败时复位动画态
  const [isArchiving, setIsArchiving] = useState(false)
  const handleArchive = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setShowActions(false)
    setIsArchiving(true)
    try {
      await callbacksRef.current.onArchive?.()
    } finally {
      setIsArchiving(false)
    }
  }

  // 右键菜单触发的归档：无鼠标事件
  const archiveFromMenu = useCallback(async () => {
    await callbacksRef.current.onArchive?.()
  }, [])

  const handleCancelEdit = () => {
    setEditTitle(session.title || '')
    setIsEditing(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === 'Enter') {
      if (isSaving) return
      void handleSaveEdit()
    } else if (e.key === 'Escape') {
      if (isSaving) return
      handleCancelEdit()
    }
  }

  // 右键：打开会话操作菜单
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!contextMenuEnabled || isEditMode) return
      e.preventDefault()
      e.stopPropagation()
      setShowActions(false)
      setContextMenu({ x: e.clientX, y: e.clientY })
    },
    [contextMenuEnabled, isEditMode],
  )

  // 长按触摸手势：打开右键菜单（位置取触点坐标）
  const {
    onTouchStart: handleTouchStart,
    onTouchMove: handleTouchMove,
    onTouchEnd: handleTouchEnd,
    onTouchCancel: handleTouchCancel,
    suppressClickRef,
  } = useLongPress({
    enabled: preferTouchUi && !isEditMode && !isEditing,
    onStart: () => {
      if (isEditMode || isEditing) return
      const serverId = activeSessionKey ? splitSessionKey(activeSessionKey).serverId : serverStore.getActiveServerId()
      prefetchSessionMessages(session.id, session.directory, serverId)
    },
    onLongPress: ({ x, y }) => {
      hapticTap('medium')
      if (contextMenuEnabled && !isEditMode) {
        setShowActions(false)
        setContextMenu({ x, y })
      } else {
        setShowActions(true)
      }
    },
  })

  // 点击外部收起操作按钮
  useEffect(() => {
    if (!showActions) return
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (itemRef.current && !itemRef.current.contains(e.target as Node)) {
        setShowActions(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('touchstart', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('touchstart', handleClickOutside)
    }
  }, [showActions])

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditing])

  const handleClick = (e?: React.MouseEvent) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    if (isEditMode) {
      callbacksRef.current.onToggleCheck?.({ shiftKey: e?.shiftKey })
      return
    }
    // 如果操作按钮已显示，点击空白区域收起它，不触发 select。
    // 注意：收起按钮的同时也要清未读——否则用户以为已经打开了会话，
    // 项目行上的未读点却还在（触摸端 showActions 常驻，第一次点击正好走这里）。
    if (showActions) {
      setShowActions(false)
      notificationStore.markSessionNotificationsRead(activeQueryKey, 'completed')
      return
    }
    notificationStore.markSessionNotificationsRead(activeQueryKey, 'completed')
    callbacksRef.current.onSelect()
  }

  // 管理模式：阻止浏览器原生文字选区（尤其是 Shift 点选时）
  const handleSelectionMouseDown = (e: React.MouseEvent) => {
    if (!isEditMode) return
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
  }

  // 拖拽会话到主信息流进行分屏 / 替换会话
  const handleSessionPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (isEditMode || isEditing) {
      return
    }
    startInternalDrag(e, {
      kind: 'session',
      sessionId: session.id,
      serverId: activeSessionKey ? splitSessionKey(activeSessionKey).serverId : undefined,
      directory: session.directory,
    })
  }

  const isDraggable = !isEditMode && !isEditing
  const selectionAttrs = isEditMode
    ? {
        'data-selection-kind': 'session' as const,
        'data-selection-id': session.id,
        'aria-selected': isChecked,
      }
    : {}

  // hover 预取：鼠标移到会话行时提前拉首页消息进 store，点击即可首帧出内容。
  // 加一小段 intent 延迟，快速划过不会触发请求；触摸端没有 hover，由 onTouchStart 兜底。
  // serverId 解析与 App.handleSelectSession 保持一致（activeSessionKey 缺省时用活动服务器），
  // 否则预取写入的复合 key 与选中时的不一致，缓存命中不了。
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const resolvePrefetchServerId = () =>
    activeSessionKey ? splitSessionKey(activeSessionKey).serverId : serverStore.getActiveServerId()
  const harnessServerId = activeSessionKey ? splitSessionKey(activeSessionKey).serverId : undefined
  // 通过 ref 读取最新解析函数，避免把 schedulePrefetch 变成依赖频繁变化对象
  const resolvePrefetchServerIdRef = useRef(resolvePrefetchServerId)
  resolvePrefetchServerIdRef.current = resolvePrefetchServerId
  const schedulePrefetch = () => {
    if (isEditMode || isEditing || prefetchTimerRef.current) return
    prefetchTimerRef.current = setTimeout(() => {
      prefetchTimerRef.current = null
      prefetchSessionMessages(session.id, session.directory, resolvePrefetchServerIdRef.current())
    }, 80)
  }
  const prefetchOnPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || isEditMode || isEditing) return
    cancelPrefetch()
    prefetchSessionMessages(session.id, session.directory, resolvePrefetchServerIdRef.current())
  }
  const cancelPrefetch = () => {
    if (prefetchTimerRef.current) {
      clearTimeout(prefetchTimerRef.current)
      prefetchTimerRef.current = null
    }
  }
  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current)
    }
  }, [])

  if (isEditing) {
    return (
      <div className={isMinimal ? 'px-2 py-0.5' : 'px-3 py-2'}>
        <input
          ref={inputRef}
          type="text"
          value={editTitle}
          onChange={e => setEditTitle(e.target.value)}
          onBlur={() => {
            if (!isSaving) void handleSaveEdit()
          }}
          onKeyDown={handleKeyDown}
          onClick={e => e.stopPropagation()}
          disabled={isSaving}
          aria-busy={isSaving}
          className={`w-full bg-bg-000 border border-edge-strong rounded-md px-2 text-text-100 outline-none disabled:opacity-60 ${
            isMinimal ? 'py-0.5 text-ui-caption leading-normal' : 'py-1.5 text-ui-base leading-relaxed'
          }`}
        />
      </div>
    )
  }

  // 触控优先设备：长按触发动作按钮
  // 鼠标/悬停设备：沿用 hover 触发
  const actionsVisible = preferTouchUi ? showActions : false

  // 会话右键菜单（桌面右键 / 移动长按），两个渲染分支共用
  const contextMenuNode = contextMenu ? (
    <SessionContextMenu
      state={{ x: contextMenu.x, y: contextMenu.y, session, activeSessionKey }}
      onClose={() => {
        suppressClickRef.current = false
        setContextMenu(null)
      }}
      onRequestRename={startEditFromMenu}
      onArchive={onArchive ? archiveFromMenu : undefined}
      onDelete={() => callbacksRef.current.onDelete()}
      onChanged={onChanged}
      isPinned={isPinned}
    />
  ) : null

  // ============================================
  // Minimal 模式 —— 文件夹视图下的紧凑单行
  // 标题 + 时间 + 活跃状态圆点
  // ============================================
  if (isMinimal) {
    const statusIndicatorTitle =
      activeStatus?.label || (hasUnreadCompletedNotification ? t('chat:notification.completed') : undefined)
    // 活跃/工作中：显示旋转状态图标；否则显示状态点
    const isWorking = !!activeStatus?.pulse
    const hasStatusIndicator = Boolean(activeStatus || hasUnreadCompletedNotification)
    const touchPinVisible = preferTouchUi && !isEditMode && !hasStatusIndicator && (isSelected || isPinned)

    return (
      <>
        <div
          ref={itemRef}
          {...selectionAttrs}
          onContextMenu={handleContextMenu}
          onClick={isEditMode ? handleClick : undefined}
          onPointerDown={!isEditMode ? prefetchOnPointerDown : undefined}
          onMouseEnter={!isEditMode ? schedulePrefetch : undefined}
          onMouseOver={!isEditMode ? schedulePrefetch : undefined}
          onMouseLeave={!isEditMode ? cancelPrefetch : undefined}
          onTouchStart={!isEditMode ? handleTouchStart : undefined}
          onTouchMove={!isEditMode ? handleTouchMove : undefined}
          onTouchEnd={!isEditMode ? handleTouchEnd : undefined}
          onTouchCancel={!isEditMode ? handleTouchCancel : undefined}
          className={cn(
            // 紧凑行高（h-9 md:h-7）；普通态仅作外层排版，高亮卡片只包住右侧对话本体
            'group relative flex h-9 md:h-7 items-center gap-0.5 pl-1 select-none',
            isEditMode && [
              'rounded-md',
              interactive.rowPress,
              isChecked ? interactive.rowSelected : 'text-text-300',
            ],
          )}
        >
          {/* 左侧 Pin / 状态指示区：独立于对话卡片之外，中心对齐上方文件夹图标列 */}
          <span className="relative shrink-0 flex items-center justify-center size-6" title={statusIndicatorTitle}>
            {/* 状态指示：hover（或触摸长按显示操作）时让位给 pin */}
            <span
              className={`flex items-center justify-center transition-opacity duration-150 ${
                !isEditMode ? (actionsVisible ? 'opacity-0' : preferTouchUi ? '' : 'group-hover:opacity-0') : ''
              }`}
            >
              {isWorking ? (
                <Spinner
                  size="sm"
                  tone="accent"
                  variant="spark"
                />
              ) : activeStatus?.kind === 'question' ? (
                <QuestionIcon size={14} className="text-info-100 shrink-0" />
              ) : activeStatus ? (
                <span className="relative flex size-2 items-center justify-center">
                  <span
                    className={`absolute inline-flex h-full w-full animate-ping rounded-full ${activeStatus.dot} opacity-65 motion-reduce:animate-none`}
                  />
                  <span className={`relative inline-flex size-2 rounded-full ${activeStatus.dot}`} />
                </span>
              ) : hasUnreadCompletedNotification ? (
                <span className="size-2 rounded-full bg-accent-main-100" />
              ) : null}
            </span>
            {/* pin：独立图标按钮；桌面端 hover 淡入，触屏端当前选中或已置顶且无状态指示时直接显示 */}
            {!isEditMode && (
              <NativeTooltip>
                <button
                  type="button"
                  data-compact
                  onClick={handlePin}
                  className={cn(
                    'absolute inset-0 flex items-center justify-center rounded-md transition-[opacity,background-color,color] duration-150',
                    interactive.subtle,
                    preferTouchUi
                      ? actionsVisible
                        ? 'opacity-100 pointer-events-auto'
                        : touchPinVisible
                          ? isPinned
                            ? 'opacity-100 pointer-events-auto'
                          : 'opacity-65 active:opacity-100 pointer-events-auto'
                          : 'opacity-0 pointer-events-none'
                      : actionsVisible
                        ? 'opacity-100 pointer-events-auto'
                        : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto',
                    isPinned
                      ? 'text-accent-main-100'
                      : preferTouchUi
                        ? 'text-text-400 active:text-text-200'
                        : 'text-text-500 hover:text-text-200',
                  )}
                  title={isPinned ? t('sessions.unpin') : t('sessions.pin')}
                  aria-label={isPinned ? t('sessions.unpin') : t('sessions.pin')}
                >
                  <PinIcon className="w-3.5 h-3.5" />
                </button>
              </NativeTooltip>
            )}
          </span>

          {/* 右侧对话卡片：承载标题、统计/时间与归档按钮 */}
          <div
            onClick={!isEditMode ? handleClick : undefined}
            className={cn(
              'relative flex h-full min-w-0 flex-1 items-center pl-1.5 pr-2',
              !isEditMode && [
                'rounded-md',
                interactive.rowPress,
                isSelected
                  ? interactive.rowSelected
                  : activeStatus?.kind === 'question'
                    ? 'bg-info-bg/35 text-text-100'
                    : activeStatus?.kind === 'permission'
                      ? 'bg-warning-bg/35 text-text-100'
                      : 'text-text-200',
                showActions && 'bg-selected',
              ],
            )}
          >
            <button
              type="button"
              data-compact
              onPointerDown={isDraggable ? handleSessionPointerDown : undefined}
              onMouseDown={handleSelectionMouseDown}
              onClick={e => {
                e.stopPropagation()
                handleClick(e)
              }}
              data-row-main
              className={`peer flex h-full min-w-0 flex-1 items-center gap-1.5 bg-transparent border-none p-0 text-left select-none ${
                !isEditMode && onArchive
                  ? isArchiving || actionsVisible
                    ? 'pr-10 md:pr-9'
                    : 'group-hover:pr-10 md:group-hover:pr-9 group-focus-within:pr-10 md:group-focus-within:pr-9'
                  : ''
              }`}
            >
              <HarnessIcon serverId={harnessServerId} size={14} className="shrink-0 opacity-75" />
              <AutoScrollTitle
                text={session.title || t('sessions.untitledChat')}
                className={cn('text-ui-caption', isSelected && !isEditMode && 'text-text-100')}
              />

              {((hasSummaryStats && session.summary) || session.time?.updated) && (
                <span
                  className={`shrink-0 flex items-center gap-1.5 text-ui-xs text-text-400 transition-opacity duration-150 ${
                    !isEditMode && onArchive
                      ? isArchiving || actionsVisible
                        ? 'hidden'
                        : 'group-hover:hidden group-focus-within:hidden'
                      : ''
                  }`}
                >
                  {hasSummaryStats && session.summary && (
                    <span className="flex shrink-0 items-center gap-1 font-mono">
                      {session.summary.additions > 0 && (
                        <span className="text-success-100">+{session.summary.additions}</span>
                      )}
                      {session.summary.deletions > 0 && (
                        <span className="text-danger-100">-{session.summary.deletions}</span>
                      )}
                      {session.summary.files > 0 && <span>{session.summary.files}f</span>}
                    </span>
                  )}

                  {session.time?.updated && (
                    <span className="shrink-0 tabular-nums">{formatRelativeTime(session.time.updated)}</span>
                  )}
                </span>
              )}
            </button>

            {/* 归档：对话卡片内部的覆盖层，hover 时与时间互换显示（不在按钮内嵌套 <button>） */}
            {!isEditMode && onArchive && (
              <NativeTooltip>
                <button
                  type="button"
                  data-compact
                  onClick={handleArchive}
                  className={cn(
                    'absolute right-1 md:right-0.5 top-1/2 -translate-y-1/2 z-10 flex size-7 md:size-6 items-center justify-center rounded-sm transition-[opacity,background-color,color] duration-150',
                    actionsVisible || isArchiving
                      ? 'opacity-100 pointer-events-auto'
                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
                    'text-text-400 hover:text-text-100',
                    isArchiving ? 'pointer-events-none text-accent-brand' : interactive.subtle,
                  )}
                  title={t('chat:sidebar.archiveConversation', { defaultValue: 'Archive' })}
                  aria-label={t('chat:sidebar.archiveConversation', { defaultValue: 'Archive' })}
                  disabled={isArchiving}
                >
                  {isArchiving ? (
                    <Spinner size="xs" tone="accent" variant="spark" />
                  ) : (
                    <ArchiveIcon className="w-3.5 h-3.5" />
                  )}
                </button>
              </NativeTooltip>
            )}
          </div>
        </div>
        {contextMenuNode}
      </>
    )
  }

  // ============================================
  // Default / Compact 模式
  // ============================================
  return (
    <div
      ref={itemRef}
      data-testid="session-row"
      data-session-id={session.id}
      {...selectionAttrs}
      onClick={handleClick}
      data-haptic="light"
      onPointerDown={!isEditMode ? prefetchOnPointerDown : undefined}
      onMouseDown={handleSelectionMouseDown}
      onContextMenu={handleContextMenu}
      onMouseEnter={!isEditMode ? schedulePrefetch : undefined}
      onMouseOver={!isEditMode ? schedulePrefetch : undefined}
      onMouseLeave={!isEditMode ? cancelPrefetch : undefined}
      onTouchStart={!isEditMode ? handleTouchStart : undefined}
      onTouchMove={!isEditMode ? handleTouchMove : undefined}
      onTouchEnd={!isEditMode ? handleTouchEnd : undefined}
      onTouchCancel={!isEditMode ? handleTouchCancel : undefined}
      className={cn(
        'group relative flex items-start',
        itemPaddingClass,
        'cursor-default transition-colors duration-150 select-none',
        'rounded-md',
        interactive.rowPress,
        isEditMode
          ? isChecked
            ? interactive.rowSelected
            : ''
          : isSelected
            ? interactive.rowSelected
            : '',
        showActions && !isEditMode && 'bg-selected',
      )}
    >
      <button
        type="button"
        onPointerDown={isDraggable ? handleSessionPointerDown : undefined}
        onMouseDown={handleSelectionMouseDown}
        onClick={e => {
          e.stopPropagation()
          handleClick(e)
        }}
        data-row-main
        className="peer flex min-w-0 flex-1 items-start bg-transparent border-none p-0 text-left select-none"
      >
        <div
          className={`flex-1 min-w-0 transition-[padding] duration-200 ${
            isEditMode
              ? 'pr-1'
              : showActions
                ? 'pr-[132px] md:pr-[88px]'
                : preferTouchUi
                  ? // 触屏端行尾有绝对定位的 ⋯ 按钮(right-2 + w-9 = 44px),
                    // 未展开操作时也要让出等宽留白,否则标题末尾会压在 ⋯ 上。
                    'pr-11'
                  : 'pr-1 group-hover:pr-[132px] md:group-hover:pr-[88px]'
          }`}
        >
          <NativeTooltip>
            <div className="flex min-w-0 items-center gap-1.5">
              <HarnessIcon serverId={harnessServerId} size={15} className="shrink-0 opacity-75" />
              <p
                className={`${isCompact ? 'text-ui-base' : 'text-ui-base'} truncate font-medium ${
                  (isEditMode ? isChecked : isSelected) ? 'text-text-100' : 'text-text-100/85'
                }`}
                title={session.title || t('sessions.untitledChat')}
              >
                {session.title || t('sessions.untitledChat')}
              </p>
            </div>
          </NativeTooltip>

          <div
            className={`flex items-center ${isCompact ? 'mt-1' : 'mt-1.5'} h-4 text-ui-xs text-text-400 gap-1 overflow-hidden`}
          >
            {activeStatus ? (
              <>
                <span className="relative shrink-0 flex items-center justify-center w-3 h-3">
                  {activeStatus.kind === 'question' ? (
                    <QuestionIcon size={12} className="text-info-100 shrink-0" />
                  ) : (
                    <>
                      <span className={`absolute w-1.5 h-1.5 rounded-full ${activeStatus.dot}`} />
                      {activeStatus.pulse && (
                        <span className={`absolute w-1.5 h-1.5 rounded-full ${activeStatus.dot} animate-pulse opacity-50`} />
                      )}
                    </>
                  )}
                </span>
                <span className="opacity-30 shrink-0">·</span>
              </>
            ) : hasUnreadCompletedNotification ? (
              <>
                <NativeTooltip>
                  <span
                    className="relative shrink-0 flex items-center justify-center w-3 h-3"
                    title={t('chat:notification.completed')}
                  >
                    <span className="absolute w-1.5 h-1.5 rounded-full bg-accent-main-100" />
                  </span>
                </NativeTooltip>
                <span className="opacity-30 shrink-0">·</span>
              </>
            ) : null}
            {session.time?.updated && (
              <span className="shrink-0 opacity-60 tabular-nums">{formatRelativeTime(session.time.updated)}</span>
            )}
            {hasSummaryStats && session.summary && (
              <>
                <span className="opacity-30">·</span>
                <span className="flex items-center gap-1.5 font-mono shrink-0">
                  {session.summary.additions > 0 && (
                    <span className="text-success-100">+{session.summary.additions}</span>
                  )}
                  {session.summary.deletions > 0 && (
                    <span className="text-danger-100">-{session.summary.deletions}</span>
                  )}
                  {session.summary.files > 0 && <span>{session.summary.files}f</span>}
                </span>
              </>
            )}
            {showDirectory && session.directory && (
              <>
                <span className="opacity-30 shrink-0">·</span>
                <NativeTooltip>
                  <span className="truncate opacity-50" title={session.directory}>
                    {session.directory.replace(/\\/g, '/').split('/').filter(Boolean).pop()}
                  </span>
                </NativeTooltip>
              </>
            )}
          </div>
        </div>
      </button>

      {/* 触摸端可见的「更多」入口：长按是唯一入口时用户根本不知道这些操作存在。
          长按仍保留为快捷方式，但不再唯一。 */}
      {!isEditMode && preferTouchUi && !actionsVisible && (
        <button
          type="button"
          aria-label={t('common:more')}
          title={t('common:more')}
          onClick={e => {
            e.stopPropagation()
            setShowActions(true)
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 z-10 flex h-9 w-9 items-center justify-center rounded-md text-text-400 hover:text-text-100 hover:bg-hover"
        >
          <MenuDotsIcon size={16} />
        </button>
      )}

      {/* Actions: hover on desktop, long-press on mobile — 管理模式下隐藏 */}
      {!isEditMode && (
        <div
          className={`absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5 transition-opacity duration-150 z-10 ${
            actionsVisible
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 group-hover:opacity-100 peer-focus-visible:opacity-100 focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto peer-focus-visible:pointer-events-auto focus-within:pointer-events-auto'
          }`}
        >
          <IconButton
            size="sm"
            className={
              isPinned ? 'text-accent-main-100 hover:bg-transparent hover:text-accent-main-200' : interactive.subtle
            }
            onClick={handlePin}
            title={isPinned ? t('sessions.unpin') : t('sessions.pin')}
            aria-label={isPinned ? t('sessions.unpin') : t('sessions.pin')}
          >
            <PinIcon className="w-3.5 h-3.5" />
          </IconButton>
          <IconButton
            size="sm"
            variant="ghost"
            onClick={handleStartEdit}
            className="text-text-400 hover:text-text-100"
            title={t('sessions.rename')}
            aria-label={t('sessions.rename')}
          >
            <PencilIcon className="w-3.5 h-3.5" />
          </IconButton>
          <IconButton
            size="sm"
            variant="danger"
            onClick={handleDelete}
            title={t('common:delete')}
            aria-label={t('common:delete')}
          >
            <TrashIcon className="w-3.5 h-3.5" />
          </IconButton>
        </div>
      )}
      {contextMenuNode}
    </div>
  )
}

/**
 * memo 比较：列表在侧栏每次重渲（busy 状态、选中态等）都会重建行内回调，
 * 若用默认浅比较，回调身份变化会让所有行失效重渲。这里忽略回调身份，
 * 只比较真正影响渲染的数据 prop；回调由组件内部读取最新的 props 即可
 * （组件本身订阅了 activeSessionStore / notificationStore，状态变化仍会自行更新）。
 * 可选回调（onArchive / onToggleCheck）用「是否有值」比较，避免出现/消失时漏渲染。
 */
export const SessionListItem = memo(SessionListItemComponent, (prev, next) => {
  return (
    prev.session === next.session &&
    prev.isSelected === next.isSelected &&
    prev.preferTouchUi === next.preferTouchUi &&
    prev.density === next.density &&
    prev.showStats === next.showStats &&
    prev.showDirectory === next.showDirectory &&
    prev.activeSessionKey === next.activeSessionKey &&
    prev.isEditMode === next.isEditMode &&
    prev.isChecked === next.isChecked &&
    prev.contextMenuEnabled === next.contextMenuEnabled &&
    (prev.onArchive == null) === (next.onArchive == null) &&
    (prev.onChanged == null) === (next.onChanged == null) &&
    (prev.onToggleCheck == null) === (next.onToggleCheck == null)
  )
})

// ============================================
// AutoScrollTitle - 标题过长时 hover 自动滚动
// ============================================

function AutoScrollTitle({ text, className }: { text: string; className?: string }) {
  const outerRef = useRef<HTMLSpanElement>(null)
  const innerRef = useRef<HTMLSpanElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [titleWidth, setTitleWidth] = useState(0)

  useEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return

    const measure = () => {
      const width = inner.scrollWidth
      setOverflow(width > outer.clientWidth)
      setTitleWidth(width)
    }
    measure()

    const ro = new ResizeObserver(measure)
    ro.observe(outer)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [text, overflow])

  // 无缝循环：轨道放两份文本 + 尾部等宽间距，位移 -50% 时第二份正好落回
  // 第一份的起点，视觉上连续滚动而不是滚到底后跳回开头。
  const duration = Math.max(2.8, (titleWidth + 28) / 80)

  return (
    <NativeTooltip>
      <span
        ref={outerRef}
        className={`min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ui-caption optical-center ${
          overflow ? 'marquee-title name-fade-right' : 'truncate'
        } ${className ?? ''}`}
        title={text}
      >
        {overflow ? (
          <span
            className="marquee-title-track"
            style={{ ['--marquee-duration' as string]: `${duration.toFixed(2)}s` } as React.CSSProperties}
          >
            <span ref={innerRef} className="marquee-title-copy">
              {text}
            </span>
            <span className="marquee-title-copy" aria-hidden="true">
              {text}
            </span>
          </span>
        ) : (
          <span ref={innerRef} className="inline-block whitespace-nowrap max-w-none">
            {text}
          </span>
        )}
      </span>
    </NativeTooltip>
  )
}
