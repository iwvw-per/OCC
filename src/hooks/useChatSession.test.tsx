import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatSession } from './useChatSession'

const {
  createSessionMock,
  summarizeSessionMock,
  executeCommandMock,
  executeSkillMock,
  findSkillIdMock,
  getSelectableAgentsMock,
  registerSessionConsumerMock,
  updateConsumerSessionIdMock,
  sendNotificationMock,
  sendMessageAsyncMock,
  isSystemEnabledMock,
  errorHandlerMock,
  getPaneFullAutoModeMock,
  onFullAutoChangeMock,
  autoApproveSubscribeMock,
  shouldAutoApproveMock,
  claimAutoReplyMock,
  releaseAutoReplyMock,
  useSessionFamilyMock,
  pendingPermissionRequestsMock,
  handlePermissionReplyMock,
  refreshPendingRequestsMock,
  useSessionStateMock,
  activeSessionStatusMap,
  loadSessionMock,
  abortSessionMock,
  cancelInboxItemMock,
  recoverPendingInboxMock,
  updateSessionMock,
  layoutState,
  getSessionMessagesMock,
} = vi.hoisted(() => ({
  createSessionMock: vi.fn(),
  summarizeSessionMock: vi.fn(),
  executeCommandMock: vi.fn(),
  executeSkillMock: vi.fn(),
  findSkillIdMock: vi.fn(),
  getSelectableAgentsMock: vi.fn(),
  registerSessionConsumerMock: vi.fn(),
  updateConsumerSessionIdMock: vi.fn(),
  sendNotificationMock: vi.fn(),
  sendMessageAsyncMock: vi.fn(),
  isSystemEnabledMock: vi.fn((type: string) => type !== 'permission'),
  errorHandlerMock: vi.fn(),
  getPaneFullAutoModeMock: vi.fn((_paneId: string) => 'off'),
  onFullAutoChangeMock: vi.fn((_listener: unknown) => vi.fn()),
  autoApproveSubscribeMock: vi.fn((_listener: unknown) => vi.fn()),
  shouldAutoApproveMock: vi.fn((_sessionId: string, _permission: string, _patterns: string[]) => false),
  claimAutoReplyMock: vi.fn((_requestId: string) => true),
  releaseAutoReplyMock: vi.fn((_requestId: string) => undefined),
  useSessionFamilyMock: vi.fn((_sessionId: string | null) => [] as string[]),
  pendingPermissionRequestsMock: [] as Array<{
    id: string
    sessionID: string
    permission: string
    patterns?: string[]
  }>,
  handlePermissionReplyMock: vi.fn((_requestId: string, _reply: string, _directory?: string, _sessionId?: string) =>
    Promise.resolve(true),
  ),
  refreshPendingRequestsMock: vi.fn((_sessionIds?: string | string[], _directory?: string) => Promise.resolve()),
  useSessionStateMock: vi.fn(
    (_sessionId: string | null) => null as null | { isStreaming: boolean; messages: unknown[] },
  ),
  activeSessionStatusMap: {} as Record<string, { type: string; attempt?: number; message?: string; next?: number }>,
  loadSessionMock: vi.fn(() => Promise.resolve()),
  abortSessionMock: vi.fn((..._args: unknown[]) => Promise.resolve(true)),
  cancelInboxItemMock: vi.fn((..._args: unknown[]) => Promise.resolve(true)),
  recoverPendingInboxMock: vi.fn((..._args: unknown[]) => Promise.resolve()),
  updateSessionMock: vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve({})),
  layoutState: { queueFollowupMessages: false },
  getSessionMessagesMock: vi.fn(),
}))

const autoApproveState = vi.hoisted(() => ({
  approvePendingOnFullAuto: false,
}))
const harnessState = vi.hoisted(() => ({ backend: 'opencode' }))

vi.mock('../store', () => ({
  messageStore: {
    markAllSessionsStale: vi.fn(),
    getSessionState: vi.fn(() => ({ messages: [] })),
    setStreaming: vi.fn(),
    createSendRollbackSnapshot: vi.fn(),
    truncateAfterRevert: vi.fn(),
    restoreSendRollback: vi.fn(),
    handleMessageUpdated: vi.fn(),
    handlePartUpdated: vi.fn(),
    upsertLocalMessage: vi.fn(),
    removeMessage: vi.fn(),
    getIdleGeneration: vi.fn(() => 0),
    handleSessionIdle: vi.fn(),
    recordCompactionResult: vi.fn(),
    setCompactionRunning: vi.fn(),
    getIsStreaming: vi.fn(() => false),
    removeQueuedInbox: vi.fn(),
  },
  useSessionFamily: (sessionId: string | null) => useSessionFamilyMock(sessionId),
  useSessionState: (sessionId: string | null) => useSessionStateMock(sessionId),
  autoApproveStore: {
    getPaneFullAutoMode: (paneId: string) => getPaneFullAutoModeMock(paneId),
    onFullAutoChange: (listener: unknown) => onFullAutoChangeMock(listener),
    subscribe: (listener: unknown) => autoApproveSubscribeMock(listener),
    get approvePendingOnFullAuto() {
      return autoApproveState.approvePendingOnFullAuto
    },
    enabled: false,
    shouldAutoApprove: (sessionId: string, permission: string, patterns: string[]) =>
      shouldAutoApproveMock(sessionId, permission, patterns),
    claimAutoReply: (requestId: string) => claimAutoReplyMock(requestId),
    releaseAutoReply: (requestId: string) => releaseAutoReplyMock(requestId),
  },
  childSessionStore: {
    getChildSessionIds: vi.fn(() => []),
    registerChildSession: vi.fn(),
    getSessionAndDescendants: vi.fn(() => []),
  },
  useActiveSessionStore: () => ({ statusMap: activeSessionStatusMap }),
  useSessionStatus: (sessionId: string | null) => (sessionId ? activeSessionStatusMap[sessionId] : undefined),
  notificationStore: {
    push: vi.fn(),
    removeSessionNotifications: vi.fn(),
  },
  layoutStore: {
    getState: () => ({ queueFollowupMessages: layoutState.queueFollowupMessages }),
  },
  activeSessionStore: {
    applyOptimisticBusy: vi.fn(),
    updateStatus: vi.fn(() => true),
    mergeStatusRefresh: vi.fn(),
    removeSession: vi.fn(),
    setSessionMeta: vi.fn(),
    getSessionMeta: vi.fn(() => undefined),
  },
}))

