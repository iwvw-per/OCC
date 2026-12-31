import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.fn()
vi.mock('../../mcodeClient', () => ({
  mcodeRequest: (...args: unknown[]) => requestMock(...args),
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path}`,
}))

describe('mcode mergeRequests adapters', () => {
  beforeEach(() => {
    requestMock.mockReset().mockResolvedValue({})
  })

  it('covers session list/link/badges and merge lifecycle', async () => {
    const mr = await import('./mergeRequests')
    await mr.nativeListSessionMergeRequests('srv', { sessionID: 'mvs_1', forceRefresh: true })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/session/list', {
      method: 'POST',
      body: { session_id: 'mvs_1', force_refresh: true },
    })

    await mr.nativeGetMergeRequestBadges('srv', ['mvs_1', 'mvs_2'])
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/session/badges', {
      method: 'POST',
      body: { session_ids: ['mvs_1', 'mvs_2'] },
    })

    await mr.nativeLinkSessionMergeRequest('srv', { sessionID: 'mvs_1', url: 'https://x/mr/1' })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/session/link', {
      method: 'POST',
      body: { session_id: 'mvs_1', url: 'https://x/mr/1' },
    })

    await mr.nativeUnlinkSessionMergeRequest('srv', { sessionID: 'mvs_1', ref: 'refs/1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/merge-requests/session/unlink?session_id=mvs_1&ref=refs%2F1',
    )

    await mr.nativeGetMergeRequestChanges('srv', { sessionID: 'mvs_1', ref: 'refs/1' })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/changes', {
      method: 'POST',
      body: { session_id: 'mvs_1', ref: 'refs/1' },
    })

    await mr.nativeMergeMergeRequest('srv', {
      sessionID: 'mvs_1',
      ref: 'refs/1',
      expectedHeadSHA: 'sha1',
      method: 'squash',
    })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/merge', {
      method: 'POST',
      body: { session_id: 'mvs_1', ref: 'refs/1', expected_head_sha: 'sha1', method: 'squash' },
    })

    await mr.nativeCallMergeRequestEndpoint('srv', '/hosting-status', { refresh: true }, 'POST')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/hosting-status', {
      method: 'POST',
      body: { refresh: true },
    })

    await mr.nativeCreateMergeRequest('srv', {
      sessionID: 'mvs_1',
      targetBranch: 'main',
      title: 'feat',
      description: 'desc',
    })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/create', {
      method: 'POST',
      body: { session_id: 'mvs_1', target_branch: 'main', title: 'feat', description: 'desc' },
    })
  })

  it('covers review, discussion, notes, github star and upload endpoints', async () => {
    const mr = await import('./mergeRequests')
    await mr.nativeReplyMergeRequestDiscussion('srv', {
      sessionID: 'mvs_1',
      ref: 'r',
      discussionID: 'd1',
      body: 'hi',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/merge-requests/discussions/reply',
      { method: 'POST', body: { session_id: 'mvs_1', ref: 'r', discussion_id: 'd1', body: 'hi' } },
    )

    await mr.nativeResolveMergeRequestDiscussion('srv', {
      sessionID: 'mvs_1',
      ref: 'r',
      discussionID: 'd1',
      resolved: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/merge-requests/discussions/resolve',
      { method: 'POST', body: { session_id: 'mvs_1', ref: 'r', discussion_id: 'd1', resolved: true } },
    )

    await mr.nativeSubmitMergeRequestReview('srv', {
      sessionID: 'mvs_1',
      ref: 'r',
      event: 'approve',
      expectedHeadSHA: 'sha1',
      body: 'lgtm',
    })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/review/submit', {
      method: 'POST',
      body: {
        session_id: 'mvs_1',
        ref: 'r',
        event: 'approve',
        expected_head_sha: 'sha1',
        body: 'lgtm',
      },
    })

    await mr.nativeRevokeMergeRequestApproval('srv', { sessionID: 'mvs_1', ref: 'r' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/merge-requests/review/revoke-approval?session_id=mvs_1&ref=r',
    )

    await mr.nativeUpdateMergeRequestNote('srv', {
      sessionID: 'mvs_1',
      ref: 'r',
      noteID: 'n1',
      body: 'edited',
    })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/notes/update', {
      method: 'POST',
      body: { session_id: 'mvs_1', ref: 'r', note_id: 'n1', body: 'edited' },
    })

    await mr.nativeDeleteMergeRequestNote('srv', { sessionID: 'mvs_1', ref: 'r', noteID: 'n1' })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/notes/delete', {
      method: 'POST',
      body: { session_id: 'mvs_1', ref: 'r', note_id: 'n1' },
    })

    await mr.nativeGetGithubStar('srv')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/github-star')

    await mr.nativeStarGithub('srv')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/github-star', {
      method: 'POST',
      body: {},
    })

    await mr.nativeUnstarGithub('srv')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/github-star', {
      method: 'PUT',
      body: {},
    })

    await mr.nativeUploadMergeRequestAsset('srv', { sessionID: 'mvs_1', ref: 'r', url: 'https://x/a.png' })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/merge-requests/upload', {
      method: 'POST',
      body: { session_id: 'mvs_1', ref: 'r', url: 'https://x/a.png' },
    })
  })
})
