import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('../../mcodeClient', () => ({
  mcodeRequest: (...args: unknown[]) => requestMock(...args),
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path.startsWith('/') ? path : `/${path}`}`,
}))

beforeEach(() => {
  requestMock.mockReset()
})

describe('mcode native session adapters', () => {
  it('lists sessions through session/search and adapts them', async () => {
    const { nativeListSessions } = await import('./native')
    requestMock.mockResolvedValue({
      sessions: [
        { session_id: 'mvs_1', agent_name: 'mavis', title: 'a', workspace_dir: '/repo', created_at: 1, updated_at: 2 },
        { session_id: 'mvs_2', agent_name: 'mavis', title: 'b', workspace_dir: '/other', created_at: 1, updated_at: 2 },
      ],
      has_more: false,
    })
    const result = await nativeListSessions('mcode-server', { directory: '/repo', limit: 10 })
    expect(requestMock).toHaveBeenCalledWith('mcode-server', expect.stringContaining('/session/search?'))
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      expect.not.stringContaining('workspace_dirs='),
    )
    expect(result.sessions.map(s => s.id)).toEqual(['mvs_1'])
  })

  it('matches Windows workspace sessions across slash styles and paginates past other workspaces', async () => {
    const { nativeListSessions } = await import('./native')
    requestMock
      .mockResolvedValueOnce({
        sessions: [
          { session_id: 'mvs_other', agent_name: 'mavis', title: 'o', workspace_dir: 'E:\\Code\\Other', created_at: 1, updated_at: 4 },
        ],
        next_cursor: 'cursor-2',
      })
      .mockResolvedValueOnce({
        sessions: [
          { session_id: 'mvs_new', agent_name: 'mavis', title: '安装 Timeline', workspace_dir: 'E:/Code/参考', created_at: 3, updated_at: 3 },
          { session_id: 'mvs_old', agent_name: 'mavis', title: '旧会话', workspace_dir: 'E:\\Code\\参考', created_at: 2, updated_at: 2 },
        ],
      })
    const result = await nativeListSessions('mcode-server', { directory: 'E:\\Code\\参考', limit: 10 })
    expect(requestMock).toHaveBeenCalledTimes(2)
    expect(result.sessions.map(s => s.id)).toEqual(['mvs_new', 'mvs_old'])
  })

  it('normalizes Windows workspace_dir to backslashes when creating a session', async () => {
    const { nativeCreateSession } = await import('./native')
    requestMock.mockResolvedValue({ session: { session_id: 'mvs_win', agent_name: 'mavis', title: 'win' } })
    await nativeCreateSession('mcode-server', { directory: 'E:/Code/参考', title: 'win' })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/mavis/session',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ workspace_dir: 'E:\\Code\\参考' }),
      }),
    )
  })

  it('creates a session under the default mavis agent', async () => {
    const { nativeCreateSession } = await import('./native')
    requestMock.mockResolvedValue({ session: { session_id: 'mvs_new', agent_name: 'mavis', title: 'new' } })
    const session = await nativeCreateSession('mcode-server', { directory: '/repo', title: 'new' })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/mavis/session',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(session.id).toBe('mvs_new')
  })

  it('aborts a session with POST /abort', async () => {
    const { nativeInterruptSession } = await import('./native')
    requestMock.mockResolvedValue({})
    await expect(nativeInterruptSession('mcode-server', 'mvs_1')).resolves.toBe(true)
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/abort',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('requests context compaction instead of archiving via /compress', async () => {
    const { nativeCompactSession } = await import('./native')
    requestMock.mockResolvedValueOnce({ session: { session_id: 'mvs_1', agent_name: 'mavis' } })
    requestMock.mockResolvedValueOnce({ success: true })
    await expect(nativeCompactSession('mcode-server', 'mvs_1')).resolves.toBe(true)
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/mavis/session/mvs_1/request-compaction',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('replies to permissions with mcode numeric enum values', async () => {
    const { nativeReplyPermissionRequest } = await import('./native')
    requestMock.mockResolvedValue({ success: true })
    await nativeReplyPermissionRequest('mcode-server', {
      requestId: 'perm_1',
      reply: 'allowAlways',
      agentName: 'mavis',
    })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/mavis/permission/perm_1/reply',
      expect.objectContaining({ method: 'POST', body: { reply: 1 } }),
    )
  })

  it('maps messages/list response into ApiMessageWithParts[]', async () => {
    const { nativeListMessages } = await import('./native')
    requestMock.mockResolvedValue({
      messages: [
        { msg_id: 'u1', role: 'user', msg_content: 'hi', timestamp: 1 },
        { msg_id: 'a1', role: 'assistant', msg_content: 'yo', timestamp: 2, finish_reason: 'stop' },
      ],
      has_more: false,
    })
    const page = await nativeListMessages('mcode-server', { sessionID: 'mvs_1', limit: 20 })
    expect(page.messages.map(m => m.info.id)).toEqual(['u1', 'a1'])
  })

  it('keeps msg_type=3 events as synthetic carriers and leaves page-local order keys unset', async () => {
    const { nativeListMessages } = await import('./native')
    requestMock.mockResolvedValue({
      messages: [
        { msg_id: 'u1', role: 'user', msg_type: 1, msg_content: 'hi', timestamp: 1, source: 'api' },
        {
          msg_id: 'evt_turn_1_runtime_warning_1',
          msg_type: 3,
          timestamp: 2,
          msg_content: JSON.stringify({ eventType: 'runtime.warning', message: '接近上限' }),
        },
        { msg_id: 'compaction-1', kind: 'compaction', timestamp: 3 },
        { msg_id: 'a1', role: 'assistant', msg_type: 2, msg_content: 'yo', timestamp: 4, finish_reason: 'stop' },
      ],
      has_more: false,
    })
    const page = await nativeListMessages('mcode-server', { sessionID: 'mvs_1', limit: 20 })
    expect(page.messages.map(m => m.info.id)).toEqual(['u1', 'evt_turn_1_runtime_warning_1', 'a1'])
    expect(page.messages[1]!.info).toMatchObject({
      role: 'assistant',
      syntheticSource: 'mcode.runtime-warning',
      syntheticMeta: { eventType: 'runtime.warning' },
    })
    expect(page.messages.every(m => !('mcodeOrderKey' in m.info))).toBe(true)
    expect(page.compactions).toHaveLength(1)
  })

  it('builds session context usage from /usage rows without fetching raw message pages', async () => {
    const { nativeGetSessionContext } = await import('./native')
    requestMock.mockResolvedValue({
      summary: { input_tokens: 300, output_tokens: 30, cache_read_tokens: 3000 },
      rows: [
        { ts: 200, input_tokens: 200, output_tokens: 20, cache_read_tokens: 2000 },
        { ts: 100, input_tokens: 100, output_tokens: 10, cache_read_tokens: 1000 },
      ],
    })
    const snapshots = (await nativeGetSessionContext('mcode-server', 'mvs_1')) as Array<Record<string, unknown>>
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(requestMock).toHaveBeenCalledWith('mcode-server', '/minimax-desktop/api/v1/session/mvs_1/usage')
    expect(snapshots[0]).toMatchObject({
      type: 'assistant',
      tokens: { input: 100, output: 10, cache: { read: 1000 } },
      time: { created: 100 },
    })
    expect(snapshots[1]).toMatchObject({
      type: 'assistant',
      tokens: { input: 200, output: 20, cache: { read: 2000 } },
      time: { created: 200 },
    })
    expect(snapshots[2]).toMatchObject({ type: 'summary', tokens: { input: 300, output: 30 } })
  })

  it('reads single-session activity state for stream settlement', async () => {
    const { nativeGetSessionActivity } = await import('./native')
    requestMock.mockResolvedValue({ state: 1, session_count: 1, items: [{ kind: 1 }] })
    await expect(nativeGetSessionActivity('mcode-server', 'mvs_1')).resolves.toEqual({
      state: 1,
      stateLabel: 'running',
      sessionCount: 1,
      items: [{ kind: 1, kindLabel: 'turn' }],
    })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/activity',
    )
  })
})


describe('mcode extended native routes', () => {
  it('sends required client_request_id when rewinding and forking', async () => {
    const { nativeRevertMessage, nativeForkSession } = await import('./native')
    requestMock.mockResolvedValue({ session: { session_id: 'mvs_1' } })
    await nativeRevertMessage('mcode-server', { sessionID: 'mvs_1', messageID: 'u1' })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/rewind',
      expect.objectContaining({
        body: expect.objectContaining({ user_message_id: 'u1', rewind_turn_diff: true, client_request_id: expect.any(String) }),
      }),
    )
    requestMock.mockReset()
    requestMock.mockResolvedValue({ session: { session_id: 'mvs_2' } })
    await nativeForkSession('mcode-server', { sessionID: 'mvs_1', messageID: 'a1' })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/fork',
      expect.objectContaining({
        body: expect.objectContaining({
          assistant_message_id: 'a1',
          use_suggested_title: false,
          client_request_id: expect.any(String),
        }),
      }),
    )
  })

  it('loads fork options and forwards fork title/worktree options', async () => {
    const { nativeGetSessionForkOptions, nativeForkSession } = await import('./native')
    requestMock.mockResolvedValueOnce({
      can_fork: true,
      suggested_title: 'Fork of original',
      worktree_eligible: true,
      resolved_assistant_message_id: 'a1',
    })
    const options = await nativeGetSessionForkOptions('mcode-server', {
      sessionID: 'mvs_1',
      assistantMessageID: 'a1',
    })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/fork/options?assistant_message_id=a1',
    )
    expect(options).toMatchObject({
      canFork: true,
      suggestedTitle: 'Fork of original',
      worktreeEligible: true,
      resolvedAssistantMessageID: 'a1',
    })

    requestMock.mockResolvedValueOnce({ session: { session_id: 'mvs_3' } })
    await nativeForkSession('mcode-server', {
      sessionID: 'mvs_1',
      messageID: 'a1',
      title: 'My fork',
      createIsolatedWorktree: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/fork',
      expect.objectContaining({
        body: expect.objectContaining({
          assistant_message_id: 'a1',
          title: 'My fork',
          create_isolated_worktree: true,
        }),
      }),
    )
  })

  it('edits and resends a user message through the native message/edit endpoint', async () => {
    const { nativeEditSessionMessage } = await import('./native')
    requestMock.mockResolvedValueOnce({
      rewound: true,
      turn_id: 'turn_9',
      user_message_id: 'msg-user-v1-2',
      deleted_message_ids: ['msg-user-v1-1', 'a1'],
      display_revision: '12',
      history_revision: 'h12',
    })
    const result = await nativeEditSessionMessage('mcode-server', {
      sessionID: 'mvs_1',
      userMessageID: 'msg-user-v1-1',
      content: 'updated question',
      rewindTurnDiff: true,
    })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/message/edit',
      {
        method: 'POST',
        body: {
          client_request_id: expect.any(String),
          user_message_id: 'msg-user-v1-1',
          content: 'updated question',
          rewind_turn_diff: true,
        },
      },
    )
    expect(result).toMatchObject({
      rewound: true,
      turnId: 'turn_9',
      userMessageId: 'msg-user-v1-2',
      deletedMessageIds: ['msg-user-v1-1', 'a1'],
      displayRevision: '12',
      historyRevision: 'h12',
    })
  })

  it('carries data-url attachments when editing a message', async () => {
    const { nativeEditSessionMessage } = await import('./native')
    requestMock.mockResolvedValueOnce({ rewound: true, deleted_message_ids: [] })
    await nativeEditSessionMessage('mcode-server', {
      sessionID: 'mvs_1',
      userMessageID: 'u1',
      parts: [
        { type: 'text', text: 'see image' },
        { type: 'file', mime: 'image/png', filename: 'a.png', url: 'data:image/png;base64,AAAA' },
      ],
    })
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/message/edit',
      {
        method: 'POST',
        body: expect.objectContaining({
          content: 'see image',
          attachments: [
            {
              meta: { attachment_type: 1, file_name: 'a.png', mime_type: 'image/png', size_bytes: 3 },
              local: { data_url: 'data:image/png;base64,AAAA' },
            },
          ],
        }),
      },
    )
  })

  it('reorders queued inbox items through the mcode queue endpoint', async () => {
    const { nativeReorderMcodeQueue } = await import('./native')
    requestMock.mockResolvedValue({ items: [] })
    await nativeReorderMcodeQueue('mcode-server', 'mvs_1', ['q1', 'q2'])
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/queue/reorder',
      { method: 'POST', body: { item_ids: ['q1', 'q2'] } },
    )
  })

  it('recovers a user-message fork by anchoring at the previous assistant message', async () => {
    const { nativeForkSession } = await import('./native')
    requestMock.mockRejectedValueOnce(Object.assign(new Error('Fork recovery requires a persisted assistant message'), { status: 400 }))
    requestMock.mockResolvedValueOnce({
      messages: [
        { msg_id: 'a0', role: 'assistant', timestamp: 1 },
        { msg_id: 'u1', role: 'user', timestamp: 2 },
        { msg_id: 'a1', role: 'assistant', timestamp: 3 },
        { msg_id: 'u2', role: 'user', timestamp: 4 },
      ],
    })
    requestMock.mockResolvedValueOnce({ session: { session_id: 'mvs_fork', agent_name: 'mavis' } })
    const forked = await nativeForkSession('mcode-server', { sessionID: 'mvs_1', messageID: 'u2' })
    expect(forked.id).toBe('mvs_fork')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/fork',
      expect.objectContaining({
        body: expect.objectContaining({ assistant_message_id: 'a1' }),
      }),
    )
  })

  it('creates a blank workspace session when forking at the first user message', async () => {
    const { nativeForkSession } = await import('./native')
    requestMock.mockRejectedValueOnce(Object.assign(new Error('MESSAGE_BOUNDARY_INVALID'), { status: 400 }))
    requestMock.mockResolvedValueOnce({
      messages: [{ msg_id: 'u1', role: 'user', timestamp: 1 }],
    })
    requestMock.mockResolvedValueOnce({
      session: { session_id: 'mvs_parent', agent_name: 'mavis', title: 'parent', workspace_dir: '/repo' },
    })
    requestMock.mockResolvedValueOnce({
      session: { session_id: 'mvs_blank', agent_name: 'mavis', title: 'parent', workspace_dir: '/repo' },
    })
    const forked = await nativeForkSession('mcode-server', { sessionID: 'mvs_parent', messageID: 'u1' })
    expect(forked.id).toBe('mvs_blank')
    expect(forked.parentID).toBe('mvs_parent')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/mavis/session',
      expect.objectContaining({ body: expect.objectContaining({ workspace_dir: '/repo', title: 'parent' }) }),
    )
  })

  it('reads session input summaries, peek context, sources and files', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ summaries: [] })
    await native.nativeListSessionInputSummaries('mcode-server', {
      sessionID: 'mvs_1',
      limit: 10,
      before: 'c1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/input-summaries?limit=10&before=c1',
    )

    requestMock.mockResolvedValue({ context: 'ctx' })
    await expect(native.nativeGetSessionPeekContext('mcode-server', 'mvs_1')).resolves.toEqual({ context: 'ctx' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/peek-context',
    )

    requestMock.mockResolvedValue({ turns: [] })
    await native.nativeListSessionSources('mcode-server', { sessionID: 'mvs_1', limit: 5 })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/sources?limit=5',
    )

    requestMock.mockResolvedValue({ detail: {} })
    await native.nativeGetSessionSourceDetail('mcode-server', {
      sessionID: 'mvs_1',
      messageID: 'm1',
      toolCallID: 'call 1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/sources/detail?msg_id=m1&tool_call_id=call+1',
    )

    requestMock.mockResolvedValue({ nodes: [] })
    await native.nativeListSessionFiles('mcode-server', { sessionID: 'mvs_1', limit: 20, cursor: 'next' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/files?limit=20&cursor=next',
    )
  })

  it('reads and cancels prompt suggestions and updates task suggestions', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ suggestion: 'next', status: 'ready' })
    await native.nativeGetPromptSuggestion('mcode-server', { sessionID: 'mvs_1', turnID: 'turn_1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/prompt-suggestion?turn_id=turn_1',
    )

    requestMock.mockResolvedValue({ cancelled: true })
    await expect(
      native.nativeCancelPromptSuggestion('mcode-server', { sessionID: 'mvs_1', turnID: 'turn_1' }),
    ).resolves.toBe(true)
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/prompt-suggestion/cancel',
      { method: 'POST', body: { turn_id: 'turn_1' } },
    )

    requestMock.mockResolvedValue({ suggestions: [{ id: 't1' }] })
    await expect(native.nativeListTaskSuggestions('mcode-server', 'mvs_1')).resolves.toEqual([{ id: 't1' }])
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/task-suggestions',
    )

    requestMock.mockResolvedValue({ id: 't1' })
    await native.nativeUpdateTaskSuggestion('mcode-server', {
      sessionID: 'mvs_1',
      id: 't1',
      revision: 2,
      action: 'dismiss',
      title: 'T',
      summary: 'S',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/task-suggestions/t1',
      { method: 'POST', body: { revision: 2, action: 'dismiss', title: 'T', summary: 'S' } },
    )
  })

  it('previews rewind and applies turn diff revert/reapply', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ files: [] })
    await native.nativePreviewSessionRewind('mcode-server', { sessionID: 'mvs_1', userMessageID: 'u1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/rewind/preview?user_message_id=u1',
    )

    requestMock.mockResolvedValue({ ok: true })
    await native.nativeRevertTurnDiff('mcode-server', {
      sessionID: 'mvs_1',
      changeSetID: 'cs_1',
      assistantMessageID: 'a1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/turn-diff/revert',
      { method: 'POST', body: { change_set_id: 'cs_1', assistant_message_id: 'a1' } },
    )

    requestMock.mockResolvedValue({ ok: true })
    await native.nativeReapplyTurnDiff('mcode-server', {
      sessionID: 'mvs_1',
      changeSetID: 'cs_1',
      assistantMessageID: 'a1',
      turnID: 'turn_1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/turn-diff/reapply',
      {
        method: 'POST',
        body: { change_set_id: 'cs_1', assistant_message_id: 'a1', turn_id: 'turn_1' },
      },
    )
  })

  it('updates queue items and deletes background tasks', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ item: {} })
    await native.nativeUpdateMcodeQueueItem('mcode-server', {
      sessionID: 'mvs_1',
      itemID: 'q1',
      content: 'updated',
      expiresAt: 123,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/queue/q1',
      { method: 'PATCH', body: { content: 'updated', expires_at: 123 } },
    )

    requestMock.mockResolvedValue({})
    await expect(
      native.nativeDeleteMcodeBackgroundTask('mcode-server', 'mvs_1', 'bg_1'),
    ).resolves.toBe(true)
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/background-tasks/bg_1',
      { method: 'DELETE' },
    )
  })

  it('syncs/tests MCP runtime servers and calls runtime tools', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ synced: true })
    await native.nativeSyncMcpRuntimeServers('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/sync',
      { method: 'POST', body: {} },
    )

    requestMock.mockResolvedValue({ status: 'idle' })
    await native.nativeGetMcpRuntimeSyncStatus('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/sync',
    )

    requestMock.mockResolvedValue({ ok: true })
    await native.nativeTestMcpServer('mcode-server', 'api-monitor')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/servers/api-monitor/test',
      { method: 'POST', body: {} },
    )

    requestMock.mockResolvedValue({ content: [] })
    await native.nativeCallMcpRuntimeTool('mcode-server', {
      server: 'api-monitor',
      tool: 'ping',
      argumentsJSON: '{"a":1}',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/call',
      { method: 'POST', body: { server: 'api-monitor', tool: 'ping', arguments_json: '{"a":1}' } },
    )
  })

  it('reads file metadata/preview and runs chunked upload calls', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ size: 10 })
    await native.nativeGetWorkspaceFileMetadata('mcode-server', { directory: '/repo', path: 'a.png' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/metadata?workspace=%2Frepo&path=a.png',
    )

    requestMock.mockResolvedValue({
      content_base64: 'aGk=',
      mime_type: 'text/plain',
      size_bytes: 2,
    })
    await expect(native.nativePreviewWorkspaceFile('mcode-server', 'a.txt')).resolves.toEqual({
      contentBase64: 'aGk=',
      mimeType: 'text/plain',
      sizeBytes: 2,
      url: undefined,
      error: undefined,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/preview?path=a.txt',
    )

    requestMock.mockResolvedValue({ upload_id: 'up1' })
    await native.nativeBeginWorkspaceFileUpload('mcode-server', {
      directory: '/repo',
      path: 'a.bin',
      sizeBytes: 3,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/upload/begin',
      { method: 'POST', body: { workspace: '/repo', path: 'a.bin', size_bytes: 3 } },
    )

    requestMock.mockResolvedValue({ offset: 3 })
    await native.nativeAppendWorkspaceFileUpload('mcode-server', {
      uploadID: 'up1',
      offset: 0,
      contentBase64: 'YWJj',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/upload/append',
      { method: 'POST', body: { upload_id: 'up1', offset: 0, content_base64: 'YWJj' } },
    )

    requestMock.mockResolvedValue({})
    await native.nativeCommitWorkspaceFileUpload('mcode-server', 'up1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/upload/commit',
      { method: 'POST', body: { upload_id: 'up1' } },
    )

    await native.nativeAbortWorkspaceFileUpload('mcode-server', 'up1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/upload/abort',
      { method: 'POST', body: { upload_id: 'up1' } },
    )
  })

  it('queries workspace file routes with the workspace param', async () => {
    const { nativeListWorkspaceFiles, nativeSearchWorkspaceFiles, nativeReadWorkspaceFile } = await import('./native')
    requestMock.mockResolvedValueOnce({ entries: [{ name: 'src', path: 'src', type: 'directory' }] })
    const nodes = await nativeListWorkspaceFiles('mcode-server', { directory: '/repo' })
    expect(nodes[0].path).toBe('src')
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      expect.stringContaining('/file/tree?workspace=%2Frepo'),
    )

    requestMock.mockResolvedValueOnce({ paths: ['a.ts'] })
    await expect(nativeSearchWorkspaceFiles('mcode-server', { directory: '/repo', query: 'a' })).resolves.toEqual(['a.ts'])
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      expect.stringContaining('/file/search?workspace=%2Frepo&query=a'),
    )

    requestMock.mockResolvedValueOnce({ type: 'text', content: 'hi' })
    await expect(nativeReadWorkspaceFile('mcode-server', { directory: '/repo', path: 'a.ts' })).resolves.toMatchObject({
      type: 'text',
      content: 'hi',
    })
  })

  it('maps session diff and turn diff payloads', async () => {
    const { nativeSessionDiff, nativeTurnDiff } = await import('./native')
    requestMock.mockResolvedValueOnce({ diffs: [{ file: 'a.ts', patch: '+x', additions: 1, deletions: 0, status: 'modified' }] })
    await expect(nativeSessionDiff('mcode-server', { sessionID: 'mvs_1' })).resolves.toMatchObject([
      { file: 'a.ts', additions: 1, deletions: 0 },
    ])
    requestMock.mockResolvedValueOnce({ file_changes: [{ file: 'b.ts', patch: '-y', status: 'deleted' }] })
    await expect(nativeTurnDiff('mcode-server', { sessionID: 'mvs_1' })).resolves.toMatchObject([
      { file: 'b.ts', deletions: 1, status: 'deleted' },
    ])
  })

  it('falls back to /projects when /project/sidebar/query is unsupported', async () => {
    const native = await import('./native')
    requestMock
      .mockRejectedValueOnce(Object.assign(new Error('route not found'), { status: 404 }))
      .mockResolvedValueOnce({
        projects: [{ project: { key: 'p1', workspace_dir: '/repo', display_name: 'Repo' } }],
      })
    await expect(native.nativeQueryProjectSidebar('mcode-server', { limit: 10 })).resolves.toMatchObject({
      fallback: true,
      projects: [{ id: 'p1', worktree: '/repo', name: 'Repo' }],
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/projects')
  })

  it('adapts model access and memory read endpoints', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ packages: [] })
    await native.nativeListModelAccess('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/model-access/list')

    await native.nativeGetModelAccessFailover('mcode-server', 'minimax')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/failover/get',
      { method: 'POST', body: { provider_id: 'minimax' } },
    )

    await native.nativeSetModelAccessFailover('mcode-server', {
      providerID: 'minimax',
      enabled: true,
      backups: ['p2'],
      members: ['m1'],
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/failover/set',
      {
        method: 'POST',
        body: { provider_id: 'minimax', enabled: true, backups: ['p2'], members: ['m1'] },
      },
    )

    await native.nativeSetModelAccessGlobalPolicy('mcode-server', { capability: 'chat', enabled: true })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/policy/global',
      { method: 'POST', body: { capability: 'chat', enabled: true } },
    )

    await native.nativeSetModelAccessTargetPolicy('mcode-server', {
      installationID: 'i1',
      sourceID: 's1',
      capability: 'chat',
      entryID: 'e1',
      target: 'minimax/M4',
      enabled: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/policy/target',
      {
        method: 'POST',
        body: {
          installation_id: 'i1',
          source_id: 's1',
          capability: 'chat',
          entry_id: 'e1',
          target: 'minimax/M4',
          enabled: true,
        },
      },
    )

    await native.nativeQueryModelAccessUsage('mcode-server', 'minimax')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/usage/query',
      { method: 'POST', body: { provider_id: 'minimax' } },
    )

    await native.nativeGetMemoryV2Status('mcode-server', 'mvs_1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/memory/v2/status',
      { method: 'POST', body: { session_id: 'mvs_1' } },
    )

    await native.nativeListMemoryV2Sessions('mcode-server', { sessionID: 'mvs_1', limit: 10, cursor: 'c1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/memory/v2/sessions/list',
      { method: 'POST', body: { session_id: 'mvs_1', cursor: 'c1', limit: 10 } },
    )

    await native.nativeGetMemoryV2SessionDoc('mcode-server', { sessionID: 'mvs_1', sourceSessionID: 'mvs_2' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/memory/v2/sessions/doc',
      { method: 'POST', body: { session_id: 'mvs_1', source_session_id: 'mvs_2' } },
    )

    await native.nativeCallMemoryEndpoint('mcode-server', 'daily/list', { session_id: 'mvs_1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/memory/daily/list',
      { method: 'POST', body: { session_id: 'mvs_1' } },
    )

    await native.nativeCallModelAccessEndpoint('mcode-server', 'api/candidates', {}, 'GET')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/api/candidates',
    )

    await native.nativeCallModelAccessEndpoint('mcode-server', 'packages/import', { path: '/tmp/a.zip' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-access/packages/import',
      { method: 'POST', body: { path: '/tmp/a.zip' } },
    )

    await native.nativeSearchMemory('mcode-server', {
      agentID: 7,
      query: 'deploy steps',
      sessionID: 'mvs_1',
      agentName: 'mavis',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/memory/search',
      {
        method: 'POST',
        body: { agent_id: 7, query: 'deploy steps', session_id: 'mvs_1', agent_name: 'mavis' },
      },
    )
  })

  it('adapts git review, sidechat, turn continuation, hooks and marketplace endpoints', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ commits: [] })
    await native.nativeListWorkspaceReviewCommits('mcode-server', {
      directory: '/repo',
      baseRef: 'main',
      query: 'fix',
      limit: 20,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/review/commits/list',
      { method: 'POST', body: { workspace: '/repo', base_ref: 'main', query: 'fix', limit: 20 } },
    )

    const source = { kind: 'workspace' }
    await native.nativeGetWorkspaceReviewContent('mcode-server', {
      directory: '/repo',
      source,
      reviewSnapshotID: 'rs1',
      fileID: 'f1',
      side: 'new',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/review/content',
      {
        method: 'POST',
        body: { workspace: '/repo', source, review_snapshot_id: 'rs1', file_id: 'f1', side: 'new' },
      },
    )

    await native.nativeListWorkspaceReviewDiffs('mcode-server', {
      directory: '/repo',
      source,
      reviewSnapshotID: 'rs1',
      fileIDs: ['f1'],
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/review/diffs/list',
      {
        method: 'POST',
        body: { workspace: '/repo', source, review_snapshot_id: 'rs1', file_ids: ['f1'] },
      },
    )

    await native.nativeSearchWorkspaceReview('mcode-server', {
      directory: '/repo',
      source,
      reviewSnapshotID: 'rs1',
      query: 'needle',
      includeUntrackedFiles: true,
      pageIndex: 0,
      pageSize: 20,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/review/search',
      {
        method: 'POST',
        body: {
          workspace: '/repo',
          source,
          review_snapshot_id: 'rs1',
          query: 'needle',
          include_untracked_files: true,
          page_index: 0,
          page_size: 20,
        },
      },
    )

    await native.nativeGetWorkspaceReviewSummary('mcode-server', { directory: '/repo', source })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/review/summary',
      { method: 'POST', body: { workspace: '/repo', source } },
    )

    await native.nativeCreateSideChat('mcode-server', {
      sessionID: 'mvs_1',
      content: 'what about this?',
      turnID: 'turn_1',
      enableTeam: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/sidechat',
      { method: 'POST', body: { content: 'what about this?', turn_id: 'turn_1', enable_team: true } },
    )

    await native.nativeCreateSideChatFromQueue('mcode-server', {
      sessionID: 'mvs_1',
      itemID: 'q1',
      clientRequestID: 'c1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/queue/q1/sidechat',
      { method: 'POST', body: { client_request_id: 'c1' } },
    )

    await native.nativeInspectTurnContinuation('mcode-server', 'mvs_1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/turn-continuation',
    )

    await native.nativeContinueTurn('mcode-server', { sessionID: 'mvs_1', toolResultInlineBytes: 4096 })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/session/mvs_1/turn-continuation',
      { method: 'POST', body: { tool_result_inline_bytes: 4096 } },
    )

    await native.nativeCreateHook('mcode-server', {
      scope: 'project',
      projectDir: '/repo',
      expectedRevision: 'r1',
      definition: { event: 'pre_tool' },
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/hooks',
      {
        method: 'POST',
        body: {
          scope: 'project',
          project_dir: '/repo',
          expected_revision: 'r1',
          definition: { event: 'pre_tool' },
        },
      },
    )

    await native.nativeDeleteHook('mcode-server', {
      hookID: 'h1',
      scope: 'project',
      projectDir: '/repo',
      expectedRevision: 'r2',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/hooks/h1?scope=project&project_dir=%2Frepo&expected_revision=r2',
      { method: 'DELETE' },
    )

    await native.nativeSetHookScopeEnabled('mcode-server', {
      scope: 'project',
      enabled: false,
      projectDir: '/repo',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/hook-scopes/enabled',
      { method: 'PATCH', body: { scope: 'project', project_dir: '/repo', enabled: false } },
    )

    await native.nativeAddPluginMarketplace('mcode-server', {
      source: 'https://github.com/a/b',
      ref: 'main',
      autoUpdate: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugin-marketplaces',
      { method: 'POST', body: { source: 'https://github.com/a/b', ref: 'main', auto_update: true } },
    )

    requestMock.mockResolvedValue({ plugins: [] })
    await native.nativeListMarketplacePlugins('mcode-server', {
      keyword: 'git',
      limit: 10,
      marketplace: 'official',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/marketplace/plugins?limit=10&keyword=git&marketplace=official',
    )

    await native.nativeGetMarketplacePlugin('mcode-server', { name: 'acme', marketplace: 'official' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/marketplace/plugins/acme?marketplace=official',
    )

    await native.nativeGetMcpRuntimeTool('mcode-server', 'api-monitor', 'find')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/servers/api-monitor/tools/find',
    )

    requestMock.mockResolvedValue({ tools: [{ name: 'web_search' }] })
    await expect(native.nativeListMcpRuntimeNativeTools('mcode-server')).resolves.toEqual([
      { name: 'web_search' },
    ])
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/native-tools',
    )
  })

  it('adapts skill-evolve and agent create/update/assignments endpoints', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ history: [] })
    await native.nativeListSkillEvolveHistory('mcode-server', { skill: 's1', agent: 'coder', limit: 5 })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/history?skill=s1&agent=coder&limit=5',
    )

    await native.nativeRunSkillEvolveLifecycle('mcode-server', 'pause', { reason: 'x' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/lifecycle/pause',
      { method: 'POST', body: { reason: 'x' } },
    )

    await native.nativeListSkillEvolveProposals('mcode-server', {
      verdict: 'pending',
      skillRef: 's1',
      limit: 10,
      offset: 20,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/proposals?verdict=pending&skill_ref=s1&limit=10&offset=20',
    )

    await native.nativeGetSkillEvolveProposal('mcode-server', 'p1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/proposal/p1',
    )

    await native.nativeCancelSkillEvolveProposal('mcode-server', { proposalID: 'p1', reason: 'no' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/proposal/cancel',
      { method: 'POST', body: { proposal_id: 'p1', reason: 'no' } },
    )

    await native.nativeMarkSkillEvolveProposalActed('mcode-server', { proposalID: 'p1', skillRef: 's1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/proposal/mark-acted',
      { method: 'POST', body: { proposal_id: 'p1', skill_ref: 's1' } },
    )

    await native.nativeCreateSkillEvolveProposal('mcode-server', '{"a":1}')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/proposal',
      { method: 'POST', body: { body_json: '{"a":1}' } },
    )

    await native.nativeListSkillEvolveSignals('mcode-server', { agentName: 'coder', channel: 'cli' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/signals?agent_name=coder&channel=cli',
    )

    await native.nativeCancelSkillEvolveSignal('mcode-server', { signalID: 'sig1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill-evolve/signal/cancel',
      { method: 'POST', body: { signal_id: 'sig1' } },
    )

    for (const endpoint of ['signal', 'revert', 'scan-request', 'trigger'] as const) {
      await native.nativePostSkillEvolveBodyJSON('mcode-server', endpoint, '{"x":1}')
      expect(requestMock).toHaveBeenLastCalledWith(
        'mcode-server',
        `/minimax-desktop/api/v1/skill-evolve/${endpoint}`,
        { method: 'POST', body: { body_json: '{"x":1}' } },
      )
    }

    await native.nativeGetSkillEvolveUsage('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/skill-evolve/usage')

    await native.nativeCreateAgent('mcode-server', {
      name: 'coder',
      displayName: 'Coder',
      systemPrompt: 'be helpful',
      defaultWorkspaceDir: '/repo',
      definitionOnly: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/agent', {
      method: 'POST',
      body: {
        name: 'coder',
        display_name: 'Coder',
        system_prompt: 'be helpful',
        default_workspace_dir: '/repo',
        definition_only: true,
      },
    })

    await native.nativeUpdateAgent('mcode-server', { name: 'coder', description: 'updated' })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/agent', {
      method: 'PATCH',
      body: { name: 'coder', description: 'updated' },
    })

    await native.nativeListAgentAssignments('mcode-server', {
      name: 'coder',
      limit: 10,
      worklineID: 'w1',
      cursor: 'c1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/coder/assignments?limit=10&workline_id=w1&cursor=c1',
    )
  })

  it('manages hooks, projects, agent config and plugin marketplaces', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ hooks: [] })
    await native.nativeListHooks('mcode-server', { scope: 'project', projectDir: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/hooks?scope=project&project_dir=%2Frepo',
    )

    await native.nativeUpdateHook('mcode-server', {
      hookID: 'h1',
      scope: 'project',
      expectedRevision: 'r1',
      definition: { event: 'pre_tool' },
      projectDir: '/repo',
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/hooks/h1', {
      method: 'PUT',
      body: {
        scope: 'project',
        project_dir: '/repo',
        expected_revision: 'r1',
        definition: { event: 'pre_tool' },
      },
    })

    await native.nativeSetHookEnabled('mcode-server', {
      hookID: 'h1',
      scope: 'user',
      enabled: true,
      expectedRevision: 'r2',
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/hooks/h1/enabled', {
      method: 'PATCH',
      body: { scope: 'user', enabled: true, expected_revision: 'r2' },
    })

    await native.nativeCreateProject('mcode-server', {
      displayName: 'OCC',
      workspaceDir: '/repo',
      workspaceRoots: ['/repo'],
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/project', {
      method: 'POST',
      body: { display_name: 'OCC', workspace_dir: '/repo', workspace_roots: ['/repo'] },
    })

    await native.nativeSetProjectFlag('mcode-server', {
      project: { project_key: 'p1' },
      flag: 'pin',
      value: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/project/pin', {
      method: 'POST',
      body: { project: { project_key: 'p1' }, pinned: true },
    })

    await native.nativeSetProjectsOrder('mcode-server', [{ project_key: 'p1' }, { project_key: 'p2' }])
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/projects/order', {
      method: 'PUT',
      body: { projects: [{ project_key: 'p1' }, { project_key: 'p2' }] },
    })

    await native.nativeQueryProjectSidebar('mcode-server', { limit: 20, sessionLimit: 5, cursor: 'c1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/project/sidebar/query',
      { method: 'POST', body: { limit: 20, session_limit: 5, cursor: 'c1' } },
    )

    await native.nativeMoveProjectSidebar('mcode-server', {
      project: { project_key: 'p1' },
      after: { project_key: 'p2' },
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/project/sidebar/move',
      { method: 'POST', body: { project: { project_key: 'p1' }, after: { project_key: 'p2' } } },
    )

    await native.nativeGetAgentDetail('mcode-server', { name: 'coder', include: 'config' })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/agent/get', {
      method: 'POST',
      body: { name: 'coder', include: 'config' },
    })

    await native.nativeGetAgentConfig('mcode-server', 'coder')
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/agent/config/get', {
      method: 'POST',
      body: { name: 'coder' },
    })

    await native.nativeSaveAgentConfig('mcode-server', {
      name: 'coder',
      content: '---\nname: coder\n---',
      expectedRevision: 'r1',
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/agent/config', {
      method: 'PUT',
      body: { name: 'coder', content: '---\nname: coder\n---', expected_revision: 'r1' },
    })

    await native.nativeDeleteAgent('mcode-server', 'coder')
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/agent/delete', {
      method: 'POST',
      body: { name: 'coder' },
    })

    requestMock.mockResolvedValue({ marketplaces: [{ name: 'official' }] })
    await expect(native.nativeListPluginMarketplaces('mcode-server')).resolves.toEqual([{ name: 'official' }])
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/plugin-marketplaces')

    await native.nativeSetMarketplaceAutoUpdate('mcode-server', { name: 'official', autoUpdate: true })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugin-marketplaces/official/auto-update',
      { method: 'POST', body: { auto_update: true } },
    )

    await native.nativeRemovePluginMarketplace('mcode-server', 'official')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugin-marketplaces/official/remove',
      { method: 'POST', body: {} },
    )

    await native.nativeRefreshPluginMarketplaces('mcode-server', 'official')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugin-marketplaces/refresh',
      { method: 'POST', body: { marketplace_name: 'official' } },
    )
  })

  it('manages skills, project MCP approvals and plugin mutations', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ skill: {} })
    await native.nativeGetSkill('mcode-server', {
      skillName: 'agent-manage',
      agentName: 'coder',
      includeBody: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill/agent-manage?agent_name=coder&include_body=true',
    )

    await native.nativeGetSkillFiles('mcode-server', { skillName: 's1', locationUri: 'file:///x' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill/s1/files?location_uri=file%3A%2F%2F%2Fx',
    )

    await native.nativeGetSkillFile('mcode-server', { skillName: 's1', path: 'SKILL.md' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill/s1/file?path=SKILL.md',
    )

    await native.nativeSetSkillEnabled('mcode-server', { skillName: 's1', enabled: false, agentName: 'a' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/skill/s1/enabled?agent_name=a',
      { method: 'PATCH', body: { enabled: false } },
    )

    await native.nativeCreateSkill('mcode-server', {
      name: 'new-skill',
      description: 'desc',
      content: '# body',
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/skill', {
      method: 'POST',
      body: { name: 'new-skill', description: 'desc', content: '# body' },
    })

    await native.nativePreviewSkill('mcode-server', { url: 'https://x/repo', ref: 'main' })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/skill/preview', {
      method: 'POST',
      body: { url: 'https://x/repo', ref: 'main' },
    })

    await native.nativeInstallSkill('mcode-server', {
      url: 'https://x/repo',
      isFromGit: true,
      displayName: 'Repo',
    })
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/skill/install', {
      method: 'POST',
      body: { url: 'https://x/repo', is_from_git: true, display_name: 'Repo' },
    })

    requestMock.mockResolvedValue({ preview: {} })
    await native.nativeInspectProjectMcp('mcode-server', { workspaceRoot: '/repo', sessionId: 's1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/project?workspace_root=%2Frepo&session_id=s1',
    )

    await native.nativeApproveProjectMcpServer('mcode-server', {
      workspaceRoot: '/repo',
      serverName: 'fs',
      expectedEntryDigest: 'abc',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/project/approve',
      {
        method: 'POST',
        body: { workspace_root: '/repo', server_name: 'fs', expected_entry_digest: 'abc' },
      },
    )

    await native.nativeRevokeProjectMcpServer('mcode-server', {
      workspaceRoot: '/repo',
      serverName: 'fs',
      sessionId: 's1',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/project/revoke',
      { method: 'POST', body: { workspace_root: '/repo', server_name: 'fs', session_id: 's1' } },
    )

    await native.nativeGetMcpRuntimeServer('mcode-server', 'api-monitor')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/servers/api-monitor',
    )

    requestMock.mockResolvedValue({ tools: [{ name: 'ping' }] })
    await expect(native.nativeListMcpRuntimeTools('mcode-server', 'api-monitor')).resolves.toEqual([
      { name: 'ping' },
    ])
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/servers/api-monitor/tools',
    )

    await native.nativeGetMcpRuntimeAuthStatus('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/mcp/runtime/auth/status',
    )

    requestMock.mockResolvedValue({ ok: true })
    await native.nativeMutatePlugin('mcode-server', {
      name: 'acme',
      action: 'install',
      source: 'marketplace',
      marketplace: 'official',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugins/acme/install?source=marketplace&marketplace=official',
      { method: 'POST', body: {} },
    )

    await native.nativePreviewGithubPlugin('mcode-server', { url: 'https://github.com/a/b', readmeLocale: 'zh' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugins/github/preview',
      { method: 'POST', body: { url: 'https://github.com/a/b', readme_locale: 'zh' } },
    )

    await native.nativeImportGithubPlugin('mcode-server', { url: 'https://github.com/a/b' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/plugins/github/import',
      { method: 'POST', body: { source: { url: 'https://github.com/a/b' } } },
    )
  })

  it('manages model providers and model tests', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ providers: [] })
    await native.nativeListModelProviders('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/model-providers/list')

    await native.nativeListUserModelProviders('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/list',
    )

    await native.nativeListModelProviderPresets('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith('mcode-server', '/minimax-desktop/api/v1/model-providers/presets')

    await native.nativeGetMiniMaxApiKeyStatus('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/minimax-api-key/status',
    )

    await native.nativeUpsertMiniMaxApiKey('mcode-server', { apiKey: 'sk-1', saveAndUse: true })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/minimax-api-key/upsert',
      { method: 'POST', body: { api_key: 'sk-1', save_and_use: true } },
    )

    await native.nativeGetMinimaxModelSource('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/minimax-source',
    )

    await native.nativeSetMinimaxModelSource('mcode-server', 'token_plan')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/minimax-source',
      { method: 'POST', body: { source: 'token_plan' } },
    )

    await native.nativeRevealModelProviderApiKey('mcode-server', { providerID: 'p1', keyID: 'k1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/reveal-api-key',
      { method: 'POST', body: { provider_id: 'p1', key_id: 'k1' } },
    )

    await native.nativeCreateUserModelProvider('mcode-server', {
      name: 'Custom',
      baseURL: 'https://example.com/v1',
      apiKey: 'sk-2',
      apiFormat: 'openai-completions',
      models: [{ model_id: 'm1' }],
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/create',
      {
        method: 'POST',
        body: {
          name: 'Custom',
          base_url: 'https://example.com/v1',
          api_key: 'sk-2',
          api_format: 'openai-completions',
          models: [{ model_id: 'm1' }],
        },
      },
    )

    await native.nativeUpdateUserModelProvider('mcode-server', {
      providerID: 'custom:p1',
      enabled: false,
      removeHeaders: ['X-Old'],
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/custom%3Ap1/update',
      { method: 'POST', body: { enabled: false, remove_headers: ['X-Old'] } },
    )

    await native.nativeDuplicateUserModelProvider('mcode-server', { providerID: 'p1', name: 'Copy' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/duplicate',
      { method: 'POST', body: { name: 'Copy' } },
    )

    await native.nativeTestUserModelProvider('mcode-server', { providerID: 'p1', apiKey: 'sk' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/test',
      { method: 'POST', body: { api_key: 'sk' } },
    )

    await native.nativeTestUserModel('mcode-server', { providerID: 'p1', modelID: 'm 1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/models/m%201/test',
      { method: 'POST', body: {} },
    )

    await native.nativeDiscoverUserModels('mcode-server', 'p1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/models/discover',
    )

    await native.nativeUpdateUserModelParameters('mcode-server', {
      providerID: 'p1',
      modelID: 'm1',
      contextLimit: 128000,
      maxOutputTokens: 8192,
      expectedContextLimit: 100000,
      expectedMaxOutputTokens: 4096,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/models/m1/parameters/update',
      {
        method: 'POST',
        body: {
          context_limit: 128000,
          max_output_tokens: 8192,
          expected_context_limit: 100000,
          expected_max_output_tokens: 4096,
        },
      },
    )

    await native.nativeUpdateMinimaxModelContext('mcode-server', {
      modelID: 'M4',
      contextLimit: 200000,
      expectedContextLimit: 128000,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/minimax/models/M4/context/update',
      { method: 'POST', body: { context_limit: 200000, expected_context_limit: 128000 } },
    )

    await native.nativeDeleteUserModelProvider('mcode-server', 'p1')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/delete',
      { method: 'POST', body: {} },
    )

    await native.nativeUnrestUserModelApiKey('mcode-server', { providerID: 'p1', keyID: 'k1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/model-providers/user/p1/api-keys/k1/unrest',
      { method: 'POST', body: {} },
    )
  })

  it('reads git changes and performs git write actions', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValue({ changed_files: 1 })
    await native.nativeGetWorkspaceGitChanges('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/changes?workspace=%2Frepo',
    )

    await native.nativeGetWorkspaceGitBranchPicker('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/branch-picker?workspace=%2Frepo',
    )

    await native.nativeGetWorkspaceGitDefaultBranch('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/default-branch?workspace=%2Frepo',
    )

    await native.nativeProbeWorkspaceGit('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/probe?workspace=%2Frepo',
    )

    await native.nativeApplyWorkspaceGitChangeAction('mcode-server', {
      directory: '/repo',
      action: 'stage',
      scope: 'all',
      path: 'a.ts',
      originalPath: 'old.ts',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/change-action',
      {
        method: 'POST',
        body: {
          workspace: '/repo',
          action: 'stage',
          scope: 'all',
          path: 'a.ts',
          original_path: 'old.ts',
        },
      },
    )

    await native.nativeCommitWorkspaceGit('mcode-server', {
      directory: '/repo',
      message: 'feat: x',
      includeUnstaged: true,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/commit',
      { method: 'POST', body: { workspace: '/repo', message: 'feat: x', include_unstaged: true } },
    )

    await native.nativeCommitAndPushWorkspaceGit('mcode-server', {
      directory: '/repo',
      message: 'feat: y',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/commit-and-push',
      { method: 'POST', body: { workspace: '/repo', message: 'feat: y' } },
    )

    await native.nativePushWorkspaceGit('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/push',
      { method: 'POST', body: { workspace: '/repo' } },
    )

    await native.nativeCreateWorkspaceGitBranch('mcode-server', { directory: '/repo', branch: 'feat/x' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/create-branch',
      { method: 'POST', body: { workspace: '/repo', branch: 'feat/x' } },
    )

    await native.nativeCheckoutWorkspaceGitBranch('mcode-server', { directory: '/repo', branch: 'feat/x' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/checkout',
      { method: 'POST', body: { workspace: '/repo', branch: 'feat/x' } },
    )

    await native.nativeSuggestCommitMessage('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/commit-message',
      { method: 'POST', body: { workspace: '/repo' } },
    )

    await native.nativeInvalidateWorkspaceGitSnapshots('mcode-server', { directory: '/repo' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/invalidate',
      { method: 'POST', body: { workspace: '/repo' } },
    )

    await native.nativeInvalidateWorkspaceGitSnapshots('mcode-server')
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/git/invalidate-all',
      { method: 'POST', body: {} },
    )
  })

  it('replies to a questionnaire using cached step metadata', async () => {
    const { nativeListQuestionnaires, nativeReplyQuestionnaire } = await import('./native')
    requestMock.mockResolvedValueOnce({
      requests: [
        {
          id: 'q1',
          schemaVersion: 3,
          requester: { sessionId: 'mvs_1', agentName: 'worker' },
          steps: [
            {
              id: 'step_1',
              question: 'choose',
              header: 'c',
              selectionMode: 2,
              options: [{ id: 'opt_a', label: 'A' }, { id: 'opt_b', label: 'B' }],
            },
          ],
        },
      ],
    })
    await nativeListQuestionnaires('mcode-server')
    requestMock.mockReset()
    requestMock.mockResolvedValue({})
    await nativeReplyQuestionnaire('mcode-server', {
      requestId: 'q1',
      sessionID: 'mvs_1',
      answers: [['A', 'custom']],
      fields: [{ key: 'step_1', type: 'multiselect' }],
    })

    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/agent/worker/questionnaire/q1/reply',
      expect.objectContaining({
        body: expect.objectContaining({
          schema_version: 3,
          answers: [
            expect.objectContaining({
              step_id: 'step_1',
              selected_option_ids: ['opt_a'],
              other_text: 'custom',
              skipped: false,
            }),
          ],
        }),
      }),
    )
  })
})

describe('mcode runtime config bridge endpoints', () => {
  it('reads and updates runtime config through the occ bridge route', async () => {
    const { nativeGetMcodeRuntimeConfig, nativeSetMcodeRuntimeConfig } = await import('./native')
    requestMock.mockResolvedValueOnce({
      configPath: '/data/config.yaml',
      exists: true,
      subagentMaxConcurrentPerSession: null,
      effectiveSubagentMaxConcurrentPerSession: 4,
      compactionTriggerAt: null,
    })
    const current = await nativeGetMcodeRuntimeConfig('mcode-server')
    expect(requestMock).toHaveBeenCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/occ/runtime-config',
    )
    expect(current.effectiveSubagentMaxConcurrentPerSession).toBe(4)

    requestMock.mockResolvedValueOnce({
      configPath: '/data/config.yaml',
      exists: true,
      subagentMaxConcurrentPerSession: 8,
      effectiveSubagentMaxConcurrentPerSession: 8,
      compactionTriggerAt: 0.8,
    })
    const next = await nativeSetMcodeRuntimeConfig('mcode-server', {
      subagentMaxConcurrentPerSession: 8,
      compactionTriggerAt: 0.8,
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/occ/runtime-config',
      {
        method: 'PUT',
        body: { subagentMaxConcurrentPerSession: 8, compactionTriggerAt: 0.8 },
      },
    )
    expect(next.effectiveSubagentMaxConcurrentPerSession).toBe(8)
  })
})


describe('mcode IDE launch routes', () => {
  it('lists IDE apps and opens/reveals workspace files', async () => {
    const native = await import('./native')
    requestMock.mockResolvedValueOnce({
      apps: [
        { id: 'vscode', name: 'Visual Studio Code', family: 'vscode', available: true },
        { id: 'missing', name: 'Missing IDE', available: false },
      ],
    })
    await expect(native.nativeListIdeApps('mcode-server')).resolves.toEqual([
      { id: 'vscode', name: 'Visual Studio Code', family: 'vscode', available: true },
      { id: 'missing', name: 'Missing IDE', available: false },
    ])
    expect(requestMock).toHaveBeenCalledWith('mcode-server', '/minimax-desktop/api/v1/file/ide-apps')

    requestMock.mockReset().mockResolvedValue({})
    await native.nativeOpenWorkspaceFileInIde('mcode-server', {
      ideID: 'vscode',
      directory: '/repo',
      path: 'src/a.ts',
    })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/open-in-ide',
      { method: 'POST', body: { ide_id: 'vscode', workspace: '/repo', path: 'src/a.ts' } },
    )

    await native.nativeRevealWorkspaceFile('mcode-server', { directory: '/repo', path: 'src/a.ts' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/reveal',
      { method: 'POST', body: { workspace: '/repo', path: 'src/a.ts' } },
    )

    await native.nativeOpenWorkspaceFile('mcode-server', { directory: '/repo', path: 'src/a.ts' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'mcode-server',
      '/minimax-desktop/api/v1/file/open',
      { method: 'POST', body: { workspace: '/repo', path: 'src/a.ts' } },
    )
  })
})