vi.mock('../hooks', () => ({
  useSessionManager: () => ({
    loadSession: loadSessionMock,
    loadMoreHistory: vi.fn(),
    handleUndo: vi.fn(),
    handleRedo: vi.fn(),
    handleRedoAll: vi.fn(),
    clearRevert: vi.fn(),
  }),
  registerSessionConsumer: (...args: unknown[]) => registerSessionConsumerMock(...args),
  updateConsumerSessionId: (...args: unknown[]) => updateConsumerSessionIdMock(...args),
  hasOtherConsumerForSession: vi.fn(() => false),
  usePermissionHandler: () => ({
    pendingPermissionRequests: pendingPermissionRequestsMock,
    pendingQuestionRequests: [],
    setPendingPermissionRequests: vi.fn(),
    setPendingQuestionRequests: vi.fn(),
    handlePermissionReply: handlePermissionReplyMock,
    handleQuestionReply: vi.fn(),
    handleQuestionReject: vi.fn(),
    refreshPendingRequests: refreshPendingRequestsMock,
    resetPendingRequests: vi.fn(),
    isReplying: false,
  }),
  useMessageAnimation: () => ({
    registerMessage: vi.fn(),
    registerInputBox: vi.fn(),
    animateUndo: vi.fn(),
    animateRedo: vi.fn(),
  }),
  useDirectory: () => ({ currentDirectory: '/workspace/demo' }),
  useSessionContext: () => ({
    createSession: createSessionMock,
    sessions: [],
  }),
}))

vi.mock('./useNotification', () => ({
  useNotification: () => ({ sendNotification: sendNotificationMock }),
}))

vi.mock('../api/inboxRecovery', () => ({
  recoverPendingInbox: (...args: unknown[]) => recoverPendingInboxMock(...args),
}))

vi.mock('../store/notificationEventSettingsStore', () => ({
  notificationEventSettingsStore: {
    isSystemEnabled: (type: string) => isSystemEnabledMock(type),
  },
}))

vi.mock('../api', () => ({
  sendMessageAsync: sendMessageAsyncMock,
  getSessionMessages: getSessionMessagesMock,
  abortSession: (sessionId: string, directory?: string, serverId?: string) =>
    abortSessionMock(sessionId, directory, serverId),
  backgroundSessionTools: vi.fn(() => Promise.resolve(true)),
  cancelInboxItem: (...args: unknown[]) => cancelInboxItemMock(...args),
  getSelectableAgents: (...args: unknown[]) => getSelectableAgentsMock(...args),
  getPendingPermissions: vi.fn(() => Promise.resolve([])),
  getPendingQuestions: vi.fn(() => Promise.resolve([])),
  prefetchCommands: vi.fn(() => Promise.resolve()),
  prefetchRootDirectory: vi.fn(() => Promise.resolve()),
  getSessionChildren: vi.fn(() => Promise.resolve([])),
  executeCommand: (...args: unknown[]) => executeCommandMock(...args),
  executeSkill: executeSkillMock,
  findSkillId: findSkillIdMock,
  summarizeSession: (...args: unknown[]) => summarizeSessionMock(...args),
  updateSession: (...args: unknown[]) => updateSessionMock(...args),
  forkSession: vi.fn(),
  extractUserMessageContent: vi.fn(),
}))

vi.mock('../utils', () => ({
  clipboardErrorHandler: vi.fn(),
  copyTextToClipboard: vi.fn(),
  createErrorHandler: vi.fn(() => errorHandlerMock),
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const healthStore = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    listeners,
    status: null as string | null,
    emit() {
      for (const listener of listeners) listener()
    },
  }
})

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
    getServerBackend: () => harnessState.backend,
    subscribe: (listener: () => void) => {
      healthStore.listeners.add(listener)
      return () => healthStore.listeners.delete(listener)
    },
    onServerChange: () => () => {},
    getHealth: () => (healthStore.status ? { status: healthStore.status } : null),
  },
}))

