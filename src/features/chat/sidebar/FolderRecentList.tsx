import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { getSessions, updateSession, type ApiSession } from '../../../api'
import {
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GlobeIcon,
  PinIcon,
  ChevronDownIcon,
  PlusIcon,
  TrashIcon,
  CheckIcon,
  ExternalLinkIcon,
  MenuDotsIcon,
  QuestionIcon,
} from '../../../components/Icons'
import { ExpandableSection, Spinner, NativeTooltip, ConfirmDialog } from '../../../components/ui'
import { useDelayedRender, useSessions, useVcsInfo } from '../../../hooks'
import { useInputCapabilities } from '../../../hooks/useInputCapabilities'
import { useLongPress } from '../../../hooks/useLongPress'
import { useInView } from '../../../hooks/useInView'
import { useDirectory } from '../../../contexts/useDirectory'
import { getDirectoryName, normalizeToForwardSlash } from '../../../utils'
import { formatRelativeDay } from '../../../utils/dateUtils'
import { layoutStore, useLayoutSelector } from '../../../store'
import { canOpenDirectoryNatively } from '../../../utils/nativeFileIntegration'
import { isTauri, isTauriMobile } from '../../../utils/tauri'
import { uiErrorHandler } from '../../../utils'
import { useBusySessions, activeSessionStore } from '../../../store/activeSessionStore'
import { makeSessionKey, splitSessionKey } from '../../../utils/sessionKey'
import { notificationStore, useNotifications } from '../../../store/notificationStore'
import { undoableSessionActionStore, usePendingSessionIds } from '../../../store/undoableSessionActionStore'
import { pinnedSessionsStore, type PinnedSessionEntry } from '../../../store/pinnedSessionsStore'
import { serverStore } from '../../../store/serverStore'
import { sessionListIndexStore } from '../../../store/sessionListIndexStore'
import { SessionListItem } from '../../sessions'
import { SessionChildrenSlot } from './SessionChildrenSlot'
import { ProjectContextMenu } from './ProjectContextMenu'
import { buildFolderStatus, type FolderStatus } from './folderStatus'
import { cn } from '../../../utils/cn'
import {
  reconcileExpandedProjectIds,
  toggleProjectId,
  useCollapseExpandedIdsOnDrag,
  useReorderableList,
} from './useFolderList'
import { interactive } from '../../../utils/interaction'
import { hapticTap } from '../../../utils/haptics'

const DIRECTORY_PAGE_SIZE = 5
/** 悬停预拉取延迟：避免滚过几十上百个项目行时瞬间发出一大堆并发请求挤占连接池 */
const PREFETCH_HOVER_DELAY_MS = 180

