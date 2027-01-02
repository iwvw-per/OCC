import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerSessionConsumer, useGlobalEvents } from './useGlobalEvents'
import { messageStore } from '../store'
import { abortSession } from '../api'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

/** 测试用：把扁平目录列表归到活动服务器（mock 的 getActiveServerId 返回 'local'）。 */
function dirsFor(directories: string[], serverId = 'local'): Map<string, string[]> {
  return new Map([[serverId, directories]])
}

const {
  subscribeToEventsMock,
  getSessionStatusMock,
  getPendingPermissionsMock,
  getPendingQuestionsMock,
  getSessionMock,
  replyPermissionMock,
  childBelongsToSessionMock,
  getSessionInfoMock,
  getFocusedSessionIdMock,
  getSessionAndDescendantsMock,
  notificationPushMock,
  notificationToastMock,
  markSessionNotificationsReadMock,
  removeSessionNotificationsMock,
  playNotificationSoundDedupedMock,
  getSoundSnapshotMock,
  isSystemEnabledMock,
  activeSessionStoreMock,
  applyServerConnectedTimestampMock,
  getActiveServerIdMock,
  checkHealthMock,
  getServerMock,
  onServerChangeMock,
  autoApproveStoreMock,
  clearSessionRuntimeStateMock,
  clearPaneSessionMock,
  markIdleMock,
  refreshContextSnapshotMock,
} = vi.hoisted(() => ({
  subscribeToEventsMock: vi.fn(),
  getSessionStatusMock: vi.fn<(directory?: string) => Promise<Record<string, { type: string }>>>(() =>
    Promise.resolve({}),
  ),
  getPendingPermissionsMock: vi.fn(() =>
    Promise.resolve([] as Array<{ id: string; sessionID: string; permission: string; patterns?: string[] }>),
  ),
  getPendingQuestionsMock: vi.fn(() => Promise.resolve([])),
  getSessionMock: vi.fn((_sessionId: string) => Promise.resolve({ id: _sessionId, directory: '' })),
  replyPermissionMock: vi.fn(() => Promise.resolve()),
  childBelongsToSessionMock: vi.fn<(sessionId: string, rootSessionId: string) => boolean>(() => false),
  getSessionInfoMock: vi.fn<(sessionId: string) => unknown>(() => undefined),
  getFocusedSessionIdMock: vi.fn<() => string | null>(() => null),
  getSessionAndDescendantsMock: vi.fn((sessionId: string) => [sessionId]),
  notificationPushMock: vi.fn(),
  notificationToastMock: vi.fn(),
  markSessionNotificationsReadMock: vi.fn(),
  removeSessionNotificationsMock: vi.fn(),
  playNotificationSoundDedupedMock: vi.fn(),
  isSystemEnabledMock: vi.fn((type: string) => type !== 'permission'),
  applyServerConnectedTimestampMock: vi.fn(),
  getActiveServerIdMock: vi.fn(() => 'local'),
  getServerMock: vi.fn(() => ({ id: 'local', name: 'Local', url: 'http://localhost:4242' })),
  checkHealthMock: vi.fn(() => Promise.resolve({ status: 'online' })),
  onServerChangeMock: vi.fn((_listener: (serverId: string) => void) => vi.fn()),
  clearSessionRuntimeStateMock: vi.fn(),
  clearPaneSessionMock: vi.fn(),
  markIdleMock: vi.fn(),
  refreshContextSnapshotMock: vi.fn(),
  getSoundSnapshotMock: vi.fn(() => ({
    currentSessionEnabled: true,
  })),
  activeSessionStoreMock: {
    initialize: vi.fn(),
    initializePendingRequests: vi.fn(),
    mergeStatusRefresh: vi.fn(),
    mergePendingRequests: vi.fn(),
    setSessionMetaBulk: vi.fn(),
    setSessionMeta: vi.fn(),
    getSessionMeta: vi.fn((sessionId?: string) => ({
      title: sessionId || 'Child Session',
      directory: '/workspace' as string | undefined,
    })),
    addPendingRequest: vi.fn(),
    resolvePendingRequest: vi.fn(),
    updateStatus: vi.fn(() => true),
    removeSession: vi.fn(),
    replaceServerStatus: vi.fn(),
    getSnapshot: vi.fn(() => ({ statusMap: {} })),
    getBusySessionEntry: vi.fn(() => undefined as { source?: string } | undefined),
    touchSession: vi.fn(),
    setSessionIdleAt: vi.fn(),
  },
  autoApproveStoreMock: {
    fullAutoMode: 'off' as 'off' | 'session' | 'global',
    approvePendingOnFullAuto: false,
    subscribe: vi.fn((_listener: () => void) => vi.fn()),
    getPaneFullAutoMode: vi.fn((_paneId: string) => 'off' as 'off' | 'session' | 'global'),
    claimAutoReply: vi.fn((_requestId: string) => true),
    releaseAutoReply: vi.fn((_requestId: string) => undefined),
  },
}))

vi.mock('../api', () => ({
  subscribeToEvents: subscribeToEventsMock,
  subscribeToServerEvents: (_serverId: string, cb: unknown) => subscribeToEventsMock(cb),
  getSession: getSessionMock,
  getSessionStatus: getSessionStatusMock,
  getPendingPermissions: getPendingPermissionsMock,
  getPendingQuestions: getPendingQuestionsMock,
  invalidateSessionMetaCache: vi.fn(),
  abortSession: vi.fn(() => Promise.resolve(true)),
}))

vi.mock('../api/permission', () => ({
  replyPermission: replyPermissionMock,
}))

/**
 * `useGlobalEvents` 直接从 `../api/events` 取缺口订阅入口（不走 `../api` 的
 * 再导出），因此必须单独 mock，否则会拉起真实的 SSE 连接管理器。
 */
const { seqGapHandlers, ackSeqGapMock } = vi.hoisted(() => ({
  seqGapHandlers: new Set<(serverId: string, aggregateID: string) => void>(),
  ackSeqGapMock: vi.fn(),
}))
vi.mock('../api/events', () => ({
  onSeqGap: (fn: (serverId: string, aggregateID: string) => void) => {
    seqGapHandlers.add(fn)
    return () => seqGapHandlers.delete(fn)
  },
  ackSeqGap: ackSeqGapMock,
  subscribeToServerEvents: (_serverId: string, cb: unknown) => subscribeToEventsMock(cb),
}))

// 压缩完成会通知回填模块刷新上下文快照;这里只断言「被通知了」,
// 真实的重拉行为在 contextBackfill.test.ts 里单独覆盖。
vi.mock('../api/contextBackfill', () => ({
  backfillSessionUsage: vi.fn(),
  scheduleBackfillSessionUsage: vi.fn(),
  scheduleReconcileSessionUsage: vi.fn(),
  scheduleOutlineBackfill: vi.fn(),
  refreshContextSnapshot: refreshContextSnapshotMock,
  resetContextBackfill: vi.fn(),
}))

vi.mock('../store', () => ({
  messageStore: {
    handleMessageUpdated: vi.fn(),
    handlePartUpdated: vi.fn(),
    handlePartDelta: vi.fn(),
    handlePartRemoved: vi.fn(),
    handleSessionIdle: vi.fn(),
    handleSessionError: vi.fn(),
    markServerSessionsStale: vi.fn(),
    markSessionStale: vi.fn(),
    getAllSessionKeys: vi.fn(() => [] as string[]),
    getIsStreaming: vi.fn(() => false),
    hasUnsettledAssistant: vi.fn(() => false),
    settleByAuthoritativeIdle: vi.fn(() => false),
    recordCompactionResult: vi.fn(),
    upsertCompactionRow: vi.fn(),
    finishCompactionRow: vi.fn(),
    setCompactionRunning: vi.fn(),
    appendCompactionDelta: vi.fn(),
    upsertRemoteUserMessage: vi.fn(),
    promoteQueuedInboxMessage: vi.fn(),
    enqueueQueuedInbox: vi.fn(),
    removeQueuedInbox: vi.fn(),
    setQueuedInbox: vi.fn(),
    setCompactionBoundary: vi.fn(),
    clearCompactionBoundary: vi.fn(),
    getCompactionMarker: vi.fn(() => undefined),
    clearContextUsageSnapshot: vi.fn(),
    recordSessionUsage: vi.fn(),
    getSessionState: vi.fn(() => null),
    isLastTurnComplete: vi.fn(() => true),
    updateSessionMetadata: vi.fn(),
    removeMessage: vi.fn(),
  },
  childSessionStore: {
    belongsToSession: childBelongsToSessionMock,
    getSessionAndDescendants: getSessionAndDescendantsMock,
    getSessionInfo: getSessionInfoMock,
    markIdle: markIdleMock,
    markError: vi.fn(),
    registerChildSession: vi.fn(),
  },
  paneLayoutStore: {
    getFocusedSessionId: getFocusedSessionIdMock,
    clearSession: clearPaneSessionMock,
    closeSubtaskSession: vi.fn(),
    allLeaves: () => [],
    subscribe: () => () => {},
  },
  serverStore: {
    applyServerConnectedTimestamp: applyServerConnectedTimestampMock,
    getActiveServerId: getActiveServerIdMock,
    getServer: getServerMock,
    checkHealth: checkHealthMock,
    onServerChange: onServerChangeMock,
    // fetchAndInitialize 会先确认 API 版本；已连接场景一律视为 v1，
    // 保证数据拉取不排在探测之后
    getApiVersion: vi.fn(() => 'v1'),
    ensureApiVersion: vi.fn(() => Promise.resolve('v1' as const)),
    // collectActiveServerIds 遍历所有「已启用」服务器并订阅其变化
    getEnabledServers: () => [],
    subscribe: () => () => {},
  },
}))