vi.mock('../utils/perServerStorage', () => ({
  serverStorage: {
    get: vi.fn(() => 'build'),
    set: vi.fn(),
  },
}))

describe('useChatSession handleCommand', () => {
  beforeEach(() => {
    createSessionMock.mockReset()
    summarizeSessionMock.mockReset()
    executeCommandMock.mockReset()
    executeSkillMock.mockReset()
    executeSkillMock.mockReturnValue(Promise.resolve())
    findSkillIdMock.mockReset()
    getSelectableAgentsMock.mockReset()
    registerSessionConsumerMock.mockReset()
    updateConsumerSessionIdMock.mockReset()
    sendNotificationMock.mockReset()
    isSystemEnabledMock.mockReset()
    errorHandlerMock.mockReset()
    getPaneFullAutoModeMock.mockReset()
    onFullAutoChangeMock.mockReset()
    autoApproveSubscribeMock.mockReset()
    shouldAutoApproveMock.mockReset()
    claimAutoReplyMock.mockReset()
    releaseAutoReplyMock.mockReset()
    useSessionFamilyMock.mockReset()
    handlePermissionReplyMock.mockReset()
    refreshPendingRequestsMock.mockReset()
    useSessionStateMock.mockReset()
    pendingPermissionRequestsMock.length = 0
    for (const key of Object.keys(activeSessionStatusMap)) {
      delete activeSessionStatusMap[key]
    }

    registerSessionConsumerMock.mockReturnValue(vi.fn())
    getPaneFullAutoModeMock.mockReturnValue('off')
    onFullAutoChangeMock.mockReturnValue(vi.fn())
    autoApproveSubscribeMock.mockReturnValue(vi.fn())
    shouldAutoApproveMock.mockReturnValue(false)
    claimAutoReplyMock.mockReturnValue(true)
    useSessionFamilyMock.mockReturnValue([])
    useSessionStateMock.mockReturnValue(null)
    handlePermissionReplyMock.mockResolvedValue(true)
    refreshPendingRequestsMock.mockResolvedValue(undefined)
    autoApproveState.approvePendingOnFullAuto = false
    getSelectableAgentsMock.mockResolvedValue([{ name: 'build', mode: 'primary', hidden: false }])
    isSystemEnabledMock.mockImplementation((type: string) => type !== 'permission')

    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => window.setTimeout(() => cb(0), 16))
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      clearTimeout(id)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('treats compact as sent before summarize finishes', async () => {
    summarizeSessionMock.mockReturnValue(new Promise<boolean>(() => {}))

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    let settled = false
    let commandResult: boolean | undefined

    await act(async () => {
      const promise = result.current.handleCommand('/compact')
      promise.then(value => {
        settled = true
        commandResult = value
      })
      await Promise.resolve()
    })

    expect(summarizeSessionMock).toHaveBeenCalledWith(
      'session-1',
      { providerID: 'provider-1', modelID: 'model-1' },
      '/workspace/demo',
      'local',
    )
    expect(settled).toBe(true)
    expect(commandResult).toBe(true)
  })

  it('does not abort the running turn when a manual compact is dispatched (A)', async () => {
    summarizeSessionMock.mockReturnValue(new Promise<boolean>(() => {}))
    activeSessionStatusMap['session-1'] = { type: 'busy' }
    abortSessionMock.mockClear()

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    await act(async () => {
      await result.current.handleCommand('/compact')
    })

    // 手动压缩在后台进行:不得掐掉正在跑的那一轮
    expect(abortSessionMock).not.toHaveBeenCalled()
    expect(summarizeSessionMock).toHaveBeenCalledWith(
      'session-1',
      { providerID: 'provider-1', modelID: 'model-1' },
      '/workspace/demo',
      'local',
    )
  })

  it('treats api commands as sent before execution finishes', async () => {
    executeCommandMock.mockReturnValue(new Promise(() => {}))

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    let settled = false
    let commandResult: boolean | undefined

    await act(async () => {
      const promise = result.current.handleCommand('/review src/App.tsx')
      promise.then(value => {
        settled = true
        commandResult = value
      })
      await Promise.resolve()
    })

    expect(executeCommandMock).toHaveBeenCalledWith('session-1', 'review', 'src/App.tsx', '/workspace/demo', 'local')
    expect(settled).toBe(true)
    expect(commandResult).toBe(true)
  })

  it('routes a skill id to executeSkill instead of session.command', async () => {
    findSkillIdMock.mockResolvedValue('deepsearch')

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    await act(async () => {
      await result.current.handleCommand('/deepsearch 量子计算')
    })

    expect(findSkillIdMock).toHaveBeenCalledWith('deepsearch', '/workspace/demo', 'local')
    expect(executeSkillMock).toHaveBeenCalledWith(
      'session-1',
      'deepsearch',
      '/deepsearch 量子计算',
      '/workspace/demo',
      'local',
    )
    // 技能必须走 skills 附件,不能落到 session.command(v2 会 404)
    expect(executeCommandMock).not.toHaveBeenCalled()
  })

  it('refreshes pending permissions when session full auto pending sweep is enabled', async () => {
    getPaneFullAutoModeMock.mockReturnValue('session')
    autoApproveState.approvePendingOnFullAuto = true
    useSessionFamilyMock.mockReturnValue(['session-1', 'child-session'])

    renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    await waitFor(() => {
      expect(refreshPendingRequestsMock).toHaveBeenCalledWith(['session-1', 'child-session'], '/workspace/demo')
    })
  })

  it('approves already pending permissions when session full auto pending sweep is enabled', async () => {
    getPaneFullAutoModeMock.mockReturnValue('session')
    autoApproveState.approvePendingOnFullAuto = true
    pendingPermissionRequestsMock.push({
      id: 'perm-1',
      sessionID: 'session-1',
      permission: 'bash',
      patterns: ['npm test'],
    })

    renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    await waitFor(() => {
      expect(claimAutoReplyMock).toHaveBeenCalledWith('perm-1')
      expect(handlePermissionReplyMock).toHaveBeenCalledWith('perm-1', 'once', '/workspace/demo', 'session-1')
    })
  })

  it.each([
    {
      disabledType: 'permission',
      trigger: 'onPermissionAsked',
      payload: { id: 'perm-1', sessionID: 'session-1', permission: 'bash', patterns: [] },
    },
    {
      disabledType: 'question',
      trigger: 'onQuestionAsked',
      payload: {
        id: 'question-1',
        sessionID: 'session-1',
        questions: [{ header: 'Need input' }],
      },
    },
    {
      disabledType: 'completed',
      trigger: 'onSessionIdle',
      payload: 'session-1',
    },
    {
      disabledType: 'error',
      trigger: 'onSessionError',
      payload: 'session-1',
    },
  ])(
    'does not send browser notification when the $disabledType event is disabled',
    async ({ disabledType, trigger, payload }) => {
      let callbacks: Record<string, ((payload: unknown) => void) | undefined> | undefined
      registerSessionConsumerMock.mockImplementation((_paneId, _sessionId, consumerCallbacks) => {
        callbacks = consumerCallbacks as typeof callbacks
        return vi.fn()
      })
      isSystemEnabledMock.mockImplementation((type: string) => type !== disabledType)

      renderHook(() =>
        useChatSession({
          paneId: 'pane-1',
          chatAreaRef: { current: null },
          currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
          refetchModels: vi.fn(async () => {}),
          sessionId: 'session-1',
          navigateToSession: vi.fn(),
          navigateHome: vi.fn(),
        }),
      )

      act(() => {
        callbacks?.[trigger]?.(payload)
      })

      expect(sendNotificationMock).not.toHaveBeenCalled()
    },
  )
})

describe('useChatSession health recovery', () => {
  beforeEach(() => {
    registerSessionConsumerMock.mockReset()
    registerSessionConsumerMock.mockReturnValue(vi.fn())
    useSessionStateMock.mockReset()
    useSessionFamilyMock.mockReset()
    useSessionFamilyMock.mockReturnValue([])
    loadSessionMock.mockReset()
    loadSessionMock.mockResolvedValue(undefined)
    getPaneFullAutoModeMock.mockReturnValue('off')
    onFullAutoChangeMock.mockReturnValue(vi.fn())
    autoApproveSubscribeMock.mockReturnValue(vi.fn())
    getSelectableAgentsMock.mockResolvedValue([])
    healthStore.status = null
    healthStore.listeners.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reloads the session when health recovers from offline to online', () => {
    useSessionStateMock.mockReturnValue({ isStreaming: false, messages: [] })

    renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    loadSessionMock.mockClear()

    act(() => {
      healthStore.status = 'offline'
      healthStore.emit()
    })
    act(() => {
      healthStore.status = 'online'
      healthStore.emit()
    })

    expect(loadSessionMock).toHaveBeenCalledWith('session-1', { force: true })
  })

  it('does not reload when health was already online', () => {
    useSessionStateMock.mockReturnValue({ isStreaming: false, messages: [] })

    renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    act(() => {
      healthStore.status = 'online'
      healthStore.emit()
    })
    loadSessionMock.mockClear()
    act(() => {
      healthStore.status = 'online'
      healthStore.emit()
    })

    expect(loadSessionMock).not.toHaveBeenCalled()
  })
})

describe('useChatSession refreshOnResume', () => {
  const renderSession = () =>
    renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

  beforeEach(() => {
    harnessState.backend = 'mcode'
    registerSessionConsumerMock.mockReset()
    registerSessionConsumerMock.mockReturnValue(vi.fn())
    useSessionStateMock.mockReset()
    useSessionStateMock.mockReturnValue({ isStreaming: false, messages: [] })
    useSessionFamilyMock.mockReset()
    useSessionFamilyMock.mockReturnValue([])
    loadSessionMock.mockReset()
    loadSessionMock.mockResolvedValue(undefined)
    getSessionMessagesMock.mockReset()
    getSelectableAgentsMock.mockResolvedValue([])
    getPaneFullAutoModeMock.mockReturnValue('off')
    onFullAutoChangeMock.mockReturnValue(vi.fn())
    autoApproveSubscribeMock.mockReturnValue(vi.fn())
  })

  afterEach(() => {
    harnessState.backend = 'opencode'
    vi.restoreAllMocks()
  })

  const makeUIContent = (text: string) => [{ type: 'text', text }]

  it('mcode 同一条消息 id 追加最终回复时判定过期并强制补拉，返回已更新', async () => {
    const { messageStore } = await import('../store')
    const beforeState = {
      messages: [
        {
          info: {
            id: 'msg-a1',
            role: 'assistant',
            finish: 'stop',
            time: { created: 1_000, completed: 2_000 },
          },
          content: makeUIContent('已经完成一半'),
        },
      ],
      isStreaming: false,
      loadState: 'loaded',
      lastTurn: { at: 2_000, outcome: 'succeeded' },
    }
    const afterState = {
      ...beforeState,
      messages: [
        {
          ...beforeState.messages[0],
          content: makeUIContent('已经完成一半，最终回复在这里。'),
        },
      ],
    }
    let currentStoreState: typeof beforeState = beforeState
    vi.mocked(messageStore.getSessionState).mockImplementation(() => currentStoreState as never)
    loadSessionMock.mockImplementation(async () => {
      currentStoreState = afterState
    })
    getSessionMessagesMock.mockResolvedValue([
      {
        info: {
          id: 'msg-a1',
          role: 'assistant',
          finish: 'stop',
          time: { created: 1_000, completed: 3_000 },
        },
        parts: [{ type: 'text', text: '已经完成一半，最终回复在这里。' }],
      },
    ])

    const { result } = renderSession()
    loadSessionMock.mockClear()

    let updated = false
    await act(async () => {
      updated = await result.current.refreshOnResume(() => {})
    })

    expect(getSessionMessagesMock).toHaveBeenCalledWith('session-1', 1, '/workspace/demo', 'local')
    expect(loadSessionMock).toHaveBeenCalledWith('session-1', { force: true })
    expect(updated).toBe(true)
  })

  it('mcode 末条消息 id 与内容都一致时跳过全量补拉', async () => {
    const { messageStore } = await import('../store')
    const state = {
      messages: [
        {
          info: {
            id: 'msg-a1',
            role: 'assistant',
            finish: 'stop',
            time: { created: 1_000, completed: 2_000 },
          },
          content: makeUIContent('完整的最终回复'),
        },
      ],
      isStreaming: false,
      loadState: 'loaded',
      lastTurn: { at: 2_000, outcome: 'succeeded' },
    }
    vi.mocked(messageStore.getSessionState).mockReturnValue(state as never)
    getSessionMessagesMock.mockResolvedValue([
      {
        info: {
          id: 'msg-a1',
          role: 'assistant',
          finish: 'stop',
          time: { created: 1_000, completed: 2_000 },
        },
        parts: [{ type: 'text', text: '完整的最终回复' }],
      },
    ])

    const { result } = renderSession()
    loadSessionMock.mockClear()

    let updated = true
    await act(async () => {
      updated = await result.current.refreshOnResume(() => {})
    })

    expect(getSessionMessagesMock).toHaveBeenCalledWith('session-1', 1, '/workspace/demo', 'local')
    expect(loadSessionMock).not.toHaveBeenCalled()
    expect(updated).toBe(false)
  })
})

describe('useChatSession busy UI signal', () => {
  beforeEach(() => {
    createSessionMock.mockReset()
    summarizeSessionMock.mockReset()
    executeCommandMock.mockReset()
    executeSkillMock.mockReset()
    executeSkillMock.mockReturnValue(Promise.resolve())
    findSkillIdMock.mockReset()
    getSelectableAgentsMock.mockReset()
    registerSessionConsumerMock.mockReset()
    updateConsumerSessionIdMock.mockReset()
    sendNotificationMock.mockReset()
    isSystemEnabledMock.mockReset()
    errorHandlerMock.mockReset()
    getPaneFullAutoModeMock.mockReset()
    onFullAutoChangeMock.mockReset()
    autoApproveSubscribeMock.mockReset()
    shouldAutoApproveMock.mockReset()
    claimAutoReplyMock.mockReset()
    releaseAutoReplyMock.mockReset()
    useSessionFamilyMock.mockReset()
    handlePermissionReplyMock.mockReset()
    refreshPendingRequestsMock.mockReset()
    useSessionStateMock.mockReset()
    pendingPermissionRequestsMock.length = 0
    for (const key of Object.keys(activeSessionStatusMap)) {
      delete activeSessionStatusMap[key]
    }

    registerSessionConsumerMock.mockReturnValue(vi.fn())
    getPaneFullAutoModeMock.mockReturnValue('off')
    onFullAutoChangeMock.mockReturnValue(vi.fn())
    autoApproveSubscribeMock.mockReturnValue(vi.fn())
    shouldAutoApproveMock.mockReturnValue(false)
    claimAutoReplyMock.mockReturnValue(true)
    useSessionFamilyMock.mockReturnValue([])
    useSessionStateMock.mockReturnValue(null)
    handlePermissionReplyMock.mockResolvedValue(true)
    refreshPendingRequestsMock.mockResolvedValue(undefined)
    autoApproveState.approvePendingOnFullAuto = false
    getSelectableAgentsMock.mockResolvedValue([{ name: 'build', mode: 'primary', hidden: false }])
    isSystemEnabledMock.mockImplementation((type: string) => type !== 'permission')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps UI isStreaming true from session.status when message streaming is false', () => {
    useSessionStateMock.mockReturnValue({ isStreaming: false, messages: [] })
    activeSessionStatusMap['session-1'] = { type: 'busy' }

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    expect(result.current.isStreaming).toBe(true)
    expect(result.current.messageIsStreaming).toBe(false)
  })

  it('keeps UI isStreaming true while session is in retry between agent steps', () => {
    useSessionStateMock.mockReturnValue({ isStreaming: false, messages: [] })
    activeSessionStatusMap['session-1'] = {
      type: 'retry',
      attempt: 1,
      message: 'retrying',
      next: Date.now() + 1000,
    }

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    expect(result.current.isStreaming).toBe(true)
    expect(result.current.messageIsStreaming).toBe(false)
    expect(result.current.retryStatus?.attempt).toBe(1)
  })

  it('falls back to message streaming when session status is idle', () => {
    useSessionStateMock.mockReturnValue({ isStreaming: true, messages: [] })

    const { result } = renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )

    expect(result.current.isStreaming).toBe(true)
    expect(result.current.messageIsStreaming).toBe(true)
  })
})

