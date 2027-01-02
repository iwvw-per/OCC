// ============================================
// mcode 管理能力 API（Agent / Hooks / Skill Evolve / Project Sidebar / 等）
// ============================================
//
// 把 mcode 原生管理端点包装成 UI 可直接调用的函数；非 mcode 服务器调用时明确
// 报错，避免界面在 opencode 下误写 mcode 数据。

import { getHarnessId } from './harness/registry'
import * as native from './harness/mcode/native'

function assertMcode(serverId?: string): void {
  if (getHarnessId(serverId) !== 'mcode') {
    throw new Error('this operation is only available for mcode servers')
  }
}

function parseResultJSON(res: Record<string, unknown>): Record<string, unknown> {
  const raw = res.result_json ?? res.resultJson
  if (typeof raw !== 'string' || !raw) return res
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { value: parsed }
  } catch {
    return res
  }
}

// ─── Agents ──────────────────────────────────

export interface McodeAgentSummary {
  name: string
  displayName?: string
  description?: string
  persona?: string
  systemPrompt?: string
  raw: Record<string, unknown>
}

function normalizeAgent(raw: unknown): McodeAgentSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const name = typeof rec.name === 'string' ? rec.name : ''
  if (!name) return null
  return {
    name,
    displayName:
      typeof rec.display_name === 'string'
        ? rec.display_name
        : typeof rec.displayName === 'string'
          ? rec.displayName
          : undefined,
    description: typeof rec.description === 'string' ? rec.description : undefined,
    persona: typeof rec.persona === 'string' ? rec.persona : undefined,
    systemPrompt:
      typeof rec.system_prompt === 'string'
        ? rec.system_prompt
        : typeof rec.systemPrompt === 'string'
          ? rec.systemPrompt
          : undefined,
    raw: rec,
  }
}

export async function listMcodeAgents(serverId?: string): Promise<McodeAgentSummary[]> {
  assertMcode(serverId)
  const res = await native.nativeListAgentsRaw(serverId)
  const list = Array.isArray(res.agents) ? res.agents : Array.isArray(res.data) ? res.data : []
  return list.flatMap(raw => {
    const item = normalizeAgent(raw)
    return item ? [item] : []
  })
}

