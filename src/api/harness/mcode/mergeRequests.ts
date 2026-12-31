// ============================================
// mcode merge-requests 端点适配
// ============================================
//
// 所有端点都以 session_id + ref 定位关联的 MR；这里保留原始响应形状，
// 由 OCC API/UI 决定展示字段，避免在适配层丢失平台特有信息。

import { mcodeRequest, mcodeApi } from '../../mcodeClient'

type Body = Record<string, unknown>

function post(serverId: string | undefined, endpoint: string, body: Body): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/merge-requests/${endpoint}`), {
    method: 'POST',
    body,
  })
}

export function nativeCallMergeRequestEndpoint(
  serverId: string | undefined,
  endpoint: string,
  body: Body = {},
  method: 'GET' | 'POST' | 'PUT' = 'POST',
): Promise<Record<string, unknown>> {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  if (method === 'POST') return post(serverId, path.slice(1), body)
  if (method === 'GET') {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined || value === null) continue
      params.set(key, typeof value === 'string' ? value : JSON.stringify(value))
    }
    const qs = params.toString()
    return mcodeRequest<Record<string, unknown>>(
      serverId,
      mcodeApi(`/merge-requests${path}${qs ? `?${qs}` : ''}`),
      { method: 'GET' },
    )
  }
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi(`/merge-requests${path}`), {
    method,
    body,
  })
}

export function nativeListSessionMergeRequests(
  serverId: string | undefined,
  input: { sessionID: string; detailRefs?: unknown[]; forceRefresh?: boolean },
): Promise<Record<string, unknown>> {
  return post(serverId, 'session/list', {
    session_id: input.sessionID,
    ...(input.detailRefs !== undefined ? { detail_refs: input.detailRefs } : {}),
    ...(input.forceRefresh !== undefined ? { force_refresh: input.forceRefresh } : {}),
  })
}

export function nativeGetMergeRequestBadges(
  serverId: string | undefined,
  sessionIDs: string[],
): Promise<Record<string, unknown>> {
  return post(serverId, 'session/badges', { session_ids: sessionIDs })
}

export function nativeGetMergeRequestJobLog(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; jobID: string; full?: boolean },
): Promise<Record<string, unknown>> {
  return post(serverId, 'job-log', {
    session_id: input.sessionID,
    ref: input.ref,
    job_id: input.jobID,
    ...(input.full !== undefined ? { full: input.full } : {}),
  })
}

export function nativeLinkSessionMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; url: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'session/link', { session_id: input.sessionID, url: input.url })
}

export function nativeUnlinkSessionMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({
    session_id: input.sessionID,
    ref: typeof input.ref === 'string' ? input.ref : JSON.stringify(input.ref),
  })
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/merge-requests/session/unlink?${params.toString()}`),
  )
}

export function nativeGetMergeRequestHostingStatus(
  serverId: string | undefined,
  input: { refresh?: boolean } = {},
): Promise<Record<string, unknown>> {
  return post(serverId, 'hosting-status', {
    ...(input.refresh !== undefined ? { refresh: input.refresh } : {}),
  })
}

export function nativeGetMergeRequestChanges(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  return post(serverId, 'changes', { session_id: input.sessionID, ref: input.ref })
}

export function nativeGetMergeRequestFileContent(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; headSHA: string; path: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'file-content', {
    session_id: input.sessionID,
    ref: input.ref,
    head_sha: input.headSHA,
    path: input.path,
  })
}

export function nativeGetMergeRequestMergeOptions(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  return post(serverId, 'merge-options', { session_id: input.sessionID, ref: input.ref })
}

export function nativeMergeMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; expectedHeadSHA: string; method?: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'merge', {
    session_id: input.sessionID,
    ref: input.ref,
    expected_head_sha: input.expectedHeadSHA,
    ...(input.method !== undefined ? { method: input.method } : {}),
  })
}

export function nativeGetMergeRequestCleanupPlan(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  return post(serverId, 'cleanup-plan', { session_id: input.sessionID, ref: input.ref })
}

export function nativeCleanupMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  return post(serverId, 'cleanup', { session_id: input.sessionID, ref: input.ref })
}

export function nativeRetryMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; jobIDs?: string[] },
): Promise<Record<string, unknown>> {
  return post(serverId, 'retry', {
    session_id: input.sessionID,
    ref: input.ref,
    ...(input.jobIDs !== undefined ? { job_ids: input.jobIDs } : {}),
  })
}

export function nativeReplyMergeRequestDiscussion(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; discussionID: string; body: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'discussions/reply', {
    session_id: input.sessionID,
    ref: input.ref,
    discussion_id: input.discussionID,
    body: input.body,
  })
}

