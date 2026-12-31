// ============================================
// 兼容层：Agent / MCP / VCS / Permission 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import type { ApiAgent, PermissionRequest } from './types'

export const DEFAULT_DIFF_CONTEXT: number | undefined = undefined

export async function nativeListAgents(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<ApiAgent[]> {
  return getHarness(serverId).agent.listAgents(serverId, input)
}

export async function nativeGetMcpStatus(serverId: string | undefined): Promise<Record<string, unknown>> {
  return getHarness(serverId).mcp.getStatus(serverId)
}

export async function nativeGetVcsInfo(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Record<string, unknown>> {
  return getHarness(serverId).vcs.getInfo(serverId, input)
}

export async function nativeGetVcsDiff(
  serverId: string | undefined,
  input: { mode: string; directory?: string; base?: string; context?: number },
): Promise<unknown[]> {
  return getHarness(serverId).vcs.getDiff(serverId, input)
}

export async function nativeGetVcsStatus(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Array<{ file: string; additions: number; deletions: number; status: 'added' | 'deleted' | 'modified' }>> {
  return getHarness(serverId).vcs.getStatus(serverId, input)
}

export async function nativeListPermissions(serverId: string | undefined): Promise<PermissionRequest[]> {
  return getHarness(serverId).agent.listPermissions(serverId)
}
