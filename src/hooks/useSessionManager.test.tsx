import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetTurnHydrationCache, useSessionManager } from './useSessionManager'
import { HISTORY_TURN_BATCH_SIZE } from '../constants'
import { turnOutlineStore } from '../store/turnOutlineStore'
import { resetHistoryPrefetch } from '../api/historyPrefetch'

const {
  getSessionMock,
  getSessionTurnPageMock,
  getSessionFirstScreenMock,
  lightweightMessagesMock,
  getSessionOutlineEntriesMock,
  getSessionTurnMessagesMock,
  probeLightweightSupportMock,
  probeOutlineSupportMock,
  peekTurnSupportMock,
  peekLightweightSupportMock,
  peekOutlineSupportMock,
  getSessionStatusMock,
  messageStoreMock,
  activeSessionStoreMock,
  sessionErrorHandlerMock,
  revertMessageMock,
  extractUserMessageContentMock,
  backfillSessionUsageMock,
} = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  getSessionTurnPageMock: vi.fn(),
  getSessionFirstScreenMock: vi.fn(),
  lightweightMessagesMock: vi.fn(),
  getSessionOutlineEntriesMock: vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown> | null> => null),
  getSessionTurnMessagesMock: vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown> | null> => null),
  probeLightweightSupportMock: vi.fn(async () => false),
  probeOutlineSupportMock: vi.fn(async () => false),
  peekTurnSupportMock: vi.fn(),
  peekLightweightSupportMock: vi.fn(),
  peekOutlineSupportMock: vi.fn(),
  getSessionStatusMock: vi.fn(async () => ({})),
  messageStoreMock: {
    getSessionState: vi.fn(),
    setLoadState: vi.fn(),
    setLoadError: vi.fn(),
    setMessages: vi.fn(),
    updateSessionMetadata: vi.fn(),
    prependMessages: vi.fn(),
    setRevertState: vi.fn(),
    compressHistoricalTurns: vi.fn(() => false),
    // hydrateTurn 的两条落库路径（合并 / 骨架轮整段替换）
    hydrateMessages: vi.fn((..._args: unknown[]) => true),
    replaceTurnMessages: vi.fn((..._args: unknown[]) => true),
    setTurnSkeleton: vi.fn(),
    mergeTurnSkeleton: vi.fn(),
    getTrimmedCount: vi.fn(() => 0),
    settleByAuthoritativeIdle: vi.fn(() => false),
    getSessionChangeVersion: vi.fn(() => 0),
    getRevertGeneration: vi.fn(() => 0),
  },
  activeSessionStoreMock: {
    getSessionStatus: vi.fn(),
    setSessionIdleAt: vi.fn(),
  },
  sessionErrorHandlerMock: vi.fn(),
  revertMessageMock: vi.fn(),
  extractUserMessageContentMock: vi.fn((_message: unknown) => ({ text: 'hello', attachments: [] })),
  backfillSessionUsageMock: vi.fn(async () => {}),
}))

vi.mock('../api', () => ({
  getSession: (...args: unknown[]) => getSessionMock(...args),
  getSessionTurnPage: (...args: unknown[]) => getSessionTurnPageMock(...args),
  // 首屏两段式：测试里等价于「一次就取够」，不额外发第二段请求。
  // 需要验证分段行为时单独 mock getSessionFirstScreenMock。
  getSessionFirstScreen: (...args: unknown[]) => getSessionFirstScreenMock(...args),
  getSessionMessagePage: (...args: unknown[]) => getSessionTurnPageMock(...args),
  // 轮次骨架路径：只有 peekLightweightSupport 已确认支持时才会被调用。
  // 未知时首屏一律走按量分页，绝不为探测付几十 MB 的代价。
  getSessionLightweightMessages: (...args: unknown[]) => lightweightMessagesMock(...args),
  getSessionOutlineEntries: (...args: unknown[]) => getSessionOutlineEntriesMock(...(args as [])),
  getSessionTurnMessages: (...args: unknown[]) => getSessionTurnMessagesMock(...(args as [])),
  probeLightweightSupport: (...args: unknown[]) => probeLightweightSupportMock(...(args as [])),
  probeOutlineSupport: (...args: unknown[]) => probeOutlineSupportMock(...(args as [])),
  peekTurnSupport: (...args: unknown[]) => peekTurnSupportMock(...(args as [])),
  peekLightweightSupport: (...args: unknown[]) => peekLightweightSupportMock(...(args as [])),
  peekOutlineSupport: (...args: unknown[]) => peekOutlineSupportMock(...(args as [])),
  getSessionStatus: (...args: unknown[]) => getSessionStatusMock(...(args as [])),
  revertMessage: (...args: unknown[]) => revertMessageMock(...args),
  unrevertSession: vi.fn(),
  encodeBeforeCursor: (message: unknown) => `cursor:${(message as { info?: { id?: string } }).info?.id ?? ''}`,
  extractUserMessageContent: (message: unknown) => extractUserMessageContentMock(message),
  // 真实模块里的常量：hydrateTurn 用它当单页上限
  LIGHTWEIGHT_MESSAGE_LIMIT: 200,
}))

vi.mock('../store', () => ({
  messageStore: messageStoreMock,
  activeSessionStore: activeSessionStoreMock,
}))

// 上下文用量兜底会真的打网络（session.context），测试里必须隔离。
// 它由 loadSession 通过调度器异步调用，若让真实实现跑起来，失败路径会变成
// unhandled rejection —— 表现为「断言全过但退出码非 0」。
//
// ⚠️ 调用入口是 `scheduleBackfillSessionUsage`（首屏渲染后再跑），不是
// `backfillSessionUsage`。这里把调度器直接接成同步调用，测试才能断言到。
vi.mock('../api/contextBackfill', () => ({
  scheduleBackfillSessionUsage: (...args: unknown[]) => backfillSessionUsageMock(...(args as [])),
  backfillSessionUsage: (...args: unknown[]) => backfillSessionUsageMock(...(args as [])),
  scheduleOutlineBackfill: (run: () => void) => run(),
  scheduleHistoryBackfill: (run: () => void) => run(),
  resetContextBackfill: vi.fn(),
}))