export function nativeResolveMergeRequestDiscussion(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; discussionID: string; resolved: boolean },
): Promise<Record<string, unknown>> {
  return post(serverId, 'discussions/resolve', {
    session_id: input.sessionID,
    ref: input.ref,
    discussion_id: input.discussionID,
    resolved: input.resolved,
  })
}

export function nativeAddMergeRequestComment(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; body: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'comments/add', {
    session_id: input.sessionID,
    ref: input.ref,
    body: input.body,
  })
}

export function nativeAddMergeRequestDiffComment(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; headSHA: string; path: string; body?: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'comments/diff', {
    session_id: input.sessionID,
    ref: input.ref,
    head_sha: input.headSHA,
    path: input.path,
    ...(input.body !== undefined ? { body: input.body } : {}),
  })
}

export function nativeUpdateMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; draft?: boolean; stateEvent?: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'update', {
    session_id: input.sessionID,
    ref: input.ref,
    ...(input.draft !== undefined ? { draft: input.draft } : {}),
    ...(input.stateEvent !== undefined ? { state_event: input.stateEvent } : {}),
  })
}

export function nativeSearchMergeRequestReviewers(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; query?: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'reviewers/search', {
    session_id: input.sessionID,
    ref: input.ref,
    ...(input.query !== undefined ? { query: input.query } : {}),
  })
}

export function nativeGetMergeRequestCreateDefaults(
  serverId: string | undefined,
  sessionID: string,
): Promise<Record<string, unknown>> {
  return post(serverId, 'create-defaults', { session_id: sessionID })
}

export function nativeCreateMergeRequest(
  serverId: string | undefined,
  input: { sessionID: string; targetBranch: string; title: string; description?: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'create', {
    session_id: input.sessionID,
    target_branch: input.targetBranch,
    title: input.title,
    ...(input.description !== undefined ? { description: input.description } : {}),
  })
}

export function nativeListMergeRequestLinkCandidates(
  serverId: string | undefined,
  input: { sessionID: string; query?: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'link-candidates', {
    session_id: input.sessionID,
    ...(input.query !== undefined ? { query: input.query } : {}),
  })
}

export function nativeCancelMergeRequestAutoMerge(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  return post(serverId, 'auto-merge/cancel', { session_id: input.sessionID, ref: input.ref })
}

export function nativeUpdateMergeRequestNote(
  serverId: string | undefined,
  input: {
    sessionID: string
    ref: unknown
    noteID: string
    body: string
    discussionID?: string
    pending?: boolean
  },
): Promise<Record<string, unknown>> {
  return post(serverId, 'notes/update', {
    session_id: input.sessionID,
    ref: input.ref,
    note_id: input.noteID,
    body: input.body,
    ...(input.discussionID !== undefined ? { discussion_id: input.discussionID } : {}),
    ...(input.pending !== undefined ? { pending: input.pending } : {}),
  })
}

export function nativeDeleteMergeRequestNote(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; noteID: string; discussionID?: string; pending?: boolean },
): Promise<Record<string, unknown>> {
  return post(serverId, 'notes/delete', {
    session_id: input.sessionID,
    ref: input.ref,
    note_id: input.noteID,
    ...(input.discussionID !== undefined ? { discussion_id: input.discussionID } : {}),
    ...(input.pending !== undefined ? { pending: input.pending } : {}),
  })
}

export function nativeSubmitMergeRequestReview(
  serverId: string | undefined,
  input: {
    sessionID: string
    ref: unknown
    event: string
    expectedHeadSHA: string
    body?: string
  },
): Promise<Record<string, unknown>> {
  return post(serverId, 'review/submit', {
    session_id: input.sessionID,
    ref: input.ref,
    event: input.event,
    expected_head_sha: input.expectedHeadSHA,
    ...(input.body !== undefined ? { body: input.body } : {}),
  })
}

export function nativeDiscardMergeRequestReview(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  return post(serverId, 'review/discard', { session_id: input.sessionID, ref: input.ref })
}

export function nativeRevokeMergeRequestApproval(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({
    session_id: input.sessionID,
    ref: typeof input.ref === 'string' ? input.ref : JSON.stringify(input.ref),
  })
  return mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/merge-requests/review/revoke-approval?${params.toString()}`),
  )
}

export function nativeGetGithubStar(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/merge-requests/github-star'))
}

export function nativeStarGithub(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/merge-requests/github-star'), {
    method: 'POST',
    body: {},
  })
}

export function nativeUnstarGithub(serverId: string | undefined): Promise<Record<string, unknown>> {
  return mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/merge-requests/github-star'), {
    method: 'PUT',
    body: {},
  })
}

export function nativeUploadMergeRequestAsset(
  serverId: string | undefined,
  input: { sessionID: string; ref: unknown; url: string },
): Promise<Record<string, unknown>> {
  return post(serverId, 'upload', { session_id: input.sessionID, ref: input.ref, url: input.url })
}