/** 长项目名：溢出时右侧渐隐（替代生硬的 ellipsis 截断），不 hover 也生效 */
function ProjectNameTitle({
  text,
  className = '',
  reserveRightPx = 0,
}: {
  text: string
  className?: string
  /**
   * hover 时右侧操作按钮占用的宽度（px）。
   *
   * 那些按钮是绝对定位叠在行尾的，若不预留，长项目名会被压住。
   * 用内联 padding 而不是固定类名：按钮数量随配置变化（可能没有 +、
   * 也可能没有打开目录），宽度需要跟着变。
   */
  reserveRightPx?: number
}) {
  const spanRef = useRef<HTMLSpanElement>(null)
  const [overflows, setOverflows] = useState(false)

  useEffect(() => {
    const el = spanRef.current
    if (!el) return
    const measure = () => setOverflows(el.scrollWidth > el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text])

  return (
    <span
      ref={spanRef}
      /**
       * hover 时为右侧操作按钮让位。
       *
       * ⚠️ 不能用 `group-hover/folder:pr-[var(--x,0px)]` 这类 Tailwind 任意值：
       * 带逗号的 `var()` fallback 无法被类名扫描器解析，那个类根本不会生成，
       * 于是 padding 永远是 0 —— 长项目名照样被按钮压住（实测踩过）。
       *
       * 改用纯 CSS 变量 + 一条全局规则控制，见下方 `<style>` 说明。
       */
      data-project-title
      className={`min-w-0 flex-1 whitespace-nowrap text-ui-caption font-normal optical-center transition-[padding] duration-150 ${
        overflows ? 'name-fade-right overflow-hidden' : 'truncate'
      } ${className}`}
      style={reserveRightPx > 0 ? ({ '--project-actions-w': `${reserveRightPx}px` } as React.CSSProperties) : undefined}
    >
      {text}
    </span>
  )
}

export interface FolderRecentProject {
  id: string
  name: string
  worktree: string
  canReorder?: boolean
  memberDirectories?: string[]
  sectionKind?: 'project' | 'workspace'
  /** 推导项目（无已保存工作区时自动生成）：隐藏移除按钮，避免对未存储目录执行无效移除 */
  isDerived?: boolean
}

interface FolderRecentListProps {
  projects: FolderRecentProject[]
  /** 数据服务器（多服务器模式；缺省用活动服务器） */
  serverId?: string
  /** 同一主机下的多个 harness 实例（合并会话列表，并在每条会话上标明所属 serverId） */
  serverIds?: string[]
  /** 嵌套模式（多服务器服务器节点下）：外层负责滚动，本组件不设滚动容器/内边距 */
  embedded?: boolean
  currentDirectory?: string
  selectedSessionId: string | null
  expandedProjectIds: string[]
  onExpandedProjectIdsChange: React.Dispatch<React.SetStateAction<string[]>>
  onSelectProject: (project: FolderRecentProject) => void
  onSelectSession: (session: ApiSession) => void
  onRenameSession: (session: ApiSession, newTitle: string) => Promise<void>
  onDeleteSession: (session: ApiSession) => Promise<void>
  /** 归档的正是当前打开的会话时触发:调用方据此回到欢迎页 */
  onArchivedSelectedSession?: () => void
  /** 会话标题等元数据在右键菜单中被外部修改后触发刷新 */
  onSessionChanged?: () => void
  onReorderProject: (draggedPath: string, targetPath: string) => void
  /** 项目行 hover 的 + 按钮：在该项目目录下新建会话（无目录的项目（全局）不显示） */
  onNewSessionInDirectory?: (directory: string) => void
  /** 移除项目（从侧栏列表移除，不删文件） */
  onRemoveProject?: (project: FolderRecentProject) => void
  /** worktree → 最后使用时间戳（服务端会话数据 + 本地记录合并）；缺省退回 useDirectory 的 recentProjects */
  projectLastUsedAt?: Record<string, number>
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  workspaceDirectoriesByProjectId?: Map<string, string[]>
  pinnedSessions?: ApiSession[]
  unavailablePinnedEntries?: PinnedSessionEntry[]
  /** 就地筛选：匹配项目名或会话标题/目录；无匹配的项目隐藏 */
  search?: string
  // ---- 编辑模式 ----
  isEditMode?: boolean
  selectedSessionIds?: Set<string>
  selectedProjectIds?: Set<string>
  onToggleSessionSelection?: (sessionId: string, options?: { shiftKey?: boolean }) => void
  onToggleProjectSelection?: (projectId: string, options?: { shiftKey?: boolean }) => void
}

interface PendingDeleteSession {
  session: ApiSession
  removeLocal: () => void
}

export function FolderRecentList({
  projects,
  serverId,
  serverIds,
  embedded = false,
  currentDirectory,
  selectedSessionId,
  expandedProjectIds,
  onExpandedProjectIdsChange,
  onSelectProject,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onArchivedSelectedSession,
  onSessionChanged,
  onReorderProject,
  onNewSessionInDirectory,
  onRemoveProject,
  projectLastUsedAt,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  workspaceDirectoriesByProjectId,
  pinnedSessions = [],
  unavailablePinnedEntries = [],
  isEditMode = false,
  selectedSessionIds,
  selectedProjectIds,
  onToggleSessionSelection,
  onToggleProjectSelection,
  search = '',
}: FolderRecentListProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { preferTouchUi } = useInputCapabilities()
  const sidebarFolderRecentsShowDiff = useLayoutSelector(s => s.sidebarFolderRecentsShowDiff)
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteSession | null>(null)
  const [isDeletingSession] = useState(false)
  const pendingSessionIds = usePendingSessionIds()
  const hiddenSessionIds = useMemo(() => new Set(pendingSessionIds), [pendingSessionIds])
  const allBusySessions = useBusySessions()
  const allNotifications = useNotifications()
  // 项目行状态按服务器收窄：缺省用活动服务器（多服务器模式由 SidePanel 显式传入）
  const statusServerId = serverId ?? serverStore.getActiveServerId()
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects])
  const { handleDragActivated, handleDragFinished } = useCollapseExpandedIdsOnDrag(
    expandedProjectIds,
    onExpandedProjectIdsChange,
  )

  // 当 projects 列表变化时，过滤掉已不存在的展开项。
  //
  // 不再「确保当前目录对应项目展开」：展开状态是跨端同步的，强制展开当前项目
  // 会把它写回存储，污染其它设备的展开状态（表现为「收起后又被自动展开」、
  // 「同步来的状态被本地覆盖」）。当前项目的展开交给用户操作或存储里的值决定。
  useEffect(() => {
    onExpandedProjectIdsChange(prev => reconcileExpandedProjectIds(prev, projects))
  }, [projects, currentDirectory, onExpandedProjectIdsChange])

  const handleToggleProject = useCallback(
    (projectId: string) => onExpandedProjectIdsChange(prev => toggleProjectId(prev, projectId)),
    [onExpandedProjectIdsChange],
  )

  const { dragState, handlePointerDown, handleTouchStart, handleTouchMove, handleTouchEnd, registerRef } =
    useReorderableList({
      ids: projects.map(project => project.id),
      // 项目列表始终按最后对话时间自动排序，不再支持拖拽重排
      canDrag: () => false,
      onCommit: (draggedId, targetId) => {
        const draggedProject = projectById.get(draggedId)
        const targetProject = projectById.get(targetId)
        if (!draggedProject?.canReorder || !targetProject?.canReorder) return
        onReorderProject(draggedProject.id, targetProject.id)
      },
      onDragActivated: handleDragActivated,
      onDragFinished: handleDragFinished,
    })
  const draggedId = dragState?.draggedId ?? null
  const isDragging = dragState !== null
  const displayOrder = dragState?.currentOrder ?? projects.map(project => project.id)

  const handleSelectDirectory = useCallback(
    (directory: string, sectionKind: FolderRecentProject['sectionKind'] = 'project') => {
      onSelectProject({
        id: directory,
        worktree: directory,
        name: getDirectoryName(directory) || directory,
        sectionKind,
      })
    },
    [onSelectProject],
  )

  const folderStatusByProjectId = useMemo(() => {
    const map = new Map<string, FolderStatus>()

    for (const project of projects) {
      const isProjectExpanded = !isDragging && expandedProjectIds.includes(project.id)
      if (isProjectExpanded) continue

      const statusDirectories = workspaceDirectoriesByProjectId?.get(project.id) ?? [project.worktree]
      const status = buildFolderStatus({
        serverId: statusServerId,
        serverIds,
        directories: statusDirectories,
        busySessions: allBusySessions,
        notifications: allNotifications,
        t,
      })
      if (status) map.set(project.id, status)
    }

    return map
  }, [
    projects,
    expandedProjectIds,
    isDragging,
    allBusySessions,
    allNotifications,
    t,
    workspaceDirectoriesByProjectId,
    statusServerId,
    serverIds,
  ])

  /**
   * 用户展开某个项目时，把该项目（该服务器）下的未读通知一次性清掉。
   *
   * 为什么需要：未读点按 directory 汇总，但清理只能靠点击会话行；会话一旦
   * 不在可见范围（分页只加载前几条、已归档、被别的客户端删除、子会话不在列表）
   * 就没有入口可点，项目行会永久亮着，展开也找不到是哪个会话。展开即视为
   * 用户已看过这个项目的更新。
   *
   * 只在「用户主动展开」时清，且搜索态强制展开不算（否则一打字就清空所有未读）。
   * 用前一次展开集合做差，只处理新展开的 id，避免每次列表重渲染重复清理。
   */
  const prevExpandedIdsRef = useRef<string[] | null>(null)
  useEffect(() => {
    const prev = prevExpandedIdsRef.current
    prevExpandedIdsRef.current = expandedProjectIds
    // 首次建立基线、拖拽中临时清空、搜索态强制展开都不做清理
    if (!prev || isDragging || search) return

    for (const project of projects) {
      if (!expandedProjectIds.includes(project.id) || prev.includes(project.id)) continue
      const directories = workspaceDirectoriesByProjectId?.get(project.id) ?? [project.worktree]
      for (const targetServerId of new Set([statusServerId, ...(serverIds ?? [])])) {
        notificationStore.markDirectoryNotificationsRead(targetServerId, directories, 'completed')
      }
    }
  }, [expandedProjectIds, projects, workspaceDirectoriesByProjectId, statusServerId, serverIds, isDragging, search])

  return (
    <>
      <div
        className={`custom-scrollbar scrollbar-none select-none ${embedded ? '' : 'h-full overflow-y-auto px-1.5 py-1'}`}
      >
        {projects.length === 0 && pinnedSessions.length === 0 && unavailablePinnedEntries.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center text-text-400 opacity-70">
            <p className="text-ui-caption font-medium text-text-300">{t('sidebar.noProjectFoldersYet')}</p>
            <p className="mt-1 text-ui-sm text-text-400/70">{t('sidebar.addProjectDesc')}</p>
          </div>
        ) : (
          <div onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}>
            {(pinnedSessions.length > 0 || unavailablePinnedEntries.length > 0) && (
              <PinnedFolderSection
                sessions={pinnedSessions.filter(session => !hiddenSessionIds.has(session.id))}
                unavailableEntries={unavailablePinnedEntries}
                selectedSessionId={selectedSessionId}
                preferTouchUi={preferTouchUi}
                showSessionDiffStats={sidebarFolderRecentsShowDiff}
                onSelectSession={onSelectSession}
                onRenameSession={onRenameSession}
                onRequestDeleteSession={setPendingDelete}
                onSessionChanged={onSessionChanged}
                expandedChildSessionIds={expandedChildSessionIds}
                inlineChildSessions={inlineChildSessions}
                onSelectChildSession={onSelectChildSession}
                isEditMode={isEditMode}
                selectedSessionIds={selectedSessionIds}
                onToggleSessionSelection={onToggleSessionSelection}
              />
            )}
            {displayOrder.map(projectId => {
              const project = projectById.get(projectId)
              if (!project) return null
              const isExpanded = !isDragging && expandedProjectIds.includes(project.id)
              const isProjectChecked = selectedProjectIds?.has(project.id) ?? false
              return (
                <FolderRecentSection
                  key={project.id}
                  project={project}
                  serverId={serverId}
                  serverIds={serverIds}
                  isExpanded={isExpanded}
                  search={search}
                  folderStatus={folderStatusByProjectId.get(project.id) ?? null}
                  preferTouchUi={preferTouchUi}
                  showSessionDiffStats={sidebarFolderRecentsShowDiff}
                  selectedSessionId={selectedSessionId}
                  onSelectProject={() => handleSelectDirectory(project.worktree, project.sectionKind)}
                  onNewSessionInDirectory={onNewSessionInDirectory}
                  onRemoveProject={onRemoveProject}
                  projectLastUsedAt={projectLastUsedAt}
                  onToggle={() => handleToggleProject(project.id)}
                  onSelectSession={onSelectSession}
                  onRenameSession={onRenameSession}
                  onRequestDeleteSession={setPendingDelete}
                  onArchivedSelectedSession={onArchivedSelectedSession}
                  expandedChildSessionIds={expandedChildSessionIds}
                  inlineChildSessions={inlineChildSessions}
                  onSelectChildSession={onSelectChildSession}
                  workspaceDirectories={workspaceDirectoriesByProjectId?.get(project.id)}
                  sectionKind={project.sectionKind ?? 'project'}
                  // 拖拽
                  canDrag={!!project.canReorder && !isEditMode}
                  isDragged={draggedId === project.id}
                  onDragStart={e => handlePointerDown(project.id, e)}
                  onTouchDragStart={e => handleTouchStart(project.id, e)}
                  registerRef={el => registerRef(project.id, el)}
                  // 编辑模式
                  isEditMode={isEditMode}
                  isProjectChecked={isProjectChecked}
                  onToggleProjectCheck={
                    onToggleProjectSelection ? options => onToggleProjectSelection(project.id, options) : undefined
                  }
                  selectedSessionIds={selectedSessionIds}
                  onToggleSessionSelection={onToggleSessionSelection}
                />
              )
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={!!pendingDelete}
        onClose={() => {
          if (isDeletingSession) return
          setPendingDelete(null)
        }}
        onConfirm={() => {
          if (pendingDelete) {
            const target = pendingDelete
            const title = target.session.title?.trim() || t('chat:commandPalette.untitledSession', { defaultValue: '未命名会话' })
            undoableSessionActionStore.schedule({
              sessionId: target.session.id,
              kind: 'delete',
              title: t('sidebar.deletedToast', { title, defaultValue: `已删除「${title}」` }),
              body: t('sidebar.undoHint', { defaultValue: '5 秒内可撤销' }),
              execute: async () => {
                await onDeleteSession(target.session)
                target.removeLocal()
              },
            })
          }
          setPendingDelete(null)
        }}
        title={t('sidebar.deleteChat')}
        description={t('sidebar.deleteChatConfirm')}
        confirmText={t('common:delete')}
        variant="danger"
        isLoading={isDeletingSession}
      />
    </>
  )
}

// ============================================
// Folder Section
// ============================================

interface PinnedFolderSectionProps {
  sessions: ApiSession[]
  unavailableEntries: PinnedSessionEntry[]
  selectedSessionId: string | null
  preferTouchUi: boolean
  showSessionDiffStats: boolean
  onSelectSession: (session: ApiSession) => void
  onRenameSession: (session: ApiSession, newTitle: string) => Promise<void>
  onRequestDeleteSession: (pending: PendingDeleteSession) => void
  onSessionChanged?: () => void
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  isEditMode?: boolean
  selectedSessionIds?: Set<string>
  onToggleSessionSelection?: (sessionId: string, options?: { shiftKey?: boolean }) => void
}

function PinnedFolderSection({
  sessions,
  unavailableEntries,
  selectedSessionId,
  preferTouchUi,
  showSessionDiffStats,
  onSelectSession,
  onRenameSession,
  onRequestDeleteSession,
  onSessionChanged,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  isEditMode,
  selectedSessionIds,
  onToggleSessionSelection,
}: PinnedFolderSectionProps) {
  const { t } = useTranslation(['commands', 'chat'])
  const [isExpanded, setIsExpanded] = useState(true)

  return (
    <div className="relative transition-colors duration-150 group/folder mb-1.5 pb-1.5">
      <div className={cn('relative flex w-full items-center rounded-md select-none', interactive.row)}>
        <NativeTooltip>
          <button
            onClick={() => setIsExpanded(value => !value)}
            className="flex flex-1 min-w-0 items-center gap-2 pl-2 pr-2 py-1.5 text-left cursor-default select-none"
            title={t('sessions.pinned')}
          >
            <span className="size-5 shrink-0 flex items-center justify-center">
              <PinIcon size={15} className="text-accent-main-100" />
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-caption font-medium text-text-300">
              {t('sessions.pinned')}
            </span>
          </button>
        </NativeTooltip>
      </div>

      <ExpandableSection show={isExpanded}>
        <div onTouchStart={e => e.stopPropagation()} className="flex flex-col gap-0.5 pt-1">
          {sessions.map(session => {
            const isChecked = selectedSessionIds?.has(session.id) ?? false
            return (
              <div key={session.id}>
                <SessionListItem
                  session={session}
                  activeSessionKey={
                    (session as ApiSession & { serverId?: string }).serverId
                      ? makeSessionKey((session as ApiSession & { serverId: string }).serverId, session.id)
                      : undefined
                  }
                  isSelected={!!selectedSessionId && session.id === splitSessionKey(selectedSessionId).sessionId}
                  onSelect={() => onSelectSession(session)}
                  onRename={newTitle => onRenameSession(session, newTitle)}
                  onDelete={() => onRequestDeleteSession({ session, removeLocal: () => {} })}
                  onChanged={onSessionChanged}
                  preferTouchUi={preferTouchUi}
                  density="minimal"
                  showStats={showSessionDiffStats}
                  showDirectory={false}
                  isEditMode={isEditMode}
                  isChecked={isChecked}
                  onToggleCheck={
                    onToggleSessionSelection ? options => onToggleSessionSelection(session.id, options) : undefined
                  }
                />
                {onSelectChildSession &&
                  (expandedChildSessionIds?.has(session.id) || inlineChildSessions?.has(session.id)) && (
                    <SessionChildrenSlot
                      parentSession={session}
                      selectedSessionId={selectedSessionId}
                      fetchAll={expandedChildSessionIds?.has(session.id)}
                      children={inlineChildSessions?.get(session.id)}
                      onSelect={onSelectChildSession}
                      isEditMode={isEditMode}
                      selectedSessionIds={selectedSessionIds}
                      onToggleSessionSelection={onToggleSessionSelection}
                    />
                  )}
              </div>
            )
          })}
          {unavailableEntries.map(entry => (
            <UnavailablePinnedSessionItem key={entry.sessionId} entry={entry} preferTouchUi={preferTouchUi} />
          ))}
        </div>
      </ExpandableSection>
    </div>
  )
}

function UnavailablePinnedSessionItem({
  entry,
  preferTouchUi = false,
}: {
  entry: PinnedSessionEntry
  preferTouchUi?: boolean
}) {
  const { t } = useTranslation(['commands'])
  const title = entry.title || entry.sessionId.slice(0, 12) + '...'
  // 对齐 minimal SessionListItem：单行布局，只把文字改灰
  return (
    <div className="group relative flex items-center gap-2 px-2 py-1.5 select-none text-text-500">
      <span className="relative shrink-0 flex items-center justify-center size-5" />
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1.5 transition-[padding] duration-200',
          preferTouchUi ? 'pr-8' : 'pr-0 group-hover:pr-8',
        )}
      >
        <NativeTooltip>
          <span className="min-w-0 flex-1 truncate text-ui-caption text-text-500 optical-center" title={title}>
            {title}
          </span>
        </NativeTooltip>
        <span className={cn('shrink-0 text-ui-xs text-text-500', !preferTouchUi && 'group-hover:hidden')}>
          {t('sessions.unavailable')}
        </span>
      </div>
      <NativeTooltip>
        <button
          type="button"
          onClick={() => pinnedSessionsStore.unpin(entry.sessionId)}
          className={cn(
            'absolute right-2 z-10 p-1 rounded text-accent-main-100 hover:text-accent-main-200',
            'transition-opacity',
            preferTouchUi
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto',
            interactive.subtle,
          )}
          title={t('sessions.unpin')}
          aria-label={t('sessions.unpin')}
        >
          <PinIcon className="w-3 h-3" />
        </button>
      </NativeTooltip>
    </div>
  )
}

