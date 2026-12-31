// ============================================
// Harness 注册表
// ============================================
//
// 唯一按 serverId.backend 做分派的地方。业务 facade 只调用 getHarness()。

import { serverStore } from '../../store/serverStore'
import type { HarnessAdapter, HarnessCapabilities, HarnessId } from './types'
import { HarnessCapabilityError } from './types'
import { opencodeHarness } from './opencode'
import { mcodeHarness } from './mcode'

const adapters = new Map<HarnessId, HarnessAdapter>()

export function registerHarness(adapter: HarnessAdapter): void {
  adapters.set(adapter.id, adapter)
}

registerHarness(opencodeHarness)
registerHarness(mcodeHarness)

export function getHarnessId(serverId?: string): HarnessId {
  const sid = serverId ?? serverStore.getActiveServerId()
  const backend = typeof serverStore.getServerBackend === 'function' ? serverStore.getServerBackend(sid) : 'opencode'
  return adapters.has(backend as HarnessId) ? (backend as HarnessId) : 'opencode'
}

export function getHarness(serverId?: string): HarnessAdapter {
  return adapters.get(getHarnessId(serverId)) ?? opencodeHarness
}

export function getHarnessById(id: HarnessId): HarnessAdapter | undefined {
  return adapters.get(id)
}

export function listHarnesses(): HarnessAdapter[] {
  return [...adapters.values()]
}

export function getHarnessCapabilities(serverId?: string): HarnessCapabilities {
  return getHarness(serverId).capabilities
}

export function hasHarnessCapability(
  serverId: string | undefined,
  capability: keyof HarnessCapabilities,
): boolean {
  return Boolean(getHarness(serverId).capabilities[capability])
}

export function requireHarnessCapability(
  serverId: string | undefined,
  capability: keyof HarnessCapabilities,
): HarnessAdapter {
  const adapter = getHarness(serverId)
  if (!adapter.capabilities[capability]) {
    throw new HarnessCapabilityError(adapter.id, capability)
  }
  return adapter
}
