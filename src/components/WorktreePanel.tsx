// ============================================
// WorktreePanel - Git 面板
// 显示 VCS 分支信息 + Worktree 管理
// ============================================

import { memo, useState, useEffect, useCallback, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ConfirmDialog, NativeTooltip, Spinner } from './ui'
import {
  GitWorktreeIcon,
  GitBranchIcon,
  PlusIcon,
  CloseIcon,
  TrashIcon,
  RetryIcon,
  FolderIcon,
  AlertCircleIcon,
  ExternalLinkIcon,
} from './Icons'
import { getCurrentProject } from '../api/client'
import { disposeInstance } from '../api/global'
import { listPtySessions, removePtySession } from '../api/pty'
import {
  listWorktreeEntries,
  listWorktreeDetails,
  inspectWorktreeState,
  createWorktree,
  removeWorktree,
  refreshWorktrees,
} from '../api/worktree'
import type { WorktreeDetails } from '../api/worktree'
import { subscribeToServerEvents } from '../api/events'
import { useDirectory, useRouter, useVcsInfo, requestGitWorkspaceCatalogRefresh } from '../hooks'
import { serverStore } from '../store/serverStore'
import { multiServerStore } from '../store/multiServerStore'
import { hostWorkspaceStore } from '../store/hostWorkspaceStore'
import { getDirectoryName, isSameDirectory, normalizeToForwardSlash } from '../utils'
import { evaluateWorktreeRemoval } from '../utils/worktreeSafety'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'

interface DeleteDialogState {
  isOpen: boolean
  directory: string | null
  checking: boolean
  changedCount: number | null
  forceConfirmed: boolean
}

const CLOSED_DELETE_DIALOG: DeleteDialogState = {
  isOpen: false,
  directory: null,
  checking: false,
  changedCount: null,
  forceConfirmed: false,
}

interface WorktreePanelProps {
  isResizing?: boolean
  directory?: string
  serverId?: string
}