/**
 * 发送成功后把工作目录登记进侧栏。
 *
 * 真实反馈：欢迎页选「不在项目中工作」→ 直接开聊，目录不出现在侧栏。
 * 原因：setCurrentDirectory 只写 URL + 最近使用，侧栏只渲染 savedDirectories。
 * 这里锁住三个语义：成功才登记、登记的是本次的目录、失败不登记。
 */
describe('useChatSession 工作目录登记', () => {
  beforeEach(() => {
    sendMessageAsyncMock.mockReset()
    errorHandlerMock.mockReset()
    getSelectableAgentsMock.mockReset().mockResolvedValue([])
    useSessionStateMock.mockReturnValue(null)
    registerSessionConsumerMock.mockReturnValue(vi.fn())
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => window.setTimeout(() => cb(0), 16))
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => clearTimeout(id))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function renderWith(onWorkDirectoryUsed: (directory: string) => void) {
    return renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
        onWorkDirectoryUsed,
      }),
    )
  }

  it('registers the directory after a successful send', async () => {
    sendMessageAsyncMock.mockResolvedValue(undefined)
    const onUsed = vi.fn()
    const { result } = renderWith(onUsed)

    await act(async () => {
      await result.current.handleSend('你好', [])
    })

    expect(onUsed).toHaveBeenCalledWith('/workspace/demo')
  })

  it('does not register when the send fails', async () => {
    sendMessageAsyncMock.mockRejectedValue(
      Object.assign(new Error('UnexpectedStatus: 413'), {
        reason: 'UnexpectedStatus',
        cause: { status: 413 },
      }),
    )
    const onUsed = vi.fn()
    const { result } = renderWith(onUsed)

    await act(async () => {
      const ok = await result.current.handleSend('你好', [])
      expect(ok).toBe(false)
    })

    expect(onUsed).not.toHaveBeenCalled()
  })

  it('surfaces the failure as an error notification instead of staying silent', async () => {
    sendMessageAsyncMock.mockRejectedValue(
      Object.assign(new Error('UnexpectedStatus: 413'), {
        reason: 'UnexpectedStatus',
        cause: { status: 413 },
      }),
    )
    const { result } = renderWith(vi.fn())

    await act(async () => {
      await result.current.handleSend('你好', [])
    })

    const { notificationStore } = await import('../store')
    const calls = vi.mocked(notificationStore.push).mock.calls
    const limitCall = calls.find(call => call[0] === 'error' && String(call[2]).includes('8.0 MB'))
    expect(limitCall).toBeTruthy()
    // 会话与目录都要带上，否则通知无法归类到项目行
    expect(limitCall?.[3]).toBe('session-1')
    expect(limitCall?.[4]).toBe('/workspace/demo')
  })

  it('shows the optimistic user message immediately, then aborts before sending the prompt', async () => {
    const order: string[] = []
    activeSessionStatusMap['session-1'] = { type: 'busy' }
    abortSessionMock.mockImplementation(async () => {
      order.push('abortSession')
      return true
    })
    sendMessageAsyncMock.mockImplementation(async () => {
      order.push('sendMessageAsync')
    })
    const { messageStore, activeSessionStore } = await import('../store')
    vi.mocked(messageStore.handleSessionIdle).mockImplementation(() => {
      order.push('handleSessionIdle')
    })
    vi.mocked(messageStore.upsertLocalMessage).mockImplementation(() => {
      order.push('upsertLocalMessage')
    })
    vi.mocked(activeSessionStore.applyOptimisticBusy).mockImplementation(() => {
      order.push('applyOptimisticBusy')
    })

    try {
      const { result } = renderWith(vi.fn())
      await act(async () => {
        await result.current.handleSend('打断发新消息', [])
      })

      expect(order.indexOf('handleSessionIdle')).toBeLessThan(order.indexOf('upsertLocalMessage'))
      expect(order.indexOf('upsertLocalMessage')).toBeLessThan(order.indexOf('applyOptimisticBusy'))
      expect(order.indexOf('applyOptimisticBusy')).toBeLessThan(order.indexOf('sendMessageAsync'))
      // 乐观消息不等 abort 往返；prompt 仍必须在 abort 之后
      expect(order.indexOf('upsertLocalMessage')).toBeLessThan(order.indexOf('abortSession'))
      expect(order.indexOf('abortSession')).toBeLessThan(order.indexOf('sendMessageAsync'))
    } finally {
      delete activeSessionStatusMap['session-1']
    }
  })
})

