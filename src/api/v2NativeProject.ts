// ============================================
// 兼容层：Project / Location 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'

export async function nativeGetLocation(
  serverId: string | undefined,
  directory?: string,
): Promise<Record<string, unknown>> {
  return getHarness(serverId).project.getLocation(serverId, directory)
}

export async function nativeGetCurrentProject(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<{ id: string; worktree: string; vcs?: 'git'; name?: string }> {
  return getHarness(serverId).project.getCurrentProject(serverId, input)
}

export async function nativeListProjects(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<unknown[]> {
  return getHarness(serverId).project.listProjects(serverId, input)
}

export async function nativeInitGit(serverId: string | undefined): Promise<unknown> {
  return getHarness(serverId).project.initGit(serverId)
}