export const WorktreePanel = memo(function WorktreePanel({
  isResizing: _isResizing,
  directory: propDirectory,
  serverId: propServerId,
}: WorktreePanelProps) {
  const { t } = useTranslation(['components', 'common'])
  const { currentDirectory, addDirectory, setCurrentDirectory } = useDirectory()
  const activeServerId = serverStore.getActiveServerId()
  const directory = propDirectory || currentDirectory
  const serverId = propServerId || activeServerId || undefined
  const { vcsInfo, refresh: refreshVcs } = useVcsInfo(directory, serverId)
  const [worktrees, setWorktrees] = useState<WorktreeDetails[]>([])
  const [rootDirectory, setRootDirectory] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const loadRequestIdRef = useRef(0)
  const selectionRef = useRef({ directory, serverId })
  selectionRef.current = { directory, serverId }
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>(CLOSED_DELETE_DIALOG)

  const isSelectionCurrent = useCallback((dir: string | undefined, sid: string | undefined) => {
    return selectionRef.current.directory === dir && selectionRef.current.serverId === sid
  }, [])

  const resolveRootDirectory = useCallback(async (dir?: string, sid?: string) => {
    if (!dir) return null
    const project = await getCurrentProject(dir, sid)
    if (project.vcs !== 'git' || !project.worktree) return null
    return normalizeToForwardSlash(project.worktree)
  }, [])

  const loadWorktrees = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current

    if (!directory) {
      setError(null)
      setWorktrees([])
      setRootDirectory(null)
      setLoading(false)
      return
    }

    try {
      setLoading(true)
      setError(null)
      const baseDirectory = await resolveRootDirectory(directory, serverId)
      if (requestId !== loadRequestIdRef.current) return

      setRootDirectory(baseDirectory)
      if (!baseDirectory) {
        setWorktrees([])
        return
      }

      const entries = await listWorktreeEntries(baseDirectory, serverId)
      if (requestId !== loadRequestIdRef.current) return
      setWorktrees(entries.map(entry => ({ ...entry, name: getDirectoryName(entry.directory), branch: '', changedCount: 0 })))

      const details = await listWorktreeDetails(entries, serverId)
      if (requestId !== loadRequestIdRef.current) return
      setWorktrees(details)
    } catch (e) {
      if (requestId !== loadRequestIdRef.current) return
      setError(e instanceof Error ? e.message : t('worktreePanel.failedToLoad'))
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false)
      }
    }
  }, [directory, serverId, resolveRootDirectory, t])

  useEffect(() => {
    loadWorktrees()
  }, [loadWorktrees])

  useEffect(() => {
    setDeleteDialog(CLOSED_DELETE_DIALOG)
  }, [directory, serverId])

  useEffect(() => {
    if (!serverId) return undefined
    return subscribeToServerEvents(serverId, {
      onWorktreeReady: () => {
        loadWorktrees()
      },
      onWorktreeFailed: data => {
        setError(t('worktreePanel.failedWithMessage', { message: data.message }))
        setActionLoading(null)
      },
      onVcsBranchUpdated: () => {
        refreshVcs()
      },
    })
  }, [serverId, loadWorktrees, refreshVcs, t])

  const releaseWorktreeResources = useCallback(
    async (dir: string) => {
      try {
        const ptySessions = await listPtySessions(dir, serverId)
        await Promise.allSettled(ptySessions.map(pty => removePtySession(pty.id, dir, serverId)))
      } catch {
        // ignore cleanup failure here, let remove report the real error
      }

      try {
        await disposeInstance(dir)
      } catch {
        // ignore cleanup failure
      }
    },
    [serverId],
  )

  const requireRootDirectory = useCallback(() => {
    if (!rootDirectory) {
      throw new Error(t('worktreePanel.failedToLoad'))
    }
    return rootDirectory
  }, [rootDirectory, t])

  const canManageWorktrees = !!rootDirectory && !loading

  const { setDirectory: navigateToDirectory, restoreWorkspace } = useRouter()

  const activateServerWorkspace = useCallback(
    (targetServerId: string | undefined, targetDirectory: string) => {
      if (!targetServerId || serverStore.getActiveServerId() === targetServerId) {
        return false
      }
      hostWorkspaceStore.set(targetServerId, { sessionKey: null, directory: targetDirectory })
      multiServerStore.setFocusedServerId(targetServerId)
      serverStore.setActiveServer(targetServerId)
      return true
    },
    [],
  )

  const handleOpenSession = useCallback(
    (worktreeDir: string) => {
      const normalized = normalizeToForwardSlash(worktreeDir)
      const targetServerId = serverId
      const switched = activateServerWorkspace(targetServerId, normalized)
      addDirectory(normalized)
      if (switched && targetServerId) {
        restoreWorkspace(targetServerId, null, normalized)
      } else {
        navigateToDirectory(normalized)
      }
    },
    [activateServerWorkspace, addDirectory, navigateToDirectory, restoreWorkspace, serverId],
  )

  const handleCreate = useCallback(
    async (name: string, autoOpen: boolean) => {
      if (!directory || !name.trim()) return
      const startDir = directory
      const startServerId = serverId

      setActionLoading('create')
      try {
        const baseDirectory = requireRootDirectory()
        const wt = await createWorktree({ name: name.trim() }, baseDirectory, startServerId)
        requestGitWorkspaceCatalogRefresh()
        if (autoOpen && wt?.directory) {
          if (!isSelectionCurrent(startDir, startServerId)) return
          setShowCreateForm(false)
          handleOpenSession(wt.directory)
          return
        }
        if (autoOpen && wt && !wt.directory) {
          await refreshWorktrees(baseDirectory, startServerId)
        }
        if (isSelectionCurrent(startDir, startServerId)) {
          setShowCreateForm(false)
          await loadWorktrees()
          if (autoOpen && !wt?.directory) {
            setError(t('worktreePanel.openCreatedFailed'))
          }
        }
      } catch (e) {
        if (isSelectionCurrent(startDir, startServerId)) {
          setError(e instanceof Error ? e.message : t('worktreePanel.failedToCreate'))
        }
      } finally {
        setActionLoading(null)
      }
    },
    [directory, handleOpenSession, isSelectionCurrent, loadWorktrees, requireRootDirectory, serverId, t],
  )

  const openDeleteDialog = useCallback(
    async (targetDirectory: string) => {
      if (!rootDirectory || isSameDirectory(targetDirectory, rootDirectory)) return
      const startServerId = serverId
      setDeleteDialog({
        isOpen: true,
        directory: targetDirectory,
        checking: true,
        changedCount: null,
        forceConfirmed: false,
      })
      const state = await inspectWorktreeState(targetDirectory, startServerId)
      setDeleteDialog(prev => {
        if (!prev.isOpen || prev.directory !== targetDirectory) return prev
        if (selectionRef.current.serverId !== startServerId) return prev
        return {
          ...prev,
          checking: false,
          changedCount: state.changedCount >= 0 ? state.changedCount : null,
        }
      })
    },
    [rootDirectory, serverId],
  )

  const handleDelete = useCallback(
    async (targetDirectory: string, force: boolean) => {
      if (!directory) return
      const startDir = directory
      const startServerId = serverId
      const plan = evaluateWorktreeRemoval({
        directory: targetDirectory,
        rootDirectory,
        currentDirectory: startDir,
        changedCount: force ? -1 : 0,
        forceConfirmed: force,
      })
      if (!plan.canRemove) return

      setActionLoading(`delete-${targetDirectory}`)
      try {
        const baseDirectory = requireRootDirectory()

        if (force) {
          await releaseWorktreeResources(targetDirectory)
        }
        await removeWorktree(targetDirectory, baseDirectory, startServerId, { force })

        if (plan.navigateBackToRoot) {
          const targetDir = normalizeToForwardSlash(baseDirectory)
          if (startServerId) {
            activateServerWorkspace(startServerId, targetDir)
            hostWorkspaceStore.set(startServerId, { sessionKey: null, directory: targetDir })
            restoreWorkspace(startServerId, null, targetDir)
          } else {
            setCurrentDirectory(targetDir)
          }
        }

        requestGitWorkspaceCatalogRefresh()
        if (isSelectionCurrent(startDir, startServerId)) {
          await loadWorktrees()
        }
        setDeleteDialog(CLOSED_DELETE_DIALOG)
      } catch (e) {
        if (isSelectionCurrent(startDir, startServerId)) {
          setError(e instanceof Error ? e.message : t('worktreePanel.failedToRemove'))
        }
        setDeleteDialog(CLOSED_DELETE_DIALOG)
      } finally {
        setActionLoading(null)
      }
    },
    [
      activateServerWorkspace,
      directory,
      isSelectionCurrent,
      loadWorktrees,
      releaseWorktreeResources,
      requireRootDirectory,
      restoreWorkspace,
      rootDirectory,
      serverId,
      setCurrentDirectory,
      t,
    ],
  )

  if (!directory) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-text-400 text-ui-caption gap-2 p-4">
        <GitWorktreeIcon size={24} className="opacity-30" />
        <span>{t('worktreePanel.selectProject')}</span>
      </div>
    )
  }

  const deletePlan = deleteDialog.directory
    ? evaluateWorktreeRemoval({
        directory: deleteDialog.directory,
        rootDirectory,
        currentDirectory: directory,
        changedCount: deleteDialog.changedCount === null ? -1 : deleteDialog.changedCount,
        forceConfirmed: deleteDialog.forceConfirmed,
      })
    : null

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="relative flex h-10 items-center justify-between px-3">
        <div className="flex h-6 min-w-0 items-center gap-1.5 text-ui-sm text-text-100">
          <span className="font-medium">{t('worktreePanel.git')}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              loadWorktrees()
              refreshVcs()
            }}
            disabled={loading}
            className={cn(
              'inline-flex h-6 w-6 items-center justify-center rounded-md text-text-400 hover:text-text-100 transition-colors',
              interactive.subtle,
              interactive.focusRingCompact,
              interactive.disabled,
            )}
            title={t('common:refresh')}
            aria-label={t('common:refresh')}
          >
            <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-edge-muted" />
      </div>

      {vcsInfo?.branch && (
        <div className="relative px-3 py-2">
          <div className="flex items-center gap-2">
            <GitBranchIcon size={14} className="text-accent-main-100 shrink-0" />
            <NativeTooltip>
              <span className="text-ui-caption font-mono text-text-100 truncate" title={vcsInfo.branch}>
                {vcsInfo.branch}
              </span>
            </NativeTooltip>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-edge-muted" />
        </div>
      )}

      <div className="relative flex items-center justify-between px-3 py-1.5">
        <div className="flex h-6 items-center gap-1.5 text-ui-sm text-text-300">
          <span className="font-medium">{t('worktreePanel.worktrees')}</span>
          {!loading && <span className="text-text-400">({worktrees.length})</span>}
        </div>
        <NativeTooltip>
          <button
            type="button"
            onClick={() => setShowCreateForm(true)}
            disabled={!!actionLoading || !canManageWorktrees}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-400 hover:text-text-100 hover:bg-hover transition-colors"
            title={t('worktreePanel.createWorktree')}
            aria-label={t('worktreePanel.createWorktree')}
          >
            <PlusIcon size={12} />
          </button>
        </NativeTooltip>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-edge-muted" />
      </div>

      {error && (
        <div className="mx-3 mt-2 px-2.5 py-2 rounded-md bg-danger-bg/60 border border-danger-100/25 flex items-start gap-2">
          <AlertCircleIcon size={12} className="text-danger-100 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <span className="text-ui-sm text-danger-100 break-all">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label={t('common:close')}
            className="p-0.5 rounded text-text-400 hover:text-text-100 shrink-0"
          >
            <CloseIcon size={10} />
          </button>
        </div>
      )}

      {showCreateForm && canManageWorktrees && (
        <CreateWorktreeForm
          onSubmit={handleCreate}
          onCancel={() => setShowCreateForm(false)}
          isLoading={actionLoading === 'create'}
        />
      )}

      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {loading && worktrees.length === 0 ? (
          <div className="flex items-center justify-center h-32 text-text-400 text-ui-caption gap-2">
            <Spinner size="md" tone="muted" />
            <span>{t('worktreePanel.loadingWorktrees')}</span>
          </div>
        ) : worktrees.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-32 text-text-400 text-ui-caption gap-2 p-4">
            <GitWorktreeIcon size={20} className="opacity-30" />
            <span>{t('worktreePanel.noWorktrees')}</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowCreateForm(true)}
              disabled={!canManageWorktrees}
            >
              {t('worktreePanel.createWorktree')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5 p-1">
            {worktrees.map(wt => (
              <WorktreeItem
                key={wt.directory}
                directory={wt.directory}
                name={wt.name}
                branch={wt.branch}
                changedCount={wt.changedCount}
                isRoot={!!rootDirectory && isSameDirectory(wt.directory, rootDirectory)}
                isLoading={actionLoading === `delete-${wt.directory}`}
                onOpenSession={() => handleOpenSession(wt.directory)}
                onDelete={() => openDeleteDialog(wt.directory)}
              />
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => {
          if (!actionLoading) setDeleteDialog(CLOSED_DELETE_DIALOG)
        }}
        onConfirm={() => {
          if (deleteDialog.directory && !deleteDialog.checking && deletePlan?.canRemove) {
            handleDelete(deleteDialog.directory, deletePlan.needsForceConfirm && deleteDialog.forceConfirmed)
          }
        }}
        title={t('worktreePanel.removeWorktree')}
        isLoading={deleteDialog.checking || (!!deleteDialog.directory && actionLoading === `delete-${deleteDialog.directory}`)}
        description={renderDeleteDescription({
          t,
          deleteDialog,
          needsForceConfirm: !!deletePlan?.needsForceConfirm,
          onToggleForce: checked => setDeleteDialog(prev => ({ ...prev, forceConfirmed: checked })),
        })}
        confirmText={
          !deleteDialog.checking && deletePlan?.needsForceConfirm
            ? t('worktreePanel.forceRemoveAction')
            : t('common:remove')
        }
        variant="danger"
      />
    </div>
  )
})