describe('useChatSession 跟进消息投递与队列提升', () => {
  beforeEach(async () => {
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState)
      .mockReset()
      .mockReturnValue({ messages: [] } as never)
    vi.mocked(messageStore.removeQueuedInbox).mockReset()
    sendMessageAsyncMock.mockReset().mockResolvedValue(undefined)
    cancelInboxItemMock.mockReset().mockResolvedValue(true)
    recoverPendingInboxMock.mockReset().mockResolvedValue(undefined)
    abortSessionMock.mockReset().mockResolvedValue(true)
    errorHandlerMock.mockReset()
    registerSessionConsumerMock.mockReset().mockReturnValue(vi.fn())
    getSelectableAgentsMock.mockReset().mockResolvedValue([])
    getPaneFullAutoModeMock.mockReset().mockReturnValue('off')
    onFullAutoChangeMock.mockReset().mockReturnValue(vi.fn())
    autoApproveSubscribeMock.mockReset().mockReturnValue(vi.fn())
    useSessionFamilyMock.mockReset().mockReturnValue([])
    useSessionStateMock.mockReset().mockReturnValue(null)
    refreshPendingRequestsMock.mockReset().mockResolvedValue(undefined)
    handlePermissionReplyMock.mockReset().mockResolvedValue(true)
    layoutState.queueFollowupMessages = false
    for (const key of Object.keys(activeSessionStatusMap)) {
      delete activeSessionStatusMap[key]
    }
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => window.setTimeout(() => cb(0), 16))
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => clearTimeout(id))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function renderSession() {
    return renderHook(() =>
      useChatSession({
        paneId: 'pane-1',
        chatAreaRef: { current: null },
        currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
        refetchModels: vi.fn(async () => {}),
        sessionId: 'session-1',
        navigateToSession: vi.fn(),
        navigateHome: vi.fn(),
      }),
    )
  }

  it('会话忙碌且默认立即发送时，handleSend 先中断再以 steer 投递', async () => {
    activeSessionStatusMap['session-1'] = { type: 'busy' }
    const { result } = renderSession()

    await act(async () => {
      await result.current.handleSend('新消息', [])
    })

    expect(abortSessionMock).toHaveBeenCalled()
    expect(sendMessageAsyncMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '新消息', delivery: 'steer' }),
      'local',
    )
  })

  it('开启排队偏好后，会话忙碌时 handleSend 不中断并以 queue 投递', async () => {
    layoutState.queueFollowupMessages = true
    activeSessionStatusMap['session-1'] = { type: 'busy' }
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.upsertLocalMessage).mockClear()
    const { result } = renderSession()

    await act(async () => {
      await result.current.handleSend('排队消息', [])
    })

    expect(abortSessionMock).not.toHaveBeenCalled()
    expect(sendMessageAsyncMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '排队消息', delivery: 'queue' }),
      'local',
    )
    // 排队消息不提前写进聊天流（只由「排队中」条承载），避免与投递后的消息重复
    expect(messageStore.upsertLocalMessage).not.toHaveBeenCalled()
  })

  it('显式 deliveryMode 可覆盖偏好设置', async () => {
    activeSessionStatusMap['session-1'] = { type: 'busy' }
    const { result } = renderSession()

    await act(async () => {
      await result.current.handleSend('临时排队', [], { deliveryMode: 'queue' })
    })

    expect(abortSessionMock).not.toHaveBeenCalled()
    expect(sendMessageAsyncMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '临时排队', delivery: 'queue' }),
      'local',
    )
  })

  it('会话空闲时即使开启排队偏好也以 steer 发送且不中断', async () => {
    layoutState.queueFollowupMessages = true
    const { result } = renderSession()

    await act(async () => {
      await result.current.handleSend('空闲发送', [])
    })

    expect(abortSessionMock).not.toHaveBeenCalled()
    expect(sendMessageAsyncMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '空闲发送', delivery: 'steer' }),
      'local',
    )
  })

  it('handlePromoteQueued 默认取队头：取消失效队列项、中断当前轮次并立即重发', async () => {
    activeSessionStatusMap['session-1'] = { type: 'busy' }
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState).mockReturnValue({
      messages: [],
      queuedInbox: [
        { id: 'q1', text: '队头消息', createdAt: 1 },
        { id: 'q2', text: '第二条', createdAt: 2 },
      ],
    } as never)
    const { result } = renderSession()

    let ok = false
    await act(async () => {
      ok = await result.current.handlePromoteQueued()
    })

    expect(ok).toBe(true)
    expect(messageStore.removeQueuedInbox).toHaveBeenCalledWith('session-1', 'q1')
    expect(cancelInboxItemMock).toHaveBeenCalledWith('session-1', 'q1', '/workspace/demo', 'local')
    expect(abortSessionMock).toHaveBeenCalled()
    expect(sendMessageAsyncMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '队头消息', delivery: 'steer' }),
      'local',
    )
  })

  it('handlePromoteQueued 指定 id 时提升对应条目', async () => {
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState).mockReturnValue({
      messages: [],
      queuedInbox: [
        { id: 'q1', text: '队头消息', createdAt: 1 },
        { id: 'q2', text: '第二条', createdAt: 2 },
      ],
    } as never)
    const { result } = renderSession()

    await act(async () => {
      await result.current.handlePromoteQueued('q2')
    })

    expect(cancelInboxItemMock).toHaveBeenCalledWith('session-1', 'q2', '/workspace/demo', 'local')
    expect(sendMessageAsyncMock).toHaveBeenCalledWith(expect.objectContaining({ text: '第二条' }), 'local')
  })

  it('纯附件排队项不会被提升，也不会被取消或移除', async () => {
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState).mockReturnValue({
      messages: [],
      queuedInbox: [{ id: 'q1', text: '', createdAt: 1 }],
    } as never)
    const { result } = renderSession()

    let ok = true
    await act(async () => {
      ok = await result.current.handlePromoteQueued()
    })

    expect(ok).toBe(false)
    expect(messageStore.removeQueuedInbox).not.toHaveBeenCalled()
    expect(cancelInboxItemMock).not.toHaveBeenCalled()
    expect(sendMessageAsyncMock).not.toHaveBeenCalled()
  })

  it('取消服务端排队项失败时恢复队列且不发送', async () => {
    cancelInboxItemMock.mockRejectedValue(new Error('cancel failed'))
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState).mockReturnValue({
      messages: [],
      queuedInbox: [{ id: 'q1', text: '队头消息', createdAt: 1 }],
    } as never)
    const { result } = renderSession()

    let ok = true
    await act(async () => {
      ok = await result.current.handlePromoteQueued()
    })

    expect(ok).toBe(false)
    expect(recoverPendingInboxMock).toHaveBeenCalledWith('local')
    expect(sendMessageAsyncMock).not.toHaveBeenCalled()
  })
})

