// ============================================
// 兼容层：PTY 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import type { Pty } from '../types/domain/pty'

export async function nativeListPtySessions(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<Pty[]> {
  return getHarness(serverId).pty.list(serverId, input)
}

export async function nativeCreatePtySession(
  serverId: string | undefined,
  input: { directory?: string; command?: string; args?: string[]; cwd?: string; title?: string },
): Promise<Pty> {
  return getHarness(serverId).pty.create(serverId, input)
}

export async function nativeGetPtySession(
  serverId: string | undefined,
  input: { ptyID: string; directory?: string },
): Promise<Pty> {
  return getHarness(serverId).pty.get(serverId, input)
}

export async function nativeUpdatePtySession(
  serverId: string | undefined,
  input: { ptyID: string; title?: string; size?: { rows: number; cols: number } },
): Promise<Pty> {
  return getHarness(serverId).pty.update(serverId, input)
}

export async function nativeRemovePtySession(
  serverId: string | undefined,
  ptyID: string,
): Promise<boolean> {
  return getHarness(serverId).pty.remove(serverId, ptyID)
}
