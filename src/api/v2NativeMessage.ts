// ============================================
// 兼容层：Message 访问统一委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import type { HarnessMessagePage, HarnessPromptInput } from './harness/types'

export type V2PromptInput = HarnessPromptInput

export async function nativePrompt(
  serverId: string | undefined,
  input: HarnessPromptInput & { skipAgentSwitch?: boolean; skipModelSwitch?: boolean },
): Promise<unknown> {
  return getHarness(serverId).message.prompt(serverId, input)
}

export async function nativeListMessages(
  serverId: string | undefined,
  input: {
    sessionID: string
    limit?: number
    cursor?: string
    order?: 'desc'
    headers?: Record<string, string>
    timeoutMs?: number
  },
): Promise<HarnessMessagePage> {
  return getHarness(serverId).message.list(serverId, input)
}
