// ============================================
// 兼容层：Session 访问统一委托给当前服务器的 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import type { ApiSession } from './types'

export async function nativeListSessions(
  serverId: string | undefined,
  input: {
    directory?: string
    search?: string
    limit?: number
    cursor?: string
    rootsOnly?: boolean
    parentID?: string
  } = {},
): Promise<{ sessions: ApiSession[]; nextCursor?: string; prevCursor?: string }> {
  return getHarness(serverId).session.list(serverId, input)
}

export async function nativeGetSession(serverId: string | undefined, sessionID: string): Promise<ApiSession> {
  return getHarness(serverId).session.get(serverId, sessionID)
}

export async function nativeCreateSession(
  serverId: string | undefined,
  input: { directory?: string; title?: string; parentID?: string },
): Promise<ApiSession> {
  return getHarness(serverId).session.create(serverId, input)
}

export async function nativeUpdateSession(
  serverId: string | undefined,
  input: { sessionID: string; title?: string; archived?: number },
): Promise<ApiSession> {
  return getHarness(serverId).session.update(serverId, input)
}

export async function nativeRemoveSession(serverId: string | undefined, sessionID: string): Promise<boolean> {
  return getHarness(serverId).session.remove(serverId, sessionID)
}

export async function nativeInterruptSession(serverId: string | undefined, sessionID: string): Promise<boolean> {
  return getHarness(serverId).session.interrupt(serverId, sessionID)
}

export async function nativeWaitSession(serverId: string | undefined, sessionID: string): Promise<void> {
  return getHarness(serverId).session.wait(serverId, sessionID)
}

export async function nativeBackgroundSession(serverId: string | undefined, sessionID: string): Promise<void> {
  return getHarness(serverId).session.background(serverId, sessionID)
}

export async function nativeRevertMessage(
  serverId: string | undefined,
  input: { sessionID: string; messageID: string },
): Promise<ApiSession> {
  return getHarness(serverId).session.revertMessage(serverId, input)
}

export async function nativeUnrevertSession(serverId: string | undefined, sessionID: string): Promise<ApiSession> {
  return getHarness(serverId).session.unrevert(serverId, sessionID)
}

export async function nativeForkSession(
  serverId: string | undefined,
  input: { sessionID: string; messageID?: string },
): Promise<ApiSession> {
  return getHarness(serverId).session.fork(serverId, input)
}

export async function nativeCompactSession(serverId: string | undefined, sessionID: string): Promise<boolean> {
  return getHarness(serverId).session.compact(serverId, sessionID)
}

export async function nativeListChildSessions(serverId: string | undefined, parentID: string): Promise<ApiSession[]> {
  return getHarness(serverId).session.listChildren(serverId, parentID)
}

export async function nativeReplyForm(
  serverId: string | undefined,
  input: { sessionID: string; formID: string; answer: Record<string, string | number | boolean | string[]> },
): Promise<void> {
  return getHarness(serverId).session.replyForm(serverId, input)
}

export async function nativeCancelForm(
  serverId: string | undefined,
  input: { sessionID: string; formID: string },
): Promise<void> {
  return getHarness(serverId).session.cancelForm(serverId, input)
}

export async function nativeViewSession(
  serverId: string | undefined,
  input: { sessionID: string; idle: number },
): Promise<boolean> {
  return getHarness(serverId).session.view(serverId, input)
}

export async function nativeListInbox(serverId: string | undefined, sessionID: string): Promise<unknown[]> {
  return getHarness(serverId).session.listInbox(serverId, sessionID)
}

export async function nativeCancelInbox(
  serverId: string | undefined,
  sessionID: string,
  inboxID: string,
): Promise<void> {
  return getHarness(serverId).session.cancelInbox(serverId, sessionID, inboxID)
}

export async function nativeGetSessionContext(serverId: string | undefined, sessionID: string): Promise<unknown[]> {
  return getHarness(serverId).session.context(serverId, sessionID)
}

export async function nativeGenerateSessionText(
  serverId: string | undefined,
  input: { sessionID: string; prompt: string },
): Promise<string> {
  return getHarness(serverId).session.generateSessionText(serverId, input)
}

export async function nativeGenerateText(
  serverId: string | undefined,
  input: { prompt: string; model?: { providerID: string; id: string } },
): Promise<string> {
  return getHarness(serverId).session.generateText(serverId, input)
}

export async function nativeActiveSessions(serverId: string | undefined): Promise<Record<string, { type: 'busy' }>> {
  return getHarness(serverId).session.active(serverId)
}