const HARNESS = vi.hoisted(() => ({ mcodeServerId: '' }))
vi.mock('../api/harness/registry', async () => {
  const actual = await vi.importActual<typeof import('../api/harness/registry')>('../api/harness/registry')
  return {
    ...actual,
    getHarnessId: (serverId?: string) => {
      if (serverId && serverId === HARNESS.mcodeServerId) return 'mcode'
      return actual.getHarnessId(serverId)
    },
  }
})

const MCODE_STREAM = vi.hoisted(() => ({ active: false, recent: false, terminal: false }))
vi.mock('../api/harness/mcode/native', () => ({
  isMcodeLocalStreamActive: () => MCODE_STREAM.active,
  wasMcodeLocalStreamActiveRecently: () => MCODE_STREAM.recent,
  wasMcodeLocalStreamTerminalRecently: () => MCODE_STREAM.terminal,
}))

vi.mock('../store/activeSessionStore', () => ({
  activeSessionStore: activeSessionStoreMock,
}))

vi.mock('../store/notificationStore', () => ({
  notificationStore: {
    push: notificationPushMock,
    toast: notificationToastMock,
    markSessionNotificationsRead: markSessionNotificationsReadMock,
    removeSessionNotifications: removeSessionNotificationsMock,
  },
}))

vi.mock('../store/soundStore', () => ({
  soundStore: {
    getSnapshot: () => getSoundSnapshotMock(),
  },
}))

vi.mock('../store/notificationEventSettingsStore', () => ({
  notificationEventSettingsStore: {
    isSystemEnabled: (type: 'completed' | 'permission' | 'question' | 'error') => isSystemEnabledMock(type),
  },
}))

vi.mock('../utils/notificationSoundBridge', () => ({
  playNotificationSoundDeduped: playNotificationSoundDedupedMock,
}))

vi.mock('../utils/sessionLifecycle', () => ({
  clearSessionRuntimeState: (...args: unknown[]) => clearSessionRuntimeStateMock(...args),
}))

vi.mock('../store/autoApproveStore', () => ({
  autoApproveStore: autoApproveStoreMock,
}))

describe('useGlobalEvents', () => {
  beforeEach(() => {
    subscribeToEventsMock.mockReset()
    getSessionStatusMock.mockClear()
    getPendingPermissionsMock.mockClear()
    getPendingQuestionsMock.mockClear()
    getSessionMock.mockClear()
    replyPermissionMock.mockClear()
    childBelongsToSessionMock.mockReset()
    getSessionInfoMock.mockReset()
    getFocusedSessionIdMock.mockReset()
    getSessionAndDescendantsMock.mockReset()
    notificationPushMock.mockReset()
    notificationToastMock.mockReset()
    markSessionNotificationsReadMock.mockReset()
    removeSessionNotificationsMock.mockReset()
    playNotificationSoundDedupedMock.mockReset()
    getSoundSnapshotMock.mockReset()
    isSystemEnabledMock.mockReset()
    applyServerConnectedTimestampMock.mockReset()
    getActiveServerIdMock.mockReset()
    checkHealthMock.mockReset()
    onServerChangeMock.mockReset()
    clearSessionRuntimeStateMock.mockReset()
    clearPaneSessionMock.mockReset()
    autoApproveStoreMock.fullAutoMode = 'off'
    autoApproveStoreMock.approvePendingOnFullAuto = false
    autoApproveStoreMock.subscribe.mockReset()
    autoApproveStoreMock.getPaneFullAutoMode.mockReset()
    autoApproveStoreMock.claimAutoReply.mockReset()
    autoApproveStoreMock.releaseAutoReply.mockReset()
    HARNESS.mcodeServerId = ''
    MCODE_STREAM.active = false
    MCODE_STREAM.recent = false
    MCODE_STREAM.terminal = false
    Object.values(activeSessionStoreMock).forEach(value => {
      if (typeof value === 'function' && 'mockClear' in value) value.mockClear()
    })

    subscribeToEventsMock.mockImplementation(() => vi.fn())
    getSoundSnapshotMock.mockReturnValue({
      currentSessionEnabled: true,
    })
    isSystemEnabledMock.mockImplementation((type: string) => type !== 'permission')
    getActiveServerIdMock.mockReturnValue('local')
    checkHealthMock.mockResolvedValue({ status: 'online' })
    onServerChangeMock.mockReturnValue(vi.fn())
    getSessionAndDescendantsMock.mockImplementation((sessionId: string) => [sessionId])
    getSessionInfoMock.mockReturnValue(undefined)
    autoApproveStoreMock.subscribe.mockReturnValue(vi.fn())
    autoApproveStoreMock.getPaneFullAutoMode.mockReturnValue('off')
    autoApproveStoreMock.claimAutoReply.mockReturnValue(true)
    activeSessionStoreMock.getSessionMeta.mockReturnValue({ title: 'Child Session', directory: '/workspace' })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: {} })
  })

  it('setSessionMetaBulk does not stamp every running session with the same directory', async () => {
    // 回归：v2 的 /api/session/active 是全局接口、不接受 directory（permission
    // 列表同样）。旧实现按项目目录循环调用它，并把返回的每个会话都记成「当前
    // 目录」，最后一个目录覆盖全部 —— 别的项目里正在跑的会话被算到该项目上，
    // 折叠行一直转圈，展开却看不到在跑的会话。
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    // 只有 komidash 在跑
    getSessionStatusMock.mockResolvedValue({ ses_running: { type: 'busy' } })
    getPendingPermissionsMock.mockResolvedValue([])
    getPendingQuestionsMock.mockResolvedValue([])
    // meta 里还没有这个会话的目录（应用启动前就在跑）：必须回落到会话详情，
    // 而不是套用「当前正在查询的目录」。
    activeSessionStoreMock.getSessionMeta.mockReturnValue({ title: 'Running', directory: undefined })
    getSessionMock.mockResolvedValue({ id: 'ses_running', directory: '/repo/komidash' })

    renderHook(() => useGlobalEvents(dirsFor(['/repo/komidash', '/repo/cf-optimize-ip'])))

    await waitFor(() => expect(activeSessionStoreMock.setSessionMetaBulk).toHaveBeenCalled())

    const entries = activeSessionStoreMock.setSessionMetaBulk.mock.calls
      .flatMap((call: unknown[]) => call[0] as Array<{ sessionId: string; directory?: string }>)
      .filter(entry => entry.sessionId === 'local::ses_running')

    // 绝不能出现「同一个会话被打上多个目录」，否则最后一个目录会赢
    expect(new Set(entries.map(entry => entry.directory))).toEqual(new Set(['/repo/komidash']))
    // 而且全局状态只拉一次，不是每个目录各拉一次
    expect(getSessionStatusMock).toHaveBeenCalledTimes(1)
    expect(getSessionStatusMock).toHaveBeenCalledWith(undefined, 'local')
    expect(callbacks).toBeDefined()
  })

  it('stores server clock calibration when server.connected arrives', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onServerConnected?.({ timestamp: '2026-04-22T15:00:00.000Z' })

    expect(applyServerConnectedTimestampMock).toHaveBeenCalledWith('local', '2026-04-22T15:00:00.000Z')
  })

  it('refreshes active server health on mount', async () => {
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(checkHealthMock).toHaveBeenCalledWith('local'))
  })

  it('refreshes health for the selected server when active server changes', async () => {
    let onServerChange: ((serverId: string) => void) | undefined
    onServerChangeMock.mockImplementation(listener => {
      onServerChange = listener
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(onServerChange).toBeDefined())
    checkHealthMock.mockClear()

    onServerChange!('remote')

    expect(checkHealthMock).toHaveBeenCalledWith('remote')
  })

  it('refreshes active server health when SSE reconnects', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    checkHealthMock.mockClear()

    callbacks!.onReconnected?.('network')

    expect(checkHealthMock).toHaveBeenCalledWith('local')
  })

  it('clears runtime state and panes when a session is deleted', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionAndDescendantsMock.mockReturnValue(['local::deleted-session', 'local::child-session'])

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionDeleted?.('deleted-session')

    expect(clearSessionRuntimeStateMock).toHaveBeenCalledWith('local::deleted-session')
    expect(clearPaneSessionMock).toHaveBeenCalledWith('local::deleted-session')
    expect(clearPaneSessionMock).toHaveBeenCalledWith('local::child-session')
  })

  it('clears active state and notifications when a session is archived by another client', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionUpdated?.({
      id: 'archived-session',
      time: { archived: Date.now() },
    } as never)

    // 归档后会话不再出现在侧栏：活跃条目与通知都要清掉，否则项目行/会话行
    // 会残留「运行中」标识或未读点。
    expect(activeSessionStoreMock.removeSession).toHaveBeenCalledWith('local::archived-session')
    expect(removeSessionNotificationsMock).toHaveBeenCalledWith('local::archived-session')
  })

  it('toasts when a manual compaction fails (e.g. nothing to compact)', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'failed',
      reason: 'manual',
      error: 'Nothing to compact yet',
    })

    // 用户手动 /compact 后必须得到反馈，否则会以为功能失效
    expect(notificationToastMock).toHaveBeenCalledWith('error', expect.any(String), 'Nothing to compact yet')
    expect(messageStore.markServerSessionsStale).not.toHaveBeenCalled()
  })

  it('does nothing when a server-initiated (auto) compaction starts', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(abortSession).mockClear()

    // 服务端自动压缩触发时,往往还有一轮正在跑。客户端一旦 interrupt,
    // 打断的不只是那一轮,还会把刚入队的压缩一起打断(→ compaction.failed/aborted)。
    activeSessionStoreMock.getSnapshot.mockReturnValue({
      statusMap: { 'local::ses_1': { type: 'busy' } },
    } as never)

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'started', reason: 'auto' })

    expect(vi.mocked(abortSession)).not.toHaveBeenCalled()
    expect(activeSessionStoreMock.updateStatus).not.toHaveBeenCalled()
    expect(messageStore.recordCompactionResult).not.toHaveBeenCalled()
  })
