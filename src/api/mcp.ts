// ============================================
// MCP API - Model Context Protocol 服务器管理
// ============================================

import { getHarness } from './harness/registry'
import { nativeGetMcpStatus } from './v2NativeAgent'
import { directoryCacheKey } from '../utils/directoryUtils'
import { microCache, invalidateMicroCache } from '../utils/microCache'
import { serverStore } from '../store/serverStore'
import type { MCPResourceMap, MCPStatusResponse, McpServerConfig } from '../types/api/mcp'

/**
 * MCP 状态的缓存键。
 *
 * 经隧道时每个请求约 1.1s 固定成本，而 MCP 状态在「打开会话」这一步会被
 * 状态面板、MCP 面板、侧栏等多处各拉一次（实测 4 次）。这里按
 * (server, directory) 做极短 TTL 缓存，把同一轮交互内的重复请求收敛成 1 次。
 */
function mcpScopeKey(kind: 'status' | 'resources', directory?: string, serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  return `mcp:${kind}:${sid}:${directoryCacheKey(directory)}`
}

/**
 * 获取所有 MCP 服务器状态
 */
export async function getMcpStatus(directory?: string, serverId?: string): Promise<MCPStatusResponse> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return microCache(mcpScopeKey('status', directory, serverId), async () => {
    return (await nativeGetMcpStatus(sid)) as MCPStatusResponse
  })
}

/**
 * 获取已连接 MCP 服务器暴露的 resources
 */
export async function getMcpResources(_directory?: string): Promise<MCPResourceMap> {
  // v2 没有「按服务器列出 MCP resources」的端点：resources 变化通过
  // mcp.resources.changed 事件推送。这里返回空集合，面板按事件更新。
  return {}
}

/** MCP 状态发生变更（连接/断开/增删）后调用，避免继续返回旧状态 */
function invalidateMcpStatus(directory?: string, serverId?: string): void {
  invalidateMicroCache(`mcp:status:${serverId ?? serverStore.getActiveServerId()}:`)
  invalidateMicroCache(`mcp:resources:${serverId ?? serverStore.getActiveServerId()}:`)
  void directory
}

/**
 * 添加 MCP 服务器
 */
export async function addMcpServer(name: string, config: McpServerConfig, directory?: string): Promise<void> {
  const sid = serverStore.getActiveServerId()
  await getHarness(sid).mcp.add(sid, { name, config, directory })
  invalidateMcpStatus(directory, sid)
}

/**
 * 连接到 MCP 服务器
 */
export async function connectMcpServer(name: string, directory?: string): Promise<void> {
  const sid = serverStore.getActiveServerId()
  await getHarness(sid).mcp.connect(sid, { name, directory })
  invalidateMcpStatus(directory, sid)
}

/**
 * 断开 MCP 服务器连接
 */
export async function disconnectMcpServer(name: string, directory?: string): Promise<void> {
  const sid = serverStore.getActiveServerId()
  await getHarness(sid).mcp.disconnect(sid, { name, directory })
  invalidateMcpStatus(directory, sid)
}

/**
 * 开始 MCP 认证流程
 */
export async function startMcpAuth(name: string, directory?: string, serverId?: string): Promise<{ url: string }> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return getHarness(sid).mcp.startAuth(sid, { name, directory })
}

/**
 * 启动完整的 OAuth 认证流程
 */
export async function authenticateMcp(name: string, directory?: string, serverId?: string): Promise<void> {
  const sid = serverId ?? serverStore.getActiveServerId()
  await getHarness(sid).mcp.authenticate(sid, { name, directory })
}

export async function syncMcpRuntime(serverId?: string): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.syncRuntime
  if (!fn) return {}
  const result = await fn(sid)
  invalidateMcpStatus(undefined, sid)
  return result
}

export async function getMcpRuntimeSyncStatus(serverId?: string): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.runtimeSyncStatus
  if (!fn) return {}
  return fn(sid)
}

export async function testMcpServer(name: string, serverId?: string): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.testServer
  if (!fn) throw new Error('MCP server test is not supported by this harness')
  return fn(sid, name)
}

export async function callMcpRuntimeTool(
  input: { server: string; tool: string; argumentsJSON?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.callTool
  if (!fn) throw new Error('MCP runtime tool call is not supported by this harness')
  return fn(sid, input)
}

// ============================================
// 项目级 MCP 审批 / 运行时认证状态（mcode）
// ============================================

export async function inspectProjectMcp(
  workspaceRoot: string,
  sessionId?: string,
  serverId?: string,
): Promise<Record<string, unknown> | null> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.inspectProject
  if (!fn) return null
  return fn(sid, { workspaceRoot, sessionId })
}

export async function approveProjectMcpServer(
  input: { workspaceRoot: string; serverName: string; sessionId?: string; expectedEntryDigest?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.approveProjectServer
  if (!fn) throw new Error('project MCP approval is not supported by this harness')
  const result = await fn(sid, input)
  invalidateMcpStatus(input.workspaceRoot, sid)
  return result
}

export async function revokeProjectMcpServer(
  input: { workspaceRoot: string; serverName: string; sessionId?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.revokeProjectServer
  if (!fn) throw new Error('project MCP revoke is not supported by this harness')
  const result = await fn(sid, input)
  invalidateMcpStatus(input.workspaceRoot, sid)
  return result
}

export async function getMcpRuntimeAuthStatus(serverId?: string): Promise<Record<string, unknown>> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fn = getHarness(sid).mcp.runtimeAuthStatus
  if (!fn) return {}
  return fn(sid)
}