describe('useChatSession 归档当前会话', () => {
  beforeEach(async () => {
    const { messageStore } = await import('../store')
    vi.mocked(messageStore.getSessionState)
      .mockReset()
      .mockReturnValue({ messages: [] } as never)
    updateSessionMock.mockReset().mockResolvedValue({})
    errorHandlerMock.mockReset()
    registerSessionConsumerMock.mockReset().mockReturnValue(vi.fn())
    getSelectableAgentsMock.mockReset().mockResolvedValue([])
    getPaneFullAutoModeMock.mockReset().mockReturnValue('off')
    onFullAutoChangeMock.mockReset().mockReturnValue(vi.fn())
    autoApproveSubscribeMock.mockReset().mockReturnValue(vi.fn())
    useSessionFamilyMock.mockReset().mockReturnValue([])
    useSessionStateMock.mockReset().mockReturnValue(null)
    refreshPendingRequestsMock.mockReset().mockResolvedValue(undefined)
    handlePermissionReplyMock.mockReset().mockResolvedValue(true)
    for (const key of Object.keys(activeSessionStatusMap)) {
      delete activeSessionStatusMap[key]
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function renderArchiveSession(initialSessionId: string, navigateHome: () => void) {
    return renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useChatSession({
          paneId: 'pane-1',
          chatAreaRef: { current: null },
          currentModel: { id: 'model-1', providerId: 'provider-1', variants: [] } as never,
          refetchModels: vi.fn(async () => {}),
          sessionId,
          navigateToSession: vi.fn(),
          navigateHome,
        }),
      { initialProps: { sessionId: initialSessionId } },
    )
  }

  it('归档完成前切到别的会话时，不跳回欢迎页', async () => {
    let resolveArchive: (() => void) | undefined
    updateSessionMock.mockReturnValue(
      new Promise<void>(resolve => {
        resolveArchive = () => resolve()
      }),
    )
    const navigateHome = vi.fn()
    const { result, rerender } = renderArchiveSession('session-a', navigateHome)

    let archivePromise: Promise<void> | undefined
    act(() => {
      archivePromise = result.current.handleArchiveSession()
    })
    rerender({ sessionId: 'session-b' })

    await act(async () => {
      resolveArchive?.()
      await archivePromise
    })

    expect(updateSessionMock).toHaveBeenCalledWith('session-a', expect.any(Object), '/workspace/demo', 'local')
    expect(navigateHome).not.toHaveBeenCalled()
  })

  it('仍停留在被归档会话时，归档完成后回到欢迎页', async () => {
    const navigateHome = vi.fn()
    const { result } = renderArchiveSession('session-a', navigateHome)

    await act(async () => {
      await result.current.handleArchiveSession()
    })

    expect(navigateHome).toHaveBeenCalledTimes(1)
  })
})