function renderDeleteDescription(input: {
  t: (key: string, opts?: Record<string, unknown>) => string
  deleteDialog: DeleteDialogState
  needsForceConfirm: boolean
  onToggleForce: (checked: boolean) => void
}): ReactNode {
  const { t, deleteDialog, needsForceConfirm, onToggleForce } = input
  return (
    <div className="flex flex-col gap-3">
      <p>
        {t('worktreePanel.removeWorktreeConfirm', {
          name: deleteDialog.directory ? getDirectoryName(deleteDialog.directory) : '',
        })}
      </p>
      {deleteDialog.checking && (
        <div className="flex items-center gap-2 text-ui-sm text-text-400">
          <Spinner size="sm" tone="muted" />
          <span>{t('worktreePanel.checkingChanges')}</span>
        </div>
      )}
      {!deleteDialog.checking && deleteDialog.changedCount !== null && deleteDialog.changedCount > 0 && (
        <div className="rounded-lg border border-warning-100/30 bg-warning-bg/50 px-2.5 py-2 text-ui-sm text-warning-100">
          {t('worktreePanel.dirtyWarning', { count: deleteDialog.changedCount })}
        </div>
      )}
      {!deleteDialog.checking && deleteDialog.changedCount === null && (
        <div className="rounded-lg border border-warning-100/30 bg-warning-bg/50 px-2.5 py-2 text-ui-sm text-warning-100">
          {t('worktreePanel.unknownChangesWarning')}
        </div>
      )}
      {!deleteDialog.checking && needsForceConfirm && (
        <label className="flex items-start gap-2 cursor-default-ui select-none text-ui-sm text-text-200">
          <input
            type="checkbox"
            checked={deleteDialog.forceConfirmed}
            onChange={e => onToggleForce(e.target.checked)}
            className="mt-0.5 rounded border-edge text-accent-main-100 focus:ring-accent-main-100/30 w-3.5 h-3.5"
          />
          <span>{t('worktreePanel.forceRemoveConfirmLabel')}</span>
        </label>
      )}
    </div>
  )
}