it('does not re-interrupt a manual compaction it just started (regression)', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(abortSession).mockClear()
    vi.mocked(messageStore.setCompactionRunning).mockClear()
    vi.mocked(messageStore.recordCompactionResult).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'started', reason: 'manual' })

    // 不 interrupt、不置 idle、不提前推进分隔条 —— 只标「正在压缩」
    expect(vi.mocked(abortSession)).not.toHaveBeenCalled()
    expect(activeSessionStoreMock.updateStatus).not.toHaveBeenCalled()
    expect(messageStore.recordCompactionResult).not.toHaveBeenCalled()
    expect(messageStore.setCompactionRunning).toHaveBeenCalledWith('local::ses_1', true)
  })

it('derives one stable compaction row id across started paths (no duplicate rows)', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.upsertCompactionRow).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // 手动:以 inputID(= 压缩消息 id)为行 id
    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'started', reason: 'manual', inputID: 'msg_c' })
    expect(messageStore.upsertCompactionRow).toHaveBeenLastCalledWith(
      'local::ses_1',
      expect.objectContaining({ id: 'msg_c', status: 'running' }),
    )
    // 自动:started 不带 inputID,由事件 id 换前缀算出与消息列表一致的 id
    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'started', reason: 'auto', eventID: 'evt_abc' })
    expect(messageStore.upsertCompactionRow).toHaveBeenLastCalledWith(
      'local::ses_1',
      expect.objectContaining({ id: 'msg_abc', status: 'running' }),
    )
  })

it('sets the compaction boundary for auto compactions from the event id', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.setCompactionBoundary).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // 自动压缩的 started 不带 inputID,只能由事件 id 换前缀推导;不落边界的话
    // 压缩期间圆环会一直停在压缩前的高水位。
    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'started', reason: 'auto', eventID: 'evt_abc' })
    expect(messageStore.setCompactionBoundary).toHaveBeenCalledWith('local::ses_1', 'msg_abc')
  })

