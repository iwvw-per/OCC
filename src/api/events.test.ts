// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * v2 事件流测试。
 *
 * v2 SDK 的 event.subscribe() 返回 AsyncIterable；这里用 AsyncGenerator 模拟，
 * 由测试逐条产出 v2 原生事件，断言适配层（v2/events.ts）与分发层（events.ts）
 * 归一后的回调载荷。
 */

const { subscribeMock, getV2ClientMock } = vi.hoisted(() => ({
  subscribeMock: vi.fn(),
  getV2ClientMock: vi.fn(),
}))

vi.mock('./sdkV2', () => ({
  getV2Client: (...args: unknown[]) => getV2ClientMock(...args),
}))

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
    getApiVersion: () => 'v2',
    getServerBaseUrl: () => 'http://example.test',
    getServerAuth: () => undefined,
    getActiveAuth: () => undefined,
    onServerChange: () => () => {},
  },
  getUnifiedFetch: async () => globalThis.fetch,
  makeAuthHeader: () => ({}),
}))

/** 一条 v2 事件（SDK 的 envelope：{type, data, location, created}）。 */
function v2Event(type: string, data: Record<string, unknown>): unknown {
  return { type, data, location: { directory: '/repo' }, created: 1 }
}

/** 把若干 v2 事件包成 AsyncIterable，产出完即结束。 */
function source(events: unknown[]): AsyncIterable<unknown> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event
    },
  }
}

