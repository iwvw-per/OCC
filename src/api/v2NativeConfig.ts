// ============================================
// 兼容层：Config / Provider 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import type { ProvidersResponse } from '../types/api/model'

export async function nativeGetConfig(serverId: string | undefined, input: { directory?: string }): Promise<unknown> {
  return getHarness(serverId).config.getConfig(serverId, input)
}

export async function nativeGetConfigWithSources(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<{ config: Record<string, unknown>; sources: string[] }> {
  return getHarness(serverId).config.getConfigWithSources(serverId, input)
}

export async function nativeGetConfigEntries(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Array<{ type: 'document' | 'directory'; path?: string; info: Record<string, unknown> }>> {
  return getHarness(serverId).config.getConfigEntries(serverId, input)
}

export async function nativeWriteFile(
  serverId: string | undefined,
  input: { path: string; content: string },
): Promise<void> {
  return getHarness(serverId).config.writeFile(serverId, input)
}

export async function nativeReloadLocations(serverId: string | undefined): Promise<void> {
  return getHarness(serverId).config.reloadLocations(serverId)
}

export async function nativeGetProviders(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<ProvidersResponse> {
  return getHarness(serverId).config.getProviders(serverId, input)
}