interface CreateWorktreeFormProps {
  onSubmit: (name: string, autoOpen: boolean) => void
  onCancel: () => void
  isLoading: boolean
}

function CreateWorktreeForm({ onSubmit, onCancel, isLoading }: CreateWorktreeFormProps) {
  const { t } = useTranslation(['components', 'common'])
  const [name, setName] = useState('')
  const [autoOpen, setAutoOpen] = useState(true)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (name.trim()) {
      onSubmit(name, autoOpen)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mx-3 mt-2 rounded-xl border border-edge-muted bg-card/50 p-2.5">
      <div className="text-ui-sm text-text-300 font-medium mb-2">{t('worktreePanel.newWorktree')}</div>
      <input
        type="text"
        value={name}
        onChange={e => setName(e.target.value)}
        placeholder={t('worktreePanel.worktreeNamePlaceholder')}
        className="w-full rounded-lg border border-input-border bg-input px-2.5 py-1.5 text-ui-caption text-text-100 placeholder:text-text-400 transition-colors focus:border-input-border-hover"
        autoFocus
        disabled={isLoading}
      />
      <label className="flex items-center gap-1.5 mt-2 cursor-default-ui select-none">
        <input
          type="checkbox"
          checked={autoOpen}
          onChange={e => setAutoOpen(e.target.checked)}
          disabled={isLoading}
          className="rounded border-edge text-accent-main-100 focus:ring-accent-main-100/30 w-3.5 h-3.5"
        />
        <span className="text-ui-sm text-text-300">{t('worktreePanel.openSessionAfter')}</span>
      </label>
      <div className="flex items-center justify-end gap-2 mt-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={isLoading}
          className={cn(
            'px-2.5 py-1 text-ui-sm text-text-300 rounded-md',
            interactive.subtle,
            interactive.focusRingCompact,
            interactive.disabled,
          )}
        >
          {t('common:cancel')}
        </button>
        <button
          type="submit"
          disabled={!name.trim() || isLoading}
          className="px-2.5 py-1 text-ui-sm bg-accent-main-100 hover:bg-accent-main-200 text-oncolor-100 rounded-md transition-colors disabled:opacity-50 flex items-center gap-1.5"
        >
          {isLoading && <Spinner size="xs" tone="current" />}
          {t('common:create')}
        </button>
      </div>
    </form>
  )
}