beforeEach(() => {
  vi.resetModules()
  subscribeMock.mockReset()
  getV2ClientMock.mockReset()
  getV2ClientMock.mockReturnValue({
    event: { subscribe: (...args: unknown[]) => subscribeMock(...args) },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('config.updated 分发', () => {
  it('收到 config.updated 时回调 onConfigUpdated', async () => {
    subscribeMock.mockReturnValue(source([v2Event('config.updated', {})]))

    const { subscribeToEvents } = await import('./events')

    await new Promise<void>((resolve, reject) => {
      const unsubscribe = subscribeToEvents({
        onConfigUpdated() {
          unsubscribe()
          resolve()
        },
        onError(error) {
          unsubscribe()
          reject(error)
        },
      })
    })
  })
})

describe('rpc.timeline.changed 分发', () => {
  it('收到 rpc.timeline.changed 时回调 onTimelineChanged 并透传全量字段', async () => {
    subscribeMock.mockReturnValue(
      source([
        v2Event('rpc.timeline.changed', {
          sessionID: 'ses-1',
          trees: [{ id: 't1', title: 'Plan', tasks: [] }],
          selected: 't1',
          annotations: [{ id: 'ann-1' }],
          reports: [{ id: 'rep-1' }],
        }),
      ]),
    )

    const { subscribeToEvents } = await import('./events')

    const received = await new Promise<{
      sessionID: string
      trees: unknown[]
      selected: string | null
      annotations: unknown[]
      reports: unknown[]
    }>((resolve, reject) => {
      const unsubscribe = subscribeToEvents({
        onTimelineChanged(data) {
          unsubscribe()
          resolve(data)
        },
        onError(error) {
          unsubscribe()
          reject(error)
        },
      })
    })

    expect(received).toMatchObject({ sessionID: 'ses-1', selected: 't1' })
    expect(received.trees).toHaveLength(1)
    expect(received.annotations).toHaveLength(1)
    expect(received.reports).toHaveLength(1)
  })
})

describe('subscribeToEvents (v2 stream)', () => {
  it('maps session.text.delta while preserving multi-byte characters', async () => {
    subscribeMock.mockReturnValue(
      source([
        v2Event('session.text.delta', {
          sessionID: 'ses-1',
          assistantMessageID: 'msg-1',
          ordinal: 0,
          delta: '中文𠮷😀',
        }),
      ]),
    )

    const { subscribeToEvents } = await import('./events')

    const received = await new Promise<string>((resolve, reject) => {
      const unsubscribe = subscribeToEvents({
        onPartDelta(data) {
          unsubscribe()
          resolve(data.delta ?? '')
        },
        onError(error) {
          unsubscribe()
          reject(error)
        },
      })
    })

    expect(received).toBe('中文𠮷😀')
  })

  it('drops a malformed experimental.job.updated without throwing', async () => {
    // info 缺 time:归一化阶段就应丢弃,绝不能把半成品传给下游
    // (下游会读 info.time.completed)。
    subscribeMock.mockReturnValue(
      source([
        v2Event('experimental.job.updated', {
          info: { kind: 'shell', id: 'job_1', sessionID: 'ses_1', status: 'running' },
        }),
      ]),
    )

    const { subscribeToEvents } = await import('./events')

    const onJobUpdated = vi.fn()
    const onError = vi.fn()
    const unsubscribe = subscribeToEvents({ onJobUpdated, onError })
    await new Promise(resolve => setTimeout(resolve, 10))
    unsubscribe()

    expect(onJobUpdated).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('dispatches server.connected with the server timestamp', async () => {
    subscribeMock.mockReturnValue(source([v2Event('server.connected', {})]))

    const { subscribeToEvents } = await import('./events')

    const received = await new Promise<unknown>(resolve => {
      const unsubscribe = subscribeToEvents({
        onServerConnected(data) {
          unsubscribe()
          resolve(data)
        },
      })
    })

    expect(received).toMatchObject({ timestamp: 1 })
  })

  it('normalizes session.tool.success into a settled callback', async () => {
    subscribeMock.mockReturnValue(
      source([
        v2Event('session.tool.success', {
          sessionID: 'ses-1',
          callID: 'call-1',
          content: [
            { type: 'text', text: 'line one' },
            { type: 'text', text: 'line two' },
          ],
        }),
      ]),
    )

    const { subscribeToEvents } = await import('./events')

    const received = await new Promise<unknown>(resolve => {
      const unsubscribe = subscribeToEvents({
        onNextToolSettled(data) {
          unsubscribe()
          resolve(data)
        },
      })
    })

    expect(received).toEqual({
      sessionID: 'ses-1',
      callID: 'call-1',
      status: 'completed',
      output: 'line one\nline two',
      metadata: undefined,
    })
  })

  it('normalizes session.tool.failed errors', async () => {
    subscribeMock.mockReturnValue(
      source([
        v2Event('session.tool.failed', {
          sessionID: 'ses-1',
          id: 'call-fail',
          error: { type: 'ToolError', message: 'exploded' },
        }),
      ]),
    )

    const { subscribeToEvents } = await import('./events')

    const received = await new Promise<unknown>(resolve => {
      const unsubscribe = subscribeToEvents({
        onNextToolSettled(data) {
          unsubscribe()
          resolve(data)
        },
      })
    })

    expect(received).toEqual({
      sessionID: 'ses-1',
      callID: 'call-fail',
      status: 'error',
      error: 'exploded',
      metadata: undefined,
    })
  })

  it('reports connection state while the stream is open', async () => {
    // 一条永不结束的流：首包到达（onActivity）后进入 connected 并保持。
    subscribeMock.mockImplementation((options?: { onActivity?: () => void }) => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        options?.onActivity?.()
        await new Promise(() => {})
        yield* []
      },
    }))

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})

    await vi.waitFor(() => expect(getConnectionInfo().state).toBe('connected'))
    unsubscribe()
  })
})

describe('心跳活性（onActivity 含注释心跳帧）', () => {
  it('订阅时传入 onActivity，让不带 data 的注释心跳也能续命', async () => {
    /**
     * 回归：服务端空闲期只发 `: heartbeat` 注释帧（实测约 15s 一次），
     * 而 SDK 的 SSE 解析器只在 data 非空时 yield —— 注释帧不进 for-await。
     * 若订阅时不传 onActivity，空闲会话会在心跳超时后被误判为断连并重连，
     * 白白打断连接、触发一轮全量对账。
     */
    subscribeMock.mockImplementation((options?: { onActivity?: () => void }) => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        options?.onActivity?.()
        await new Promise(() => {})
        yield* []
      },
    }))

    const { subscribeToEvents } = await import('./events')
    const unsubscribe = subscribeToEvents({})

    await vi.waitFor(() => expect(subscribeMock).toHaveBeenCalled())
    const options = subscribeMock.mock.calls[0][0] as { onActivity?: () => void }
    expect(typeof options.onActivity).toBe('function')
    unsubscribe()
  })

  it('onActivity 可安全重复调用（不会抛错、不会重复建连接，且不污染 lastEventTime）', async () => {
    subscribeMock.mockImplementation((options?: { onActivity?: () => void }) => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        options?.onActivity?.()
        await new Promise(() => {})
        yield* []
      },
    }))

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})

    await vi.waitFor(() => expect(getConnectionInfo().state).toBe('connected'))
    const lastEventBefore = getConnectionInfo().lastEventTime
    const options = subscribeMock.mock.calls[0][0] as { onActivity: () => void }
    // 模拟连续多帧注释心跳
    expect(() => {
      options.onActivity()
      options.onActivity()
      options.onActivity()
    }).not.toThrow()
    // 状态仍应是 connected，没有额外建立订阅，且 lastEventTime 未被注释心跳覆写
    expect(getConnectionInfo().state).toBe('connected')
    expect(getConnectionInfo().lastEventTime).toBe(lastEventBefore)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('取消订阅后旧代次的 onActivity 不再影响连接状态', async () => {
    subscribeMock.mockImplementation((options?: { onActivity?: () => void }) => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        options?.onActivity?.()
        await new Promise(() => {})
        yield* []
      },
    }))

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await vi.waitFor(() => expect(getConnectionInfo().state).toBe('connected'))
    const staleActivity = (subscribeMock.mock.calls[0][0] as { onActivity: () => void }).onActivity

    unsubscribe()
    // 旧连接已被代次作废：迟到的 onActivity 不应把状态改回 connected
    expect(() => staleActivity()).not.toThrow()
    expect(getConnectionInfo().state).not.toBe('connected')
  })
})