vi.mock('../utils', () => ({
  sessionErrorHandler: (...args: unknown[]) => sessionErrorHandlerMock(...args),
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

describe('useSessionManager', () => {
  beforeEach(() => {
    getSessionMock.mockReset()
    getSessionTurnPageMock.mockReset()
    getSessionFirstScreenMock.mockReset()
    // 默认:首屏两段式等价于「一次取够」,不额外发第二段请求
    getSessionFirstScreenMock.mockImplementation(async (...args: unknown[]) => {
      const page = await getSessionTurnPageMock(...args)
      return { ...page, complete: true }
    })
    lightweightMessagesMock.mockReset()
    getSessionOutlineEntriesMock.mockReset()
    getSessionOutlineEntriesMock.mockResolvedValue(null)
    probeLightweightSupportMock.mockReset()
    probeLightweightSupportMock.mockResolvedValue(false)
    probeOutlineSupportMock.mockReset()
    probeOutlineSupportMock.mockResolvedValue(false)
    peekTurnSupportMock.mockReset()
    peekTurnSupportMock.mockReturnValue(false)
    getSessionTurnMessagesMock.mockReset()
    getSessionTurnMessagesMock.mockResolvedValue(null)
    peekLightweightSupportMock.mockReset()
    peekLightweightSupportMock.mockReturnValue(undefined)
    peekOutlineSupportMock.mockReset()
    peekOutlineSupportMock.mockReturnValue(undefined)
    getSessionStatusMock.mockReset()
    getSessionStatusMock.mockResolvedValue({})
    activeSessionStoreMock.getSessionStatus.mockReset()
    activeSessionStoreMock.getSessionStatus.mockReturnValue(undefined)
    activeSessionStoreMock.setSessionIdleAt.mockReset()
    messageStoreMock.getSessionState.mockReset()
    messageStoreMock.setLoadState.mockReset()
    messageStoreMock.setLoadError.mockReset()
    messageStoreMock.setMessages.mockReset()
    messageStoreMock.updateSessionMetadata.mockReset()
    messageStoreMock.prependMessages.mockReset()
    messageStoreMock.setRevertState.mockReset()
    messageStoreMock.compressHistoricalTurns.mockReset()
    messageStoreMock.compressHistoricalTurns.mockReturnValue(false)
    messageStoreMock.hydrateMessages.mockReset()
    messageStoreMock.hydrateMessages.mockReturnValue(false)
    messageStoreMock.getTrimmedCount.mockReset()
    messageStoreMock.settleByAuthoritativeIdle.mockReset()
    messageStoreMock.getTrimmedCount.mockReturnValue(0)
    messageStoreMock.getRevertGeneration.mockReset()
    messageStoreMock.getRevertGeneration.mockReturnValue(0)
    messageStoreMock.mergeTurnSkeleton.mockReset()
    resetHistoryPrefetch()
    resetTurnHydrationCache()
    sessionErrorHandlerMock.mockReset()
    revertMessageMock.mockReset()
    extractUserMessageContentMock.mockReset()

    messageStoreMock.getSessionState.mockReturnValue(null)
    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/workspace/demo' })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    revertMessageMock.mockResolvedValue({})
    extractUserMessageContentMock.mockReturnValue({ text: 'hello', attachments: [] })
  })

  it('reports missing route sessions when loading returns not found', async () => {
    const onSessionMissing = vi.fn()
    const notFoundError = Object.assign(new Error('session not found'), { status: 404 })
    getSessionMock.mockRejectedValue(notFoundError)
    getSessionTurnPageMock.mockRejectedValue(notFoundError)

    renderHook(() =>
      useSessionManager({
        sessionId: 'missing-session',
        directory: '/workspace/demo',
        onSessionMissing,
      }),
    )

    await waitFor(() => {
      expect(onSessionMissing).toHaveBeenCalledWith('missing-session')
    })

    expect(messageStoreMock.setLoadState).toHaveBeenCalledWith('missing-session', 'loading')
    expect(messageStoreMock.setLoadError).toHaveBeenCalledWith(
      'missing-session',
      expect.objectContaining({ name: 'APIError' }),
    )
  })

  it('probes once on a cold cache, then falls back to paging when unsupported', async () => {
    /**
     * 冷缓存（第一次打开）时先探测一次，再决定走骨架还是分页。
     *
     * 探测很便宜：只要响应头，body 立刻 cancel。相比「先分页、下次才用骨架」，
     * 多付一个往返能省下几 MB 的分页拉取，是划算的。
     *
     * 关键安全点：**探测判定不支持时绝不发骨架请求**。旧版 Agent 会把
     * `X-Lightweight: skeleton` 原样透传给 opencode，拿到的是单条普通消息 ——
     * 若当成整段用，会话就只剩最后一条。
     */
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    peekLightweightSupportMock.mockReturnValue(undefined)
    probeLightweightSupportMock.mockResolvedValue(false)

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    // 冷缓存 → 探测过一次
    expect(probeLightweightSupportMock).toHaveBeenCalled()
    // 判定不支持 → 不拉骨架，走分页
    expect(lightweightMessagesMock).not.toHaveBeenCalled()
    expect(getSessionTurnPageMock).toHaveBeenCalled()
  })

  it('uses the turn skeleton path once support is confirmed', async () => {
    // 缓存确认支持 → 首屏走骨架（整段、每轮只有提问 + 回复），不再分页。
    peekLightweightSupportMock.mockReturnValue(true)
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, parts: [] },
      ],
      hasMore: false,
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    // 骨架路径生效：不再走分页（具体调用次数取决于 effect 是否也触发一次加载）
    expect(lightweightMessagesMock).toHaveBeenCalled()
    expect(getSessionTurnPageMock).not.toHaveBeenCalled()
  })

  it('prefetches older skeleton pages in the background and consumes them on demand', async () => {
    peekLightweightSupportMock.mockReturnValue(true)
    const initialMessages = [
      { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
      { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, parts: [] },
    ]
    const olderMessage = { info: { id: 'user-0', role: 'user', time: { created: 0 } }, parts: [] }
    const olderTurns = new Map([['user-0', { stepCount: 1 }]])
    lightweightMessagesMock.mockImplementation(async (...args: unknown[]) => {
      const options = args[3] as { cursor?: string } | undefined
      if (options?.cursor === 'cursor-tail') {
        return {
          messages: [olderMessage],
          hasMore: true,
          nextCursor: 'cursor-prev',
          turns: olderTurns,
          unsettledTurns: [],
        }
      }
      if (options?.cursor === 'cursor-prev') {
        return { messages: [], hasMore: false, nextCursor: undefined, turns: new Map(), unsettledTurns: [] }
      }
      return {
        messages: initialMessages,
        hasMore: true,
        nextCursor: 'cursor-tail',
        turns: new Map([['user-1', { stepCount: 0 }]]),
        unsettledTurns: [],
      }
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    await waitFor(() => {
      expect(lightweightMessagesMock).toHaveBeenCalledWith(
        'session-1',
        '/workspace/demo',
        expect.anything(),
        expect.objectContaining({ cursor: 'cursor-tail' }),
      )
      expect(lightweightMessagesMock).toHaveBeenCalledWith(
        'session-1',
        '/workspace/demo',
        expect.anything(),
        expect.objectContaining({ cursor: 'cursor-prev' }),
      )
    })
    expect(messageStoreMock.prependMessages).not.toHaveBeenCalled()

    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, content: [], parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, content: [], parts: [] },
      ],
      directory: '/workspace/demo',
      loadedFromSkeleton: true,
      hasMoreHistory: true,
      historyCursor: 'cursor-tail',
    })
    const callsBeforeConsume = lightweightMessagesMock.mock.calls.length

    await act(async () => {
      await result.current.loadMoreHistory('session-1')
    })

    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith(
      'session-1',
      [olderMessage],
      true,
      'cursor-prev',
    )
    expect(messageStoreMock.mergeTurnSkeleton).toHaveBeenCalledWith('session-1', olderTurns)
    expect(lightweightMessagesMock.mock.calls.length).toBe(callsBeforeConsume)
  })

  it('merges outline entries from prefetched skeleton pages as they arrive', async () => {
    peekLightweightSupportMock.mockReturnValue(true)
    const olderUser = {
      info: { id: 'older-1', role: 'user', time: { created: 5 } },
      parts: [{ id: 'p-older', type: 'text', text: '更早的问题' }],
    }
    lightweightMessagesMock.mockImplementation(async (...args: unknown[]) => {
      const options = args[3] as { cursor?: string } | undefined
      if (options?.cursor === 'cursor-tail') {
        return {
          messages: [olderUser],
          hasMore: false,
          nextCursor: undefined,
          turns: new Map(),
          unsettledTurns: [],
        }
      }
      return {
        messages: [
          { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
          { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, parts: [] },
        ],
        hasMore: true,
        nextCursor: 'cursor-tail',
        turns: new Map([['user-1', { stepCount: 0 }]]),
        unsettledTurns: [],
      }
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    const mergeSpy = vi.spyOn(turnOutlineStore, 'merge')

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    await waitFor(() => {
      const mergedIds = mergeSpy.mock.calls.flatMap(call =>
        (call[2] as Array<{ messageId: string }>).map(entry => entry.messageId),
      )
      expect(mergedIds).toContain('older-1')
    })
    mergeSpy.mockRestore()
  })

  it('falls back to an on-demand skeleton fetch when no prefetched page matches the cursor', async () => {
    peekLightweightSupportMock.mockReturnValue(true)
    lightweightMessagesMock.mockResolvedValueOnce({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, parts: [] },
      ],
      hasMore: false,
      nextCursor: undefined,
      turns: new Map([['user-1', { stepCount: 0 }]]),
      unsettledTurns: [],
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    const olderMessage = { info: { id: 'user-0', role: 'user', time: { created: 0 } }, parts: [] }
    lightweightMessagesMock.mockResolvedValueOnce({
      messages: [olderMessage],
      hasMore: false,
      nextCursor: undefined,
      turns: new Map([['user-0', { stepCount: 0 }]]),
      unsettledTurns: [],
    })
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, content: [], parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, content: [], parts: [] },
      ],
      directory: '/workspace/demo',
      loadedFromSkeleton: true,
      hasMoreHistory: true,
      historyCursor: 'cursor-missing',
    })

    await act(async () => {
      await result.current.loadMoreHistory('session-1')
    })

    expect(lightweightMessagesMock).toHaveBeenCalledWith(
      'session-1',
      '/workspace/demo',
      expect.anything(),
      expect.objectContaining({ cursor: 'cursor-missing' }),
    )
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith(
      'session-1',
      [olderMessage],
      false,
      undefined,
    )
  })

  it('skips the network status lookup when the local store already knows the session is running', async () => {
    // A2：statusMap 与服务端同源，本地复合 key 命中 busy 时，不必再为
    // 「是否补偿最后一个运行轮」发一次 /session/active（经隧道约 1.1s）。
    peekLightweightSupportMock.mockReturnValue(true)
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 2 } }, parts: [] },
      ],
      hasMore: false,
      turns: new Map([['user-1', { status: 'completed' }]]),
      unsettledTurns: [],
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    activeSessionStoreMock.getSessionStatus.mockReturnValue({ type: 'busy' })
    getSessionStatusMock.mockClear()

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    // 本地忙 → 直接用本地状态，不再回源
    expect(activeSessionStoreMock.getSessionStatus).toHaveBeenCalledWith('session-1')
    expect(getSessionStatusMock).not.toHaveBeenCalled()
  })

  it('falls back to the network status lookup when the local store has no running evidence', async () => {
    // statusMap 只含 busy/retry（idle 即移除）且按 directory 分片，「本地没有」
    // ≠「服务端没在跑」：此时必须回源，补偿分支语义与旧实现一致（回源 map 以
    // 裸 session id 为键，须先解析 sid）。
    peekLightweightSupportMock.mockReturnValue(true)
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 2 } }, parts: [] },
      ],
      hasMore: false,
      turns: new Map([['user-1', { status: 'completed' }]]),
      unsettledTurns: [],
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    activeSessionStoreMock.getSessionStatus.mockReturnValue(undefined)
    getSessionStatusMock.mockResolvedValue({ 'session-1': { type: 'busy' } })
    getSessionStatusMock.mockClear()

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    // 本地没有佐证 → 回源；裸 id 命中 running → 仍走未定稿补拉
    expect(getSessionStatusMock).toHaveBeenCalled()
  })

  it('backfills usage on the skeleton path (it returns early, before the shared tail call)', async () => {
    /**
     * 回归：骨架路径在补完大纲后直接 `return`，走不到末尾的统一
     * `backfillSessionUsage` 调用。于是「进入会话」时 tokens 全部缺失：
     * 上下文圆环按字符估算、轮次统计全是「—」、TPS 为 0 ——
     * 只有发一条消息（走完整拉取）后才突然正常。
     */
    peekLightweightSupportMock.mockReturnValue(true)
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'user-1', role: 'user', time: { created: 1 } }, parts: [] },
        { info: { id: 'reply-1', role: 'assistant', time: { created: 1 } }, parts: [] },
      ],
      hasMore: false,
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    backfillSessionUsageMock.mockClear()

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    expect(backfillSessionUsageMock).toHaveBeenCalled()
  })

  it('loads history by turn batch with the store cursor', async () => {
    const apiMessage = {
      info: { id: 'message-0', role: 'user', time: { created: 1 } },
      content: [], parts: [],
    }
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [{ info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] }],
      directory: '/workspace/demo',
      hasMoreHistory: true,
      historyCursor: 'cursor-1',
    })
    getSessionTurnPageMock.mockResolvedValue({ messages: [apiMessage], nextCursor: 'cursor-2', hasMore: true })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    expect(getSessionTurnPageMock).toHaveBeenCalledWith(
      'session-1',
      HISTORY_TURN_BATCH_SIZE,
      'cursor-1',
      '/workspace/demo',
      expect.anything(),
      expect.objectContaining({ pageLimit: expect.any(Number) }),
    )
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith('session-1', [apiMessage], true, 'cursor-2')
  })

  it('stops auto-loading when a has-cursor page overlaps fully with loaded messages', async () => {
    // v2 边界：带游标翻页，服务端却返回与内存完全重叠的一页（且仍报 hasMore）。
    // 去重后没有任何新内容 —— 不能把 hasMoreHistory 续成 true，也不能保留耗尽的游标，
    // 否则 ChatArea 在顶部反复触发 loadMore，形成「加载历史记录…」无限循环。
    const kept = { info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] }
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [kept],
      loadState: 'loaded',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: true,
      historyCursor: 'cursor-1',
    })
    messageStoreMock.getTrimmedCount.mockReturnValue(0)
    getSessionTurnPageMock.mockResolvedValue({ messages: [kept], nextCursor: 'cursor-2', hasMore: true })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    // 有游标 → 确实发起了翻页，但一条都没补到：hasMore=false 且游标清空，循环终止
    expect(getSessionTurnPageMock).toHaveBeenCalledWith(
      'session-1',
      HISTORY_TURN_BATCH_SIZE,
      'cursor-1',
      '/workspace/demo',
      expect.anything(),
      expect.objectContaining({ pageLimit: expect.any(Number) }),
    )
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith('session-1', [], false, undefined)
  })

  it('loads older history by turn batch when the server returns no cursor', async () => {
    const apiMessage = {
      info: { id: 'message-0', role: 'user', time: { created: 1 } },
      content: [], parts: [],
    }
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        { info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] },
        { info: { id: 'message-2', role: 'assistant', time: { created: 3 } }, content: [], parts: [] },
      ],
      directory: '/workspace/demo',
      hasMoreHistory: true,
      historyCursor: undefined,
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [apiMessage],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    // 无游标（旧版 serve）：以不少于 HISTORY_TURN_BATCH_SIZE 的轮数从最新端补齐
    const historyCalls = getSessionTurnPageMock.mock.calls.filter(call => call[2] === undefined && (call[1] as number) >= HISTORY_TURN_BATCH_SIZE)
    expect(historyCalls).toHaveLength(1)
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith('session-1', [apiMessage], false, undefined)
  })

  it('loads forward until the target message is in memory', async () => {
    const target = { info: { id: 'target', role: 'user', time: { created: 1 } }, content: [], parts: [] }
    let state: {
      messages: Array<{ info: Record<string, unknown>; content: unknown[]; parts: unknown[] }>
      directory: string
      hasMoreHistory: boolean
      historyCursor: string | undefined
    } = {
      messages: [{ info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] }],
      directory: '/workspace/demo',
      hasMoreHistory: true,
      historyCursor: 'cursor-1',
    }
    messageStoreMock.getSessionState.mockImplementation(() => state)
    getSessionTurnPageMock.mockImplementation(async () => {
      state = { ...state, messages: [target, ...state.messages], historyCursor: undefined, hasMoreHistory: false }
      return { messages: [target], nextCursor: undefined, hasMore: false }
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    let found = false
    await act(async () => {
      found = await result.current.loadUntilMessage('target')
    })

    expect(found).toBe(true)
  })

  it('does not request history when the session is already at the earliest message', async () => {
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [{ info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] }],
      loadState: 'loaded',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: false,
      historyCursor: undefined,
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    expect(getSessionTurnPageMock).not.toHaveBeenCalled()
  })

  it('does not re-arm hasMoreHistory when a no-cursor refetch yields no older messages', async () => {
    // 大会话「一次拉全」后被裁剪：服务端说没有更早历史，本地存在缺口。
    const kept = { info: { id: 'message-kept', role: 'assistant', time: { created: 9 } }, content: [], parts: [] }
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [kept],
      loadState: 'loaded',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: false,
      historyCursor: undefined,
    })
    messageStoreMock.getTrimmedCount.mockReturnValue(700)
    // 重拉的「最新一页」与内存完全重叠 → 去重后没有任何新内容
    getSessionTurnPageMock.mockResolvedValue({
      messages: [kept],
      nextCursor: 'cursor-next',
      hasMore: true,
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    // 有缺口时确实发起了一次补拉
    expect(getSessionTurnPageMock).toHaveBeenCalled()
    // 关键：一条新内容都没补到，就不能把页面再次置为「还有历史」——
    // 否则 ChatArea 会立刻再触发 loadMore，形成「加载历史记录」循环。
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith('session-1', [], false, 'cursor-next')
  })

  it('keeps hasMoreHistory when a no-cursor refetch does bring older messages', async () => {
    const kept = { info: { id: 'message-kept', role: 'assistant', time: { created: 9 } }, content: [], parts: [] }
    const older = { info: { id: 'message-older', role: 'user', time: { created: 1 } }, content: [], parts: [] }
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [kept],
      loadState: 'loaded',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: false,
      historyCursor: undefined,
    })
    messageStoreMock.getTrimmedCount.mockReturnValue(700)
    getSessionTurnPageMock.mockResolvedValue({
      messages: [older, kept],
      nextCursor: 'cursor-next',
      hasMore: true,
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    // 补到了更早内容且服务端仍报 hasMore → 保留「还有历史」，上滑可继续
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith('session-1', [older], true, 'cursor-next')
  })

  it('auto-recovers the trimmed gap right after a load without waiting for scroll', async () => {
    // 场景：首屏一次拉全后被内存预算裁掉最旧一段。若不主动补，
    // 缺口只能靠用户手动上滑 —— 而那条路径还有 userScrolled 判定问题，
    // 实际表现就是「会话最前面几轮永远看不到」。
    const kept = { info: { id: 'msg-kept', role: 'assistant', time: { created: 9 } }, content: [], parts: [] }
    const older = { info: { id: 'msg-older', role: 'user', time: { created: 1 } }, content: [], parts: [] }

    messageStoreMock.getSessionState.mockReturnValue({
      messages: [kept],
      loadState: 'idle',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: false,
      historyCursor: undefined,
    })
    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/workspace/demo' })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [older, kept],
      nextCursor: 'cursor-next',
      hasMore: false,
    })
    // 拉全后 setMessages 触发裁剪 → 缺口 700
    messageStoreMock.getTrimmedCount.mockReturnValue(700)

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    // 加载即自动补缺口：无需任何用户滚动
    await waitFor(() => {
      expect(messageStoreMock.prependMessages).toHaveBeenCalled()
    })
    const [sid, candidates] = messageStoreMock.prependMessages.mock.calls.at(-1) as [string, unknown[]]
    expect(sid).toBe('session-1')
    expect(candidates).toEqual([older])
  })

  it('applies the background "fill remaining turns" even when trim recovery bumps the load sequence', async () => {
    /**
     * 回归:首屏被内存预算裁剪时,代码先安排「后台补齐剩余轮次」(firstScreen.rest),
     * 紧接着触发 trim 恢复(内部走 loadMoreHistory)。后者会递增共享的
     * loadSequenceRef,续补若用 isStale() 判废,结果一到就被丢弃 —— 大会话的补齐
     * 永远不生效。正确判据是本次加载的 abort 信号。
     */
    const kept = { info: { id: 'msg-kept', role: 'assistant', time: { created: 9 } }, content: [], parts: [] }
    const older = { info: { id: 'msg-older', role: 'user', time: { created: 1 } }, content: [], parts: [] }

    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/workspace/demo' })
    getSessionFirstScreenMock.mockResolvedValue({
      messages: [kept],
      hasMore: true,
      nextCursor: 'cursor-1',
      complete: false,
      rest: async () => ({ messages: [older, kept], hasMore: false, nextCursor: undefined }),
    })
    // trim 恢复会走 loadMoreHistory;让它取不到新内容,确保 prepend 的 older 只可能来自续补
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [kept],
      loadState: 'idle',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: false,
      historyCursor: undefined,
    })
    // 有裁剪 → 触发 trim 恢复,它会递增 loadSequenceRef
    messageStoreMock.getTrimmedCount.mockReturnValue(700)

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    await waitFor(() => {
      const gotOlder = messageStoreMock.prependMessages.mock.calls.some(call => {
        const list = call[1] as Array<{ info?: { id?: string } }>
        return Array.isArray(list) && list.some(m => m.info?.id === 'msg-older')
      })
      expect(gotOlder).toBe(true)
    })
  })

  it('gap recovery fetches OLDER from the oldest loaded message, not the newest page', async () => {
    // 回归：大会话（2245 条）窗口被裁出缺口后，旧实现用 before=undefined 重拉
    // 「最新一页」——与内存窗口重叠、去重后 0 条，缺口永不归零，ChatArea 在顶部
    // 无限自动加载「加载历史记录…」。正确做法是从「内存里最旧一条」向前翻页。
    const oldest = { info: { id: 'msg-oldest', role: 'user', time: { created: 100 } }, content: [], parts: [] }
    const newer = { info: { id: 'msg-newer', role: 'assistant', time: { created: 200 } }, content: [], parts: [] }
    const older = { info: { id: 'msg-older', role: 'user', time: { created: 50 } }, content: [], parts: [] }
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [oldest, newer],
      loadState: 'loaded',
      isStale: false,
      directory: '/workspace/demo',
      hasMoreHistory: true,
      historyCursor: undefined,
    })
    messageStoreMock.getTrimmedCount.mockReturnValue(700)
    getSessionTurnPageMock.mockResolvedValue({ messages: [older], nextCursor: 'cursor-next', hasMore: true })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadMoreHistory()
    })

    // 关键：带上了指向最旧一条之前的游标，而不是 before=undefined 重拉最新端
    expect(getSessionTurnPageMock).toHaveBeenCalledWith(
      'session-1',
      HISTORY_TURN_BATCH_SIZE,
      'cursor:msg-oldest',
      '/workspace/demo',
      expect.anything(),
      expect.objectContaining({ pageLimit: expect.any(Number) }),
    )
    expect(messageStoreMock.prependMessages).toHaveBeenCalledWith('session-1', [older], true, 'cursor-next')
  })

  it('does not attempt gap recovery when nothing was trimmed', async () => {
    messageStoreMock.getSessionState.mockReturnValue(null)
    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/workspace/demo' })
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    // 未发生裁剪
    messageStoreMock.getTrimmedCount.mockReturnValue(0)
    messageStoreMock.compressHistoricalTurns.mockReturnValue(false)

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-1')
    })

    // 没有缺口就不该多发一次补拉请求（省一次隧道往返）
    expect(messageStoreMock.prependMessages).not.toHaveBeenCalled()
  })

  it('keeps showing existing messages while force-refreshing a loaded session', async () => {
    // 重连/host 切换后的 force 刷新不应把 loadState 打回 loading：
    // ChatPane 用 loadState === 'loaded' 决定是否挂载 ChatArea，一旦回落，
    // 已渲染的对话会被卸载、闪一次全屏 loading、再重挂，滚动位置丢失。
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [{ info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] }],
      loadState: 'loaded',
      isStale: false,
      isStreaming: false,
      directory: '/workspace/demo',
      hasMoreHistory: false,
      historyCursor: undefined,
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [{ info: { id: 'message-1', role: 'user', time: { created: 2 } }, content: [], parts: [] }],
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    messageStoreMock.setLoadState.mockClear()

    await act(async () => {
      await result.current.loadSession('session-1', { force: true })
    })

    expect(messageStoreMock.setLoadState).not.toHaveBeenCalledWith('session-1', 'loading')
    expect(messageStoreMock.setMessages).toHaveBeenCalled()
  })

  it('still shows the loading state when the session has no displayed messages yet', async () => {
    messageStoreMock.getSessionState.mockReturnValue(null)
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    await act(async () => {
      await result.current.loadSession('session-2')
    })

    expect(messageStoreMock.setLoadState).toHaveBeenCalledWith('session-2', 'loading')
  })

  it('retries a transient Failed to fetch and succeeds without surfacing an error', async () => {
    vi.useFakeTimers()
    try {
      messageStoreMock.getSessionState.mockReturnValue(null)
      getSessionTurnPageMock
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({ messages: [], nextCursor: undefined, hasMore: false })

      const { result } = renderHook(() =>
        useSessionManager({ sessionId: null, directory: '/workspace/demo' }),
      )

      const loadPromise = result.current.loadSession('session-1')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
        await loadPromise
      })

      expect(getSessionTurnPageMock).toHaveBeenCalledTimes(2)
      expect(messageStoreMock.setMessages).toHaveBeenCalled()
      expect(messageStoreMock.setLoadError).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up after retries and surfaces the error', async () => {
    vi.useFakeTimers()
    try {
      messageStoreMock.getSessionState.mockReturnValue(null)
      getSessionTurnPageMock.mockRejectedValue(new TypeError('Failed to fetch'))

      const { result } = renderHook(() =>
        useSessionManager({ sessionId: null, directory: '/workspace/demo' }),
      )

      const loadPromise = result.current.loadSession('session-1')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
        await loadPromise
      })

      // 1 次初始 + 2 次重试（退避已缩短为 [300, 800]，最多 3 次尝试）
      expect(getSessionTurnPageMock).toHaveBeenCalledTimes(3)
      expect(messageStoreMock.setLoadError).toHaveBeenCalledWith('session-1', expect.objectContaining({ name: 'APIError' }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a 404 session-not-found error', async () => {
    vi.useFakeTimers()
    try {
      messageStoreMock.getSessionState.mockReturnValue(null)
      const notFound = Object.assign(new Error('session not found'), { status: 404 })
      getSessionTurnPageMock.mockRejectedValue(notFound)

      const { result } = renderHook(() =>
        useSessionManager({ sessionId: null, directory: '/workspace/demo' }),
      )

      const loadPromise = result.current.loadSession('session-1')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
        await loadPromise
      })

      expect(getSessionTurnPageMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a timeout error', async () => {
    vi.useFakeTimers()
    try {
      messageStoreMock.getSessionState.mockReturnValue(null)
      const timeout = new Error('v2 message request timed out')
      timeout.name = 'TimeoutError'
      getSessionTurnPageMock.mockRejectedValue(timeout)

      const { result } = renderHook(() =>
        useSessionManager({ sessionId: null, directory: '/workspace/demo' }),
      )

      const loadPromise = result.current.loadSession('session-1')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
        await loadPromise
      })

      expect(getSessionTurnPageMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('requestUndo issues the network call but does not commit state', async () => {
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        {
          info: { id: 'message-1', role: 'user', time: { created: 1 }, model: { providerID: 'p', modelID: 'm' }, agent: 'build' },
          content: [], parts: [],
        },
        { info: { id: 'message-2', role: 'assistant', time: { created: 2 } }, content: [], parts: [] },
      ],
      directory: '/workspace/demo',
    })

    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    let revertState: unknown
    await act(async () => {
      revertState = await result.current.requestUndo('message-1')
    })

    expect(revertMessageMock).toHaveBeenCalledWith('session-1', 'message-1', undefined, '/workspace/demo', expect.anything())
    expect(revertState).toMatchObject({ messageId: 'message-1' })
    // 拆分后 requestUndo 不落状态，由 commitUndo 负责
    expect(messageStoreMock.setRevertState).not.toHaveBeenCalled()
  })

  it('commitUndo applies the revert state to the store', async () => {
    const { result } = renderHook(() =>
      useSessionManager({ sessionId: 'session-1', directory: '/workspace/demo' }),
    )

    act(() => {
      result.current.commitUndo({ messageId: 'message-1', history: [] })
    })

    expect(messageStoreMock.setRevertState).toHaveBeenCalledWith('session-1', {
      messageId: 'message-1',
      history: [],
    })
  })
})

