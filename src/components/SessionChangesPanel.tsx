// ============================================
// SessionChangesPanel - 会话变更查看器
// 布局：上方文件列表 + 下方 Diff 预览（类似 FileExplorer）
// 支持拖拽调整高度，CSS 变量 + requestAnimationFrame 优化
// ============================================

import { memo, useState, useEffect, useCallback, useRef, useMemo, useId } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { RetryIcon, ChevronRightIcon, MaximizeIcon, ClockIcon, GitBranchIcon, GitDiffIcon, LayersIcon } from './Icons'
import { getMaterialIconUrl } from '../utils/materialIcons'
import { DiffViewer, useDiffViewerData, type ViewMode } from './DiffViewer'
import { Button, IconButton, Tabs, TabsList, TabsTrigger, NativeTooltip } from './ui'
import { ViewModeSwitch } from './FullscreenViewer'
import { getCurrentProject, initGitProject } from '../api/client'
import { getHarnessCapabilities, getHarnessId } from '../api/harness/registry'
import { getMcodeReviewSummary, listMcodeReviewDiffs } from '../api/mcodeAdmin'
import {
  getLastTurnDiff,
  getSessionDiff,
  reapplySessionTurnDiff,
  revertSessionTurnDiff,
} from '../api/session'
import { getVcsDiff, getVcsInfo } from '../api/vcs'
import { listDirectory } from '../api/file'
import type { ApiProject, FileDiff, FileNode } from '../api/types'
import type { VcsDiffMode, VcsInfo } from '../types/domain/vcs'
import { detectLanguage } from '../utils/languageUtils'
import { extractContentFromUnifiedDiff } from '../utils/diffUtils'
import { sessionErrorHandler } from '../utils'
import { interactive } from '../utils/interaction'
import { PreviewTabsBar, type PreviewTabsBarItem } from './PreviewTabsBar'
import { useVerticalSplitResize } from '../hooks/useVerticalSplitResize'
import { DropdownMenu } from './ui'
import { changeScopeStore, useSessionChangeScope, type ChangeScopeMode } from '../store/changeScopeStore'
import { layoutStore, type PanelPosition } from '../store/layoutStore'
import { useFullscreenLayer } from '../contexts'
import { useAutoRefresh } from '../hooks/useAutoRefresh'

// 常量
const MIN_LIST_HEIGHT = 80
const MIN_PREVIEW_HEIGHT = 120
const STORAGE_KEY_CHANGES_VIEW_MODE = 'occ:changes-view-mode'
const STORAGE_KEY_CHANGES_LIST_MODE = 'occ:changes-list-mode'
const STORAGE_KEY_CHANGES_LIST_HEIGHT = 'occ:changes-list-height'

function readStoredViewMode(): ViewMode {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY_CHANGES_VIEW_MODE) : null
    if (raw === 'unified' || raw === 'split') return raw
  } catch {
    // ignore storage errors
  }
  return 'unified'
}

function readStoredListMode(): 'flat' | 'tree' {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY_CHANGES_LIST_MODE) : null
    if (raw === 'flat' || raw === 'tree') return raw
  } catch {
    // ignore storage errors
  }
  return 'tree'
}

type ChangeMode = ChangeScopeMode

/**
 * 默认展示哪个范围。
 *
 * 默认「Git 变更」而不是「上一轮变更」：
 *   - 面板叫「变更」，用户第一反应是「这个仓库现在有什么改动」；
 *   - turn 是 git 的子集，先看全量、需要聚焦时再切更符合由粗到细；
 *   - turn 为空时显示「本轮无变更」，容易被误读成「什么都没改」
 *     （实测踩过：那一轮助手确实没动文件，但工作区有 92 个改动）。
 *
 * 其余顺序：branch（有可比基线时才有意义）→ session → turn 兜底。
 */
function getDefaultChangeMode(options: ChangeMode[]) {
  if (options.includes('git')) return 'git'
  if (options.includes('branch')) return 'branch'
  if (options.includes('session')) return 'session'
  if (options.includes('turn')) return 'turn'
  return options[0] ?? 'git'
}

function reconcileDiffPreviewState(diffs: FileDiff[], openFiles: string[], activeFile: string | null) {
  const availableFiles = new Set(diffs.map(diff => diff.file))
  const nextOpenFiles = openFiles.filter(file => availableFiles.has(file))

  if (nextOpenFiles.length === 0 && diffs.length > 0) {
    nextOpenFiles.push(diffs[0].file)
  }

  const nextActiveFile = activeFile && nextOpenFiles.includes(activeFile) ? activeFile : (nextOpenFiles[0] ?? null)

  return { nextOpenFiles, nextActiveFile }
}

interface SessionChangesPanelProps {
  sessionId: string
  directory?: string
  /** 数据所属服务器（缺省用活动服务器；右侧面板跟随焦点 session 时传入） */
  serverId?: string
  position?: PanelPosition
  isResizing?: boolean
  /** 从消息里的变更 chip 点进来时的定位目标：展开并选中该文件的 diff。 */
  revealFile?: string | null
  /** 定位完成（或无法定位）后通知上层清掉请求，避免重复触发。 */
  onRevealConsumed?: () => void
}