describe('seq 缺口检测（durable 事件序号）', () => {
  /** 构造带 durable 信封的 v2 事件 */
  function durableEvent(type: string, data: Record<string, unknown>, aggregateID: string, seq: number): unknown {
    return { type, data, location: { directory: '/repo' }, created: 1, durable: { aggregateID, seq, version: 1 } }
  }

  it('跳号的事件仍被应用，同时触发一次跳号回调', async () => {
    /**
     * ⚠️ 语义修正（2026-11-11 真实故障）：跳号**不代表客户端漏了事件**。
     * 官方服务端会给「分配了 seq 但不广播」的内部 durable 事件占号
     * （典型是生成标题的 `session.usage.recorded`，见 opencode 源码
     * packages/server/src/event-feed.ts 的 isOpenCodeEvent 过滤 +
     * packages/core/src/session/title.ts 的 UsageRecorded 发布），
     * 于是「每轮自动命名」都会产生一次跳号。
     *
     * 旧实现在跳号时丢弃当前事件且不推进水位，导致该会话此后所有事件
     * 被连环误判并丢弃 —— 标题不更新、完成后仍显示「进行中」，刷新才好。
     *
     * 新契约：跳号事件照常应用，仅额外触发一次对账回调。
     */
    subscribeMock.mockReturnValue(
      source([
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 10),
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 15), // 跳号
      ]),
    )

    const { subscribeToEvents, onSeqGap } = await import('./events')
    const gaps: Array<[string, string]> = []
    const offGap = onSeqGap((serverId, aggregateID) => gaps.push([serverId, aggregateID]))

    let applied = 0
    const unsubscribe = subscribeToEvents({
      onSessionStatus() {
        applied++
      },
    })

    await vi.waitFor(() => expect(gaps.length).toBe(1))
    expect(gaps[0]).toEqual(['local', 'ses-1'])
    // 两条都必须被应用：跳号的 15 不能再丢
    await vi.waitFor(() => expect(applied).toBe(2))
    offGap()
    unsubscribe()
  })

  it('连续序号全部正常应用，不触发缺口', async () => {
    subscribeMock.mockReturnValue(
      source([
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 1),
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 2),
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 3),
      ]),
    )

    const { subscribeToEvents, onSeqGap } = await import('./events')
    const gaps: string[] = []
    const offGap = onSeqGap((_s, a) => gaps.push(a))

    let applied = 0
    const unsubscribe = subscribeToEvents({ onSessionStatus: () => applied++ })

    await vi.waitFor(() => expect(applied).toBe(3))
    expect(gaps).toEqual([])
    offGap()
    unsubscribe()
  })

  it('重复投递（seq <= 水位）的事件被丢弃，不再二次应用', async () => {
    /**
     * 回归:accept 早已把 `seq <= 水位` 判为 duplicate 并注明「重复投递 / 乱序旧
     * 事件:丢弃」,但传输层此前只处理 gap、对 duplicate 放行,导致同一条 durable
     * 事件被二次应用(重复的错误 toast / 重复堆叠的权限条目)。
     */
    subscribeMock.mockReturnValue(
      source([
        durableEvent('session.execution.started', { sessionID: 'ses-dup' }, 'ses-dup', 10),
        durableEvent('session.execution.started', { sessionID: 'ses-dup' }, 'ses-dup', 10), // 重复投递
        durableEvent('session.execution.started', { sessionID: 'ses-dup' }, 'ses-dup', 11),
      ]),
    )

    const { subscribeToEvents, onSeqGap } = await import('./events')
    const gaps: string[] = []
    const offGap = onSeqGap((_s, a) => gaps.push(a))

    let applied = 0
    const unsubscribe = subscribeToEvents({ onSessionStatus: () => applied++ })

    await vi.waitFor(() => expect(applied).toBe(2))
    // 留出一个宏任务:若丢弃逻辑失效,重复事件会在此计入,计数变成 3
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(applied).toBe(2)
    // 重复不应被误报为缺口
    expect(gaps).toEqual([])
    offGap()
    unsubscribe()
  })

  it('ephemeral 事件（无 durable）不参与缺口检测', async () => {
    // delta / status 之类没有 seq，不能因为「没序号」就被当成缺口
    subscribeMock.mockReturnValue(
      source([
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 1),
        v2Event('session.text.delta', { sessionID: 'ses-1', assistantMessageID: 'm', ordinal: 0, delta: 'x' }),
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 2),
      ]),
    )

    const { subscribeToEvents, onSeqGap } = await import('./events')
    const gaps: string[] = []
    const offGap = onSeqGap((_s, a) => gaps.push(a))

    let applied = 0
    const unsubscribe = subscribeToEvents({ onSessionStatus: () => applied++ })

    await vi.waitFor(() => expect(applied).toBe(2))
    expect(gaps).toEqual([])
    offGap()
    unsubscribe()
  })

  it('ack 之后该会话重新从「首次见到」开始，不再反复报缺口', async () => {
    /**
     * 缺口修复（快照重拉）完成后必须 ack，否则后续每条事件都会被判为缺口，
     * 变成无限重拉。跳号事件本身现在照常应用（见上面的语义修正）。
     */
    subscribeMock.mockReturnValue(
      source([
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 10),
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 20), // gap
      ]),
    )

    const { subscribeToEvents, onSeqGap, ackSeqGap } = await import('./events')
    const gaps: string[] = []
    const offGap = onSeqGap((_s, a) => {
      gaps.push(a)
      // 模拟「重拉完成」：立即 ack
      ackSeqGap('local', a)
    })

    let applied = 0
    const unsubscribe = subscribeToEvents({ onSessionStatus: () => applied++ })

    await vi.waitFor(() => expect(gaps.length).toBe(1))
    // 跳号那条也应用；唯一一条连续事件同样应用
    await vi.waitFor(() => expect(applied).toBe(2))
    offGap()
    unsubscribe()
  })

  it('缺口回调抛错不影响事件流', async () => {
    subscribeMock.mockReturnValue(
      source([
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 1),
        durableEvent('session.execution.started', { sessionID: 'ses-1' }, 'ses-1', 5), // gap
        durableEvent('session.execution.started', { sessionID: 'ses-2' }, 'ses-2', 1),
      ]),
    )

    const { subscribeToEvents, onSeqGap } = await import('./events')
    const offGap = onSeqGap(() => {
      throw new Error('observer boom')
    })

    let applied = 0
    const unsubscribe = subscribeToEvents({ onSessionStatus: () => applied++ })

    // 三条都应被应用（跳号也已不再丢弃事件）
    await vi.waitFor(() => expect(applied).toBe(3))
    offGap()
    unsubscribe()
  })
})