describe('hydrateTurn（展开折叠块回拉）', () => {
  /**
   * 回归：偶发「展开最新轮次一片空白，多刷几次又好了」。
   *
   * 三个成因，都已修：
   *   1. 请求条数用 turnMessages.length —— 骨架态内存里只有 2 条，只拉回 2 条
   *   2. 时间戳切分遇到毫秒级偏移把整轮剔光，然后静默 return
   *   3. 用 loadSequenceRef 判并发 —— 与首屏加载竞争时丢弃结果且不重试
   */
  const TURN_USER = 'msg_user_1'
  const NEXT_USER = 'msg_user_2'

  function assistantMsg(id: string, created: number) {
    return {
      info: { id, role: 'assistant', time: { created, completed: created + 10 } },
      content: [{ id: `${id}-p`, type: 'text', text: 'x', sessionID: 's', messageID: id }],
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/w' })
    // 只清返回值，不清调用记录（hydrateTurn 的断言依赖它）
    getSessionTurnPageMock.mockClear()
    peekTurnSupportMock.mockReset()
    peekTurnSupportMock.mockReturnValue(false)
    getSessionTurnMessagesMock.mockReset()
    getSessionTurnMessagesMock.mockResolvedValue(null)
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
    resetTurnHydrationCache()
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        // 骨架态：本轮只有 user + 最终回复两条
        { info: { id: TURN_USER, role: 'user', time: { created: 1000 } }, content: [], isCompressed: true },
        {
          info: { id: 'reply_1', role: 'assistant', time: { created: 1000, completed: 1000 } },
          content: [],
          // 骨架/压缩态：hydrateTurn 靠它判断「这一轮需要回拉」
          isCompressed: true,
        },
        { info: { id: NEXT_USER, role: 'user', time: { created: 5000 } }, content: [], isCompressed: true },
      ],
      directory: '/w',
    })
  })

  it('按单页上限请求，而不是按内存里的条数', async () => {
    // 内存只有 2 条，旧实现只请求 2 条 → 展开后几乎空白
    getSessionTurnPageMock.mockResolvedValue({ messages: [assistantMsg('a1', 1100)], nextCursor: undefined, hasMore: false })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    // 清掉挂载时的首屏分页调用，只观察 hydrateTurn 自己发的那次
    getSessionTurnPageMock.mockClear()

    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })

    // 首屏分页用的是小 limit（3）；hydrateTurn 必须用单页上限 200。
    // 直接找 limit===200 的调用，避免受首屏请求顺序影响。
    const limits = getSessionTurnPageMock.mock.calls.map(c => c[1])
    expect(limits).toContain(200)
  })

  it('用消息 id 切分区间，不依赖毫秒级时间戳', async () => {
    // assistant 的 created 比 user 晚 1ms：旧的 >= turnStart 比较会命中，
    // 但一旦骨架时间与真实时间差更多就会把整轮剔光
    getSessionTurnPageMock.mockResolvedValue({
      messages: [assistantMsg('a1', 1001), assistantMsg('a2', 1002)],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })

    // 拿到了内容 → 交给 store（骨架轮走替换，普通轮走合并）
    const replaced = (messageStoreMock.replaceTurnMessages.mock.calls.at(-1) as unknown[] | undefined)?.[2] as
      | unknown[]
      | undefined
    const merged = (messageStoreMock.hydrateMessages.mock.calls.at(-1) as unknown[] | undefined)?.[1] as
      | unknown[]
      | undefined
    const applied = replaced ?? merged
    expect(applied).toHaveLength(2)
  })

  it('多回复骨架轮只有末条带 lightweight，展开时仍整轮替换补回过程消息', async () => {
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        { info: { id: TURN_USER, role: 'user', time: { created: 1000 } }, content: [] },
        {
          info: { id: 'reply_1', role: 'assistant', time: { created: 1010, completed: 1010 } },
          content: [{ id: 'p1', type: 'text', text: '过程说明', sessionID: 's', messageID: 'reply_1' }],
          isCompressed: false,
        },
        {
          info: { id: 'reply_2', role: 'assistant', time: { created: 1020, completed: 1020 } },
          content: [{ id: 'p2', type: 'text', text: '部分回答', sessionID: 's', messageID: 'reply_2' }],
          isCompressed: true,
          skeletonSnapshot: true,
          compressedStats: { reasoningCount: 0, stepCount: 3 },
        },
        { info: { id: NEXT_USER, role: 'user', time: { created: 5000 } }, content: [] },
      ],
      directory: '/w',
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [
        { info: { id: TURN_USER, role: 'user', time: { created: 1000 } }, content: [] },
        assistantMsg('a1', 1100),
        assistantMsg('a2', 1200),
      ],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {})
    messageStoreMock.replaceTurnMessages.mockClear()
    messageStoreMock.hydrateMessages.mockClear()

    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })

    expect(messageStoreMock.replaceTurnMessages).toHaveBeenCalled()
    expect(messageStoreMock.hydrateMessages).not.toHaveBeenCalled()
    const replaced = messageStoreMock.replaceTurnMessages.mock.calls.at(-1)
    expect(replaced?.[2]).toHaveLength(3)
  })

  it('切分失败时兜底使用原始一页，而不是静默 return', async () => {
    // 锚点不在这一页（本轮 200+ 条、点的是更早的轮次），时间也对不上
    getSessionTurnPageMock.mockResolvedValue({
      messages: [assistantMsg('unrelated', 999999)],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })

    // 至少要把数据交给 store（合并），不能什么都不做
    const merged =
      messageStoreMock.hydrateMessages.mock.calls.length + messageStoreMock.replaceTurnMessages.mock.calls.length
    expect(merged).toBeGreaterThan(0)
  })

  it('新 Agent 支持 turn 档时走按轮过程投影并替换整轮', async () => {
    peekTurnSupportMock.mockReturnValue(true)
    getSessionTurnMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: TURN_USER, role: 'user', time: { created: 1000 } }, content: [] },
        assistantMsg('a1', 1100),
        assistantMsg('a2', 1200),
      ],
      nextCursor: undefined,
      config: {},
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {})
    getSessionTurnPageMock.mockClear()

    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })

    const call = getSessionTurnMessagesMock.mock.calls.at(-1)
    expect(call?.[0]).toBe('session-1')
    expect(call?.[1]).toBe(TURN_USER)
    expect(call?.[2]).toBe(`cursor:${NEXT_USER}`)
    expect(getSessionTurnPageMock).not.toHaveBeenCalled()
    const replaced = messageStoreMock.replaceTurnMessages.mock.calls.at(-1)
    expect(replaced?.[0]).toBe('session-1')
    expect(replaced?.[1]).toBe(TURN_USER)
    expect(replaced?.[2]).toHaveLength(3)
  })

  it('续跑合成轮展开时用原始锚点跳过按轮接口，并用下一轮原始锚点做 before', async () => {
    peekTurnSupportMock.mockReturnValue(true)
    messageStoreMock.getSessionState.mockReturnValue({
      messages: [
        { info: { id: 'a2-continuation', role: 'user', time: { created: 2000 } }, content: [], isCompressed: true },
        {
          info: { id: 'reply_cont', role: 'assistant', time: { created: 2100, completed: 2100 } },
          content: [],
          isCompressed: true,
        },
        { info: { id: 'a3-continuation', role: 'user', time: { created: 4000 } }, content: [], isCompressed: true },
      ],
      directory: '/w',
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [assistantMsg('a2', 2000)],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {})
    getSessionTurnPageMock.mockClear()
    getSessionTurnMessagesMock.mockClear()

    await act(async () => {
      await result.current.hydrateTurn('a2-continuation')
    })

    expect(getSessionTurnMessagesMock).not.toHaveBeenCalled()
    const call = getSessionTurnPageMock.mock.calls.find(c => c[1] === 200)
    expect(call?.[2]).toBe('cursor:a3')
    expect(messageStoreMock.hydrateMessages).not.toHaveBeenCalled()
    const replaced = messageStoreMock.replaceTurnMessages.mock.calls.at(-1)
    expect(replaced?.[1]).toBe('a2-continuation')
    expect((replaced?.[2] as Array<{ info: { id: string } }>)?.map(m => m.info.id)).toEqual(['a2'])
    expect(replaced?.[3]).toEqual({ keepLeadingMessage: true })
  })

  it('旧 Agent 路径超过 200 条时用 nextCursor 续翻直到找到本轮 user', async () => {
    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {})
    getSessionTurnPageMock.mockClear()
    getSessionTurnPageMock
      .mockResolvedValueOnce({
        messages: [assistantMsg('a3', 1300)],
        nextCursor: 'older_page',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        messages: [
          { info: { id: TURN_USER, role: 'user', time: { created: 1000 } }, content: [] },
          assistantMsg('a1', 1100),
          assistantMsg('a2', 1200),
        ],
        nextCursor: undefined,
        hasMore: false,
      })

    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })

    expect(getSessionTurnPageMock).toHaveBeenCalledTimes(2)
    expect(getSessionTurnPageMock.mock.calls[0][1]).toBe(200)
    expect(getSessionTurnPageMock.mock.calls[1][1]).toBe(200)
    const replaced = messageStoreMock.replaceTurnMessages.mock.calls.at(-1)
    expect(replaced?.[2]).toHaveLength(4)
  })

  it('同一轮重复展开命中 turnDetailCache，不重复发请求', async () => {
    getSessionTurnPageMock.mockResolvedValue({
      messages: [assistantMsg('a1', 1100)],
      nextCursor: undefined,
      hasMore: false,
    })
    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    getSessionTurnPageMock.mockClear()

    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })
    const limit200Calls = () => getSessionTurnPageMock.mock.calls.filter(c => c[1] === 200)
    expect(limit200Calls()).toHaveLength(1)

    await act(async () => {
      await result.current.hydrateTurn(TURN_USER)
    })
    expect(limit200Calls()).toHaveLength(1)
  })
})