interface WorktreeItemProps {
  directory: string
  name: string
  branch: string
  changedCount: number
  isRoot: boolean
  isLoading: boolean
  onOpenSession: () => void
  onDelete: () => void
}

const WorktreeItem = memo(function WorktreeItem({
  directory,
  name,
  branch,
  changedCount,
  isRoot,
  isLoading,
  onOpenSession,
  onDelete,
}: WorktreeItemProps) {
  const { t } = useTranslation(['components', 'common'])

  return (
    <div className={cn('group flex items-center gap-2.5 px-2 py-2 rounded-md', interactive.subtle)}>
      <div className="w-7 h-7 rounded-md bg-tint-strong flex items-center justify-center shrink-0">
        <FolderIcon size={14} className="text-text-400" />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-ui-caption text-text-100 font-medium truncate">{name}</span>
          {isRoot && (
            <span className="shrink-0 rounded px-1 py-0.5 text-ui-xs text-text-400 bg-tint-subtle">
              {t('worktreePanel.rootCheckout')}
            </span>
          )}
          {changedCount > 0 && (
            <NativeTooltip>
              <span className="shrink-0 rounded px-1 py-0.5 text-ui-xs text-warning-100 bg-warning-bg/60">
                {t('worktreePanel.uncommittedCount', { count: changedCount })}
              </span>
            </NativeTooltip>
          )}
        </div>
        {branch && (
          <div className="flex items-center gap-1 text-ui-xs text-text-300 font-mono truncate" title={branch}>
            <GitBranchIcon size={10} className="shrink-0 text-text-400" />
            <span className="truncate">{branch}</span>
          </div>
        )}
        <NativeTooltip>
          <div className="text-ui-xs text-text-400/70 font-mono truncate" title={directory}>
            {directory}
          </div>
        </NativeTooltip>
      </div>

      {isLoading ? (
        <Spinner size="sm" tone="muted" />
      ) : (
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
          <NativeTooltip>
            <button
              onClick={onOpenSession}
              className={cn(
                'p-1 rounded-md text-text-400 hover:text-accent-main-100',
                interactive.accent,
                interactive.focusRingCompact,
              )}
              title={t('worktreePanel.openSession')}
              aria-label={t('worktreePanel.openSession')}
            >
              <ExternalLinkIcon size={12} />
            </button>
          </NativeTooltip>
          {!isRoot && (
            <NativeTooltip>
              <button
                onClick={onDelete}
                className={cn(
                  'p-1 rounded-md text-text-400 hover:text-danger-100',
                  interactive.danger,
                  interactive.focusRingCompact,
                )}
                title={t('worktreePanel.removeWorktreeAction')}
                aria-label={t('worktreePanel.removeWorktreeAction')}
              >
                <TrashIcon size={12} />
              </button>
            </NativeTooltip>
          )}
        </div>
      )}
    </div>
  )
})
