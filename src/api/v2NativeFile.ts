// ============================================
// 兼容层：File 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import { normalizeFileReadResult } from './harness/opencode/file'
import type { FileNode } from './types'

export { normalizeFileReadResult }

export async function nativeListDirectory(
  serverId: string | undefined,
  input: { directory?: string; path?: string },
): Promise<FileNode[]> {
  return getHarness(serverId).file.listDirectory(serverId, input)
}

export async function nativeReadFile(
  serverId: string | undefined,
  input: { directory?: string; path: string },
): Promise<unknown> {
  return getHarness(serverId).file.readFile(serverId, input)
}

export async function nativeFindFiles(
  serverId: string | undefined,
  input: { directory?: string; query: string; type?: string; limit?: number },
): Promise<string[]> {
  return getHarness(serverId).file.findFiles(serverId, input)
}