describe('背压溢出（subscriber 队列满）', () => {
  it('溢出错误走立即重连，而不是退避', async () => {
    /**
     * SDK 的 subscriber 队列满（4096 条）时会抛
     * `Event subscriber exceeded its 4096-event capacity` 并停掉整条连接。
     * 这不是网络/服务端故障，而是本地消费不过来 —— 退避只会让积压更久。
     */
    const overflow = new Error('Event subscriber exceeded its 4096-event capacity')
    let call = 0
    subscribeMock.mockImplementation(() => {
      call++
      if (call === 1) {
        return {
          // 抛错前先 yield 一次，避免 lint 认为生成器没有 yield
          async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
            if (false as boolean) yield undefined as never
            throw overflow
          },
        }
      }
      // 第二次订阅：保持连接
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
          await new Promise(() => {})
          yield* []
        },
      }
    })

    const { subscribeToEvents } = await import('./events')
    const details: string[] = []
    const unsubscribe = subscribeToEvents({ onBackpressure: d => details.push(d) })

    // 立即重连（不等待 1s 退避）：说明没有走 scheduleReconnect
    await vi.waitFor(() => expect(subscribeMock).toHaveBeenCalledTimes(2), { timeout: 500 })
    expect(details).toHaveLength(1)
    expect(details[0]).toMatch(/capacity/i)
    unsubscribe()
  })

  it('普通错误仍走 onError + 退避，不误判为背压', async () => {
    subscribeMock.mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        if (false as boolean) yield undefined as never
        throw new Error('Network connection lost')
      },
    }))

    const { subscribeToEvents } = await import('./events')
    const errors: string[] = []
    const backpressure: string[] = []
    const unsubscribe = subscribeToEvents({
      onError: e => errors.push(e.message),
      onBackpressure: d => backpressure.push(d),
    })

    await vi.waitFor(() => expect(errors.length).toBe(1))
    expect(errors[0]).toContain('Network connection lost')
    expect(backpressure).toEqual([])
    unsubscribe()
  })
})