describe('骨架未定稿轮次补拉（正在进行的回复不能消失）', () => {
  /**
   * 回归：刷新后最新那条「正在进行的回复」整段空白。
   *
   * 骨架投影把未定稿轮次（settled: false）整轮剔除，它只能靠一次补拉拿回来。
   * 原实现里补拉失败被 catch 静默吞掉、锚点找不到时 tailMessages 为空 ——
   * 于是页面只剩历史轮次，正在进行的回复凭空消失。
   */
  const UNSETTLED = 'msg_unsettled_1'

  function skeletonPage(overrides: Partial<{ messages: unknown[]; nextCursor?: string }> = {}) {
    return {
      messages: [
        { info: { id: 'hist_user', role: 'user', time: { created: 100 } }, parts: [] },
        { info: { id: 'hist_reply', role: 'assistant', time: { created: 200, completed: 210 } }, parts: [] },
      ],
      nextCursor: 'c1',
      hasMore: true,
      config: {},
      ...overrides,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/w' })
    peekLightweightSupportMock.mockReturnValue(true)
    peekTurnSupportMock.mockReset()
    peekTurnSupportMock.mockReturnValue(false)
    getSessionTurnMessagesMock.mockReset()
    getSessionTurnMessagesMock.mockResolvedValue(null)
    resetTurnHydrationCache()
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })
  })

  it('补拉成功时，未定稿轮次的内容进入首屏', async () => {
    lightweightMessagesMock.mockResolvedValue({
      ...skeletonPage(),
      unsettledTurns: [UNSETTLED],
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [
        { info: { id: UNSETTLED, role: 'user', time: { created: 300 } }, parts: [] },
        { info: { id: 'live_reply', role: 'assistant', time: { created: 310 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('session-1')
    })

    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    const ids = applied.map(m => m.info.id)
    expect(ids).toContain('live_reply')
  })

  it('尾轮补拉完成前不把只含历史轮次的半截快照上屏', async () => {
    lightweightMessagesMock.mockResolvedValue({
      ...skeletonPage(),
      unsettledTurns: [UNSETTLED],
    })
    let resolveTurn: (value: Record<string, unknown>) => void = () => {}
    getSessionTurnPageMock.mockReturnValue(
      new Promise<Record<string, unknown>>(resolve => {
        resolveTurn = resolve
      }),
    )

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    let loadPromise: Promise<void> | undefined
    await act(async () => {
      loadPromise = result.current.loadSession('session-1')
    })
    await vi.waitFor(() => expect(getSessionTurnPageMock).toHaveBeenCalled())
    // 最新一轮走原始消息分页补拉，不再调用按轮过程投影
    expect(getSessionTurnMessagesMock).not.toHaveBeenCalled()

    // 尾轮还没回来时不能把历史快照当首屏落地，否则用户会先看到上一轮。
    expect(messageStoreMock.setMessages).not.toHaveBeenCalled()

    await act(async () => {
      resolveTurn({
        messages: [
          { info: { id: UNSETTLED, role: 'user', time: { created: 300 } }, parts: [] },
          { info: { id: 'live_reply', role: 'assistant', time: { created: 310 } }, parts: [] },
        ],
        nextCursor: undefined,
        hasMore: false,
        config: {},
      })
      await loadPromise
    })

    expect(messageStoreMock.setMessages).toHaveBeenCalledTimes(1)
    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    const ids = applied.map(m => m.info.id)
    expect(ids).toContain('hist_user')
    expect(ids).toContain('live_reply')
  })

  it('锚点不在页里时退化为「从最后一条 user 开始」，而不是放弃', async () => {
    lightweightMessagesMock.mockResolvedValue({
      ...skeletonPage(),
      // Agent 给的 turn id 与消息 id 不同源
      unsettledTurns: ['agent-side-turn-id'],
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [
        { info: { id: 'old_user', role: 'user', time: { created: 100 } }, parts: [] },
        { info: { id: 'old_reply', role: 'assistant', time: { created: 110 } }, parts: [] },
        { info: { id: 'real_live_user', role: 'user', time: { created: 300 } }, parts: [] },
        { info: { id: 'real_live_reply', role: 'assistant', time: { created: 310 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-1', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('session-1')
    })

    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    const ids = applied.map(m => m.info.id)
    // 从最后一条 user 起：正在进行的这一轮被拿回来了
    expect(ids).toContain('real_live_user')
    expect(ids).toContain('real_live_reply')
  })
})

describe('超长轮次：单页挤掉 user 时必须向前翻页', () => {
  /**
   * 回归：最新一轮整段消失。
   *
   * 实测会话有一轮 218 条 assistant 消息，从最新端取 200 条时把该轮的
   * user 消息挤出了窗口。而前端按 user 切分轮次，没有 user 打头的
   * assistant 会被整体丢弃（chatPageModel 的 currentUserCreated == null
   * → continue），于是最新一轮从页面上彻底消失。
   */
  const UNSETTLED = 'msg_long_user'

  beforeEach(() => {
    vi.clearAllMocks()
    getSessionMock.mockResolvedValue({ id: 'session-long', directory: '/w' })
    // 前面的用例可能把这两个 mock 改成不支持骨架 / 或预置了返回值
    peekLightweightSupportMock.mockReset()
    peekLightweightSupportMock.mockReturnValue(true)
    probeLightweightSupportMock.mockReset()
    lightweightMessagesMock.mockReset()
    getSessionTurnPageMock.mockReset()
    peekTurnSupportMock.mockReset()
    peekTurnSupportMock.mockReturnValue(false)
    getSessionTurnMessagesMock.mockReset()
    getSessionTurnMessagesMock.mockResolvedValue(null)
    resetTurnHydrationCache()
  })

  it('最新轮始终用原始消息分页拉取，不经过投影', async () => {
    getSessionTurnPageMock.mockResolvedValue({
      messages: [
        { info: { id: 'older_user', role: 'user', time: { created: 500 } }, parts: [] },
        { info: { id: UNSETTLED, role: 'user', time: { created: 1000 } }, parts: [] },
        { info: { id: 'live_reply', role: 'assistant', time: { created: 1010 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
      config: {},
    })
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'hist_user', role: 'user', time: { created: 100 } }, parts: [] },
        { info: { id: 'hist_reply', role: 'assistant', time: { created: 200, completed: 210 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
      config: {},
      unsettledTurns: [UNSETTLED],
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-long', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('session-long')
    })

    expect(getSessionTurnMessagesMock).not.toHaveBeenCalled()
    expect(getSessionTurnPageMock).toHaveBeenCalled()
    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    const ids = applied.map(m => m.info.id)
    expect(ids).toContain(UNSETTLED)
    expect(ids).toContain('live_reply')
    expect(ids).not.toContain('older_user')
  })

  it('第 1 页没有 user 时用 nextCursor 翻页，拿到该轮 user 后从它开始截取', async () => {
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'hist_user', role: 'user', time: { created: 100 } }, parts: [] },
        { info: { id: 'hist_reply', role: 'assistant', time: { created: 200, completed: 210 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
      config: {},
      unsettledTurns: [UNSETTLED],
    })

    // 第 1 页：全是 assistant（对应 218 条那一轮，user 被挤出窗口）
    const page1 = {
      messages: Array.from({ length: 4 }, (_, i) => ({
        info: { id: `live-${i}`, role: 'assistant', time: { created: 1000 + i, completed: 1010 + i } },
        parts: [],
      })),
      nextCursor: 'cursor-page2',
      hasMore: true,
    }
    // 第 2 页：含该轮 user
    const page2 = {
      messages: [
        { info: { id: 'older_user', role: 'user', time: { created: 500 } }, parts: [] },
        { info: { id: 'older_reply', role: 'assistant', time: { created: 510, completed: 520 } }, parts: [] },
        { info: { id: UNSETTLED, role: 'user', time: { created: 1000 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
    }

    getSessionTurnPageMock.mockImplementation(async (...args: unknown[]) => {
      const cursor = args[2]
      if (cursor === 'cursor-page2') return page2
      return page1
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'session-long', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('session-long')
    })

    const calls = messageStoreMock.setMessages.mock.calls
    expect(calls.length).toBeGreaterThan(0)
    const applied = calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    const ids = applied.map(m => m.info.id)

    // 最新一轮的 user 与它的 assistant 都必须在
    expect(ids).toContain(UNSETTLED)
    expect(ids).toContain('live-0')
    // 超出本轮的更早内容被截掉
    expect(ids).not.toContain('older_user')
  })
})

describe('运行中会话但骨架未标 unsettled：末轮也要补拉', () => {
  /**
   * 回归：新设备打开进行中的会话，最后一轮只剩折叠块。
   *
   * 实测（2026-11-01，ARM 主机 ses_eaa3442ccffeFLuqH2Vt3aN9TA）：最后一轮 92 步
   * 全部 completed、骨架 `reply: null`、后端没标 `settled: false`，而
   * `/api/session/active` 里该会话是 running。
   *
   * 注意 key 形态：`loadSession` 收到的 sid 是**复合 key**（`serverId::sessionId`），
   * 而 `getSessionStatus` 返回的 map 以**裸 id** 为键。用错的一方查不到状态，
   * 整个补偿分支会静默失效 —— 这里就是钉住这一点。
   */
  const TAIL_TURN = 'msg_tail_turn'

  function skeletonWithNullTail() {
    return {
      messages: [
        { info: { id: 'hist_user', role: 'user', time: { created: 100 } }, parts: [] },
        { info: { id: 'hist_reply', role: 'assistant', time: { created: 200, completed: 210 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
      config: {},
      // 后端没标未定稿；末轮 reply 为 null 的形态由骨架 messages 体现
      unsettledTurns: [],
      turns: new Map([[TAIL_TURN, { reasoningCount: 0, stepCount: 92 }]]),
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    peekLightweightSupportMock.mockReset()
    peekLightweightSupportMock.mockReturnValue(true)
    probeLightweightSupportMock.mockReset()
    lightweightMessagesMock.mockReset()
    getSessionTurnPageMock.mockReset()
    getSessionStatusMock.mockReset()
    peekTurnSupportMock.mockReset()
    peekTurnSupportMock.mockReturnValue(false)
    getSessionTurnMessagesMock.mockReset()
    getSessionTurnMessagesMock.mockResolvedValue(null)
    // 这些 mock 的实现不会随 clearAllMocks 复位，必须显式给回默认值，
    // 否则会继承上一个 describe 里留下的 getSessionState 返回值。
    messageStoreMock.getSessionState.mockReset()
    messageStoreMock.getSessionState.mockReturnValue(null)
    messageStoreMock.setMessages.mockReset()
    messageStoreMock.setLoadState.mockReset()
    messageStoreMock.updateSessionMetadata.mockReset()
    messageStoreMock.compressHistoricalTurns.mockReset()
    messageStoreMock.compressHistoricalTurns.mockReturnValue(false)
    messageStoreMock.settleByAuthoritativeIdle.mockReset()
    messageStoreMock.settleByAuthoritativeIdle.mockReturnValue(false)
    messageStoreMock.getTrimmedCount.mockReset()
    messageStoreMock.getTrimmedCount.mockReturnValue(0)
    messageStoreMock.getSessionChangeVersion.mockReset()
    messageStoreMock.getSessionChangeVersion.mockReturnValue(0)
    getSessionMock.mockReset()
    getSessionMock.mockResolvedValue({ id: 'srv::session-tail', directory: '/w' })
  })

  it('会话 running（裸 id 命中）→ 用末轮 id 补拉完整消息', async () => {
    lightweightMessagesMock.mockResolvedValue(skeletonWithNullTail())
    // 服务端 active 的键是「裸会话 id」，不是复合 key（也不是轮次 id）
    getSessionStatusMock.mockResolvedValue({ 'session-tail': { type: 'busy' } })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [
        { info: { id: TAIL_TURN, role: 'user', time: { created: 1000 } }, parts: [] },
        { info: { id: 'live_reply', role: 'assistant', time: { created: 1010 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'srv::session-tail', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('srv::session-tail')
    })

    // 查状态时用的必须是裸 id
    expect(getSessionStatusMock).toHaveBeenCalled()
    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    expect(applied.map(m => m.info.id)).toContain('live_reply')
  })

  it('骨架已含末轮压缩快照时，补拉成功后快照被剔除（不双倍统计、不再次触发回拉）', async () => {
    lightweightMessagesMock.mockResolvedValue({
      messages: [
        { info: { id: 'hist_user', role: 'user', time: { created: 100 } }, parts: [] },
        { info: { id: 'hist_reply', role: 'assistant', time: { created: 200, completed: 210 } }, parts: [] },
        // 骨架把运行中的末轮当成已定稿：自带 user + 合成回复快照（lightweight 标记）
        { info: { id: TAIL_TURN, role: 'user', time: { created: 1000 } }, parts: [] },
        {
          info: { id: `${TAIL_TURN}-reply`, role: 'assistant', time: { created: 1100, completed: 1100 } },
          parts: [],
          lightweight: { reasoningCount: 8, stepCount: 9 },
        },
      ],
      nextCursor: undefined,
      hasMore: false,
      config: {},
      unsettledTurns: [],
      turns: new Map([[TAIL_TURN, { reasoningCount: 8, stepCount: 9 }]]),
    })
    getSessionStatusMock.mockResolvedValue({ 'session-tail': { type: 'busy' } })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [
        { info: { id: TAIL_TURN, role: 'user', time: { created: 1000 } }, parts: [] },
        { info: { id: 'live_reply', role: 'assistant', time: { created: 1010 } }, parts: [] },
      ],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'srv::session-tail', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('srv::session-tail')
    })

    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    const ids = applied.map(m => m.info.id)
    // 补拉到的完整消息在，骨架快照被剔除，user 消息只有一份
    expect(ids).toContain('live_reply')
    expect(ids.filter(id => id === TAIL_TURN)).toHaveLength(1)
    expect(ids).not.toContain(`${TAIL_TURN}-reply`)
    // 更早的历史轮次不受影响
    expect(ids).toContain('hist_reply')
  })

  it('会话 idle → 不补拉（纯工具轮 / 中断轮的 reply 同样是 null）', async () => {
    lightweightMessagesMock.mockResolvedValue(skeletonWithNullTail())
    getSessionStatusMock.mockResolvedValue({})
    getSessionTurnPageMock.mockResolvedValue({ messages: [], nextCursor: undefined, hasMore: false })

    const { result } = renderHook(() => useSessionManager({ sessionId: 'srv::session-tail', directory: '/w' }))
    await act(async () => {
      await result.current.loadSession('srv::session-tail')
    })

    const applied = messageStoreMock.setMessages.mock.calls.at(-1)?.[1] as Array<{ info: { id: string } }>
    expect(applied.map(m => m.info.id)).not.toContain('live_reply')
  })

  it('skips the server revert state when a local edit happened during the load', async () => {
    /**
     * 回归:点「重编辑」后消息进入编辑态,下一秒却弹回对话,再过一会儿才回来。
     *
     * 根因是撤销态是**本地先落**的,而并发的那次 loadSession 的 sessionInfo
     * 在 stage 落库前就已发出(revert 仍是旧值 null)。落地时用 null 覆盖本地,
     * 编辑态瞬间消失;等权威结果回来才恢复 —— 就是那一下闪烁。
     *
     * 这里模拟「加载发起后本地才改撤销态」:代际从 0 变 1,落地必须跳过 revertState。
     */
    let revertGen = 0
    messageStoreMock.getRevertGeneration.mockImplementation(() => revertGen)
    getSessionMock.mockImplementation(async () => {
      // 请求返回前用户点了撤销/重做 → 本地代际前进
      revertGen = 1
      return { id: 'session-1', directory: '/workspace/demo', revert: null }
    })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [{ info: { id: 'm1', role: 'user', time: { created: 1 } }, parts: [] }],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: null, directory: '/workspace/demo' }))
    await act(async () => {
      await result.current.loadSession('session-1', { force: true })
    })

    const options = messageStoreMock.setMessages.mock.calls.at(-1)?.[2] as Record<string, unknown>
    expect(options).toBeTruthy()
    // 不传 revertState(等价于 undefined),让本地撤销态原样保留
    expect('revertState' in options).toBe(false)
  })

  it('applies the server revert state when nothing changed locally during the load', async () => {
    messageStoreMock.getRevertGeneration.mockReturnValue(0)
    getSessionMock.mockResolvedValue({ id: 'session-1', directory: '/workspace/demo', revert: null })
    getSessionTurnPageMock.mockResolvedValue({
      messages: [{ info: { id: 'm1', role: 'user', time: { created: 1 } }, parts: [] }],
      nextCursor: undefined,
      hasMore: false,
    })

    const { result } = renderHook(() => useSessionManager({ sessionId: null, directory: '/workspace/demo' }))
    await act(async () => {
      await result.current.loadSession('session-1', { force: true })
    })

    const options = messageStoreMock.setMessages.mock.calls.at(-1)?.[2] as Record<string, unknown>
    expect(options.revertState).toBeNull()
  })
})