it('does not idle or finalize a streaming turn when a manual compaction starts (A)', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    activeSessionStoreMock.getSnapshot.mockReturnValue({
      statusMap: { 'local::ses_1': { type: 'busy' } },
    } as never)
    // 该会话确有一轮正在流式输出:压缩开始不得把它定稿/置 idle
    vi.mocked(messageStore.getIsStreaming).mockReturnValueOnce(true)
    vi.mocked(messageStore.setCompactionRunning).mockClear()
    vi.mocked(messageStore.recordCompactionResult).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'started', reason: 'manual' })

    expect(activeSessionStoreMock.updateStatus).not.toHaveBeenCalled()
    expect(messageStore.handleSessionIdle).not.toHaveBeenCalled()
    // 关键回归:开始压缩时**不能**推进 compactedAt(否则界面直接显示「历史已压缩」)
    expect(messageStore.recordCompactionResult).not.toHaveBeenCalled()
    expect(messageStore.setCompactionRunning).toHaveBeenCalledWith('local::ses_1', true)
  })

  it('clears the compacting indicator when a manual compaction completes', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.setCompactionRunning).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'completed', reason: 'manual' })

    expect(messageStore.setCompactionRunning).toHaveBeenCalledWith('local::ses_1', false)
  })

  it('clears the compacting indicator when a compaction fails', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.setCompactionRunning).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'failed', reason: 'manual', error: 'x' })

    expect(messageStore.setCompactionRunning).toHaveBeenCalledWith('local::ses_1', false)
  })

  it('压缩 started 带 inputID 时落下边界;失败时撤掉边界', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.setCompactionBoundary).mockClear()
    vi.mocked(messageStore.clearCompactionBoundary).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'started',
      reason: 'manual',
      inputID: 'msg_c',
    })
    expect(messageStore.setCompactionBoundary).toHaveBeenCalledWith('local::ses_1', 'msg_c')

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'failed', reason: 'manual', error: 'x' })
    expect(messageStore.clearCompactionBoundary).toHaveBeenCalledWith('local::ses_1')
  })

  it('入队/投递:排队项随 enqueued 登记、delivered 摘除', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.enqueueQueuedInbox).mockClear()
    vi.mocked(messageStore.removeQueuedInbox).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onInboxEnqueued?.({ sessionID: 'ses_1', inboxID: 'msg_q', created: 123, text: 'hi' })
    expect(messageStore.enqueueQueuedInbox).toHaveBeenCalledWith('local::ses_1', {
      id: 'msg_q',
      text: 'hi',
      createdAt: 123,
    })

    callbacks!.onInboxDelivered?.({ sessionID: 'ses_1', inboxID: 'msg_q' })
    expect(messageStore.removeQueuedInbox).toHaveBeenCalledWith('local::ses_1', 'msg_q')
  })

  it('排队消息只进「排队中」条，不提前写进聊天流；投递时才落成消息', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.enqueueQueuedInbox).mockClear()
    vi.mocked(messageStore.upsertRemoteUserMessage).mockClear()
    vi.mocked(messageStore.promoteQueuedInboxMessage).mockClear()
    vi.mocked(messageStore.removeQueuedInbox).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onInboxEnqueued?.({
      sessionID: 'ses_1',
      inboxID: 'msg_q',
      created: 123,
      text: '排队内容',
      delivery: 'queue',
    })
    expect(messageStore.enqueueQueuedInbox).toHaveBeenCalledWith('local::ses_1', {
      id: 'msg_q',
      text: '排队内容',
      createdAt: 123,
    })
    expect(messageStore.upsertRemoteUserMessage).not.toHaveBeenCalled()

    callbacks!.onInboxDelivered?.({ sessionID: 'ses_1', inboxID: 'msg_q', materialize: true })
    expect(messageStore.promoteQueuedInboxMessage).toHaveBeenCalledWith('local::ses_1', 'msg_q')
    expect(messageStore.removeQueuedInbox).toHaveBeenCalledWith('local::ses_1', 'msg_q')
  })

  it('mcode 投递以乐观占位落成消息，等 canonical 用户消息按文本认领', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.promoteQueuedInboxMessage).mockClear()
    vi.mocked(messageStore.removeQueuedInbox).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onInboxDelivered?.({
      sessionID: 'ses_1',
      inboxID: 'msg_q',
      materialize: true,
      optimistic: true,
    })
    expect(messageStore.promoteQueuedInboxMessage).toHaveBeenCalledWith('local::ses_1', 'msg_q', {
      optimistic: true,
    })
    expect(messageStore.removeQueuedInbox).toHaveBeenCalledWith('local::ses_1', 'msg_q')
  })

  it('compaction.delta 走 appendCompactionDelta(压缩摘要实时反馈)', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.appendCompactionDelta).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompactionDelta?.({ sessionID: 'ses_1', text: '## Objective' })

    expect(messageStore.appendCompactionDelta).toHaveBeenCalledWith('local::ses_1', '## Objective')
  })

  it('invalidates cached messages when a manual compaction succeeds', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({ sessionID: 'ses_1', status: 'completed', reason: 'manual' })

    // 压缩改写了历史，必须重拉，否则看不到压缩后的内容
    expect(messageStore.markServerSessionsStale).toHaveBeenCalled()
  })

  it('records the post-compaction context size before invalidating messages', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // v2 压缩事件的 tokens 是**压缩前**用量，不能拿来显示压缩后的占用；
    // 真实构成是摘要 + 保留的近期消息（summaryChars / recentChars）。
    const tokens = { input: 342_383, output: 2443, reasoning: 0, cache: { read: 577_024, write: 0 } }
    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'completed',
      reason: 'manual',
      tokens,
      cost: 0.02,
      summaryChars: 5442,
      recentChars: 92_322,
      time: 1_700_000_000_000,
    })

    expect(messageStore.recordCompactionResult).toHaveBeenCalledWith(
      expect.stringContaining('ses_1'),
      expect.objectContaining({
        summaryChars: 5442,
        recentChars: 92_322,
        at: 1_700_000_000_000,
      }),
    )
    // 关键：不能把压缩前的 tokens 当成压缩后的占用写进去
    expect(messageStore.recordCompactionResult).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tokens }),
    )
    expect(messageStore.markServerSessionsStale).toHaveBeenCalled()
  })

  it('passes the retained boundary (keepID) to the store', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // 完成事件顶层 metadata.keepID → payload.keepID;分隔条靠它定位,
    // 不能用压缩记录自身 id(那是最新 id,会把分隔条顶到对话末尾)。
    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'completed',
      reason: 'manual',
      keepID: 'msg_retained_first',
      time: 1_700_000_000_000,
    })

    expect(messageStore.recordCompactionResult).toHaveBeenCalledWith(
      expect.stringContaining('ses_1'),
      expect.objectContaining({ keepID: 'msg_retained_first' }),
    )
  })

  it('uses the compaction message id (not the retained tail start) as the staleness boundary', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.setCompactionBoundary).mockClear()
    refreshContextSnapshotMock.mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // 完成事件同时带 inputID(压缩消息 id)与 tailStartID(保留窗口起点)。
    // 保留窗口起点比窗口内「压缩前」的消息还早(实测 keepID < 压缩前最后一条
    // assistant),用它当边界,那些用量已失效的实测值就判不出「早于压缩」,
    // 圆环会一直钉在压缩前的高水位。
    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'completed',
      reason: 'manual',
      inputID: 'msg_compaction',
      tailStartID: 'msg_retained_first',
      keepID: 'msg_retained_first',
      time: 1_700_000_000_000,
    })

    expect(messageStore.setCompactionBoundary).toHaveBeenCalledWith('local::ses_1', 'msg_compaction')
    // 压缩改写了上下文:旧占用快照必须作废并重补
    expect(refreshContextSnapshotMock).toHaveBeenCalledWith('local::ses_1')
  })

  it('falls back to the retained tail start when the completion carries no compaction message id', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    vi.mocked(messageStore.setCompactionBoundary).mockClear()

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'completed',
      reason: 'manual',
      tailStartID: 'msg_tail',
      time: 1_700_000_000_000,
    })

    expect(messageStore.setCompactionBoundary).toHaveBeenCalledWith('local::ses_1', 'msg_tail')
  })

  it('does not write a zero-size marker when the event carries no sizes', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // message.part.updated 的 compaction part 只带 tail_start_id，没有摘要规模。
    // 若写成 {summaryChars:0, recentChars:0}，圆环会被误算成 0。
    callbacks!.onSessionCompacted?.({
      sessionID: 'ses_1',
      status: 'completed',
      reason: 'manual',
      tailStartID: 'msg_tail',
      time: 1_700_000_000_000,
    })

    const lastCall = vi.mocked(messageStore.recordCompactionResult).mock.calls.at(-1) as
      | [unknown, Record<string, unknown>]
      | undefined
    expect(lastCall).toBeDefined()
    const options = lastCall![1]
    expect(options.summaryChars).toBeUndefined()
    expect(options.recentChars).toBeUndefined()
    // 分隔条仍要前移
    expect(options.at).toBe(1_700_000_000_000)
  })

  it('records session cumulative usage from session.usage.updated', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    const tokens = { input: 5000, output: 900, reasoning: 100, cache: { read: 300, write: 20 } }
    callbacks!.onSessionUsageUpdated?.({ sessionID: 'ses_1', tokens, cost: 1.25 })

    // 压缩裁掉旧轮次后，按可见消息汇总会变小；这份是服务端累计口径
    expect(messageStore.recordSessionUsage).toHaveBeenCalledWith(expect.stringContaining('ses_1'), tokens, 1.25)
  })

  it('reconciles full server status when SSE reconnects to drop stale busy entries', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionStatusMock.mockResolvedValue({})

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onReconnected?.('network')

    // 重连必须做一次整台替换：断连期间漏掉的 idle/归档事件靠 merge 清不掉，
    // 会让侧栏项目行/会话行一直显示运行中。
    await waitFor(() => {
      expect(activeSessionStoreMock.replaceServerStatus).toHaveBeenCalledWith('local', {})
    })
    // 回归:对账必须取**新鲜**快照(绕过 microCache)。缓存有 1.5s 陈旧窗口,
    // 会让「本轮刚开始」被误判为已结束(见 settleByAuthoritativeIdle 的时间守卫)。
    expect(getSessionStatusMock).toHaveBeenCalledWith(undefined, 'local', { fresh: true })
  })

  it('reconcile drops /session/active entries already settled by an authoritative idle', async () => {
    // 回归:周期性对账(以及重连)无条件采信 /api/session/active,会把一条已结束、
    // 却被该接口残留成 running 的会话**每 60s 重新加回** busy 集合 —— 折叠的项目行
    // 于是永久转圈,而会话其实早就结束了(刷新后 fetchActiveScopeData 会过滤掉它,
    // 所以表现为「不刷新一直转圈,刷新就好」)。
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionStatusMock.mockResolvedValue({ ses_done: { type: 'busy' } })
    // 该会话已收到过权威 idle(记录在案),且本地已加载消息(最近一条 created=4000):
    // idleAt=5000 不早于它 → 是残留。
    activeSessionStoreMock.getSessionMeta.mockImplementation((sessionId?: string) => ({
      title: 'Done',
      directory: '/workspace',
      idleAt: sessionId === 'local::ses_done' ? 5000 : undefined,
    }))
    vi.mocked(messageStore.getSessionState).mockImplementation((key: string) =>
      key === 'local::ses_done' ? ({ messages: [{ info: { time: { created: 4000 } } }] } as never) : undefined,
    )

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onReconnected?.('network')

    await waitFor(() => {
      expect(activeSessionStoreMock.replaceServerStatus).toHaveBeenCalledWith('local', {})
    })
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)
  })

  it('reconcile keeps a running session whose idle record cannot be corroborated (no local messages)', async () => {
    // 回归(OCR 评审):后台会话只经 /active 轮询暴露、本地未加载消息时 latestMessageAt=0,
    // 若不设前提,任何 idleAt 都会命中残留判据,把「另一台设备新起的一轮」静默丢弃
    // (折叠行看不到运行)。无可比对基准时不下结论 → 保留为运行中。
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionStatusMock.mockResolvedValue({ ses_bg: { type: 'busy' } })
    activeSessionStoreMock.getSessionMeta.mockImplementation((sessionId?: string) => ({
      title: 'Bg',
      directory: '/workspace',
      idleAt: sessionId === 'local::ses_bg' ? 5000 : undefined,
    }))
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onReconnected?.('network')

    await waitFor(() => {
      expect(activeSessionStoreMock.replaceServerStatus).toHaveBeenCalledWith('local', {
        'local::ses_bg': { type: 'busy' },
      })
    })
  })

  it('reconcile keeps genuinely running sessions with no idle record', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionStatusMock.mockResolvedValue({ ses_live: { type: 'busy' } })
    activeSessionStoreMock.getSessionMeta.mockReturnValue({ title: 'Live', directory: '/workspace' })

    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onReconnected?.('network')

    await waitFor(() => {
      expect(activeSessionStoreMock.replaceServerStatus).toHaveBeenCalledWith('local', {
        'local::ses_live': { type: 'busy' },
      })
    })
  })

  it('ignores stale initialization responses after directories change', async () => {
    const statusDeferreds: Array<ReturnType<typeof createDeferred<Record<string, { type: string }>>>> = []
    getPendingPermissionsMock.mockResolvedValue([])
    getPendingQuestionsMock.mockResolvedValue([])
    getSessionStatusMock.mockImplementation(() => {
      const deferred = createDeferred<Record<string, { type: string }>>()
      statusDeferreds.push(deferred)
      return deferred.promise
    })

    const { rerender } = renderHook(({ directories }) => useGlobalEvents(directories), {
      initialProps: { directories: dirsFor(['/one']) },
    })

    await waitFor(() => expect(getSessionStatusMock).toHaveBeenCalledWith(undefined, 'local'))

    rerender({ directories: dirsFor(['/two']) })

    await waitFor(() => expect(statusDeferreds.length).toBe(2))

    statusDeferreds[1]?.resolve({ 'new-session': { type: 'busy' } })

    await waitFor(() => {
      expect(activeSessionStoreMock.mergeStatusRefresh).toHaveBeenCalledTimes(1)
      expect(activeSessionStoreMock.mergeStatusRefresh).toHaveBeenCalledWith({ 'local::new-session': { type: 'busy' } })
    })

    statusDeferreds[0]?.resolve({ 'old-session': { type: 'idle' } })
    await Promise.resolve()
    await Promise.resolve()

    expect(activeSessionStoreMock.mergeStatusRefresh).toHaveBeenCalledTimes(1)
    expect(activeSessionStoreMock.mergeStatusRefresh).not.toHaveBeenCalledWith({
      'local::old-session': { type: 'idle' },
    })
  })

  it('replays pending requests that arrive while initialization is in flight', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    const statusDeferred = createDeferred<Record<string, { type: string }>>()

    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionStatusMock.mockImplementation(() => statusDeferred.promise)
    getPendingPermissionsMock.mockResolvedValue([])
    getPendingQuestionsMock.mockResolvedValue([])

    renderHook(() => useGlobalEvents(dirsFor(['/workspace'])))

    await waitFor(() => expect(getSessionStatusMock).toHaveBeenCalledWith(undefined, 'local'))
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-1',
      sessionID: 'child-session',
      permission: 'edit',
      patterns: ['src/app.tsx'],
    } as never)

    statusDeferred.resolve({})

    await waitFor(() => expect(activeSessionStoreMock.initializePendingRequests).toHaveBeenCalled())

    expect(activeSessionStoreMock.addPendingRequest).toHaveBeenNthCalledWith(
      1,
      'perm-1',
      'local::child-session',
      'permission',
      'edit: src/app.tsx',
    )
    expect(activeSessionStoreMock.addPendingRequest).toHaveBeenNthCalledWith(
      2,
      'perm-1',
      'local::child-session',
      'permission',
      'edit: src/app.tsx',
    )
  })

  it('keeps replaying pending requests across overlapping initialization fetches', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    const statusDeferreds: Array<ReturnType<typeof createDeferred<Record<string, { type: string }>>>> = []

    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    activeSessionStoreMock.getSessionMeta.mockImplementation((sessionId?: string) => {
      if (sessionId === 'local::child-session') return { title: 'Child Session', directory: '/one' }
      if (sessionId === 'local::question-session') return { title: 'Question Session', directory: '/two' }
      return { title: 'Session', directory: '/workspace' }
    })
    getSessionStatusMock.mockImplementation(() => {
      const deferred = createDeferred<Record<string, { type: string }>>()
      statusDeferreds.push(deferred)
      return deferred.promise
    })
    getPendingPermissionsMock.mockResolvedValue([])
    getPendingQuestionsMock.mockResolvedValue([])

    const { rerender } = renderHook(({ directories }) => useGlobalEvents(directories), {
      initialProps: { directories: dirsFor(['/one']) },
    })

    await waitFor(() => expect(getSessionStatusMock).toHaveBeenCalledWith(undefined, 'local'))
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-1',
      sessionID: 'child-session',
      permission: 'edit',
      patterns: ['src/app.tsx'],
    } as never)

    rerender({ directories: dirsFor(['/two']) })

    await waitFor(() => expect(statusDeferreds.length).toBe(2))

    callbacks!.onQuestionAsked?.({
      id: 'question-1',
      sessionID: 'question-session',
      questions: [{ header: 'Need input' }],
    } as never)

    statusDeferreds[1]?.resolve({})

    await waitFor(() => expect(activeSessionStoreMock.mergePendingRequests).toHaveBeenCalledTimes(1))

    expect(activeSessionStoreMock.addPendingRequest.mock.calls.filter(call => call[0] === 'perm-1')).toHaveLength(1)
    expect(activeSessionStoreMock.addPendingRequest.mock.calls.filter(call => call[0] === 'question-1')).toHaveLength(2)
  })

  it('does not play current-session sound for child session events when parent session is focused', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::parent-session')
    childBelongsToSessionMock.mockImplementation((sessionId: string, rootSessionId: string) => {
      return sessionId === 'local::child-session' && rootSessionId === 'local::parent-session'
    })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-1',
      sessionID: 'child-session',
      permission: 'bash',
      patterns: [],
    })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).not.toHaveBeenCalled()
  })

  it('keeps later pending question requests for the same session after one reply arrives', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    const consumerAskedMock = vi.fn()
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onQuestionAsked?.({
      id: 'question-1',
      sessionID: 'child-session',
      questions: [{ header: 'First question' }],
    })
    callbacks!.onQuestionAsked?.({
      id: 'question-2',
      sessionID: 'child-session',
      questions: [{ header: 'Second question' }],
    })

    expect(consumerAskedMock).not.toHaveBeenCalled()

    callbacks!.onQuestionReplied?.({
      sessionID: 'child-session',
      requestID: 'question-1',
    })

    getFocusedSessionIdMock.mockReturnValue('local::parent-session')
    childBelongsToSessionMock.mockImplementation((sessionId: string, rootSessionId: string) => {
      return sessionId === 'local::child-session' && rootSessionId === 'local::parent-session'
    })

    const unregister = registerSessionConsumer('pane-1', 'local::parent-session', {
      onQuestionAsked: consumerAskedMock,
    })

    callbacks!.onSessionCreated?.({
      id: 'child-session',
      parentID: 'parent-session',
      title: 'Child Session',
      directory: '/workspace',
    } as never)

    expect(consumerAskedMock).toHaveBeenCalledTimes(1)
    expect(consumerAskedMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'question-2', sessionID: 'local::child-session' }),
    )

    unregister()
  })

  it('approves already waiting permissions when global full auto pending sweep is enabled', async () => {
    const consumerRepliedMock = vi.fn()
    const unregister = registerSessionConsumer('pane-global', 'local::background-session', {
      onPermissionReplied: consumerRepliedMock,
    })
    autoApproveStoreMock.fullAutoMode = 'global'
    autoApproveStoreMock.approvePendingOnFullAuto = true
    getPendingPermissionsMock.mockResolvedValue([
      {
        id: 'perm-global',
        sessionID: 'background-session',
        permission: 'bash',
        patterns: ['npm test'],
      },
    ])
    activeSessionStoreMock.getSessionMeta.mockReturnValue({ title: 'Background', directory: '/workspace' })

    renderHook(() => useGlobalEvents(dirsFor(['/workspace'])))

    await waitFor(() => {
      expect(replyPermissionMock).toHaveBeenCalledWith(
        'perm-global',
        'once',
        undefined,
        '/workspace',
        'background-session',
        'local',
      )
    })
    expect(autoApproveStoreMock.claimAutoReply).toHaveBeenCalledWith('perm-global')
    await waitFor(() => {
      expect(consumerRepliedMock).toHaveBeenCalledWith({
        sessionID: 'local::background-session',
        requestID: 'perm-global',
      })
    })
    expect(activeSessionStoreMock.resolvePendingRequest).toHaveBeenCalledWith('perm-global')

    unregister()
  })

  it('broadcasts permission replied events to consumers even when the current session does not match', async () => {
    const consumerRepliedMock = vi.fn()
    const unregister = registerSessionConsumer('pane-mismatch', 'local::other-session', {
      onPermissionReplied: consumerRepliedMock,
    })
    autoApproveStoreMock.fullAutoMode = 'global'
    autoApproveStoreMock.approvePendingOnFullAuto = true
    getPendingPermissionsMock.mockResolvedValue([
      {
        id: 'perm-mismatch',
        sessionID: 'background-session',
        permission: 'bash',
        patterns: ['npm test'],
      },
    ])
    activeSessionStoreMock.getSessionMeta.mockReturnValue({ title: 'Background', directory: '/workspace' })

    renderHook(() => useGlobalEvents(dirsFor(['/workspace'])))

    await waitFor(() => {
      expect(replyPermissionMock).toHaveBeenCalledWith(
        'perm-mismatch',
        'once',
        undefined,
        '/workspace',
        'background-session',
        'local',
      )
    })
    await waitFor(() => {
      expect(consumerRepliedMock).toHaveBeenCalledWith({
        sessionID: 'local::background-session',
        requestID: 'perm-mismatch',
      })
    })

    unregister()
  })

  it('does not approve already waiting permissions when the pending sweep is disabled', async () => {
    autoApproveStoreMock.fullAutoMode = 'global'
    autoApproveStoreMock.approvePendingOnFullAuto = false
    getPendingPermissionsMock.mockResolvedValue([
      {
        id: 'perm-global',
        sessionID: 'background-session',
        permission: 'bash',
        patterns: ['npm test'],
      },
    ])

    renderHook(() => useGlobalEvents(dirsFor(['/workspace'])))

    await waitFor(() => expect(getPendingPermissionsMock).toHaveBeenCalled())
    expect(replyPermissionMock).not.toHaveBeenCalled()
  })

  it('still plays current-session sound for the directly focused session', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::child-session')

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-2',
      sessionID: 'child-session',
      permission: 'bash',
      patterns: [],
    })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).toHaveBeenCalledWith('permission')
  })

  it('still plays current-session sound when the matching system notification toggle is disabled', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::child-session')
    isSystemEnabledMock.mockImplementation(type => type !== 'permission')

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-sound',
      sessionID: 'child-session',
      permission: 'bash',
      patterns: [],
    })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).toHaveBeenCalledWith('permission')
  })

  it('does not play permission sound for a session full-auto pane', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::child-session')
    autoApproveStoreMock.getPaneFullAutoMode.mockImplementation(paneId => (paneId === 'test-pane' ? 'session' : 'off'))
    const unregister = registerSessionConsumer('test-pane', 'local::child-session', {})

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-session-auto',
      sessionID: 'child-session',
      permission: 'bash',
      patterns: [],
    })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).not.toHaveBeenCalled()

    unregister()
  })

  it('does not play permission sound for a child session of a session full-auto pane', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    childBelongsToSessionMock.mockImplementation((sessionId, rootSessionId) => {
      return sessionId === 'local::child-session' && rootSessionId === 'local::parent-session'
    })
    getFocusedSessionIdMock.mockReturnValue('local::child-session')
    autoApproveStoreMock.getPaneFullAutoMode.mockImplementation(paneId => (paneId === 'test-pane' ? 'session' : 'off'))
    const unregister = registerSessionConsumer('test-pane', 'local::parent-session', {})

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-child-session-auto',
      sessionID: 'child-session',
      permission: 'bash',
      patterns: [],
    })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).not.toHaveBeenCalled()

    unregister()
  })

  it('still plays permission sound for another pane without session full auto', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::other-session')
    autoApproveStoreMock.getPaneFullAutoMode.mockImplementation(paneId => (paneId === 'auto-pane' ? 'session' : 'off'))
    const unregisterAutoPane = registerSessionConsumer('auto-pane', 'local::auto-session', {})
    const unregisterOtherPane = registerSessionConsumer('other-pane', 'local::other-session', {})

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onPermissionAsked?.({
      id: 'perm-other-pane',
      sessionID: 'other-session',
      permission: 'bash',
      patterns: [],
    })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).toHaveBeenCalledWith('permission')

    unregisterAutoPane()
    unregisterOtherPane()
  })

  it.each([
    {
      disabledType: 'permission',
      trigger: 'onPermissionAsked',
      payload: { id: 'perm-3', sessionID: 'background-session', permission: 'bash', patterns: [] },
    },
    {
      disabledType: 'question',
      trigger: 'onQuestionAsked',
      payload: {
        id: 'question-3',
        sessionID: 'background-session',
        questions: [{ header: 'Need input' }],
      },
    },
    {
      disabledType: 'completed',
      trigger: 'onSessionStatus',
      beforeTrigger: () => {
        activeSessionStoreMock.getSnapshot.mockReturnValue({
          statusMap: { 'local::background-session': { type: 'busy' } },
        })
      },
      payload: { sessionID: 'background-session', status: { type: 'idle' } },
    },
    {
      disabledType: 'error',
      trigger: 'onSessionError',
      payload: { sessionID: 'background-session', name: 'Error' },
    },
  ])(
    'keeps background notifications working when the $disabledType system notification toggle is disabled',
    async ({ disabledType, trigger, payload, beforeTrigger }) => {
      let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
      subscribeToEventsMock.mockImplementation(cb => {
        callbacks = cb
        return vi.fn()
      })
      isSystemEnabledMock.mockImplementation(type => type !== disabledType)
      beforeTrigger?.()

      renderHook(() => useGlobalEvents())

      await waitFor(() => expect(callbacks).toBeDefined())

      callbacks![trigger as keyof typeof callbacks]?.(payload as never)

      expect(notificationPushMock).toHaveBeenCalledTimes(1)
      expect(playNotificationSoundDedupedMock).not.toHaveBeenCalled()
    },
  )

  it('does not push completed notification for a child session', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionInfoMock.mockReturnValue({ id: 'local::child-session', parentID: 'local::parent' })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::child-session': { type: 'busy' } } })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionStatus?.({ sessionID: 'child-session', status: { type: 'idle' } })

    expect(notificationPushMock).not.toHaveBeenCalled()
  })

  it('does not push error notification for a child session', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionInfoMock.mockReturnValue({ id: 'local::child-session', parentID: 'local::parent' })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionError?.({ sessionID: 'child-session', name: 'Error', data: {} })

    expect(notificationPushMock).not.toHaveBeenCalled()
  })

  it('syncs child session status to idle on session.status', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionInfoMock.mockReturnValue({ id: 'local::child-session', parentID: 'local::parent' })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::child-session': { type: 'busy' } } })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionStatus?.({ sessionID: 'child-session', status: { type: 'idle' } })

    expect(markIdleMock).toHaveBeenCalledWith('local::child-session')
  })

  it('settles an idle session from session.idle even without session.status', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::bg': { type: 'busy' } } })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({ sessionID: 'bg' })

    expect(activeSessionStoreMock.updateStatus).toHaveBeenCalledWith('local::bg', { type: 'idle' })
  })

  it('does not double-fire completed when session.idle precedes session.status idle', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::bg': { type: 'busy' } } })
    activeSessionStoreMock.updateStatus.mockImplementationOnce(() => true).mockImplementationOnce(() => false)

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({ sessionID: 'bg' })
    callbacks!.onSessionStatus?.({ sessionID: 'bg', status: { type: 'idle' } })

    expect(notificationPushMock).toHaveBeenCalledTimes(1)
  })

  it('marks notifications read when the completed session is currently focused', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::background-session')
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::background-session': { type: 'busy' } } })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionStatus?.({ sessionID: 'background-session', status: { type: 'idle' } })

    expect(markSessionNotificationsReadMock).toHaveBeenCalledWith('local::background-session', 'completed')
    expect(notificationPushMock).not.toHaveBeenCalled()
  })

  it('treats another server prefix of the focused session as already open', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::ses_shared')
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::ses_shared': { type: 'busy' } } })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionStatus?.({ sessionID: 'ses_shared', status: { type: 'idle' } })

    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(markSessionNotificationsReadMock).toHaveBeenCalledWith('local::ses_shared', 'completed')
  })

  it('does not play a completion sound when a directly opened child subagent finishes', async () => {
    // 用户反馈：子代理完成任务后不应该响提示音。
    // 直接点开子会话查看时，此前会走「当前会话」分支照常播 completed —— 子代理只是
    // 主对话内部一步，响一声会让人误以为整件事结束了。
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::child-session')
    getSessionInfoMock.mockReturnValue({ sessionId: 'local::child-session' } as never)
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::child-session': { type: 'busy' } } })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionStatus?.({ sessionID: 'child-session', status: { type: 'idle' } })

    expect(playNotificationSoundDedupedMock).not.toHaveBeenCalled()
    expect(notificationPushMock).not.toHaveBeenCalled()
    // 状态仍要落定：子代理面板/Working 列表不会卡在运行中
    expect(activeSessionStoreMock.updateStatus).toHaveBeenCalledWith('local::child-session', { type: 'idle' })
  })

  it('marks mcode idle as incomplete so the open pane force-reloads final replies missed from other devices', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    HARNESS.mcodeServerId = 'local'
    const onSessionIncomplete = vi.fn()
    const unregister = registerSessionConsumer('mcode-pane', 'local::mcode-ses', { onSessionIncomplete })
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({ sessionID: 'mcode-ses', timestamp: 1_700_000_000_000, outcome: 'succeeded' })

    expect(onSessionIncomplete).toHaveBeenCalledWith('local::mcode-ses', true)
    unregister()
  })

  it('reloads mcode idle after a grace delay when the local stream only delivered a toolUse step (final reply lost)', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    HARNESS.mcodeServerId = 'local'
    MCODE_STREAM.active = true
    vi.mocked(messageStore.getSessionState).mockImplementation((key: string) =>
      key === 'local::mcode-lost'
        ? ({
            isStreaming: false,
            messages: [
              { info: { id: 'u1', role: 'user', time: { created: 1 } }, content: [] },
              { info: { id: 'a1', role: 'assistant', finish: 'toolUse', time: { created: 2 } }, content: [] },
            ],
          } as never)
        : undefined,
    )
    const onSessionIncomplete = vi.fn()
    const unregister = registerSessionConsumer('mcode-pane', 'local::mcode-lost', { onSessionIncomplete })
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({
      sessionID: 'mcode-lost',
      timestamp: 1_700_000_001_000,
      outcome: 'succeeded',
    })

    // 本地流在 idle 时仍活跃：中段 idle/换步空档不能提前定稿，也不立刻回拉
    expect(onSessionIncomplete).not.toHaveBeenCalledWith('local::mcode-lost', true)
    await new Promise(resolve => setTimeout(resolve, 650))
    expect(onSessionIncomplete).not.toHaveBeenCalledWith('local::mcode-lost', true)
    // 流真正结束后末条仍停在 toolUse → 判定最终回复帧丢失，触发强制快照回拉
    MCODE_STREAM.active = false
    await waitFor(() => expect(onSessionIncomplete).toHaveBeenCalledWith('local::mcode-lost', true), {
      timeout: 2000,
    })
    unregister()
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)
  })

  it('does not reload mcode idle when local finished with a terminal stop', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    HARNESS.mcodeServerId = 'local'
    MCODE_STREAM.active = true
    vi.mocked(messageStore.getSessionState).mockImplementation((key: string) =>
      key === 'local::mcode-complete'
        ? ({
            isStreaming: false,
            messages: [
              { info: { id: 'u1', role: 'user', time: { created: 1 } }, content: [] },
              { info: { id: 'a1', role: 'assistant', finish: 'stop', time: { created: 2 } }, content: [] },
            ],
          } as never)
        : undefined,
    )
    const onSessionIncomplete = vi.fn()
    const unregister = registerSessionConsumer('mcode-pane', 'local::mcode-complete', { onSessionIncomplete })
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({
      sessionID: 'mcode-complete',
      timestamp: 1_700_000_001_000,
      outcome: 'succeeded',
    })

    await new Promise(resolve => setTimeout(resolve, 650))
    expect(onSessionIncomplete).not.toHaveBeenCalledWith('local::mcode-complete', true)
    unregister()
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)
  })

  it('keeps an mcode turn active on a mid-turn idle while the local stream is still running', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    HARNESS.mcodeServerId = 'local'
    MCODE_STREAM.active = true
    vi.mocked(messageStore.getSessionState).mockImplementation((key: string) =>
      key === 'local::mcode-mid'
        ? ({
            isStreaming: true,
            messages: [
              { info: { id: 'u1', role: 'user', time: { created: 1 } }, content: [] },
              {
                info: { id: 'a1', role: 'assistant', finish: 'toolUse', time: { created: 2, completed: 2 } },
                content: [],
              },
            ],
          } as never)
        : undefined,
    )
    const onSessionIncomplete = vi.fn()
    const unregister = registerSessionConsumer('mcode-pane', 'local::mcode-mid', { onSessionIncomplete })
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({
      sessionID: 'mcode-mid',
      timestamp: 1_700_000_001_000,
      outcome: 'succeeded',
    })

    await new Promise(resolve => setTimeout(resolve, 900))
    // 本地流仍在活跃且末条只是 toolUse 过程步：中段 idle 不得提前定稿/清 busy，
    // 也不再触发 5s 兜底（否则工具步骤之间处理块会闪成「已处理」）。
    expect(onSessionIncomplete).not.toHaveBeenCalledWith('local::mcode-mid', true)
    expect(messageStore.handleSessionIdle).not.toHaveBeenCalledWith('local::mcode-mid')
    expect(activeSessionStoreMock.updateStatus).not.toHaveBeenCalledWith('local::mcode-mid', { type: 'idle' })
    unregister()
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)
  })


  it('finalizes immediately when a trailing synthetic event carrier follows the final reply', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    HARNESS.mcodeServerId = 'local'
    MCODE_STREAM.active = true
    vi.mocked(messageStore.getSessionState).mockImplementation((key: string) =>
      key === 'local::mcode-carrier'
        ? ({
            isStreaming: true,
            messages: [
              { info: { id: 'u1', role: 'user', time: { created: 1 } }, content: [] },
              {
                info: { id: 'a1', role: 'assistant', finish: 'stop', time: { created: 2, completed: 2 } },
                content: [{ id: 't1', type: 'text', text: '最终回复' }],
              },
              {
                info: { id: 'evt_1', role: 'assistant', syntheticSource: 'mcode.subagent-lifecycle' },
                content: [{ id: 't2', type: 'text', text: '子代理已结束', synthetic: true }],
              },
            ],
          } as never)
        : undefined,
    )
    const onSessionIncomplete = vi.fn()
    const unregister = registerSessionConsumer('mcode-pane', 'local::mcode-carrier', { onSessionIncomplete })
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({ sessionID: 'mcode-carrier', timestamp: 1_700_000_001_000, outcome: 'succeeded' })

    // 末尾事件载体不应把「已收到 finish=stop 结论」误判成未完成并推迟定稿
    await waitFor(() => expect(messageStore.handleSessionIdle).toHaveBeenCalledWith('local::mcode-carrier'))
    expect(onSessionIncomplete).not.toHaveBeenCalledWith('local::mcode-carrier', true)
    unregister()
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)
  })

  it('finalizes promptly when the stream terminated with visible final text but no finish marker', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    HARNESS.mcodeServerId = 'local'
    MCODE_STREAM.active = true
    vi.mocked(messageStore.getSessionState).mockImplementation((key: string) =>
      key === 'local::mcode-nofinish'
        ? ({
            isStreaming: true,
            messages: [
              { info: { id: 'u1', role: 'user', time: { created: 1 } }, content: [] },
              {
                info: { id: 'a1', role: 'assistant', time: { created: 2 } },
                content: [{ id: 't1', type: 'text', text: '已经写完的最终回复' }],
              },
            ],
          } as never)
        : undefined,
    )
    const onSessionIncomplete = vi.fn()
    const unregister = registerSessionConsumer('mcode-pane', 'local::mcode-nofinish', { onSessionIncomplete })
    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({ sessionID: 'mcode-nofinish', timestamp: 1_700_000_001_000, outcome: 'succeeded' })
    await new Promise(resolve => setTimeout(resolve, 120))

    // 模拟本地流收到正常终态后结束：正文已在本地，只是缺 finish 标记
    MCODE_STREAM.active = false
    MCODE_STREAM.recent = true
    MCODE_STREAM.terminal = true

    await waitFor(() => expect(messageStore.handleSessionIdle).toHaveBeenCalledWith('local::mcode-nofinish'), {
      timeout: 1800,
    })
    expect(onSessionIncomplete).toHaveBeenCalledWith('local::mcode-nofinish', true)
    unregister()
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)
  })

  it('silently settles a shutdown interruption so durable resume does not report completion', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::ses_shutdown': { type: 'busy' } } })
    activeSessionStoreMock.updateStatus.mockReturnValue(true)

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({
      sessionID: 'ses_shutdown',
      timestamp: 1_700_000_000_000,
      outcome: 'interrupted',
      interruptReason: 'shutdown',
    })

    expect(activeSessionStoreMock.updateStatus).toHaveBeenCalledWith('local::ses_shutdown', { type: 'idle' })
    expect(notificationToastMock).not.toHaveBeenCalled()
    expect(notificationPushMock).not.toHaveBeenCalled()
    expect(playNotificationSoundDedupedMock).not.toHaveBeenCalled()
  })

  it('keeps the interruption toast for inactivity', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::ses_idleout': { type: 'busy' } } })
    activeSessionStoreMock.updateStatus.mockReturnValue(true)

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionIdle?.({
      sessionID: 'ses_idleout',
      timestamp: 1_700_000_000_000,
      outcome: 'interrupted',
      interruptReason: 'inactivity',
    })

    expect(notificationToastMock).toHaveBeenCalledWith(
      'completed',
      expect.any(String),
      expect.any(String),
    )
  })

  it('still plays the completion sound for a normal session that is open', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getFocusedSessionIdMock.mockReturnValue('local::main-session')
    // settleSessionIdle 会先读快照拿 wasBusy,再调 updateStatus 判断是否真正清除
    activeSessionStoreMock.getSnapshot.mockReturnValue({ statusMap: { 'local::main-session': { type: 'busy' } } })
    activeSessionStoreMock.updateStatus.mockReturnValue(true)

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionStatus?.({ sessionID: 'main-session', status: { type: 'idle' } })

    expect(playNotificationSoundDedupedMock).toHaveBeenCalledWith('completed')
  })

  it('removes notifications when a session is deleted', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    getSessionAndDescendantsMock.mockReturnValue(['local::deleted-session', 'local::child-session'])

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionDeleted?.('deleted-session')

    expect(removeSessionNotificationsMock).toHaveBeenCalledWith('local::deleted-session')
    expect(removeSessionNotificationsMock).toHaveBeenCalledWith('local::child-session')
  })

  it('removes notifications when a session is archived', async () => {
    let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined
    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })

    renderHook(() => useGlobalEvents())

    await waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onSessionUpdated?.({ id: 'archived-session', time: { archived: 123 } } as never)

    expect(removeSessionNotificationsMock).toHaveBeenCalledWith('local::archived-session')
  })
})