describe('移动端前后台切换与半开连接恢复', () => {
  function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  function hangingLiveStream() {
    return (options?: { onActivity?: () => void }) => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        options?.onActivity?.()
        await new Promise(() => {})
        yield* []
      },
    })
  }

  afterEach(() => {
    vi.useRealTimers()
    setVisibility('visible')
  })

  it('后台停留 30s（> 25s 但 < 旧 60s）回前台立即强制重连', async () => {
    vi.useFakeTimers()
    subscribeMock.mockImplementation(hangingLiveStream())

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    await Promise.resolve()
    expect(getConnectionInfo().state).toBe('connected')
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    setVisibility('hidden')
    // 后台经过 30s 且无任何传输活动
    vi.advanceTimersByTime(30_000)

    setVisibility('visible')
    await Promise.resolve()
    await Promise.resolve()

    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(getConnectionInfo().state).toBe('connected')
    unsubscribe()
  })

  it('后台停留 20s 回前台后收紧探活窗口（5s 内无心跳即重连），且不续命 lastEventTime', async () => {
    vi.useFakeTimers()
    subscribeMock.mockImplementation(hangingLiveStream())

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    await Promise.resolve()
    expect(getConnectionInfo().state).toBe('connected')

    setVisibility('hidden')
    vi.advanceTimersByTime(20_000)

    // 回前台时未满 25s：暂不立刻断开，但剩余探活窗口为 5s
    setVisibility('visible')
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    // 5s 探活窗口内没有任何心跳/数据 → 触发超时并走 1s 重连
    vi.advanceTimersByTime(5_000)
    expect(getConnectionInfo().state).toBe('disconnected')
    vi.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()

    expect(subscribeMock).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('多次短时间切后台再回前台不会无限续命僵尸连接', async () => {
    vi.useFakeTimers()
    subscribeMock.mockImplementation(hangingLiveStream())

    const { subscribeToEvents } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    await Promise.resolve()

    // 每次 10s，累计静默 30s（> 25s）
    setVisibility('hidden')
    vi.advanceTimersByTime(10_000)
    setVisibility('visible')
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    setVisibility('hidden')
    vi.advanceTimersByTime(10_000)
    setVisibility('visible')
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    setVisibility('hidden')
    vi.advanceTimersByTime(10_000)
    setVisibility('visible')
    await Promise.resolve()
    await Promise.resolve()

    // 第三次回前台累计已静默 30s，必须立即重连
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('建连握手无首包时保持 connecting，15s 超时后中止并重连', async () => {
    vi.useFakeTimers()
    // 永不回调 onActivity 也不产出事件：模拟移动端握手挂起
    subscribeMock.mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        await new Promise(() => {})
        yield* []
      },
    }))

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()

    expect(getConnectionInfo().state).toBe('connecting')
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(15_000)
    expect(getConnectionInfo().state).toBe('disconnected')

    // 退避 1s 后发起第二次尝试
    vi.advanceTimersByTime(1_000)
    await Promise.resolve()
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('ensureFreshServerSSE 在 2s 内有活动时跳过，静默 >= 2s 时强制重连', async () => {
    vi.useFakeTimers()
    subscribeMock.mockImplementation(hangingLiveStream())

    const { subscribeToEvents, ensureFreshServerSSE } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    await Promise.resolve()
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    // 刚收到活动 1s：不打断
    vi.advanceTimersByTime(1_000)
    ensureFreshServerSSE('local')
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    // 静默达到 2.5s：立即强制重连（且不会被 connectServer 的 isConnectionFresh 短路）
    vi.advanceTimersByTime(1_500)
    ensureFreshServerSSE('local')
    await Promise.resolve()
    await Promise.resolve()
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('pageshow (persisted=true) 恢复时对过期连接触发重连', async () => {
    vi.useFakeTimers()
    subscribeMock.mockImplementation(hangingLiveStream())

    const { subscribeToEvents } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    await Promise.resolve()
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(26_000)
    const event = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(event, 'persisted', { value: true })
    window.dispatchEvent(event)
    await Promise.resolve()
    await Promise.resolve()

    expect(subscribeMock).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('流正常结束后清理旧 heartbeatTimer，不会误打断新一轮退避/建连', async () => {
    vi.useFakeTimers()
    let call = 0
    subscribeMock.mockImplementation((options?: { onActivity?: () => void }) => {
      call++
      if (call === 1) {
        return {
          async *[Symbol.asyncIterator]() {
            options?.onActivity?.()
            // 第一条流短暂存活后正常结束
            yield v2Event('server.connected', {})
          },
        }
      }
      // 第二条流保持连接
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
          options?.onActivity?.()
          await new Promise(() => {})
          yield* []
        },
      }
    })

    const { subscribeToEvents, getConnectionInfo } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(getConnectionInfo().state).toBe('disconnected')

    // 1s 退避后建立第二条流
    vi.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(getConnectionInfo().state).toBe('connected')

    // 若第一条流的 35s heartbeatTimer 未被清理，会在 t=35s（第二条流仅跑了 34s）误触发重连
    vi.advanceTimersByTime(34_500)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(getConnectionInfo().state).toBe('connected')
    unsubscribe()
  })

  it('后台 keepalive 会重置卡死在 connecting 的连接', async () => {
    vi.useFakeTimers()
    subscribeMock.mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<never, void, void> {
        await new Promise(() => {})
        yield* []
      },
    }))

    const { subscribeToEvents } = await import('./events')
    const unsubscribe = subscribeToEvents({})
    await Promise.resolve()
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    setVisibility('hidden')
    // 推进 30s（覆盖 connectTimeout + 后台 keepalive 检查），确保不会卡死在 connecting
    vi.advanceTimersByTime(30_000)
    await Promise.resolve()
    expect(subscribeMock.mock.calls.length).toBeGreaterThanOrEqual(2)
    unsubscribe()
  })
})

describe('connection state subscribers', () => {
  it('keeps state listeners alive after the last event subscriber disconnects', async () => {
    /**
     * 回归：事件订阅与连接状态订阅是两套独立计数。最后一个事件订阅者退订会断开连接，
     * 但不得顺手删掉 `connectionListeners`，否则已经挂载的状态订阅（hostStatus /
     * useModels 的 useSyncExternalStore）被永久孤立，此后状态点与重连刷新停在旧值。
     */
    subscribeMock.mockReturnValue(source([]))
    const events = await import('./events')

    const states: string[] = []
    const offState = events.subscribeToServerConnectionState('srv-a', info => states.push(info.state))

    const offEvents = events.subscribeToServerEvents('srv-a', {})
    offEvents() // 最后一个事件订阅者退订 → 断开连接

    states.length = 0
    const offEventsAgain = events.subscribeToServerEvents('srv-a', {})
    // 重新建连会广播 connecting:状态监听者若被孤立就收不到
    expect(states).toContain('connecting')

    offEventsAgain()
    offState()
  })
})
