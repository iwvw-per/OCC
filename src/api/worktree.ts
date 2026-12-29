// ============================================
// Worktree API - Git Worktree 管理
// ============================================

import {
  nativeListWorktrees,
  nativeListWorktreeEntries,
  nativeCreateWorktree,
  nativeRemoveWorktree,
  nativeRefreshWorktrees,
} from './v2NativeWorktree'
import type { NativeWorktreeEntry } from './v2NativeWorktree'
import { nativeGetVcsInfo, nativeGetVcsStatus } from './v2NativeAgent'
import type { Worktree, WorktreeCreateInput } from '../types/domain/worktree'
import { serverStore } from '../store/serverStore'
import { getDirectoryName } from '../utils'

export type { NativeWorktreeEntry }

export interface WorktreeDetails extends NativeWorktreeEntry {
  name: string
  branch: string
  changedCount: number
}

export async function listWorktreeEntries(
  directory?: string,
  serverId?: string,
): Promise<NativeWorktreeEntry[]> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return nativeListWorktreeEntries(sid, { directory })
}

export async function inspectWorktreeState(
  directory: string,
  serverId?: string,
): Promise<{ branch: string; changedCount: number }> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const [vcsInfo, status] = await Promise.all([
    nativeGetVcsInfo(sid, { directory }).catch(() => null),
    nativeGetVcsStatus(sid, { directory }).catch(() => null),
  ])
  const rawBranch = vcsInfo?.branch
  const branch = typeof rawBranch === 'string' ? rawBranch : ''
  return {
    branch,
    changedCount: status ? status.length : -1,
  }
}

export async function listWorktreeDetails(
  entries: NativeWorktreeEntry[],
  serverId?: string,
): Promise<WorktreeDetails[]> {
  return Promise.all(
    entries.map(async entry => {
      const state = await inspectWorktreeState(entry.directory, serverId)
      return {
        ...entry,
        name: getDirectoryName(entry.directory),
        branch: state.branch,
        changedCount: state.changedCount,
      }
    }),
  )
}

/**
 * 获取所有 worktree 列表
 */
export async function listWorktrees(directory?: string, serverId?: string): Promise<string[]> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return nativeListWorktrees(sid, { directory })
}

/**
 * 创建新的 worktree
 */
export async function createWorktree(params: WorktreeCreateInput, directory?: string, serverId?: string): Promise<Worktree> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const created = await nativeCreateWorktree(sid, {
    directory,
    name: params.name,
  })
  return created as unknown as Worktree
}

export async function removeWorktree(
  directory: string,
  baseDirectory?: string,
  serverId?: string,
  options?: { force?: boolean },
): Promise<boolean> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return nativeRemoveWorktree(sid, {
    directory: baseDirectory,
    worktreeDirectory: directory,
    force: options?.force ?? false,
  })
}

export async function refreshWorktrees(directory?: string, serverId?: string): Promise<boolean> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return nativeRefreshWorktrees(sid, { directory })
}
