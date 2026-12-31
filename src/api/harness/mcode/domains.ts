// ============================================
// mcode 其余业务域通用端点适配
// ============================================
//
// channel / drive / miniapps / bunny / model-provider-candidates 的端点数量多、
// 字段平台特有，这里提供可枚举的端点转发器与核心封装，保留原始响应形状。

import { mcodeRequest, mcodeApi } from '../../mcodeClient'

export type McodeDomain = 'channel' | 'drive' | 'miniapps' | 'bunny' | 'model-provider-candidates'

export const MCODE_DOMAIN_ENDPOINTS: Record<McodeDomain, string[]> = {
  channel: ['/channel'],
  drive: ['/drive'],
  miniapps: ['/miniapps'],
  bunny: ['/bunny'],
  'model-provider-candidates': ['/model-provider-candidates'],
}

export async function nativeCallMcodeDomainEndpoint(
  serverId: string | undefined,
  domain: McodeDomain,
  path: string,
  body: Record<string, unknown> = {},
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST',
): Promise<Record<string, unknown>> {
  const normalizedPath = !path ? '' : path.startsWith('/') ? path : `/${path}`
  if (method === 'GET') {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined || value === null) continue
      if (typeof value === 'object') {
        params.set(key, JSON.stringify(value))
      } else {
        params.set(key, String(value))
      }
    }
    const qs = params.toString()
    return mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/${domain}${normalizedPath}${qs ? `?${qs}` : ''}`),
    )
  }
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/${domain}${normalizedPath}`),
    { method, body },
  )
}

export function nativeListChannels(serverId: string | undefined, input: Record<string, unknown> = {}) {
  return nativeCallMcodeDomainEndpoint(serverId, 'channel', '', input, 'GET')
}

export function nativeListDriveFiles(serverId: string | undefined, input: Record<string, unknown> = {}) {
  return nativeCallMcodeDomainEndpoint(serverId, 'drive', '', input, 'GET')
}

export function nativeListMiniapps(serverId: string | undefined, input: Record<string, unknown> = {}) {
  return nativeCallMcodeDomainEndpoint(serverId, 'miniapps', '', input, 'GET')
}

export function nativeListBunnyTasks(serverId: string | undefined, input: Record<string, unknown> = {}) {
  return nativeCallMcodeDomainEndpoint(serverId, 'bunny', '', input, 'GET')
}

export function nativeListModelProviderCandidates(serverId: string | undefined) {
  return nativeCallMcodeDomainEndpoint(serverId, 'model-provider-candidates', '/list', {}, 'GET')
}

// ─── channel ─────────────────────────────────

