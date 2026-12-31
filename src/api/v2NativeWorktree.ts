// ============================================
// 兼容层：Worktree 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
export type { NativeWorktreeEntry } from './harness/opencode/worktree'

export async function nativeListWorktreeEntries(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Array<{ directory: string; strategy?: string }>> {
  return getHarness(serverId).worktree.listEntries(serverId, input)
}

export async function nativeListWorktrees(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<string[]> {
  return getHarness(serverId).worktree.list(serverId, input)
}

export async function nativeRemoveWorktree(
  serverId: string | undefined,
  input: { directory?: string; worktreeDirectory: string; force?: boolean },
): Promise<boolean> {
  return getHarness(serverId).worktree.remove(serverId, input)
}

export async function nativeRefreshWorktrees(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<boolean> {
  return getHarness(serverId).worktree.refresh(serverId, input)
}

export async function nativeCreateWorktree(
  serverId: string | undefined,
  input: { directory?: string; from?: string; branch?: string; directoryPath?: string; name?: string },
): Promise<Record<string, unknown> | null> {
  return getHarness(serverId).worktree.create(serverId, input)
}