interface FolderRecentSectionProps {
  project: FolderRecentProject
  /** 数据服务器（多服务器模式；缺省用活动服务器） */
  serverId?: string
  /** 同一主机下的多个 harness 实例 */
  serverIds?: string[]
  isExpanded: boolean
  /** 就地筛选：匹配项目名或会话标题/目录；无匹配的项目隐藏 */
  search?: string
  folderStatus: FolderStatus | null
  preferTouchUi: boolean
  showSessionDiffStats: boolean
  selectedSessionId: string | null
  onSelectProject: () => void
  onNewSessionInDirectory?: (directory: string) => void
  /** 移除项目（从侧栏列表移除，不删文件）；无目录的项目（全局）不显示按钮 */
  onRemoveProject?: (project: FolderRecentProject) => void
  /** worktree → 最后使用时间戳；缺省退回本机 recentProjects 记录 */
  projectLastUsedAt?: Record<string, number>
  onToggle: () => void
  onSelectSession: (session: ApiSession) => void
  onRenameSession: (session: ApiSession, newTitle: string) => Promise<void>
  onRequestDeleteSession: (pending: PendingDeleteSession) => void
  /** 归档的正是当前打开的会话时触发 */
  onArchivedSelectedSession?: () => void
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  workspaceDirectories?: string[]
  sectionKind?: 'project' | 'workspace'
  // 拖拽
  canDrag: boolean
  isDragged: boolean
  onDragStart: (e: React.PointerEvent) => void
  onTouchDragStart: (e: React.TouchEvent) => void
  registerRef: (el: HTMLDivElement | null) => void
  // ---- 编辑模式 ----
  isEditMode?: boolean
  isProjectChecked?: boolean
  onToggleProjectCheck?: (options?: { shiftKey?: boolean }) => void
  selectedSessionIds?: Set<string>
  onToggleSessionSelection?: (sessionId: string, options?: { shiftKey?: boolean }) => void
}