export const nativeChannelBindings = (s: string | undefined, i: Record<string, unknown> = {}) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '', i, 'GET')
export const nativeDeleteChannelBinding = (s: string | undefined, bindingID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', `/${encodeURIComponent(bindingID)}`, {}, 'DELETE')
export const nativeSetChannelBindingTarget = (s: string | undefined, bindingID: string, target: unknown) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', `/${encodeURIComponent(bindingID)}/target`, { target }, 'PUT')
export const nativeListChannelConnections = (s: string | undefined, i: Record<string, unknown> = {}) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/connections', i, 'GET')
export const nativeDeleteChannelConnection = (s: string | undefined, connectionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', `/connections/${encodeURIComponent(connectionID)}`, {}, 'DELETE')
export const nativeCancelChannelAuthorization = (s: string | undefined, connectionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', `/connections/${encodeURIComponent(connectionID)}/authorization/cancel`, {}, 'POST')
export const nativeDeleteChannelConnectionBinding = (s: string | undefined, connectionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', `/connections/${encodeURIComponent(connectionID)}/binding`, {}, 'DELETE')
export const nativePrepareChannelConnection = (s: string | undefined, channel: string, agentName: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/connections/prepare', { channel, agent_name: agentName }, 'POST')
export const nativeBindFeishuChannel = (s: string | undefined, appID: string, appSecret: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/feishu/bind', { app_id: appID, app_secret: appSecret }, 'POST')
export const nativePairFeishuChannel = (s: string | undefined, connectionID: string, appID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/feishu/pairing', { connection_id: connectionID, app_id: appID }, 'POST')
export const nativePairQQChannel = (s: string | undefined, connectionID: string, appID?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/qq/pairing', { connection_id: connectionID, ...(appID ? { app_id: appID } : {}) }, 'POST')
export const nativeBindTelegramChannel = (s: string | undefined, botToken: string, agentName?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/telegram/bind', { bot_token: botToken, ...(agentName ? { agent_name: agentName } : {}) }, 'POST')
export const nativeBindWechatChannel = (s: string | undefined, input: { agentName?: string; routingTarget?: unknown }) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/wechat/bind', { ...(input.agentName ? { agent_name: input.agentName } : {}), ...(input.routingTarget ? { routing_target: input.routingTarget } : {}) }, 'POST')
export const nativeGetWechatBindStatus = (s: string | undefined, sessionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'channel', '/wechat/bind/status', { session_id: sessionID }, 'GET')

// ─── drive ───────────────────────────────────

export const nativeGetDriveFileTraffic = (s: string | undefined, nodeID: string, days: number, path?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/traffic`, { days, ...(path ? { path } : {}) }, 'GET')
export const nativeGetDriveWebsiteSourceDownloadURL = (s: string | undefined, nodeID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-project-source/download-url`, {}, 'GET')
export const nativeGetDriveWebsiteSettings = (s: string | undefined, nodeID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings`, {}, 'GET')
export const nativeSetDriveWebsiteAlias = (s: string | undefined, nodeID: string, alias: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/alias`, { alias }, 'PUT')
export const nativeCheckDriveWebsiteAlias = (s: string | undefined, nodeID: string, alias?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/alias/check`, { ...(alias !== undefined ? { alias } : {}) }, 'POST')
export const nativeUnbindDriveWebsiteAlias = (s: string | undefined, nodeID: string, alias?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/alias/unbind`, { ...(alias !== undefined ? { alias } : {}) }, 'POST')
export const nativeSetDriveWebsiteName = (s: string | undefined, nodeID: string, displayName?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/name`, { ...(displayName !== undefined ? { display_name: displayName } : {}) }, 'PUT')
export const nativeRepublishDriveWebsite = (s: string | undefined, nodeID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/republish`, {}, 'POST')
export const nativeUnpublishDriveWebsite = (s: string | undefined, nodeID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/unpublish`, {}, 'POST')
export const nativeSetDriveWebsiteWatermark = (s: string | undefined, nodeID: string, enabled: boolean) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', `/file/${encodeURIComponent(nodeID)}/website-settings/watermark`, { watermark_enabled: enabled }, 'PUT')
export const nativeListDriveWebsites = (s: string | undefined, offset: number, limit: number, sortBy?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'drive', '/websites', { offset, limit, ...(sortBy ? { sort_by: sortBy } : {}) }, 'GET')

// ─── miniapps ────────────────────────────────

export const nativeGetMiniappCreation = (s: string | undefined, input: { creationID?: string; sessionID?: string }) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/creations/get', { ...(input.creationID ? { creation_id: input.creationID } : {}), ...(input.sessionID ? { session_id: input.sessionID } : {}) }, 'POST')
export const nativeMaintainMiniappCreation = (s: string | undefined, pluginID: string, recover: boolean) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/creations/maintenance', { plugin_id: pluginID, recover }, 'POST')
export const nativeRemoveMiniappCreation = (s: string | undefined, creationID: string, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/creations/remove', { creation_id: creationID, expected_account_id: expectedAccountID }, 'POST')
export const nativeStartMiniappCreation = (s: string | undefined, requestID: string, requirements: unknown) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/creations/start', { request_id: requestID, requirements }, 'POST')
export const nativeStopMiniappCreation = (s: string | undefined, creationID: string, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/creations/stop', { creation_id: creationID, expected_account_id: expectedAccountID }, 'POST')
export const nativeGetMiniappHostSession = (s: string | undefined, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/host-session', { expected_account_id: expectedAccountID }, 'POST')
export const nativeGetMiniappIdeas = (s: string | undefined, language: string, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/ideas', { language, expected_account_id: expectedAccountID }, 'POST')
export const nativeGetMiniappState = (s: string | undefined, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/state', { expected_account_id: expectedAccountID }, 'POST')
export const nativeCancelMiniappSuggestion = (s: string | undefined, requestID: string, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/suggestions/cancel', { request_id: requestID, expected_account_id: expectedAccountID }, 'POST')
export const nativeDismissMiniappSuggestion = (s: string | undefined, requestID: string, expectedAccountID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/suggestions/dismiss', { request_id: requestID, expected_account_id: expectedAccountID }, 'POST')
export const nativeReviewMiniappSuggestion = (s: string | undefined, requestID: string, sessionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'miniapps', '/launchpad/suggestions/review', { request_id: requestID, session_id: sessionID }, 'POST')

// ─── bunny ───────────────────────────────────

export const nativeListBunnyAlerts = (s: string | undefined, i: Record<string, unknown> = {}) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/alerts', i, 'GET')
export const nativeBunnyAlertAction = (s: string | undefined, alertID: string, action: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', `/alerts/${encodeURIComponent(alertID)}/action`, { action }, 'POST')
export const nativeBunnyAssignmentCompletion = (s: string | undefined, sessionID: string, state: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/assignment/completion', { session_id: sessionID, state }, 'POST')
export const nativeListBunnyBackups = (s: string | undefined) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/backups', {}, 'GET')
export const nativeRestoreBunnyBackup = (s: string | undefined, backupID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/backups/restore', { backup_id: backupID }, 'POST')
export const nativeEnsureBunny = (s: string | undefined, greetingAction?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/ensure', { ...(greetingAction ? { greeting_action: greetingAction } : {}) }, 'POST')
export const nativeListBunnyExternalAssistants = (s: string | undefined, refresh?: boolean) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/external-assistants', { ...(refresh !== undefined ? { refresh } : {}) }, 'GET')
export const nativeManageBunnyExternalAssistant = (s: string | undefined, pluginID: string, action: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/external-assistants/manage', { plugin_id: pluginID, action }, 'POST')
export const nativeGetBunnyMessageReactions = (s: string | undefined, sessionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/message-reactions', { session_id: sessionID }, 'GET')
export const nativeSetBunnyMessageReaction = (s: string | undefined, input: { sessionID: string; messageID: string; partID: string }) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/message-reactions/set', { session_id: input.sessionID, message_id: input.messageID, part_id: input.partID }, 'POST')
export const nativeSetBunnyModelPreset = (s: string | undefined, sessionID: string, presetID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/model-preset', { session_id: sessionID, preset_id: presetID }, 'POST')
export const nativeSetBunnyPermissionMode = (s: string | undefined, mode: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/permission-mode', { mode }, 'POST')
export const nativeGetBunnyReadState = (s: string | undefined, userID: string, sessionID: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/read-state', { user_id: userID, session_id: sessionID }, 'GET')
export const nativeSaveBunnyReadState = (s: string | undefined, userID: string, sessionID: string, stateJSON: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/read-state/save', { user_id: userID, session_id: sessionID, state_json: stateJSON }, 'POST')
export const nativeResetBunny = (s: string | undefined) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/reset', {}, 'POST')
export const nativeGetBunnyState = (s: string | undefined) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/state', {}, 'GET')
export const nativeSetBunnyTaskModel = (s: string | undefined, model?: unknown) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/task-model', { ...(model !== undefined ? { model } : {}) }, 'POST')
export const nativeGetBunnyTaskTelemetry = (s: string | undefined, limit?: number) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/task-telemetry', { ...(limit !== undefined ? { limit } : {}) }, 'GET')
export const nativeAckBunnyTaskTelemetry = (s: string | undefined, eventIDs: string[]) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/task-telemetry/ack', { event_ids: eventIDs }, 'POST')
export const nativeGetBunnyTrace = (s: string | undefined, sessionID: string, limit?: number) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/trace', { session_id: sessionID, ...(limit !== undefined ? { limit } : {}) }, 'GET')
export const nativeSetBunnyViewState = (s: string | undefined, panelOpen: boolean, spaceID?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/view-state', { panel_open: panelOpen, ...(spaceID ? { space_id: spaceID } : {}) }, 'POST')
export const nativeGetBunnyWorkingState = (s: string | undefined, i: Record<string, unknown> = {}) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/working-state', i, 'GET')
export const nativeAddBunnyWorkingState = (s: string | undefined, kind: string, text: string, scope?: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/working-state/add', { kind, text, ...(scope ? { scope } : {}) }, 'POST')
export const nativeCloseBunnyWorkingState = (s: string | undefined, id: string, reason: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/working-state/close', { id, reason }, 'POST')
export const nativeConfirmBunnyWorkingState = (s: string | undefined, id: string) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/working-state/confirm', { id }, 'POST')
export const nativeUpdateBunnyWorkingState = (s: string | undefined, id: string, text: string, replaces?: unknown) =>
  nativeCallMcodeDomainEndpoint(s, 'bunny', '/working-state/update', { id, text, ...(replaces !== undefined ? { replaces } : {}) }, 'POST')

export interface McodeDomainAvailability {
  domain: McodeDomain
  available: boolean
  status?: number
  reason?: 'RUNTIME_UNSUPPORTED' | 'AUTH_REQUIRED' | 'ERROR'
  message?: string
}

/**
 * 探测业务域在当前 mcode 运行时是否可用，把 404/501 归类为运行时未实现，
 * 401/403 归类为需要登录/鉴权，供 UI 明确展示降级状态。
 */
export async function probeMcodeDomainAvailability(
  serverId: string | undefined,
  domain: McodeDomain,
  probePath: string,
  input: Record<string, unknown> = {},
): Promise<McodeDomainAvailability> {
  try {
    await nativeCallMcodeDomainEndpoint(serverId, domain, probePath, input, 'GET')
    return { domain, available: true }
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    const message = error instanceof Error ? error.message : String(error)
    if (status === 404 || status === 501) {
      return { domain, available: false, status, reason: 'RUNTIME_UNSUPPORTED', message }
    }
    if (status === 401 || status === 403) {
      return { domain, available: false, status, reason: 'AUTH_REQUIRED', message }
    }
    return { domain, available: false, status, reason: 'ERROR', message }
  }
}