describe('seq 跳号批量处理（节流）', () => {
  it('同一窗口内的多个跳号只触发一次批量处理，且按会话去重', async () => {
    /**
     * 同一次重连恢复后，同一台服务器上可能有多个会话同时报跳号。
     * 逐个立即重拉会在隧道上打出并发风暴（实测经网关单次往返约 1.1s）。
     */
    vi.useFakeTimers()
    try {
      const { messageStore } = await import('../store')
      renderHook(() => useGlobalEvents())

      const handler = [...seqGapHandlers][0]
      expect(handler).toBeDefined()

      ackSeqGapMock.mockClear()
      ;(messageStore.markSessionStale as ReturnType<typeof vi.fn>).mockClear()
      getSessionMock.mockClear()

      // 三个会话同时报跳号（其中 ses_a 报两次，应去重）
      handler!('local', 'ses_a')
      handler!('local', 'ses_b')
      handler!('local', 'ses_a')
      handler!('local', 'ses_c')

      // 窗口内还没处理
      expect(ackSeqGapMock).not.toHaveBeenCalled()

      vi.advanceTimersByTime(400)

      // 跳号处理不应再 ack（reset 水位会让重复旧事件被二次应用）。
      // 去重语义改由「元数据只补拉一次」体现。
      expect(ackSeqGapMock).not.toHaveBeenCalled()
      /**
       * 跳号**不再**把整个会话缓存作废：实测跳号是服务端正常行为（缺的 seq 是
       * 内部不广播的事件，如生成标题的用法记录），若每次跳号都标 stale /
       * 强制重载，则每轮自动命名都会触发一次整会话重拉。
       */
      expect(messageStore.markSessionStale).not.toHaveBeenCalled()

      // 三个会话各补拉一次元数据（轻量对账）
      await vi.advanceTimersByTimeAsync(0)
      const refetched = getSessionMock.mock.calls.map(c => c[0]).sort()
      expect(refetched).toEqual(['ses_a', 'ses_b', 'ses_c'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('卸载时清掉挂起的批量任务，不再回调已卸载的 consumer', async () => {
    vi.useFakeTimers()
    try {
      const { unmount } = renderHook(() => useGlobalEvents())
      const handler = [...seqGapHandlers][0]
      expect(handler).toBeDefined()

      ackSeqGapMock.mockClear()
      handler!('local', 'ses_x')
      // 还没到窗口就卸载
      unmount()
      vi.advanceTimersByTime(400)

      expect(ackSeqGapMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('侧栏里未打开的会话报跳号时，也会重拉元数据（否则只有 F5 才恢复）', async () => {
    /**
     * 回归：跳号修复原先只通知「打开着该会话的 pane」，没有 pane 时什么都不做。
     * 而跳号最常发生在侧栏里有、但没打开的会话上 —— 它们照样在收事件，漏掉的
     * 元数据却永远补不回来：标题停在旧值，只有刷新页面才恢复。
     *
     * 注意：跳号**不再**标 stale / 强制重载（实测跳号是服务端正常行为，见
     * api/seqGap.ts 文件头），只做轻量元数据对账。
     */
    vi.useFakeTimers()
    try {
      const { messageStore } = await import('../store')
      getSessionMock.mockClear()
      ;(messageStore.markSessionStale as ReturnType<typeof vi.fn>).mockClear()
      renderHook(() => useGlobalEvents())

      const handler = [...seqGapHandlers][0]
      expect(handler).toBeDefined()

      // 该会话没有任何 pane 打开
      getFocusedSessionIdMock.mockReturnValue(null)

      handler!('local', 'ses_unopened')
      vi.advanceTimersByTime(400)
      // 跳号窗口已触发，元数据重拉已入池（setTimeout(0) 泵）：推进一次让任务实际运行
      await vi.advanceTimersByTimeAsync(0)

      // 必须去拉元数据，才能把新标题写回列表索引
      expect(getSessionMock).toHaveBeenCalledWith('ses_unopened', undefined, 'local')
      // 跳号不应把整个会话缓存作废（否则每次自动命名都会触发一次全量重拉）
      expect(messageStore.markSessionStale).not.toHaveBeenCalled()
      /**
       * 也不能 ack（reset 水位）：跳号已在 accept 里推进过水位，reset 会让随后
       * 到达的重复/乱序旧事件被当成首次见到而二次应用。
       */
      expect(ackSeqGapMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('session.renamed 标题同步', () => {
  // useGlobalEvents 直接 import '../store/sessionListIndexStore'（单文件模块），
  // 不受 `vi.mock('../store')` 桶 mock 影响 —— 这里是真实索引，可直接断言。
  let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined

  beforeEach(async () => {
    const { sessionListIndexStore } = await import('../store/sessionListIndexStore')
    sessionListIndexStore.reset()
    callbacks = undefined
  })

  const bucketKey = (directory = '/workspace') => ({
    serverId: 'local',
    directory,
    view: 'active' as const,
  })

  it('旧会话收到 renamed（标题变更）后，索引桶里的标题即时更新', async () => {
    const { sessionListIndexStore } = await import('../store/sessionListIndexStore')
    const bucket = bucketKey()
    sessionListIndexStore.replace(
      bucket,
      [{ id: 'ses_1', title: '旧标题', directory: '/workspace', time: { created: 1, updated: 1 } } as never],
      { limit: 20, hasMore: false },
    )

    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    callbacks!.onSessionRenamed?.({ sessionID: 'ses_1', title: '新标题' })

    expect(sessionListIndexStore.get(bucket)?.find(s => s.id === 'ses_1')?.title).toBe('新标题')
  })

  it('新建会话只收到 renamed（尚无 created 写桶）时，标题也能写进索引', async () => {
    // 复现「新对话自动标题」：会话由 ChatPane 创建后直接进入流式，created 事件
    // 可能还没落地到索引桶，此时唯一带标题的信号就是 session.renamed。
    const { sessionListIndexStore } = await import('../store/sessionListIndexStore')
    const bucket = bucketKey()
    // 桶已加载（空列表也算已加载），模拟侧栏已打开但新会话尚未写入
    sessionListIndexStore.replace(bucket, [], { limit: 20, hasMore: false })

    // renamed 未命中桶 → 兜底补拉完整会话元数据（带 directory）写回索引
    getSessionMock.mockResolvedValue({
      id: 'ses_new',
      title: '自动生成的标题',
      directory: '/workspace',
      time: { created: 1, updated: 1 },
    } as never)

    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    // 只有 renamed 事件，没有先前的 created/upsert
    callbacks!.onSessionRenamed?.({ sessionID: 'ses_new', title: '自动生成的标题' })

    // 兜底路径：补拉 getSession → applySessionChanged 把标题写进空桶
    await waitFor(() => {
      const item = sessionListIndexStore.get(bucket)?.find(s => s.id === 'ses_new')
      expect(item?.title).toBe('自动生成的标题')
    })
    expect(getSessionMock).toHaveBeenCalledWith('ses_new', undefined, 'local')
  })
})

describe('session.retry.scheduled 状态同步', () => {
  let callbacks: Parameters<typeof subscribeToEventsMock>[0] | undefined

  beforeEach(() => {
    callbacks = undefined
  })

  it('会话未加载进 messageStore 时，retry 状态仍要写入（否则界面停在上一轮 busy）', async () => {
    /**
     * 回归：旧实现有一行 `if (!messageStore.getSessionState(scopedId)) return`，
     * 会话没在内存建档时（没打开过、或刚被 evict），重试提示与 retry 状态都不出现，
     * 界面还停在上一轮 busy —— 用户报的「状态没有及时更新」。
     *
     * 这里 getSessionState 的 mock 恒返回 null，正好模拟该场景。
     */
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState).mockReturnValue(undefined)

    subscribeToEventsMock.mockImplementation(cb => {
      callbacks = cb
      return vi.fn()
    })
    renderHook(() => useGlobalEvents())
    await waitFor(() => expect(callbacks).toBeDefined())

    activeSessionStoreMock.updateStatus.mockClear()

    callbacks!.onSessionRetryScheduled?.({
      sessionID: 'ses_cold',
      assistantMessageID: 'msg_1',
      attempt: 2,
      at: Date.now() + 5000,
      error: { name: 'UnknownError', data: { message: 'ECONNRESET' } } as never,
    })

    // 关键：即使没有 message state，也必须落 retry 状态
    expect(activeSessionStoreMock.updateStatus).toHaveBeenCalledWith(
      'local::ses_cold',
      expect.objectContaining({ type: 'retry', attempt: 2 }),
    )
  })
})