export async function createMcodeAgent(
  input: {
    name?: string
    displayName?: string
    persona?: string
    systemPrompt?: string
    description?: string
    defaultWorkspaceDir?: string
    definitionOnly?: boolean
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeCreateAgent(serverId, input)
}

export async function updateMcodeAgent(
  input: {
    name: string
    displayName?: string
    persona?: string
    systemPrompt?: string
    description?: string
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeUpdateAgent(serverId, input)
}

export async function deleteMcodeAgent(name: string, serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeDeleteAgent(serverId, name)
}

export async function getMcodeAgentDetail(
  name: string,
  include?: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetAgentDetail(serverId, { name, include })
}

export async function getMcodeAgentConfig(name: string, serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetAgentConfig(serverId, name)
}

export async function saveMcodeAgentConfig(
  input: { name: string; content: string; expectedRevision: string; expectedOwnerInstanceID?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSaveAgentConfig(serverId, input)
}

export async function listMcodeAgentAssignments(
  input: { name: string; limit?: number; worklineID?: string; cursor?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListAgentAssignments(serverId, input)
}

// ─── Hooks ───────────────────────────────────

export async function listMcodeHooks(
  input: { scope: string; projectDir?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListHooks(serverId, input)
}

export async function createMcodeHook(
  input: { scope: string; expectedRevision: string; definition: Record<string, unknown>; projectDir?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeCreateHook(serverId, input)
}

export async function updateMcodeHook(
  input: {
    hookID: string
    scope: string
    expectedRevision: string
    definition: Record<string, unknown>
    projectDir?: string
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeUpdateHook(serverId, input)
}

export async function deleteMcodeHook(
  input: { hookID: string; scope: string; projectDir?: string; expectedRevision?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeDeleteHook(serverId, input)
}

export async function setMcodeHookEnabled(
  input: {
    hookID: string
    scope: string
    enabled: boolean
    projectDir?: string
    expectedRevision?: string
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetHookEnabled(serverId, input)
}

export async function setMcodeHookScopeEnabled(
  input: { scope: string; enabled: boolean; projectDir?: string; expectedRevision?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetHookScopeEnabled(serverId, input)
}

// ─── Skill Evolve ────────────────────────────

export async function listMcodeSkillEvolveProposals(
  input: {
    verdict?: string
    skillRef?: string
    attribution?: string
    agentName?: string
    channel?: string
    limit?: number
    offset?: number
  } = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeListSkillEvolveProposals(serverId, input))
}

export async function getMcodeSkillEvolveProposal(
  proposalID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeGetSkillEvolveProposal(serverId, proposalID))
}

export async function cancelMcodeSkillEvolveProposal(
  input: { proposalID: string; reason?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeCancelSkillEvolveProposal(serverId, input))
}

export async function markMcodeSkillEvolveProposalActed(
  input: { proposalID: string; skillRef?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeMarkSkillEvolveProposalActed(serverId, input))
}

export async function getMcodeSkillEvolveUsage(serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeGetSkillEvolveUsage(serverId))
}

export async function runMcodeSkillEvolveLifecycle(
  action: string,
  body: Record<string, unknown> = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeRunSkillEvolveLifecycle(serverId, action, body))
}

// ─── Project Sidebar / CRUD ──────────────────

export async function queryMcodeProjectSidebar(
  input: {
    filter?: Record<string, unknown>
    scope?: Record<string, unknown>
    limit?: number
    sessionLimit?: number
    cursor?: string
  } = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeQueryProjectSidebar(serverId, input)
}

export async function moveMcodeProjectSidebar(
  input: { project: Record<string, unknown>; after?: Record<string, unknown> },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeMoveProjectSidebar(serverId, input)
}

export async function createMcodeProject(
  input: { displayName: string; workspaceDir?: string; workspaceRoots?: string[]; extraDataJSON?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeCreateProject(serverId, input)
}

export async function setMcodeProjectFlag(
  input: { project: Record<string, unknown>; flag: 'pin' | 'hide'; value: boolean },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetProjectFlag(serverId, input)
}

export async function setMcodeProjectsOrder(
  projects: Array<Record<string, unknown>>,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetProjectsOrder(serverId, projects)
}

// ─── Marketplace ─────────────────────────────

export async function listMcodeMarketplacePlugins(
  input: {
    cursor?: string
    limit?: number
    keyword?: string
    category?: string
    marketplace?: string
    source?: string
    includeDesktopOnly?: boolean
  } = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListMarketplacePlugins(serverId, input)
}

export async function getMcodeMarketplacePlugin(
  input: { name: string; source?: string; marketplace?: string; includeDesktopOnly?: boolean },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetMarketplacePlugin(serverId, input)
}

export async function listMcodePluginMarketplaces(serverId?: string): Promise<unknown[]> {
  assertMcode(serverId)
  return native.nativeListPluginMarketplaces(serverId)
}

export async function addMcodePluginMarketplace(
  input: { source: string; ref?: string; sparsePaths?: string[]; autoUpdate?: boolean },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeAddPluginMarketplace(serverId, input)
}

// ─── Git Review / Sidechat / Turn Continuation ──

export async function listMcodeReviewCommits(
  input: { directory?: string; baseRef: string; query?: string; limit?: number },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListWorkspaceReviewCommits(serverId, input)
}

export async function getMcodeReviewSummary(
  input: { directory?: string; source: unknown },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetWorkspaceReviewSummary(serverId, input)
}

export async function listMcodeReviewDiffs(
  input: { directory?: string; source: unknown; reviewSnapshotID: string; fileIDs?: string[] },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListWorkspaceReviewDiffs(serverId, input)
}

export async function getMcodeReviewContent(
  input: {
    directory?: string
    source: unknown
    reviewSnapshotID: string
    fileID: string
    side: string
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetWorkspaceReviewContent(serverId, input)
}

export async function searchMcodeReview(
  input: {
    directory?: string
    source: unknown
    reviewSnapshotID: string
    query: string
    includeUntrackedFiles?: boolean
    pageIndex?: number
    pageSize?: number
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSearchWorkspaceReview(serverId, input)
}

export async function createMcodeSideChat(
  input: {
    sessionID: string
    content?: string
    model?: Record<string, unknown>
    attachments?: unknown[]
    turnID?: string
    clientIntent?: string
    enableTeam?: boolean
    reviewRequest?: Record<string, unknown>
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeCreateSideChat(serverId, input)
}

export async function createMcodeSideChatFromQueue(
  input: { sessionID: string; itemID: string; clientRequestID?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeCreateSideChatFromQueue(serverId, input)
}

// ─── 其余业务域通用转发 ───────────────────────

export async function callMcodeDomainEndpoint(
  domain: 'channel' | 'drive' | 'miniapps' | 'bunny' | 'model-provider-candidates',
  path: string,
  body: Record<string, unknown> = {},
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST',
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const { nativeCallMcodeDomainEndpoint } = await import('./harness/mcode/domains')
  return nativeCallMcodeDomainEndpoint(serverId, domain, path, body, method)
}

export async function probeMcodeDomain(
  domain: 'channel' | 'drive' | 'miniapps' | 'bunny' | 'model-provider-candidates',
  probePath: string,
  input: Record<string, unknown> = {},
  serverId?: string,
) {
  assertMcode(serverId)
  const { probeMcodeDomainAvailability } = await import('./harness/mcode/domains')
  return probeMcodeDomainAvailability(serverId, domain, probePath, input)
}

export async function listMcodeModelProviderCandidates(
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const { nativeListModelProviderCandidates } = await import('./harness/mcode/domains')
  return nativeListModelProviderCandidates(serverId)
}

// ─── Model Access / Memory ───────────────────

export async function listMcodeModelAccess(serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListModelAccess(serverId)
}

export async function getMcodeModelAccessFailover(
  providerID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetModelAccessFailover(serverId, providerID)
}

export async function setMcodeModelAccessFailover(
  input: { providerID: string; enabled: boolean; backups: string[]; members?: string[] },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetModelAccessFailover(serverId, input)
}

export async function setMcodeModelAccessGlobalPolicy(
  input: { capability: string; enabled: boolean },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetModelAccessGlobalPolicy(serverId, input)
}

export async function setMcodeModelAccessTargetPolicy(
  input: {
    installationID: string
    sourceID: string
    capability: string
    entryID: string
    target: string
    enabled: boolean
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSetModelAccessTargetPolicy(serverId, input)
}

export async function queryMcodeModelAccessUsage(
  providerID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeQueryModelAccessUsage(serverId, providerID)
}

export async function getMcodeMemoryStatus(sessionID: string, serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetMemoryV2Status(serverId, sessionID)
}

export async function listMcodeMemorySessions(
  input: { sessionID: string; cursor?: string; limit?: number },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeListMemoryV2Sessions(serverId, input)
}

export async function getMcodeMemorySessionDoc(
  input: { sessionID: string; sourceSessionID: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeGetMemoryV2SessionDoc(serverId, input)
}

export async function callMcodeMemoryEndpoint(
  endpoint: string,
  body: Record<string, unknown> = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return parseResultJSON(await native.nativeCallMemoryEndpoint(serverId, endpoint, body))
}

export async function callMcodeModelAccessEndpoint(
  endpoint: string,
  body: Record<string, unknown> = {},
  method: 'POST' | 'GET' = 'POST',
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeCallModelAccessEndpoint(serverId, endpoint, body, method)
}

export async function searchMcodeMemory(
  input: { agentID: number; query: string; sessionID?: string; agentName?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeSearchMemory(serverId, input)
}

// ─── Merge Requests ──────────────────────────

export async function callMcodeMergeRequestEndpoint(
  endpoint: string,
  body: Record<string, unknown> = {},
  method: 'GET' | 'POST' | 'PUT' = 'POST',
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeCallMergeRequestEndpoint(serverId, endpoint, body, method)
}

export async function listMcodeSessionMergeRequests(
  input: { sessionID: string; detailRefs?: unknown[]; forceRefresh?: boolean },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeListSessionMergeRequests(serverId, input)
}

export async function getMcodeMergeRequestBadges(
  sessionIDs: string[],
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeGetMergeRequestBadges(serverId, sessionIDs)
}

export async function linkMcodeMergeRequest(
  input: { sessionID: string; url: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeLinkSessionMergeRequest(serverId, input)
}

export async function createMcodeMergeRequest(
  input: { sessionID: string; targetBranch: string; title: string; description?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeCreateMergeRequest(serverId, input)
}

export async function getMcodeMergeRequestChanges(
  input: { sessionID: string; ref: unknown },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeGetMergeRequestChanges(serverId, input)
}

export async function mergeMcodeMergeRequest(
  input: { sessionID: string; ref: unknown; expectedHeadSHA: string; method?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  const mr = await import('./harness/mcode/mergeRequests')
  return mr.nativeMergeMergeRequest(serverId, input)
}



// ─── LLM 上下文检查器 ────────────────────────

export async function getMcodeLlmContextCapture(serverId?: string) {
  assertMcode(serverId)
  return native.nativeGetLlmContextCapture(serverId)
}

export async function setMcodeLlmContextCapture(enabled: boolean, serverId?: string) {
  assertMcode(serverId)
  return native.nativeSetLlmContextCapture(serverId, enabled)
}

export async function listMcodeLlmContextSessions(serverId?: string) {
  assertMcode(serverId)
  return native.nativeListLlmContextSessions(serverId)
}

export async function getMcodeSessionLlmContextOverview(
  input: { sessionID: string; knownRevision?: string },
  serverId?: string,
) {
  assertMcode(serverId)
  return native.nativeGetSessionLlmContextOverview(serverId, input)
}

export async function getMcodeSessionLlmContextCall(
  input: { sessionID: string; callID: string },
  serverId?: string,
) {
  assertMcode(serverId)
  return native.nativeGetSessionLlmContextCall(serverId, input)
}

export async function clearMcodeSessionLlmContextHistory(sessionID: string, serverId?: string) {
  assertMcode(serverId)
  return native.nativeClearSessionLlmContextHistory(serverId, sessionID)
}

// ─── Runtime config（bridge 本地兜底） ────────

export async function getMcodeRuntimeConfig(serverId?: string) {
  assertMcode(serverId)
  return native.nativeGetMcodeRuntimeConfig(serverId)
}

export async function setMcodeRuntimeConfig(
  input: {
    subagentMaxConcurrentPerSession?: number | null
    compactionTriggerAt?: number | null
  },
  serverId?: string,
) {
  assertMcode(serverId)
  return native.nativeSetMcodeRuntimeConfig(serverId, input)
}

export async function inspectMcodeTurnContinuation(
  sessionID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeInspectTurnContinuation(serverId, sessionID)
}

export async function continueMcodeTurn(
  input: { sessionID: string; toolResultInlineBytes?: number; model?: Record<string, unknown> },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return native.nativeContinueTurn(serverId, input)
}