export const SessionChangesPanel = memo(function SessionChangesPanel({
  sessionId,
  directory,
  serverId,
  position = 'right',
  isResizing: isPanelResizing = false,
  revealFile = null,
  onRevealConsumed,
}: SessionChangesPanelProps) {
  const { t } = useTranslation(['components', 'common'])
  const containerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const fileContextMenuRef = useRef<HTMLDivElement>(null)
  const consumerId = `session-changes-${useId()}`
  const {
    splitHeight: listHeight,
    isResizing,
    handleResizeStart,
    handleTouchResizeStart,
  } = useVerticalSplitResize({
    containerRef,
    primaryRef: listRef,
    cssVariableName: '--list-height',
    minPrimaryHeight: MIN_LIST_HEIGHT,
    minSecondaryHeight: MIN_PREVIEW_HEIGHT,
    storageKey: STORAGE_KEY_CHANGES_LIST_HEIGHT,
  })

  const [project, setProject] = useState<ApiProject | null>(null)
  const [vcsInfo, setVcsInfo] = useState<VcsInfo | null>(null)
  const [projectLoading, setProjectLoading] = useState(false)
  const [initializingGit, setInitializingGit] = useState(false)
  // 非 git 项目：直接列出工作区文件（变更面板降级为文件浏览器）
  const [nonGitFiles, setNonGitFiles] = useState<FileNode[]>([])
  const [nonGitLoading, setNonGitLoading] = useState(false)
  const [nonGitError, setNonGitError] = useState<string | null>(null)
  const [nonGitExpanded, setNonGitExpanded] = useState<Set<string>>(new Set())
  const [nonGitChildren, setNonGitChildren] = useState<Map<string, FileNode[]>>(new Map())
  const [nonGitRefreshToken, setNonGitRefreshToken] = useState(0)
  const [loadingModes, setLoadingModes] = useState({ git: false, branch: false, session: false, turn: false })
  const [loadedModes, setLoadedModes] = useState({ git: false, branch: false, session: false, turn: false })
  const [gitDiffs, setGitDiffs] = useState<FileDiff[]>([])
  const [branchDiffs, setBranchDiffs] = useState<FileDiff[]>([])
  const [sessionDiffs, setSessionDiffs] = useState<FileDiff[]>([])
  const [turnDiffs, setTurnDiffs] = useState<FileDiff[]>([])
  const [turnDiffBusy, setTurnDiffBusy] = useState<'revert' | 'reapply' | null>(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewSummary, setReviewSummary] = useState<{
    files: number
    additions: number
    deletions: number
  } | null>(null)
  const [reviewSnapshotID, setReviewSnapshotID] = useState('')
  const [reviewFiles, setReviewFiles] = useState<Array<{ fileID: string; path: string; additions: number; deletions: number }>>([])
  const [reviewDiff, setReviewDiff] = useState<string | null>(null)
  const [reviewDiffLoading, setReviewDiffLoading] = useState(false)
  useEffect(() => {
    reviewSummaryRequestIdRef.current += 1
    reviewDiffRequestIdRef.current += 1
    setReviewSummary(null)
    setReviewSnapshotID('')
    setReviewFiles([])
    setReviewDiff(null)
    setReviewDiffLoading(false)
  }, [directory, serverId, sessionId])
  const [error, setError] = useState<string | null>(null)
  const [viewMode, setViewModeState] = useState<ViewMode>(readStoredViewMode)
  const [listMode, setListModeState] = useState<'flat' | 'tree'>(readStoredListMode)
  const setViewMode = useCallback((mode: ViewMode) => {
    setViewModeState(mode)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY_CHANGES_VIEW_MODE, mode)
    } catch {
      // ignore storage errors
    }
  }, [])
  const setListMode = useCallback((mode: 'flat' | 'tree') => {
    setListModeState(mode)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY_CHANGES_LIST_MODE, mode)
    } catch {
      // ignore storage errors
    }
  }, [])
  const [changeMenuOpen, setChangeMenuOpen] = useState(false)
  const changeMode = useSessionChangeScope(sessionId)

  // 选中的文件（显示在预览区）
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [openDiffFiles, setOpenDiffFiles] = useState<string[]>([])
  const [mountedPreviewFiles, setMountedPreviewFiles] = useState<Set<string>>(new Set())

  // 展开的目录
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [fileContextMenu, setFileContextMenu] = useState<{ x: number; y: number; file: string } | null>(null)

  const projectRequestIdRef = useRef(0)
  const nonGitRequestIdRef = useRef(0)
  const reviewSummaryRequestIdRef = useRef(0)
  const reviewDiffRequestIdRef = useRef(0)
  const diffRequestIdRef = useRef({ git: 0, branch: 0, session: 0, turn: 0 })
  const openDiffFilesRef = useRef<string[]>([])
  const selectedFileRef = useRef<string | null>(null)
  const changeMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const changeMenuRef = useRef<HTMLDivElement>(null)
  const changeMenuOptionRefs = useRef<Partial<Record<ChangeMode, HTMLButtonElement | null>>>({})
  const changeMenuOpenFocusRef = useRef<'selected' | 'first' | 'last'>('selected')
  const changeMenuId = useId()

  const isAnyResizing = isPanelResizing || isResizing
  const setChangeMode = useCallback(
    (mode: ChangeMode, options?: { persist?: boolean }) => {
      changeScopeStore.setMode(sessionId, mode, options)
    },
    [sessionId],
  )
  const changeOptions = useMemo<ChangeMode[]>(() => {
    if (!project) return []
    const options: ChangeMode[] = []
    if (sessionId) options.push('turn')
    if (project.vcs) options.push('git')
    if (project.vcs && vcsInfo?.branch && vcsInfo?.default_branch && vcsInfo.branch !== vcsInfo.default_branch) {
      options.push('branch')
    }
    if (sessionId) options.push('session')
    return options
  }, [project, sessionId, vcsInfo?.branch, vcsInfo?.default_branch])
  const preferredChangeMode = useMemo(
    () => (project && !project.vcs && changeOptions.includes('turn') ? 'turn' : getDefaultChangeMode(changeOptions)),
    [changeOptions, project],
  )
  const changeModeMeta = useMemo(
    () => ({
      git: {
        label: t('sessionChanges.gitScope'),
        description: t('sessionChanges.gitScopeHint'),
        icon: <GitDiffIcon size={12} />,
      },
      branch: {
        label: t('sessionChanges.branchScope'),
        description: t('sessionChanges.branchScopeHint', { branch: vcsInfo?.default_branch ?? 'main' }),
        icon: <GitBranchIcon size={12} />,
      },
      session: {
        label: t('sessionChanges.sessionScope'),
        description: t('sessionChanges.sessionScopeHint'),
        icon: <LayersIcon size={12} />,
      },
      turn: {
        label: t('sessionChanges.turnScope'),
        description: t('sessionChanges.turnScopeHint'),
        icon: <ClockIcon size={12} />,
      },
    }),
    [t, vcsInfo?.default_branch],
  )
  const diffs = useMemo(
    () =>
      changeMode === 'git'
        ? gitDiffs
        : changeMode === 'branch'
          ? branchDiffs
          : changeMode === 'session'
            ? sessionDiffs
            : turnDiffs,
    [branchDiffs, changeMode, gitDiffs, sessionDiffs, turnDiffs],
  )
  const loading = projectLoading || initializingGit || loadingModes[changeMode]

  const focusChangeMenuOption = useCallback((mode: ChangeMode) => {
    changeMenuOptionRefs.current[mode]?.focus()
  }, [])

  const isVisibleFocusableElement = useCallback((target: EventTarget | null) => {
    const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
    const candidate = element?.closest<HTMLElement>(
      'button:not([disabled]), [href], input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (!candidate) return false

    const style = window.getComputedStyle(candidate)
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'
  }, [])

  const focusRelativeToChangeTrigger = useCallback((direction: 1 | -1) => {
    const trigger = changeMenuTriggerRef.current
    if (!trigger) return

    const focusables = Array.from(
      document.body.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([type="file"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(element => !element.closest('[aria-hidden="true"]'))

    const currentIndex = focusables.findIndex(item => item === trigger)
    if (currentIndex === -1) return
    focusables[currentIndex + direction]?.focus()
  }, [])

  useEffect(() => {
    openDiffFilesRef.current = openDiffFiles
  }, [openDiffFiles])

  useEffect(() => {
    setMountedPreviewFiles(prev => {
      const openFiles = new Set(openDiffFiles)
      const next = new Set([...prev].filter(file => openFiles.has(file)))
      if (selectedFile) next.add(selectedFile)
      if (next.size === prev.size && [...next].every(file => prev.has(file))) return prev
      return next
    })
  }, [openDiffFiles, selectedFile])

  useEffect(() => {
    selectedFileRef.current = selectedFile
  }, [selectedFile])

  useEffect(() => {
    if (!changeMenuOpen) return

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (changeMenuRef.current?.contains(target) || changeMenuTriggerRef.current?.contains(target)) {
        return
      }
      setChangeMenuOpen(false)
      if (!isVisibleFocusableElement(event.target)) {
        changeMenuTriggerRef.current?.focus()
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setChangeMenuOpen(false)
        changeMenuTriggerRef.current?.focus()
      }
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [changeMenuOpen, isVisibleFocusableElement])

  useEffect(() => {
    if (!changeMenuOpen) return

    const targetMode =
      changeMenuOpenFocusRef.current === 'first'
        ? changeOptions[0]
        : changeMenuOpenFocusRef.current === 'last'
          ? changeOptions[changeOptions.length - 1]
          : changeOptions.includes(changeMode)
            ? changeMode
            : preferredChangeMode
    const timerId = window.setTimeout(() => {
      focusChangeMenuOption(targetMode)
    }, 0)

    return () => {
      clearTimeout(timerId)
    }
  }, [changeMenuOpen, changeOptions, changeMode, focusChangeMenuOption, preferredChangeMode])

  const handleChangeMenuKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (changeOptions.length === 0) return

      const currentIndex = changeOptions.findIndex(
        mode => changeMenuOptionRefs.current[mode] === document.activeElement,
      )
      if (event.key === 'Escape') {
        event.preventDefault()
        setChangeMenuOpen(false)
        changeMenuTriggerRef.current?.focus()
        return
      }

      if (event.key === 'Tab') {
        event.preventDefault()
        setChangeMenuOpen(false)
        window.setTimeout(() => {
          focusRelativeToChangeTrigger(event.shiftKey ? -1 : 1)
        }, 0)
        return
      }

      const focusByIndex = (index: number) => {
        const targetMode = changeOptions[index]
        if (targetMode) focusChangeMenuOption(targetMode)
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % changeOptions.length
        focusByIndex(nextIndex)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        const nextIndex =
          currentIndex === -1
            ? changeOptions.length - 1
            : (currentIndex - 1 + changeOptions.length) % changeOptions.length
        focusByIndex(nextIndex)
      } else if (event.key === 'Home') {
        event.preventDefault()
        focusByIndex(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        focusByIndex(changeOptions.length - 1)
      }
    },
    [changeOptions, focusChangeMenuOption, focusRelativeToChangeTrigger],
  )

  const loadProjectState = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!sessionId) return null

      const requestId = ++projectRequestIdRef.current
      if (!options?.silent) {
        setProjectLoading(true)
      }
      setError(null)

      try {
        const nextProject = await getCurrentProject(directory, serverId)
        if (requestId !== projectRequestIdRef.current) return null
        setProject(nextProject)
        if (nextProject.vcs) {
          const nextVcsInfo = await getVcsInfo(directory, serverId).catch(() => null)
          if (requestId !== projectRequestIdRef.current) return null
          setVcsInfo(nextVcsInfo)
        } else {
          setVcsInfo(null)
        }
        return nextProject
      } catch (err) {
        if (requestId !== projectRequestIdRef.current) return null
        sessionErrorHandler('load current project', err)
        if (!options?.silent) {
          setProject(null)
          setVcsInfo(null)
          setError(t('sessionChanges.failedToLoad'))
        }
        return null
      } finally {
        if (requestId === projectRequestIdRef.current) {
          setProjectLoading(false)
        }
      }
      // serverId 入依赖：不同主机上的同一目录是不同仓库，切换后必须重取
    },
    [directory, sessionId, t, serverId],
  )

  const loadDiffMode = useCallback(
    async (mode: ChangeMode, options?: { force?: boolean; project?: ApiProject | null }) => {
      const currentProject = options?.project ?? project
      if (!sessionId) return
      if ((mode === 'git' || mode === 'branch') && !currentProject?.vcs) return
      if (!options?.force && loadedModes[mode]) return

      const requestId = ++diffRequestIdRef.current[mode]
      setLoadingModes(prev => ({ ...prev, [mode]: true }))
      setError(null)

      try {
        let data: FileDiff[]
        if (mode === 'git' || mode === 'branch') {
          data = await getVcsDiff(mode as VcsDiffMode, directory, serverId)
        } else if (mode === 'session') {
          data = await getSessionDiff(sessionId, directory, serverId)
        } else {
          data = await getLastTurnDiff(sessionId, directory, serverId)
        }

        if (requestId !== diffRequestIdRef.current[mode]) return

        if (mode === 'git') {
          setGitDiffs(data)
        } else if (mode === 'branch') {
          setBranchDiffs(data)
        } else if (mode === 'session') {
          setSessionDiffs(data)
        } else {
          setTurnDiffs(data)
        }

        setLoadedModes(prev => ({ ...prev, [mode]: true }))
      } catch (err) {
        if (requestId !== diffRequestIdRef.current[mode]) return
        sessionErrorHandler(`load ${mode} diff`, err)
        setError(t('sessionChanges.failedToLoad'))
      } finally {
        if (requestId === diffRequestIdRef.current[mode]) {
          setLoadingModes(prev => ({ ...prev, [mode]: false }))
        }
      }
    },
    [directory, loadedModes, project, sessionId, t, serverId],
  )

  useEffect(() => {
    diffRequestIdRef.current = {
      git: diffRequestIdRef.current.git + 1,
      branch: diffRequestIdRef.current.branch + 1,
      session: diffRequestIdRef.current.session + 1,
      turn: diffRequestIdRef.current.turn + 1,
    }
    setProject(null)
    setVcsInfo(null)
    setGitDiffs([])
    setBranchDiffs([])
    setSessionDiffs([])
    setTurnDiffs([])
    setLoadedModes({ git: false, branch: false, session: false, turn: false })
    setLoadingModes({ git: false, branch: false, session: false, turn: false })
    setError(null)
    setOpenDiffFiles([])
    setSelectedFile(null)
    setMountedPreviewFiles(new Set())
    setExpandedDirs(new Set())
    setChangeMenuOpen(false)
    setNonGitFiles([])
    setNonGitChildren(new Map())
    setNonGitExpanded(new Set())
    setNonGitError(null)

    void loadProjectState()
  }, [directory, sessionId, loadProjectState])

  // 非 git 项目：加载工作区根目录文件列表（变更面板降级为文件浏览器）
  useEffect(() => {
    if (project?.vcs) return
    if (!project || projectLoading) return
    if (!directory) return
    const requestId = ++nonGitRequestIdRef.current
    setNonGitLoading(true)
    setNonGitError(null)
    listDirectory('', directory, serverId)
      .then(nodes => {
        if (requestId !== nonGitRequestIdRef.current) return
        setNonGitFiles(sortFileNodes(nodes))
      })
      .catch(err => {
        if (requestId !== nonGitRequestIdRef.current) return
        sessionErrorHandler('list directory for changes panel', err)
        setNonGitError(t('sessionChanges.failedToLoad'))
      })
      .finally(() => {
        if (requestId === nonGitRequestIdRef.current) setNonGitLoading(false)
      })
  }, [directory, project, projectLoading, serverId, t, nonGitRefreshToken])

  const handleToggleNonGitDir = useCallback(
    async (path: string) => {
      setNonGitExpanded(prev => {
        const next = new Set(prev)
        if (next.has(path)) {
          next.delete(path)
          return next
        }
        next.add(path)
        return next
      })
      if (nonGitChildren.has(path) || !directory) return
      try {
        const nodes = await listDirectory(path, directory, serverId)
        setNonGitChildren(prev => {
          const next = new Map(prev)
          next.set(path, sortFileNodes(nodes))
          return next
        })
      } catch (err) {
        sessionErrorHandler('list subdirectory for changes panel', err)
      }
    },
    [directory, nonGitChildren, serverId],
  )

  useEffect(() => {
    if (changeOptions.length === 0) return
    if (changeOptions.includes(changeMode)) return
    setChangeMode(preferredChangeMode, { persist: false })
  }, [changeMode, changeOptions, preferredChangeMode, setChangeMode])

  useEffect(() => {
    if (!project) return
    if (!changeOptions.includes(changeMode)) return
    if ((changeMode === 'git' || changeMode === 'branch') && !project.vcs) return
    void loadDiffMode(changeMode)
  }, [changeMode, changeOptions, loadDiffMode, project])

  useEffect(() => {
    setExpandedDirs(collectExpandedDirPaths(buildChangesTree(diffs)))
    const { nextOpenFiles, nextActiveFile } = reconcileDiffPreviewState(
      diffs,
      openDiffFilesRef.current,
      selectedFileRef.current,
    )
    setOpenDiffFiles(nextOpenFiles)
    setSelectedFile(nextActiveFile)
  }, [diffs])

  // 手动刷新
  const handleRefresh = useCallback(async () => {
    const nextProject = await loadProjectState({ silent: Boolean(project) })
    if (!nextProject) return
    if ((changeMode === 'git' || changeMode === 'branch') && !nextProject.vcs) return
    await loadDiffMode(changeMode, { force: true, project: nextProject })
  }, [changeMode, loadDiffMode, loadProjectState, project])

  // 自动刷新：session idle / 窗口聚焦 / SSE 重连（静默更新，不闪「加载变更中...」）
  const handleAutoRefresh = useCallback(async () => {
    const nextProject = await loadProjectState({ silent: true })
    if (!nextProject) return
    if ((changeMode === 'git' || changeMode === 'branch') && !nextProject.vcs) return
    await loadDiffMode(changeMode, { force: true, project: nextProject })
  }, [changeMode, loadDiffMode, loadProjectState])

  useAutoRefresh(consumerId, sessionId ?? null, handleAutoRefresh, !!sessionId)

  const supportsGitInit = getHarnessCapabilities(serverId).gitWrite
  const supportsTurnDiffActions = getHarnessId(serverId) === 'mcode'

  const handleLoadReviewSummary = useCallback(async () => {
    if (!supportsTurnDiffActions) return
    const requestId = ++reviewSummaryRequestIdRef.current
    setReviewBusy(true)
    setError(null)
    try {
      const res = await getMcodeReviewSummary(
        { directory, source: { type: 'workspace' } },
        serverId,
      )
      if (requestId !== reviewSummaryRequestIdRef.current) return
      const totals =
        res.totals && typeof res.totals === 'object'
          ? (res.totals as Record<string, unknown>)
          : {}
      setReviewSummary({
        files: typeof totals.files === 'number' ? totals.files : 0,
        additions: typeof totals.additions === 'number' ? totals.additions : 0,
        deletions: typeof totals.deletions === 'number' ? totals.deletions : 0,
      })
      setReviewSnapshotID(typeof res.review_snapshot_id === 'string' ? res.review_snapshot_id : '')
      const rawFiles = Array.isArray(res.files) ? (res.files as Array<Record<string, unknown>>) : []
      setReviewFiles(
        rawFiles.slice(0, 200).flatMap(file => {
          const fileID = String(file.file_id ?? file.fileId ?? '')
          const path = String(file.path ?? '')
          if (!fileID) return []
          return [{
            fileID,
            path: path || fileID,
            additions: typeof file.additions === 'number' ? file.additions : 0,
            deletions: typeof file.deletions === 'number' ? file.deletions : 0,
          }]
        }),
      )
      setReviewDiff(null)
    } catch (err) {
      if (requestId !== reviewSummaryRequestIdRef.current) return
      sessionErrorHandler('load git review summary', err)
      setReviewSummary(null)
      setError(t('sessionChanges.reviewSummaryFailed'))
    } finally {
      if (requestId === reviewSummaryRequestIdRef.current) setReviewBusy(false)
    }
  }, [directory, serverId, supportsTurnDiffActions, t])

  const handleLoadReviewDiff = useCallback(
    async (fileID: string) => {
      if (!reviewSnapshotID) return
      const requestId = ++reviewDiffRequestIdRef.current
      setReviewDiffLoading(true)
      setError(null)
      try {
        const res = await listMcodeReviewDiffs(
          { directory, source: { type: 'workspace' }, reviewSnapshotID, fileIDs: [fileID] },
          serverId,
        )
        if (requestId !== reviewDiffRequestIdRef.current) return
        const first = Array.isArray(res.diffs) ? (res.diffs[0] as Record<string, unknown> | undefined) : undefined
        const info = first && typeof first.diff === 'object' ? (first.diff as Record<string, unknown>) : undefined
        const text = typeof info?.diff === 'string' ? info.diff : typeof info?.content === 'string' ? info.content : ''
        setReviewDiff(text || t('sessionChanges.reviewDiffEmpty'))
      } catch (err) {
        if (requestId !== reviewDiffRequestIdRef.current) return
        sessionErrorHandler('load git review diff', err)
        setError(t('sessionChanges.reviewDiffFailed'))
      } finally {
        if (requestId === reviewDiffRequestIdRef.current) setReviewDiffLoading(false)
      }
    },
    [directory, reviewSnapshotID, serverId, t],
  )

  const handleTurnDiffAction = useCallback(
    async (action: 'revert' | 'reapply') => {
      if (!supportsTurnDiffActions) return
      setTurnDiffBusy(action)
      setError(null)
      try {
        if (action === 'revert') {
          await revertSessionTurnDiff(sessionId, {}, serverId)
        } else {
          await reapplySessionTurnDiff(sessionId, {}, serverId)
        }
        await handleRefresh()
      } catch (err) {
        sessionErrorHandler(`${action} turn diff`, err)
        setError(t(action === 'revert' ? 'sessionChanges.revertTurnFailed' : 'sessionChanges.reapplyTurnFailed'))
      } finally {
        setTurnDiffBusy(null)
      }
    },
    [handleRefresh, sessionId, serverId, supportsTurnDiffActions, t],
  )

  const handleInitGit = useCallback(async () => {
    if (!supportsGitInit) return
    setInitializingGit(true)
    setError(null)

    try {
      const nextProject = await initGitProject(directory, serverId)
      setProject(nextProject)
      setVcsInfo(null)
      setGitDiffs([])
      setBranchDiffs([])
      setSessionDiffs([])
      setTurnDiffs([])
      setLoadedModes({ git: false, branch: false, session: false, turn: false })
      setLoadingModes({ git: false, branch: false, session: false, turn: false })
      setChangeMenuOpen(false)
      void loadProjectState()
    } catch (err) {
      sessionErrorHandler('init git project', err)
      setError(t('sessionChanges.failedToInitGit'))
    } finally {
      setInitializingGit(false)
    }
  }, [directory, loadProjectState, t, serverId, supportsGitInit])

  // 选中文件
  const handleSelectFile = useCallback((file: string) => {
    setOpenDiffFiles(prev => (prev.includes(file) ? prev : [...prev, file]))
    setSelectedFile(prev => (prev === file ? prev : file))
  }, [])

  // 消费「从消息变更 chip 点进来」的定位请求。
  //
  // 只在目标文件确实出现在当前模式的 diff 里时选中；否则保持原状并直接消费掉，
  // 避免请求长期挂着。定位是瞬时的：消费后立刻通知上层清空，用户随后手动切换
  // 文件不会被再次拉回。
  useEffect(() => {
    if (!revealFile) return
    if (diffs.some(diff => diff.file === revealFile)) {
      handleSelectFile(revealFile)
    }
    onRevealConsumed?.()
  }, [revealFile, diffs, handleSelectFile, onRevealConsumed])

  const handleFileContextMenu = useCallback((event: React.MouseEvent, file: string) => {
    event.preventDefault()
    event.stopPropagation()
    setFileContextMenu({ x: event.clientX, y: event.clientY, file })
  }, [])

  const handleOpenInFiles = useCallback(() => {
    if (!fileContextMenu) return
    const file = fileContextMenu.file
    const name = file.split(/[/\\]/).pop() || file
    layoutStore.openFilePreview({ path: file, name }, position)
    setFileContextMenu(null)
  }, [fileContextMenu, position])

  useEffect(() => {
    if (!fileContextMenu) return

    const handleClickOutside = (event: MouseEvent) => {
      if (fileContextMenuRef.current && !fileContextMenuRef.current.contains(event.target as Node)) {
        setFileContextMenu(null)
      }
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFileContextMenu(null)
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [fileContextMenu])

  // 切换目录展开/折叠
  const handleToggleDir = useCallback((path: string) => {
    setExpandedDirs(prev => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  // 构建树形结构
  const changesTree = useMemo(() => buildChangesTree(diffs), [diffs])

  // 关闭预览（保留用户上次拖拽的分隔高度）
  const handleClosePreview = useCallback(() => {
    setOpenDiffFiles([])
    setSelectedFile(null)
  }, [])

  const handleActivatePreview = useCallback((file: string) => {
    setSelectedFile(prev => (prev === file ? prev : file))
  }, [])

  const handleClosePreviewTab = useCallback((file: string) => {
    setOpenDiffFiles(prev => {
      const index = prev.indexOf(file)
      if (index === -1) return prev

      const next = prev.filter(item => item !== file)
      setSelectedFile(current => {
        if (current !== file) return current
        return next[Math.min(index, next.length - 1)] ?? null
      })
      return next
    })
  }, [])

  const handleReorderPreviewTabs = useCallback((draggedFile: string, targetFile: string) => {
    setOpenDiffFiles(prev => {
      const draggedIndex = prev.indexOf(draggedFile)
      const targetIndex = prev.indexOf(targetFile)
      if (draggedIndex === -1 || targetIndex === -1 || draggedIndex === targetIndex) return prev

      const next = [...prev]
      const [dragged] = next.splice(draggedIndex, 1)
      next.splice(targetIndex, 0, dragged)
      return next
    })
  }, [])

  // 获取选中的 diff 数据
  const selectedDiff = selectedFile ? diffs.find(d => d.file === selectedFile) : null
  const previewDiffs = useMemo(
    () =>
      openDiffFiles
        .map(file => diffs.find(diff => diff.file === file))
        .filter((diff): diff is FileDiff => Boolean(diff)),
    [diffs, openDiffFiles],
  )
  const mountedPreviewDiffs = useMemo(
    () => previewDiffs.filter(diff => diff.file === selectedFile || mountedPreviewFiles.has(diff.file)),
    [mountedPreviewFiles, previewDiffs, selectedFile],
  )
  const showPreview = !loading && selectedDiff !== null && !(error && diffs.length === 0)

  if (projectLoading && !project) {
    return <div className="p-4 text-center text-text-400 text-ui-caption">{t('sessionChanges.loadingChanges')}</div>
  }

  if (!project && error) {
    return <div className="p-4 text-center text-danger-100 text-ui-caption">{error}</div>
  }

  const hasNonGitSessionDiffs =
    Boolean(sessionId) &&
    (turnDiffs.length > 0 || sessionDiffs.length > 0 || Boolean(revealFile && (loadingModes.turn || loadingModes.session)))

  if (!project?.vcs && !hasNonGitSessionDiffs) {
    // 非 git 项目且本轮/本会话没有工具改动记录时：列出工作区文件，并提供「初始化 Git」入口。
    return (
      <div className="flex flex-col h-full">
        <div className="relative flex h-10 items-center gap-2 px-3 shrink-0">
          <div className="min-w-0 flex flex-1 overflow-hidden">
            <div className="inline-flex h-6 min-w-max items-center gap-1.5 whitespace-nowrap text-ui-xs text-text-400">
              {t('sessionChanges.filesScope')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              size="sm"
              onClick={() => {
                setNonGitChildren(new Map())
                setNonGitError(null)
                setNonGitRefreshToken(token => token + 1)
              }}
              disabled={nonGitLoading}
              aria-label={t('common:refresh')}
              title={t('common:refresh')}
            >
              <RetryIcon size={12} className={nonGitLoading ? 'animate-spin' : ''} />
            </IconButton>
            {supportsGitInit ? (
              <Button onClick={handleInitGit} disabled={initializingGit} size="sm">
                {initializingGit ? t('sessionChanges.initializingGit') : t('sessionChanges.initGit')}
              </Button>
            ) : null}
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-edge-muted" />
        </div>

        <div className="flex-1 overflow-auto panel-scrollbar-y">
          {nonGitLoading && nonGitFiles.length === 0 ? (
            <div className="p-4 text-center text-text-400 text-ui-caption">{t('sessionChanges.loadingChanges')}</div>
          ) : nonGitError && nonGitFiles.length === 0 ? (
            <div className="p-4 text-center text-danger-100 text-ui-caption">{nonGitError}</div>
          ) : nonGitFiles.length === 0 ? (
            <div className="p-4 text-center text-text-400 text-ui-caption">{t('sessionChanges.emptyDirectory')}</div>
          ) : (
            <div className="py-0.5">
              {nonGitFiles.map(node => (
                <NonGitTreeNode
                  key={node.path || node.name}
                  node={node}
                  depth={0}
                  expanded={nonGitExpanded}
                  childrenMap={nonGitChildren}
                  onToggleDir={handleToggleNonGitDir}
                  onOpenFile={file => layoutStore.openFilePreview({ path: file.path, name: file.name }, position)}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  // 总统计
  const totalStats = diffs.reduce(
    (acc, d) => ({
      additions: acc.additions + d.additions,
      deletions: acc.deletions + d.deletions,
    }),
    { additions: 0, deletions: 0 },
  )

  const emptyText =
    changeMode === 'git'
      ? t('sessionChanges.noGitChanges')
      : changeMode === 'branch'
        ? t('sessionChanges.noBranchChanges')
        : changeMode === 'session'
          ? t('sessionChanges.noChanges')
          : t('sessionChanges.noTurnChanges')

  const activeChangeModeMeta = changeModeMeta[changeMode]
  const compactFileCountLabel = t('sessionChanges.fileCountCompact', { count: diffs.length })
  const fullFileCountLabel = t('sessionChanges.fileCount', { count: diffs.length })
  const statFadeMaskStyle = {
    WebkitMaskImage: 'linear-gradient(to right, black 0, black calc(100% - 10px), transparent 100%)',
    maskImage: 'linear-gradient(to right, black 0, black calc(100% - 10px), transparent 100%)',
  } as const

  return (
    <div ref={containerRef} className="flex flex-col h-full">
      {/* 文件列表区 */}
      <div
        ref={listRef}
        className="overflow-hidden flex flex-col shrink-0"
        style={
          {
            '--list-height': listHeight !== null ? `${listHeight}px` : '40%',
            height: showPreview ? 'var(--list-height)' : '100%',
            minHeight: showPreview ? MIN_LIST_HEIGHT : undefined,
          } as React.CSSProperties
        }
      >
        {/* Header */}
        <div className="relative flex h-10 items-center gap-2 px-3 shrink-0 overflow-hidden">
          <NativeTooltip>
            <div
              className="min-w-0 flex flex-1 overflow-hidden"
              title={`+${totalStats.additions} -${totalStats.deletions} ${fullFileCountLabel}`}
              style={statFadeMaskStyle}
            >
              <div className="inline-flex h-6 min-w-max items-center gap-1.5 whitespace-nowrap text-ui-xs tabular-nums">
                <span className="text-success-100">+{totalStats.additions}</span>
                <span className="text-danger-100">-{totalStats.deletions}</span>
                <span className="text-text-400">{compactFileCountLabel}</span>
              </div>
            </div>
          </NativeTooltip>

          <div className="flex shrink-0 items-center gap-1">
            <NativeTooltip>
              <button
                ref={changeMenuTriggerRef}
                type="button"
                onClick={() => {
                  changeMenuOpenFocusRef.current = 'selected'
                  setChangeMenuOpen(open => !open)
                }}
                onKeyDown={event => {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    changeMenuOpenFocusRef.current = event.key === 'ArrowUp' ? 'last' : 'first'
                    setChangeMenuOpen(true)
                  }
                }}
                aria-label={`${t('sessionChanges.mode')}: ${activeChangeModeMeta.label}`}
                aria-haspopup="menu"
                aria-expanded={changeMenuOpen}
                aria-controls={changeMenuOpen ? changeMenuId : undefined}
                title={activeChangeModeMeta.label}
                className={`
                inline-flex h-6 w-6 items-center justify-center rounded-sm transition-colors
                ${changeMenuOpen ? interactive.toggleActiveNeutral : 'text-text-400 hover:bg-hover'}
              `}
              >
                <span className="shrink-0">{activeChangeModeMeta.icon}</span>
              </button>
            </NativeTooltip>

            <DropdownMenu
              triggerRef={changeMenuTriggerRef}
              isOpen={changeMenuOpen}
              onClose={() => setChangeMenuOpen(false)}
              position="bottom"
              align="right"
              minWidth="170px"
              maxWidth="min(220px, calc(100vw - 24px))"
              constrainToRef={containerRef}
              className="!rounded-xl !p-1.5"
            >
              <div
                id={changeMenuId}
                ref={changeMenuRef}
                role="menu"
                aria-label={t('sessionChanges.mode')}
                onKeyDown={handleChangeMenuKeyDown}
                className="space-y-0.5"
              >
                {changeOptions.map(mode => {
                  const meta = changeModeMeta[mode]
                  const isSelected = mode === changeMode

                  return (
                    <button
                      key={mode}
                      ref={node => {
                        changeMenuOptionRefs.current[mode] = node
                        const shouldFocusNode =
                          changeMenuOpen &&
                          ((changeMenuOpenFocusRef.current === 'selected' && isSelected) ||
                            (changeMenuOpenFocusRef.current === 'first' && mode === changeOptions[0]) ||
                            (changeMenuOpenFocusRef.current === 'last' &&
                              mode === changeOptions[changeOptions.length - 1]))

                        if (node && shouldFocusNode) {
                          node.focus()
                        }
                      }}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      tabIndex={isSelected ? 0 : -1}
                      title={meta.description}
                      onClick={() => {
                        setChangeMode(mode)
                        setChangeMenuOpen(false)
                        changeMenuTriggerRef.current?.focus()
                      }}
                      className={`
                        group flex w-full items-center rounded-md px-2 py-1.5 text-left text-ui-caption transition-colors
                        ${isSelected ? 'bg-selected text-text-100' : 'text-text-200 hover:bg-hover'}
                      `}
                    >
                      <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                    </button>
                  )
                })}
              </div>
            </DropdownMenu>

            {/* List Mode Toggle */}
            <Tabs variant="slider" value={listMode} onValueChange={value => setListMode(value as 'flat' | 'tree')}>
              <TabsList activeIndex={listMode === 'flat' ? 0 : 1} itemCount={2} className="shrink-0">
                <TabsTrigger value="flat" title={t('sessionChanges.flatList')} className="px-2 py-0.5 text-ui-xs">
                  {t('sessionChanges.list')}
                </TabsTrigger>
                <TabsTrigger value="tree" title={t('sessionChanges.treeView')} className="px-2 py-0.5 text-ui-xs">
                  {t('sessionChanges.tree')}
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {/* View Mode Toggle */}
            <Tabs variant="slider" value={viewMode} onValueChange={value => setViewMode(value as 'unified' | 'split')}>
              <TabsList activeIndex={viewMode === 'unified' ? 0 : 1} itemCount={2} className="shrink-0">
                <TabsTrigger value="unified" className="px-2 py-0.5 text-ui-xs">
                  {t('sessionChanges.unified')}
                </TabsTrigger>
                <TabsTrigger value="split" className="px-2 py-0.5 text-ui-xs">
                  {t('sessionChanges.split')}
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {/* Refresh */}
            <IconButton
              size="sm"
              onClick={handleRefresh}
              disabled={loading}
              aria-label={t('common:refresh')}
              title={t('common:refresh')}
            >
              <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
            </IconButton>

            {supportsTurnDiffActions ? (
              <Button
                size="sm"
                variant="outline"
                disabled={reviewBusy || loading}
                onClick={() => void handleLoadReviewSummary()}
              >
                {reviewBusy ? t('sessionChanges.loadingReviewSummary') : t('sessionChanges.reviewSummary')}
              </Button>
            ) : null}

            {changeMode === 'turn' && supportsTurnDiffActions ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={turnDiffBusy !== null || loading}
                  onClick={() => void handleTurnDiffAction('revert')}
                >
                  {turnDiffBusy === 'revert' ? t('sessionChanges.revertingTurn') : t('sessionChanges.revertTurn')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={turnDiffBusy !== null || loading}
                  onClick={() => void handleTurnDiffAction('reapply')}
                >
                  {turnDiffBusy === 'reapply' ? t('sessionChanges.reapplyingTurn') : t('sessionChanges.reapplyTurn')}
                </Button>
              </>
            ) : null}

            {!project?.vcs && supportsGitInit ? (
              <Button onClick={handleInitGit} disabled={initializingGit} size="sm">
                {initializingGit ? t('sessionChanges.initializingGit') : t('sessionChanges.initGit')}
              </Button>
            ) : null}
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-edge-muted" />
        </div>

        {reviewSummary ? (
          <div className="border-b border-edge-muted/60">
            <div
              data-testid="mcode-review-summary"
              className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-ui-xs text-text-400"
            >
              <span>{t('sessionChanges.reviewSummaryResult', { files: reviewSummary.files })}</span>
              <span className="text-success-100">+{reviewSummary.additions}</span>
              <span className="text-danger-100">-{reviewSummary.deletions}</span>
            </div>
            {reviewFiles.length > 0 ? (
              <div className="max-h-40 overflow-auto border-t border-edge-muted/40 panel-scrollbar-y">
                {reviewFiles.map(file => (
                  <button
                    key={file.fileID}
                    type="button"
                    disabled={!reviewSnapshotID}
                    onClick={() => void handleLoadReviewDiff(file.fileID)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-1 text-left text-ui-xs hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <span className="truncate font-mono text-text-300">{file.path}</span>
                    <span className="shrink-0 tabular-nums">
                      <span className="text-success-100">+{file.additions}</span>{' '}
                      <span className="text-danger-100">-{file.deletions}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            {reviewDiff !== null || reviewDiffLoading ? (
              <pre className="max-h-56 overflow-auto border-t border-edge-muted/40 bg-bg-000/60 px-3 py-2 text-ui-xs leading-relaxed text-text-200 panel-scrollbar-y">
                {reviewDiffLoading ? t('sessionChanges.loadingReviewDiff') : reviewDiff}
              </pre>
            ) : null}
          </div>
        ) : null}

        {/* File List */}
        <div className="flex-1 overflow-auto panel-scrollbar-y">
          {loading && !loadedModes[changeMode] && diffs.length === 0 ? (
            <div className="p-4 text-center text-text-400 text-ui-caption">{t('sessionChanges.loadingChanges')}</div>
          ) : error && diffs.length === 0 ? (
            <div className="p-4 text-center text-danger-100 text-ui-caption">{error}</div>
          ) : diffs.length === 0 ? (
            <div className="p-4 text-center text-text-400 text-ui-caption">{emptyText}</div>
          ) : (
            <div className="py-0.5">
              {listMode === 'tree'
                ? // Tree view
                  changesTree.map(node => (
                    <ChangesTreeItem
                      key={node.path}
                      node={node}
                      depth={0}
                      expandedDirs={expandedDirs}
                      onSelectFile={handleSelectFile}
                      onToggleDir={handleToggleDir}
                      onContextMenuFile={handleFileContextMenu}
                    />
                  ))
                : // Flat list view
                  diffs.map(diff => {
                    const fileStatus = getFileStatus(diff)

                    return (
                      <button
                        key={diff.file}
                        type="button"
                        onClick={() => handleSelectFile(diff.file)}
                        onContextMenu={event => handleFileContextMenu(event, diff.file)}
                        className={`
                       w-full min-w-0 flex items-center gap-2 px-3 py-1 text-left
                       hover:bg-hover transition-colors text-ui-caption
                       text-text-300
                     `}
                      >
                        <img
                          src={getMaterialIconUrl(diff.file, 'file')}
                          alt=""
                          width={16}
                          height={16}
                          className="shrink-0"
                          loading="lazy"
                          decoding="async"
                          onError={e => {
                            e.currentTarget.style.visibility = 'hidden'
                          }}
                        />
                        <span className={`flex-1 min-w-0 font-mono truncate ${FILE_STATUS_COLOR[fileStatus]}`}>
                          {diff.file}
                        </span>
                        <div className="flex items-center gap-2 text-ui-xs font-mono tabular-nums shrink-0">
                          {diff.additions > 0 && <span className="text-success-100">+{diff.additions}</span>}
                          {diff.deletions > 0 && <span className="text-danger-100">-{diff.deletions}</span>}
                        </div>
                      </button>
                    )
                  })}
            </div>
          )}
        </div>
      </div>

      {fileContextMenu &&
        createPortal(
          <div
            ref={fileContextMenuRef}
            className="fixed z-[9999] bg-menu border border-popover-border rounded-xl shadow-floating p-1.5 min-w-[160px]"
            style={{ left: fileContextMenu.x, top: fileContextMenu.y }}
          >
            <button
              type="button"
              onClick={handleOpenInFiles}
              className="w-full rounded-md px-2 py-1.5 text-left text-ui-caption text-text-200 transition-colors hover:bg-hover active:bg-selected"
            >
              {t('sessionChanges.openInFiles')}
            </button>
          </div>,
          document.body,
        )}

      {/* Resize Handle：隐形热区依托 PreviewTabsBar 顶边，仅悬停/拖拽浮现 2px 细指示条 */}
      {showPreview && (
        <div
          className="group/resize relative z-20 h-0 shrink-0 cursor-row-resize after:absolute after:inset-x-0 after:-top-1.5 after:-bottom-1.5 after:content-['']"
          onMouseDown={handleResizeStart}
          onTouchStart={handleTouchResizeStart}
        >
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-3 -top-px h-[2px] rounded-full transition-colors duration-150 ${
              isResizing ? 'bg-accent-main-100' : 'bg-transparent group-hover/resize:bg-text-100/25'
            }`}
          />
        </div>
      )}

      {/* Diff 预览区 */}
      {showPreview && selectedDiff && (
        <div className="flex-1 flex flex-col min-h-0" style={{ minHeight: MIN_PREVIEW_HEIGHT }}>
          {mountedPreviewDiffs.map(previewDiff => (
            <div key={previewDiff.file} className={previewDiff.file === selectedFile ? 'h-full min-h-0' : 'hidden'}>
              <DiffPreviewPanel
                diff={previewDiff}
                previewDiffs={previewDiffs}
                viewMode={viewMode}
                isResizing={isAnyResizing}
                onActivatePreview={handleActivatePreview}
                onClosePreview={handleClosePreviewTab}
                onReorderPreview={handleReorderPreviewTabs}
                onClose={handleClosePreview}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
})

// ============================================
// Diff Preview Panel - 下方预览区
// ============================================

interface DiffPreviewPanelProps {
  diff: FileDiff
  previewDiffs: FileDiff[]
  viewMode: ViewMode
  isResizing: boolean
  onActivatePreview: (file: string) => void
  onClosePreview: (file: string) => void
  onReorderPreview: (draggedFile: string, targetFile: string) => void
  onClose: () => void
}

const DiffPreviewPanel = memo(function DiffPreviewPanel({
  diff,
  previewDiffs,
  viewMode,
  isResizing,
  onActivatePreview,
  onClosePreview,
  onReorderPreview,
  onClose,
}: DiffPreviewPanelProps) {
  const language = detectLanguage(diff.file) || 'text'
  // 优先用 patch 提取 before/after，回退到直接的 before/after 字段（旧版后端兼容）
  const { before, after } = useMemo(() => {
    if (diff.patch) return extractContentFromUnifiedDiff(diff.patch)
    if (diff.before !== undefined && diff.after !== undefined) return { before: diff.before, after: diff.after }
    return { before: '', after: '' }
  }, [diff.patch, diff.before, diff.after])
  const diffViewerData = useDiffViewerData(before, after, language, isResizing)
  const { t } = useTranslation(['components', 'common'])
  const [fullscreenViewMode, setFullscreenViewMode] = useState<ViewMode>(viewMode)
  const fileName = diff.file.split(/[/\\]/).pop() || diff.file
  const fullscreenLayer = useMemo(
    () => ({
      id: `session-change:${diff.file}`,
      title: fileName,
      titleExtra: (
        <div className="flex items-center gap-1.5 text-ui-sm tabular-nums shrink-0">
          {diff.additions > 0 && <span className="text-success-100">+{diff.additions}</span>}
          {diff.deletions > 0 && <span className="text-danger-100">-{diff.deletions}</span>}
        </div>
      ),
      headerRight: <ViewModeSwitch viewMode={fullscreenViewMode} onChange={setFullscreenViewMode} />,
      deferContent: true,
      content: (
        <DiffViewer
          before={before}
          after={after}
          language={language}
          viewMode={fullscreenViewMode}
          data={diffViewerData}
        />
      ),
    }),
    [after, before, diff.additions, diff.deletions, diff.file, diffViewerData, fileName, fullscreenViewMode, language],
  )
  const { open: openFullscreen } = useFullscreenLayer(fullscreenLayer)
  const previewTabItems = useMemo<PreviewTabsBarItem[]>(
    () =>
      previewDiffs.map(previewDiff => {
        const currentFileName = previewDiff.file.split(/[/\\]/).pop() || previewDiff.file

        return {
          id: previewDiff.file,
          title: previewDiff.file,
          closeTitle: `${t('common:close')} ${currentFileName}`,
          iconPath: previewDiff.file,
          label: (
            <>
              <span className="block whitespace-nowrap text-ui-sm font-mono">{currentFileName}</span>
              <span className="shrink-0 text-ui-xs font-mono tabular-nums text-success-100/90">
                {previewDiff.additions > 0 ? `+${previewDiff.additions}` : ''}
              </span>
              <span className="shrink-0 text-ui-xs font-mono tabular-nums text-danger-100/90">
                {previewDiff.deletions > 0 ? `-${previewDiff.deletions}` : ''}
              </span>
            </>
          ),
        }
      }),
    [previewDiffs, t],
  )

  return (
    <div className="flex flex-col h-full">
      <PreviewTabsBar
        items={previewTabItems}
        activeId={diff.file}
        closeAllTitle={t('common:closeAllTabs')}
        onActivate={onActivatePreview}
        onClose={onClosePreview}
        onCloseAll={onClose}
        onReorder={onReorderPreview}
        tabWidthClassName="w-auto max-w-none min-w-max"
        rightActions={
          <IconButton
            size="sm"
            onClick={() => {
              setFullscreenViewMode(viewMode)
              openFullscreen()
            }}
            title={t('contentBlock.fullscreen')}
            aria-label={t('contentBlock.fullscreen')}
            className="h-7 w-7 rounded-md text-text-400 hover:text-text-100"
          >
            <MaximizeIcon size={14} />
          </IconButton>
        }
      />

      {/* Diff Content - DiffViewer 自带滚动 */}
      <div className="flex-1 min-h-0">
        <DiffViewer
          before={before}
          after={after}
          language={language}
          viewMode={viewMode}
          isResizing={isResizing}
          data={diffViewerData}
        />
      </div>
    </div>
  )
})

// ============================================
// File Status Helpers
// ============================================

type FileStatus = 'added' | 'modified' | 'deleted'

function getFileStatus(diff: FileDiff): FileStatus {
  if (diff.status) return diff.status as FileStatus
  if (diff.deletions === 0 && diff.additions > 0) return 'added'
  if (diff.additions === 0 && diff.deletions > 0) return 'deleted'
  // 旧版 before/after 兼容
  if (diff.before !== undefined && diff.after !== undefined) {
    if (!diff.before.trim()) return 'added'
    if (!diff.after.trim()) return 'deleted'
  }
  return 'modified'
}

const FILE_STATUS_COLOR: Record<FileStatus, string> = {
  added: 'text-success-100',
  deleted: 'text-danger-100',
  modified: 'text-warning-100',
}

// ============================================
// Changes Tree Data Structure
// ============================================

interface ChangesTreeNode {
  name: string
  path: string
  type: 'file' | 'directory'
  diff?: FileDiff
  children: ChangesTreeNode[]
  additions: number
  deletions: number
  status?: FileStatus
}

/**
 * 将扁平的 FileDiff[] 转换为树形结构
 */
function buildChangesTree(diffs: FileDiff[]): ChangesTreeNode[] {
  const root: ChangesTreeNode[] = []

  for (const diff of diffs) {
    const parts = diff.file.split(/[/\\]/).filter(Boolean)
    let currentLevel = root

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isFile = i === parts.length - 1
      const currentPath = parts.slice(0, i + 1).join('/')

      let existing = currentLevel.find(n => n.name === part)

      if (!existing) {
        const status = isFile ? getFileStatus(diff) : undefined
        existing = {
          name: part,
          path: currentPath,
          type: isFile ? 'file' : 'directory',
          diff: isFile ? diff : undefined,
          children: [],
          additions: isFile ? diff.additions : 0,
          deletions: isFile ? diff.deletions : 0,
          status,
        }
        currentLevel.push(existing)
      }

      if (!isFile) {
        // 累加目录的统计
        existing.additions += diff.additions
        existing.deletions += diff.deletions
        currentLevel = existing.children
      }
    }
  }

  // 递归排序 + 计算目录状态：目录在前，文件在后，同类按名称排序
  const processNodes = (nodes: ChangesTreeNode[]): ChangesTreeNode[] => {
    return nodes
      .map(n => {
        const processedChildren = processNodes(n.children)
        // 计算目录的累积状态
        let dirStatus: FileStatus | undefined = undefined
        if (n.type === 'directory' && processedChildren.length > 0) {
          // 优先级: added > modified > deleted
          const hasAdded = processedChildren.some(c => c.status === 'added')
          const hasModified = processedChildren.some(c => c.status === 'modified')
          const hasDeleted = processedChildren.some(c => c.status === 'deleted')
          if (hasAdded) dirStatus = 'added'
          else if (hasModified) dirStatus = 'modified'
          else if (hasDeleted) dirStatus = 'deleted'
        }
        return {
          ...n,
          children: processedChildren,
          status: n.type === 'directory' ? dirStatus : n.status,
        }
      })
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
        return a.name.localeCompare(b.name)
      })
  }

  return processNodes(root)
}

function collectExpandedDirPaths(nodes: ChangesTreeNode[]): Set<string> {
  const allDirPaths = new Set<string>()

  const collectDirs = (entries: ChangesTreeNode[]) => {
    for (const node of entries) {
      if (node.type === 'directory') {
        allDirPaths.add(node.path)
        collectDirs(node.children)
      }
    }
  }

  collectDirs(nodes)
  return allDirPaths
}

// ============================================
// ChangesTreeItem Component
// ============================================

interface ChangesTreeItemProps {
  node: ChangesTreeNode
  depth: number
  expandedDirs: Set<string>
  onSelectFile: (path: string) => void
  onToggleDir: (path: string) => void
  onContextMenuFile: (event: React.MouseEvent, file: string) => void
}

const ChangesTreeItem = memo(function ChangesTreeItem({
  node,
  depth,
  expandedDirs,
  onSelectFile,
  onToggleDir,
  onContextMenuFile,
}: ChangesTreeItemProps) {
  const isExpanded = expandedDirs.has(node.path)
  const paddingLeft = 8 + depth * 16

  // 状态颜色
  const statusColor = node.status ? FILE_STATUS_COLOR[node.status] : 'text-text-400'

  if (node.type === 'directory') {
    return (
      <>
        <button
          type="button"
          onClick={() => onToggleDir(node.path)}
          className="w-full min-w-0 flex items-center gap-1.5 py-1 hover:bg-hover transition-colors text-ui-caption text-text-300"
          style={{ paddingLeft }}
        >
          <ChevronRightIcon size={12} className={`shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
          <img
            src={getMaterialIconUrl(node.path, 'directory', isExpanded)}
            alt=""
            width={16}
            height={16}
            className="shrink-0"
            loading="lazy"
            decoding="async"
            onError={e => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
          <span className={`flex-1 min-w-0 truncate text-left ${node.status ? statusColor : ''}`}>{node.name}</span>
          <div className="flex items-center gap-1.5 text-ui-xs font-mono tabular-nums pr-3 shrink-0">
            {node.additions > 0 && <span className="text-success-100">+{node.additions}</span>}
            {node.deletions > 0 && <span className="text-danger-100">-{node.deletions}</span>}
          </div>
        </button>
        {isExpanded &&
          node.children.map(child => (
            <ChangesTreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              expandedDirs={expandedDirs}
              onSelectFile={onSelectFile}
              onToggleDir={onToggleDir}
              onContextMenuFile={onContextMenuFile}
            />
          ))}
      </>
    )
  }

  // File node
  return (
    <button
      type="button"
      onClick={() => node.diff && onSelectFile(node.diff.file)}
      onContextMenu={event => {
        if (!node.diff) return
        onContextMenuFile(event, node.diff.file)
      }}
      className={`
         w-full min-w-0 flex items-center gap-1.5 py-1 transition-colors text-ui-caption
         hover:bg-hover
         text-text-300
       `}
      style={{ paddingLeft: paddingLeft + 16 }}
    >
      <img
        src={getMaterialIconUrl(node.name, 'file')}
        alt=""
        width={16}
        height={16}
        className="shrink-0"
        loading="lazy"
        decoding="async"
        onError={e => {
          e.currentTarget.style.visibility = 'hidden'
        }}
      />
      <span
        className={`flex-1 min-w-0 font-mono truncate text-left ${node.status ? FILE_STATUS_COLOR[node.status] : ''}`}
      >
        {node.name}
      </span>
      <div className="flex items-center gap-1.5 text-ui-xs font-mono pr-3 shrink-0">
        {node.additions > 0 && <span className="text-success-100">+{node.additions}</span>}
        {node.deletions > 0 && <span className="text-danger-100">-{node.deletions}</span>}
      </div>
    </button>
  )
})

// ============================================
// Non-Git File Tree（非 git 项目的文件浏览）
// ============================================

/** 目录在前、文件在后，同类按名称排序 */
function sortFileNodes(nodes: FileNode[]): FileNode[] {
  return [...nodes].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  })
}

interface NonGitTreeNodeProps {
  node: FileNode
  depth: number
  expanded: Set<string>
  childrenMap: Map<string, FileNode[]>
  onToggleDir: (path: string) => void
  onOpenFile: (file: FileNode) => void
}

const NonGitTreeNode = memo(function NonGitTreeNode({
  node,
  depth,
  expanded,
  childrenMap,
  onToggleDir,
  onOpenFile,
}: NonGitTreeNodeProps) {
  const paddingLeft = 8 + depth * 16

  if (node.type === 'directory') {
    const isExpanded = expanded.has(node.path)
    const children = childrenMap.get(node.path)
    return (
      <>
        <button
          type="button"
          onClick={() => onToggleDir(node.path)}
          className="w-full min-w-0 flex items-center gap-1.5 py-1 hover:bg-hover transition-colors text-ui-caption text-text-300"
          style={{ paddingLeft }}
        >
          <ChevronRightIcon size={12} className={`shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
          <img
            src={getMaterialIconUrl(node.path, 'directory', isExpanded)}
            alt=""
            width={16}
            height={16}
            className="shrink-0"
            loading="lazy"
            decoding="async"
            onError={e => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
          <span className="flex-1 min-w-0 truncate text-left">{node.name}</span>
        </button>
        {isExpanded &&
          children?.map(child => (
            <NonGitTreeNode
              key={child.path || child.name}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              childrenMap={childrenMap}
              onToggleDir={onToggleDir}
              onOpenFile={onOpenFile}
            />
          ))}
      </>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onOpenFile(node)}
      className="w-full min-w-0 flex items-center gap-1.5 py-1 hover:bg-hover transition-colors text-ui-caption text-text-300"
      style={{ paddingLeft: paddingLeft + 16 }}
    >
      <img
        src={getMaterialIconUrl(node.name, 'file')}
        alt=""
        width={16}
        height={16}
        className="shrink-0"
        loading="lazy"
        decoding="async"
        onError={e => {
          e.currentTarget.style.visibility = 'hidden'
        }}
      />
      <span className="flex-1 min-w-0 font-mono truncate text-left">{node.name}</span>
    </button>
  )
})