function FolderRecentSection({
  project,
  serverId,
  serverIds,
  isExpanded,
  search = '',
  folderStatus,
  preferTouchUi,
  showSessionDiffStats,
  selectedSessionId,
  onSelectProject,
  onNewSessionInDirectory,
  onRemoveProject,
  projectLastUsedAt,
  onToggle,
  onSelectSession,
  onRenameSession,
  onRequestDeleteSession,
  onArchivedSelectedSession,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  workspaceDirectories = [],
  sectionKind = 'project',
  canDrag,
  isDragged,
  onDragStart,
  onTouchDragStart,
  registerRef,
  isEditMode = false,
  isProjectChecked = false,
  onToggleProjectCheck,
  selectedSessionIds,
  onToggleSessionSelection,
}: FolderRecentSectionProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { ref: inViewRef, inView } = useInView({ rootMargin: '200px 0px', triggerOnce: true })
  const [hasActivated, setHasActivated] = useState(false)
  const shouldRenderBody = useDelayedRender(isExpanded)
  const hasWorkspaceTree = workspaceDirectories.length > 0
  const workspaceFallbackName = getDirectoryName(project.worktree) || project.worktree
  const isRemoteServer = !!serverId && serverId !== 'local'
  const { vcsInfo, isLoading: isBranchLoading } = useVcsInfo(
    isRemoteServer ? undefined : sectionKind === 'workspace' ? project.worktree : undefined,
  )
  const { recentProjects } = useDirectory()
  const normalizedWorktree = normalizeToForwardSlash(project.worktree || '')
  const lastUsedAt = projectLastUsedAt?.[normalizedWorktree] ?? recentProjects[normalizedWorktree]
  // 移除按钮二次点击防误触：第一次点击进入确认态，3 秒内再点才真正移除
  const [removeArmed, setRemoveArmed] = useState(false)
  const removeTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (removeTimerRef.current) clearTimeout(removeTimerRef.current)
    }
  }, [])
  const handleRemoveClick = useCallback(() => {
    if (removeArmed) {
      if (removeTimerRef.current) clearTimeout(removeTimerRef.current)
      removeTimerRef.current = null
      setRemoveArmed(false)
      onRemoveProject?.(project)
      return
    }
    setRemoveArmed(true)
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current)
    removeTimerRef.current = window.setTimeout(() => setRemoveArmed(false), 3000)
  }, [removeArmed, onRemoveProject, project])
  const disarmRemove = useCallback(() => {
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current)
    removeTimerRef.current = null
    setRemoveArmed(false)
  }, [])

  // 项目行右键 / 长按菜单：桌面右键、移动端长按（位置取触点坐标）。
  // 触摸端没有 hover，行内 hover 才出现的 + / 打开 / 移除按钮都够不到，
  // 长按菜单是这些操作的唯一入口。
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  // 长按弹出菜单后，抬手会补一个 click 命中行内按钮，需吞掉这一次点击，
  // 否则菜单打开的同时项目被展开/收起。
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (isEditMode || !project.worktree) return
      e.preventDefault()
      e.stopPropagation()
      setContextMenu({ x: e.clientX, y: e.clientY })
    },
    [isEditMode, project.worktree],
  )

  const {
    onTouchStart: handleProjectTouchStart,
    onTouchMove: handleProjectTouchMove,
    onTouchEnd: handleProjectTouchEnd,
    onTouchCancel: handleProjectTouchCancel,
    suppressClickRef,
  } = useLongPress({
    enabled: preferTouchUi && !isEditMode && !!project.worktree,
    onLongPress: ({ x, y }) => {
      hapticTap('medium')
      setContextMenu({ x, y })
    },
  })

  const canOpenDirectory = isTauri() && !isTauriMobile() && !!project.worktree
  const handleOpenDirectory = useCallback(async () => {
    const directory = project.worktree
    if (!directory) return
    if (!(await canOpenDirectoryNatively(serverId, directory))) {
      onSelectProject()
      layoutStore.openRightPanel('files')
      return
    }
    try {
      const { openPath } = await import('@tauri-apps/plugin-opener')
      await openPath(directory)
    } catch (e) {
      uiErrorHandler('open project directory', e)
    }
  }, [onSelectProject, project.worktree, serverId])

  const contextMenuNode = contextMenu ? (
    <ProjectContextMenu
      position={contextMenu}
      onClose={() => setContextMenu(null)}
      projectName={project.name}
      directory={project.worktree}
      onNewSession={
        onNewSessionInDirectory && project.worktree ? () => onNewSessionInDirectory(project.worktree) : undefined
      }
      onOpenDirectory={canOpenDirectory ? () => void handleOpenDirectory() : undefined}
      onRemove={
        onRemoveProject && project.worktree
          ? () => {
              disarmRemove()
              onRemoveProject(project)
            }
          : undefined
      }
    />
  ) : null

  useEffect(() => {
    if (isExpanded && inView) {
      setHasActivated(true)
    }
  }, [isExpanded, inView])

  const {
    sessions,
    isLoading,
    isLoadingMore,
    error,
    hasMore,
    loadMore,
    collapse,
    refresh,
    patchLocalSession,
    removeLocalSession,
  } = useSessions({
    // 有 workspace（git worktree）时聚合所有目录的会话，不区分分支层级；
    // 否则退回单目录。同一主机下的多个 harness 实例也合并到同一棵树。
    directories: hasWorkspaceTree ? workspaceDirectories : undefined,
    directory: project.worktree,
    pageSize: DIRECTORY_PAGE_SIZE,
    enabled: hasActivated,
    serverId,
    serverIds,
  })
  const resolveSessionServerId = useCallback(
    (target: ApiSession) => {
      const attached = (target as ApiSession & { serverId?: string }).serverId
      if (attached) return attached
      if (serverIds && serverIds.length === 1) return serverIds[0]
      return serverId ?? serverStore.getActiveServerId()
    },
    [serverId, serverIds],
  )
  const pinnedEntries = useSyncExternalStore(
    pinnedSessionsStore.subscribe,
    pinnedSessionsStore.getSnapshot,
    pinnedSessionsStore.getSnapshot,
  )
  const pendingSessionIds = usePendingSessionIds()
  const hiddenSessionIds = useMemo(() => new Set(pendingSessionIds), [pendingSessionIds])
  const visibleSessions = useMemo(() => {
    const pinnedSet = new Set(pinnedEntries.map(entry => entry.sessionId))
    return sessions.filter(session => !pinnedSet.has(session.id) && !hiddenSessionIds.has(session.id))
  }, [pinnedEntries, sessions, hiddenSessionIds])

  const handleRename = useCallback(
    async (sessionId: string, newTitle: string) => {
      const session = sessions.find(item => item.id === sessionId)
      if (!session) return
      await onRenameSession(session, newTitle)
      patchLocalSession(sessionId, { title: newTitle })
    },
    [sessions, onRenameSession, patchLocalSession],
  )

  const handleDelete = useCallback(
    (sessionId: string) => {
      const session = sessions.find(item => item.id === sessionId)
      if (!session) return
      onRequestDeleteSession({
        session,
        removeLocal: () => removeLocalSession(sessionId),
      })
    },
    [sessions, onRequestDeleteSession, removeLocalSession],
  )

  const selectedSessionIdRef = useRef(selectedSessionId)
  const onArchivedSelectedSessionRef = useRef(onArchivedSelectedSession)
  useEffect(() => {
    selectedSessionIdRef.current = selectedSessionId
    onArchivedSelectedSessionRef.current = onArchivedSelectedSession
  }, [selectedSessionId, onArchivedSelectedSession])

  // 归档：延迟 5 秒执行，期间本地隐藏并允许撤销
  const handleArchive = useCallback(
    async (sessionId: string) => {
      const session = sessions.find(item => item.id === sessionId)
      if (!session) return
      const title = session.title?.trim() || sessionId
      undoableSessionActionStore.schedule({
        sessionId,
        kind: 'archive',
        title: t('sidebar.archivedToast', { title, defaultValue: `已归档「${title}」` }),
        body: t('sidebar.undoHint', { defaultValue: '5 秒内可撤销' }),
        execute: async () => {
          try {
            const sessionServerId = resolveSessionServerId(session)
            await updateSession(session.id, { time: { archived: Date.now() } }, session.directory, sessionServerId)
            notificationStore.removeSessionNotifications(sessionId)
            activeSessionStore.removeSession(makeSessionKey(sessionServerId, sessionId))
            removeLocalSession(sessionId)
            sessionListIndexStore.invalidateArchivedView(sessionServerId)
            await refresh()
            const currentSelectedSessionId = selectedSessionIdRef.current
            if (
              currentSelectedSessionId &&
              splitSessionKey(currentSelectedSessionId).sessionId === sessionId
            ) {
              onArchivedSelectedSessionRef.current?.()
            }
          } catch {
            // 归档失败静默（由列表刷新兜底）
          }
        },
      })
    },
    [sessions, resolveSessionServerId, removeLocalSession, refresh, t],
  )

  const projectName =
    sectionKind === 'workspace'
      ? (vcsInfo?.branch ?? (isBranchLoading ? '...' : workspaceFallbackName))
      : project.name || workspaceFallbackName

  /**
   * hover 操作按钮占用的总宽度（px），用于给项目名留出右内边距。
   *
   * 按钮是绝对定位叠在行尾的，位置固定（每个 size-6 = 24px，上下与右内距统一 4px，按钮间距 4px）：
   *   移除   right-1     → 距右边 4px
   *   新建   right-8     → 距右边 32px
   *   打开目录 right-[60px] → 距右边 60px（仅桌面端且可打开时才有）
   *
   * 取「最左那个按钮的右偏移 + 24px 宽 + 一点间隙」。
   * 名字是 flex-1 占满整行，不预留就会被按钮压住（长项目名必现）。
   *
   * 只在 hover 时预留：静止态按钮不可见，没必要提前截断文字。
   */
  const projectActionsWidth = (() => {
    if (isEditMode) return 0
    const hasRemove = !!onRemoveProject && !!project.worktree
    const hasNew = !!onNewSessionInDirectory && !!project.worktree
    const hasOpen = !!canOpenDirectory

    let leftmost = 0
    if (hasOpen) leftmost = 60
    else if (hasNew) leftmost = 32
    else if (hasRemove) leftmost = 4
    else return 0

    // 按钮宽 24 + 与文字之间留 8px 呼吸
    return leftmost + 24 + 8
  })()
  const FolderDisplayIcon =
    project.id === 'global'
      ? GlobeIcon
      : sectionKind === 'workspace'
        ? GitBranchIcon
        : isExpanded
          ? FolderOpenIcon
          : FolderIcon

  // 当前打开的会话是否属于这个项目：是则文件夹图标上主题色（描边 + 填充），
  // 用于在长列表里快速定位"正在看的是哪个项目"。
  // selectedSessionId 形如 `${serverId}::${sessionId}`（多服务器模式），
  // 与 sessions 里的裸 id 比对前要先剥掉前缀。
  const activeSessionRawId = selectedSessionId ? splitSessionKey(selectedSessionId).sessionId : null
  const isProjectActive = !!activeSessionRawId && sessions.some(session => session.id === activeSessionRawId)

  // 就地筛选：匹配项目名或已加载会话的标题/目录；无匹配的项目整体隐藏
  const searchTerms = useMemo(() => search.trim().toLowerCase().split(/\s+/).filter(Boolean), [search])
  const filteredSessions = useMemo(() => {
    if (searchTerms.length === 0) return visibleSessions
    return visibleSessions.filter(session =>
      searchTerms.some(term => {
        const title = (session.title || '').toLowerCase()
        const dir = (session.directory || '').toLowerCase()
        return title.includes(term) || dir.includes(term)
      }),
    )
  }, [visibleSessions, searchTerms])
  const projectMatchesSearch =
    searchTerms.length === 0 ||
    searchTerms.some(term => {
      const name = projectName.toLowerCase()
      const worktree = (project.worktree || '').toLowerCase()
      return name.includes(term) || worktree.includes(term)
    })
  const prefetchTimerRef = useRef<number | null>(null)
  const cancelPrefetchTimer = useCallback(() => {
    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current)
      prefetchTimerRef.current = null
    }
  }, [])
  useEffect(() => cancelPrefetchTimer, [cancelPrefetchTimer])

  const handlePrefetchProjectSessions = useCallback(() => {
    if (isExpanded || hasActivated || !project.worktree) return
    cancelPrefetchTimer()
    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = null
      const baseServerId = serverId ?? serverStore.getActiveServerId()
      const targetServerIds = serverIds && serverIds.length > 0 ? serverIds : [baseServerId]
      const dirs = hasWorkspaceTree && workspaceDirectories ? workspaceDirectories : [project.worktree]
      for (const targetServerId of targetServerIds) {
        for (const rawDir of dirs) {
          const dir = rawDir.replace(/\\/g, '/').replace(/\/$/, '')
          const bucket = { serverId: targetServerId, directory: dir, view: 'active' as const, scope: 'sidebar' }
          // 已有新鲜数据则跳过
          if (sessionListIndexStore.getFetchedAt(bucket) > 1) continue
          void getSessions({ roots: true, limit: DIRECTORY_PAGE_SIZE + 1, directory: dir }, targetServerId)
            .then(list => {
              sessionListIndexStore.seed(bucket, list, {
                limit: DIRECTORY_PAGE_SIZE,
                hasMore: list.length > DIRECTORY_PAGE_SIZE,
                fresh: true,
              })
            })
            .catch(() => {})
        }
      }
    }, PREFETCH_HOVER_DELAY_MS)
  }, [cancelPrefetchTimer, isExpanded, hasActivated, project.worktree, serverId, serverIds, hasWorkspaceTree, workspaceDirectories])

  if (searchTerms.length > 0 && !projectMatchesSearch && filteredSessions.length === 0) return null

  const statusCount = folderStatus?.count && folderStatus.count > 1 ? folderStatus.count : null
  const statusCountBadge = statusCount ? (
    <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-sm bg-current/12 px-1 font-mono text-ui-xs font-semibold leading-none tabular-nums">
      {statusCount}
    </span>
  ) : null

  return (
    <div ref={inViewRef}>
      <div
        ref={registerRef}
        onTouchStart={canDrag ? onTouchDragStart : undefined}
        className={`relative transition-colors duration-150 ${
          isDragged
            ? 'z-10 shadow-floating ring-1 ring-inset ring-accent-main-100/30 rounded-md bg-bg-100'
            : ''
        }`}
      >
        {/* 文件夹行 — 选中用圆角底，连续选中拼成一条；整行可直接拖拽重排（点击仍是展开/收起） */}
        <div
          onPointerEnter={handlePrefetchProjectSessions}
          onPointerLeave={cancelPrefetchTimer}
          onPointerDown={canDrag ? onDragStart : undefined}
          onContextMenu={handleContextMenu}
          onTouchStart={handleProjectTouchStart}
          onTouchMove={handleProjectTouchMove}
          onTouchEnd={handleProjectTouchEnd}
          onTouchCancel={handleProjectTouchCancel}
          data-project-row
          className={cn(
            'group/folder relative flex w-full items-center transition-colors duration-150 select-none',
            'rounded-md',
            interactive.rowPress,
            isEditMode && isProjectChecked && interactive.rowSelected,
          )}
          {...(isEditMode
            ? {
                'data-selection-kind': 'project' as const,
                'data-selection-id': project.id,
                'aria-selected': isProjectChecked,
              }
            : {})}
        >
          <NativeTooltip>
            <button
              type="button"
              data-row-main
              data-compact
              onMouseDown={e => {
                if (!isEditMode) return
                e.preventDefault()
                window.getSelection()?.removeAllRanges()
              }}
              onClick={e => {
                // 长按已弹出菜单：吞掉抬手补发的这次 click，避免菜单打开的同时展开/收起
                if (suppressClickRef.current) {
                  suppressClickRef.current = false
                  e.preventDefault()
                  return
                }
                if (isEditMode) {
                  // 管理模式：点文件夹 = 选中；Shift 点可范围选
                  onToggleProjectCheck?.({ shiftKey: e.shiftKey })
                  return
                }
                if (!isExpanded) {
                  cancelPrefetchTimer()
                  setHasActivated(true)
                }
                onSelectProject()
                onToggle()
              }}
              className={cn(
                // 统一紧凑行高：移动端 36px（h-9）兼顾易点与密度，桌面端 32px（h-8）
                'flex h-9 md:h-8 flex-1 min-w-0 items-center gap-2 rounded-md pl-2 pr-2 text-left cursor-default select-none',
                'transition-colors duration-150',
              )}
            >
              {/* hover 时图标淡出、展开/收起箭头淡入（两者叠放做交叉淡入淡出）。 */}
              <span className="relative size-5 shrink-0 flex items-center justify-center">
                <FolderDisplayIcon
                  size={15}
                  className={`transition-opacity duration-150 group-hover/folder:opacity-0 ${
                    folderStatus?.kind === 'working'
                      ? 'text-accent-main-100'
                      : folderStatus?.kind === 'permission' || folderStatus?.kind === 'retry'
                        ? 'text-warning-100'
                        : folderStatus?.kind === 'question'
                          ? 'text-info-100'
                          : isProjectActive
                            ? 'text-accent-brand'
                            : 'text-text-400'
                  }`}
                  {...(isProjectActive ||
                  folderStatus?.kind === 'working' ||
                  folderStatus?.kind === 'permission' ||
                  folderStatus?.kind === 'question' ||
                  folderStatus?.kind === 'retry'
                    ? { fill: 'currentColor', fillOpacity: 0.18 }
                    : {})}
                />
                <ChevronDownIcon
                  size={13}
                  className={cn(
                    'absolute text-text-300 opacity-0 transition-[opacity,transform,rotate] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none group-hover/folder:opacity-100',
                    isExpanded ? 'rotate-0' : '-rotate-90',
                  )}
                />
              </span>
              <ProjectNameTitle
                text={projectName}
                className={
                  folderStatus?.kind === 'working' ||
                  folderStatus?.kind === 'permission' ||
                  folderStatus?.kind === 'question' ||
                  folderStatus?.kind === 'retry'
                    ? 'text-text-100 font-medium'
                    : isProjectActive || isExpanded
                      ? 'text-text-400'
                      : 'text-text-500'
                }
                reserveRightPx={projectActionsWidth}
              />
            </button>
          </NativeTooltip>
          {/* 项目行 hover 的 + 按钮：在该项目目录下新建会话（全局/无目录项目不显示）；hover 才显示，与移除按钮一致。
              hover 揭示按钮不参与 flex 布局动画：固定 24px 占位、绝对定位到行尾右侧，只做 opacity 淡入。
              这样展开时不会挤压 title / 推动右侧状态点与时间，避免"划过一行时文字轻微位移"。 */}
          {/* 桌面端 hover 快捷按钮：移动端/触屏不渲染（改走右侧流式 ⋯ 按钮弹出 BottomSheet，避免与时间文字重叠或误触）。 */}
          {!preferTouchUi && !isEditMode && onNewSessionInDirectory && project.worktree && (
            <NativeTooltip>
              <button
                type="button"
                data-compact
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  onNewSessionInDirectory(project.worktree)
                }}
                className={cn(
                  'hidden md:flex absolute right-8 z-10 size-6 items-center justify-center overflow-hidden rounded-sm text-text-400 hover:text-text-100',
                  'opacity-0 transition-opacity duration-150 group-hover/folder:opacity-100 pointer-events-none group-hover/folder:pointer-events-auto',
                  interactive.subtle,
                )}
                title={t('sidebar.newTaskInDirectory', { defaultValue: 'New conversation here' })}
                aria-label={t('sidebar.newTaskInDirectory', { defaultValue: 'New conversation here' })}
              >
                <PlusIcon size={13} />
              </button>
            </NativeTooltip>
          )}
          {/* 打开项目目录：仅桌面端显示；hover 才显示，与 + / 移除按钮同一套几何 */}
          {!preferTouchUi && !isEditMode && canOpenDirectory && (
            <NativeTooltip>
              <button
                type="button"
                data-compact
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  void handleOpenDirectory()
                }}
                className={cn(
                  'hidden md:flex absolute right-[60px] z-10 size-6 items-center justify-center overflow-hidden rounded-sm text-text-400 hover:text-text-100',
                  'opacity-0 transition-opacity duration-150 group-hover/folder:opacity-100 pointer-events-none group-hover/folder:pointer-events-auto',
                  interactive.subtle,
                )}
                title={t('header.openProjectDirectory')}
                aria-label={t('header.openProjectDirectory')}
              >
                <ExternalLinkIcon size={13} />
              </button>
            </NativeTooltip>
          )}
          {/* 移除项目：仅桌面端 hover 显示；二次点击防误触 */}
          {!preferTouchUi && !isEditMode && onRemoveProject && project.worktree && (
            <NativeTooltip>
              <button
                type="button"
                data-compact
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  handleRemoveClick()
                }}
                onMouseLeave={disarmRemove}
                className={cn(
                  'hidden md:flex absolute right-1 z-10 size-6 items-center justify-center overflow-hidden rounded-sm',
                  removeArmed
                    ? 'bg-danger-100/15 text-danger-100 opacity-100 pointer-events-auto'
                    : 'text-text-400 opacity-0 transition-opacity duration-150 group-hover/folder:opacity-100 pointer-events-none group-hover/folder:pointer-events-auto hover:text-danger-100',
                  !removeArmed && interactive.danger,
                )}
                title={
                  removeArmed
                    ? t('sidebar.removeProjectConfirmClick', { defaultValue: '再次点击确认移除' })
                    : t('sidebar.removeProject')
                }
                aria-label={
                  removeArmed
                    ? t('sidebar.removeProjectConfirmClick', { defaultValue: '再次点击确认移除' })
                    : t('sidebar.removeProject')
                }
              >
                {removeArmed ? <CheckIcon size={13} /> : <TrashIcon size={13} />}
              </button>
            </NativeTooltip>
          )}
          {/* 管理模式下保留展开/收起，否则选不了内部会话 */}
          {isEditMode && (
            <NativeTooltip>
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  if (!isExpanded) {
                    cancelPrefetchTimer()
                    setHasActivated(true)
                  }
                  onToggle()
                }}
                className={cn(
                  'shrink-0 flex items-center justify-center w-6 h-6 mr-1 rounded-md text-text-500 hover:text-text-200',
                  interactive.subtle,
                )}
                title={
                  isExpanded
                    ? t('common:collapse', { defaultValue: 'Collapse' })
                    : t('common:expand', { defaultValue: 'Expand' })
                }
                aria-expanded={isExpanded}
              >
                <ChevronDownIcon
                  size={12}
                  className={cn(
                    'transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                    isExpanded ? 'rotate-0' : '-rotate-90',
                  )}
                />
              </button>
            </NativeTooltip>
          )}
          {/* 行尾:运行状态优先占用时间的位置并右对齐;无状态时才显示最后使用时间。
              running spinner 不再和时间并排把标题挤窄,也不会压住时间文字。
              仅桌面端 hover 时隐藏给快捷按钮让位，移动端常驻显示不抖动。 */}
          {folderStatus ? (
            <NativeTooltip>
              <span
                data-folder-status={folderStatus.kind}
                className={cn(
                  'shrink-0 inline-flex items-center justify-center gap-1 pr-0.5 md:group-hover/folder:hidden',
                  folderStatus.kind === 'working'
                    ? 'text-accent-main-100'
                    : folderStatus.kind === 'permission' || folderStatus.kind === 'retry'
                      ? 'text-warning-100'
                      : folderStatus.kind === 'question'
                        ? 'text-info-100'
                        : 'w-4 h-4',
                )}
                title={folderStatus.count ? `${folderStatus.label} (${folderStatus.count})` : folderStatus.label}
              >
                {folderStatus.kind === 'working' ? (
                  <>
                    {statusCountBadge}
                    <Spinner
                      size="sm"
                      tone="accent"
                      variant="spark"
                    />
                  </>
                ) : folderStatus.kind === 'question' ? (
                  <>
                    {statusCountBadge}
                    <QuestionIcon size={14} className="text-info-100 shrink-0" />
                  </>
                ) : folderStatus.kind === 'permission' || folderStatus.kind === 'retry' ? (
                  <>
                    {statusCountBadge}
                    <span className="relative flex size-2 items-center justify-center">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-warning-100 opacity-65 motion-reduce:animate-none" />
                      <span className="relative inline-flex size-2 rounded-full bg-warning-100" />
                    </span>
                  </>
                ) : (
                  <span className="size-2 rounded-full bg-accent-main-100" />
                )}
              </span>
            </NativeTooltip>
          ) : lastUsedAt ? (
            <NativeTooltip>
              <span
                className="shrink-0 pl-1.5 text-ui-xs text-text-400 tabular-nums md:group-hover/folder:hidden"
                title={new Date(lastUsedAt).toLocaleString()}
              >
                {formatRelativeDay(lastUsedAt)}
              </span>
            </NativeTooltip>
          ) : null}
          {/* 移动端/触屏端「更多」：位于行尾（时间/状态之后），流式占位永不重叠；
              加 data-compact 固定 28×28，避免被全局 40px 触屏规则拉变形。 */}
          {!isEditMode && project.worktree && (
            <button
              type="button"
              data-compact
              onPointerDown={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation()
                setContextMenu({ x: e.clientX, y: e.clientY })
              }}
              className={cn(
                'shrink-0 items-center justify-center size-7 mr-0.5 rounded-md text-text-400 hover:text-text-100 hover:bg-hover active:bg-selected transition-colors',
                preferTouchUi ? 'flex' : 'flex md:hidden',
              )}
              title={t('common:more')}
              aria-label={t('common:more')}
            >
              <MenuDotsIcon size={14} />
            </button>
          )}
        </div>
        {contextMenuNode}

        <ExpandableSection show={isExpanded}>
          {shouldRenderBody && (
            <div className="pt-0.5 pb-1.5" onTouchStart={e => e.stopPropagation()}>
              {!hasActivated || (isLoading && sessions.length === 0) ? (
                // 与 minimal SessionListItem 等高（h-9 md:h-8）的骨架行，避免展开时内容跳动
                <div className="flex flex-col gap-0.5" aria-busy="true" aria-label={t('sidebar.loadingChats')}>
                  {['w-[64%]', 'w-[48%]', 'w-[56%]'].map((barWidth, idx) => (
                    <div key={idx} className="flex h-9 md:h-8 items-center gap-2 pl-2 pr-2.5">
                      <span className="size-5 shrink-0" aria-hidden="true" />
                      <span
                        className={`h-3 ${barWidth} rounded-md bg-tint-strong animate-pulse`}
                        style={{ animationDelay: `${idx * 90}ms` }}
                      />
                      <span
                        className="ml-auto h-2.5 w-7 shrink-0 rounded bg-tint animate-pulse"
                        style={{ animationDelay: `${idx * 90 + 45}ms` }}
                      />
                    </div>
                  ))}
                </div>
              ) : error && filteredSessions.length === 0 ? (
                <div className="flex items-center gap-2 px-2 py-1" role="alert">
                  <span className="size-5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-ui-sm text-danger-100">
                    {t('sidebar.loadingChatsFailed')}
                  </span>
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="shrink-0 rounded px-1.5 py-0.5 text-ui-sm text-text-300 hover:bg-hover"
                  >
                    {t('common:retry', { defaultValue: 'Retry' })}
                  </button>
                </div>
              ) : filteredSessions.length === 0 ? (
                <div className="px-2 py-1 text-ui-sm text-text-400/50">
                  {searchTerms.length > 0
                    ? t('sidebar.searchNoMatches', { defaultValue: 'No matching chats' })
                    : t('sidebar.noChatsInFolder')}
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filteredSessions.map(session => {
                    const isChecked = selectedSessionIds?.has(session.id) ?? false
                    return (
                      <div key={session.id}>
                        <SessionListItem
                          session={session}
                          activeSessionKey={makeSessionKey(resolveSessionServerId(session), session.id)}
                          isSelected={
                            !!selectedSessionId && session.id === splitSessionKey(selectedSessionId).sessionId
                          }
                          onSelect={() => onSelectSession(session)}
                          onRename={newTitle => handleRename(session.id, newTitle)}
                          onDelete={() => handleDelete(session.id)}
                          onArchive={() => handleArchive(session.id)}
                          preferTouchUi={preferTouchUi}
                          density="minimal"
                          showStats={showSessionDiffStats}
                          showDirectory={false}
                          isEditMode={isEditMode}
                          isChecked={isChecked}
                          onToggleCheck={
                            onToggleSessionSelection
                              ? options => onToggleSessionSelection(session.id, options)
                              : undefined
                          }
                        />
                        {onSelectChildSession &&
                          (expandedChildSessionIds?.has(session.id) || inlineChildSessions?.has(session.id)) && (
                            <SessionChildrenSlot
                              parentSession={session}
                              serverId={resolveSessionServerId(session)}
                              selectedSessionId={selectedSessionId}
                              fetchAll={expandedChildSessionIds?.has(session.id)}
                              children={inlineChildSessions?.get(session.id)}
                              onSelect={onSelectChildSession}
                              isEditMode={isEditMode}
                              selectedSessionIds={selectedSessionIds}
                              onToggleSessionSelection={onToggleSessionSelection}
                            />
                          )}
                      </div>
                    )
                  })}

                  {(hasMore || visibleSessions.length > DIRECTORY_PAGE_SIZE) && (
                    <div className="flex items-center gap-1.5">
                      {hasMore && (
                        <button
                          onClick={() => void loadMore()}
                          disabled={isLoadingMore}
                          aria-busy={isLoadingMore}
                          aria-label={isLoadingMore ? t('common:loadingMore') : t('sidebar.showMoreChats')}
                          className={cn(
                            'group inline-flex items-center gap-1.5 rounded-md py-1.5 pr-2 text-ui-sm font-medium text-accent-main-100',
                            visibleSessions.length > DIRECTORY_PAGE_SIZE
                              ? 'flex-1 justify-center pl-2'
                              : 'flex-1 justify-start pl-8',
                            interactive.subtle,
                            'disabled:cursor-default disabled:opacity-70',
                          )}
                        >
                          <span>{t('sidebar.showMoreChats')}</span>
                          {isLoadingMore ? (
                            <Spinner size="xs" tone="accent" variant="spark" />
                          ) : (
                            <ChevronDownIcon size={12} className="text-accent-main-100 transition-colors" />
                          )}
                        </button>
                      )}

                      {visibleSessions.length > DIRECTORY_PAGE_SIZE && (
                        <NativeTooltip>
                          <button
                            onClick={() => void collapse()}
                            disabled={isLoadingMore}
                            aria-busy={isLoadingMore}
                            aria-label={t('sidebar.showFewerChats')}
                            title={t('sidebar.showFewerChats')}
                            className={cn(
                              'group inline-flex items-center gap-1.5 rounded-md py-1.5 pr-2 text-ui-sm font-medium text-accent-main-100',
                              hasMore ? 'flex-1 justify-center pl-2' : 'flex-1 justify-start pl-8',
                              interactive.subtle,
                              'disabled:cursor-default disabled:opacity-70',
                            )}
                          >
                            <span>{t('sidebar.showFewerChats')}</span>
                            <ChevronDownIcon size={12} className="rotate-180 text-accent-main-100 transition-colors" />
                          </button>
                        </NativeTooltip>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </ExpandableSection>
      </div>
    </div>
  )
}
