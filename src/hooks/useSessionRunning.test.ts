import { beforeEach, describe, expect, it } from 'vitest'
import { isSessionRunning, readSessionRunning } from './useSessionRunning'
import { activeSessionStore } from '../store/activeSessionStore'
import { messageStore } from '../store/messageStore'
import type { ApiMessage } from '../api/types'

function assistant(
  id: string,
  time: { created: number; completed?: number },
  finish?: string,
): { info: ApiMessage; parts: unknown[] } {
  return {
    info: {
      id,
      sessionID: 'session-1',
      role: 'assistant',
      parentID: 'user-1',
      modelID: 'm',
      providerID: 'p',
      mode: 'chat',
      agent: 'build',
      path: { cwd: '/w', root: '/w' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time,
      ...(finish ? { finish } : {}),
    } as ApiMessage,
    parts: [],
  }
}

function user(id: string, created: number): { info: ApiMessage; parts: unknown[] } {
  return {
    info: {
      id,
      sessionID: 'session-1',
      role: 'user',
      time: { created },
    } as ApiMessage,
    parts: [],
  }
}

describe('isSessionRunning：统一判据', () => {
  it('trusts the server while this turn is still live', () => {
    // 本地快照显示未定稿，服务端也在跑 → 必须算在跑
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: { isStreaming: false, info: { time: { created: 5 } } },
      }),
    ).toBe(true)
  })

  /**
   * 回归（2026-10-31 实测，arm 主机 ses_e6e0b3d23ffe7YEJI1DItkyUuv）：
   * 会话已 `succeeded`、`time.idle` 早于现在 10 分钟，`/api/session/active`
   * 却仍报 running（该会话最后一条 assistant 也没 completed）。
   *
   * 这时若继续无条件采信服务端，界面就永久停在「处理中」——
   * 用户看到的是「回复已经写完并渲染出来，但标题一直 Working」。
   */
  it('treats a settled last assistant as finished even if the server still reports running', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: { isStreaming: false, info: { time: { created: 5, completed: 9 } }, content: [] },
      }),
    ).toBe(false)
  })

  it('still counts as running when a settled assistant has a live tool', () => {
    // 工具循环间隙：上一条已定稿，但下一步还在执行 —— 这一轮确实没完
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 } },
          content: [{ type: 'tool', state: { status: 'running' } }],
        },
      }),
    ).toBe(true)
  })

  /**
   * 回归：工具循环的**换步空档**。
   *
   * 上一步助手消息已定稿（`time.completed` 有值），工具也已跑完（没有 running/
   * pending 的工具），下一步还没开始，但服务端仍报 busy。此时服务端给出的
   * `finish: 'tool-calls'` 是唯一能证明「这一轮还要继续」的信号。
   *
   * 修复前这里返回 false → `sessionRunning` 翻 false → 消息区把正在处理的最后
   * 一轮判成已结束、过程折叠块突然收起（用户实测「正处理却收起」）。
   */
  it('stays running across a tool-loop gap while the server is still busy', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'tool-calls' },
          content: [{ type: 'tool', state: { status: 'completed' } }],
        },
      }),
    ).toBe(true)
  })

  /**
   * 反向回归：服务端残留 busy（会话其实已结束），末条 assistant 以 `stop` 收尾 ——
   * 不能被上一条修复带偏而永久停在「处理中」。
   */
  it('still treats a stop-finished last assistant as settled despite server busy', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'stop' },
          content: [{ type: 'tool', state: { status: 'completed' } }],
        },
      }),
    ).toBe(false)
  })

  it('trusts mcode server busy even when the snapshot assistant looks settled', () => {
    // mcode 快照的 assistant 都带 completed=timestamp，运行中的轮次也像已定稿；
    // 服务端 busy 是权威，回前台刷新快照时不能因此把最后一轮判成已结束。
    expect(
      isSessionRunning({
        serverRunning: true,
        serverRunningLive: false,
        trustServerSnapshot: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 5 }, finish: 'toolUse' },
          content: [{ type: 'text', text: '正在处理' }],
        },
      }),
    ).toBe(true)
  })

  it('stays running when live server busy arrives after a settled stop for a new segment', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        serverRunningLive: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'stop' },
          content: [{ type: 'text', text: 'done' }],
        },
      }),
    ).toBe(true)
  })

  it('treats a synthetic-only assistant message as a continuation step', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 5 } },
          content: [{ type: 'text', text: '<background-result/>', synthetic: true }],
        },
      }),
    ).toBe(true)
  })

  it('treats an unfinished assistant as running even when the session flag is false', () => {
    /**
     * 回归：会话级 isStreaming 可能已被收尾路径清掉，而消息仍未定稿。
     * 只看会话标志会让界面认为已结束（或反过来卡在「处理中」）。
     */
    expect(
      isSessionRunning({
        serverRunning: false,
        localStreaming: false,
        lastAssistant: { isStreaming: false, info: { time: { created: 5 } } },
      }),
    ).toBe(true)
  })

  it('treats a settled assistant with no server activity as finished', () => {
    expect(
      isSessionRunning({
        serverRunning: false,
        localStreaming: false,
        lastAssistant: { isStreaming: false, info: { time: { created: 5, completed: 9 } } },
      }),
    ).toBe(false)
  })

  it('falls back to the session flag when there is no assistant yet', () => {
    expect(isSessionRunning({ serverRunning: false, localStreaming: true, lastAssistant: null })).toBe(true)
    expect(isSessionRunning({ serverRunning: false, localStreaming: false, lastAssistant: null })).toBe(false)
  })

  it('stays running when a new user turn follows a settled previous assistant', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        hasPendingUserTurn: true,
        lastAssistant: { isStreaming: false, info: { time: { created: 5, completed: 9 } }, content: [] },
      }),
    ).toBe(true)
  })

  it('stays running across underscore tool_calls or pure-tool continuation steps', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'tool_calls' },
          content: [{ type: 'tool', state: { status: 'completed' } }],
        },
      }),
    ).toBe(true)

    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'unknown' },
          content: [
            { type: 'text', text: '正在检查记忆分析工具' },
            { type: 'tool', state: { status: 'error' } },
          ],
        },
      }),
    ).toBe(true)

    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          isCompressed: true,
          compressedStats: { stepCount: 3, reasoningCount: 2 },
          info: { time: { created: 5, completed: 9 } },
          content: [],
        },
      }),
    ).toBe(true)
  })

  it('keeps monotonicity when both serverRunning and localStreaming are true, while treating error steps as settled', () => {
    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: true,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'stop' },
          content: [{ type: 'text', text: 'done' }],
        },
      }),
    ).toBe(true)

    expect(
      isSessionRunning({
        serverRunning: true,
        localStreaming: false,
        lastAssistant: {
          isStreaming: false,
          info: { time: { created: 5, completed: 9 }, finish: 'error', error: { name: 'UnknownError', data: { message: 'boom' } } },
          content: [{ type: 'tool', state: { status: 'error' } }],
        },
      }),
    ).toBe(false)
  })
})

describe('readSessionRunning：与 isSessionRunning 一致', () => {
  beforeEach(() => {
    messageStore.clearAll()
    activeSessionStore.initialize({})
    activeSessionStore.initializePendingRequests([], [])
  })

  it('ignores stale server busy when last assistant is already settled', () => {
    activeSessionStore.initialize({ 'session-1': { type: 'busy' } })
    messageStore.setMessages('session-1', [user('u1', 1), assistant('a1', { created: 2, completed: 3 })] as never, {})
    expect(readSessionRunning('session-1')).toBe(false)
  })

  it('reopens a settled stop turn once a live busy event starts a new segment', () => {
    activeSessionStore.initialize({ 'session-1': { type: 'busy' } })
    const stop = assistant('a1', { created: 2, completed: 3 }, 'stop')
    messageStore.setMessages('session-1', [user('u1', 1), stop] as never, {})
    expect(readSessionRunning('session-1')).toBe(false)

    activeSessionStore.updateStatus('session-1', { type: 'busy' })
    expect(readSessionRunning('session-1')).toBe(true)

    activeSessionStore.updateStatus('session-1', { type: 'idle' })
    expect(readSessionRunning('session-1')).toBe(false)
  })

  it('stays running across a tool-loop gap even though the step is settled', () => {
    activeSessionStore.initialize({ 'session-1': { type: 'busy' } })
    messageStore.setMessages(
      'session-1',
      [user('u1', 1), assistant('a1', { created: 2, completed: 3 }, 'tool-calls')] as never,
      {},
    )
    expect(readSessionRunning('session-1')).toBe(true)
  })

  it('stays true when a new user turn is pending after a settled turn', () => {
    activeSessionStore.initialize({ 'session-1': { type: 'busy' } })
    messageStore.setMessages(
      'session-1',
      [user('u1', 1), assistant('a1', { created: 2, completed: 3 }), user('u2', 4)] as never,
      {},
    )
    expect(readSessionRunning('session-1')).toBe(true)
  })

  it('does not treat pending-only permission session as running', () => {
    activeSessionStore.addPendingRequest('req-1', 'session-1', 'permission', 'Approve')
    expect(readSessionRunning('session-1')).toBe(false)
  })

  it('preserves session-level streaming across a mid-turn setMessages tool-loop gap snapshot', () => {
    messageStore.setStreaming('session-1', true)
    const gapStep = assistant('a1', { created: 2, completed: 3 }, 'tool-calls')
    gapStep.parts = [
      { id: 't1', sessionID: 'session-1', messageID: 'a1', type: 'tool', callID: 'c1', tool: 'bash', state: { status: 'completed', input: {}, output: '' } },
    ]
    messageStore.setMessages('session-1', [user('u1', 1), gapStep] as never, {})
    expect(messageStore.getIsStreaming('session-1')).toBe(true)

    // Cold load (not previously streaming) must still remain non-streaming
    messageStore.clearAll()
    messageStore.setMessages('session-1', [user('u1', 1), gapStep] as never, {})
    expect(messageStore.getIsStreaming('session-1')).toBe(false)
  })
})

describe('messageStore.isLastTurnComplete：轮次定稿判据', () => {
  beforeEach(() => {
    messageStore.clearAll()
  })

  it('is false while the last turn has an unfinished assistant', () => {
    messageStore.setMessages('session-1', [user('u1', 1), assistant('a1', { created: 2 })] as never, {})
    expect(messageStore.isLastTurnComplete('session-1')).toBe(false)
  })

  it('is true when the last turn is fully settled', () => {
    messageStore.setMessages('session-1', [user('u1', 1), assistant('a1', { created: 2, completed: 3 })] as never, {})
    expect(messageStore.isLastTurnComplete('session-1')).toBe(true)
  })

  /**
   * 快照里的 text part 根本不带 time，按「缺 end」判会把每个正常轮次都算成
   * 不完整，收敛点就会每轮都重拉。判据必须是「有 time 但没有 end」。
   */
  it('only flags parts that have a start time but no end time', () => {
    const snapshot = assistant('a1', { created: 2, completed: 3 })
    snapshot.parts = [{ id: 'a1-text-0', sessionID: 'session-1', messageID: 'a1', type: 'text', text: 'done' }]
    messageStore.setMessages('session-1', [user('u1', 1), snapshot] as never, {})
    expect(messageStore.isLastTurnComplete('session-1')).toBe(true)

    const live = assistant('a2', { created: 2, completed: 3 })
    live.parts = [
      {
        id: 'a2-text-0',
        sessionID: 'session-1',
        messageID: 'a2',
        type: 'text',
        text: 'streaming',
        time: { start: 2 },
      },
    ]
    messageStore.setMessages('session-1', [user('u1', 1), live] as never, {})
    expect(messageStore.isLastTurnComplete('session-1')).toBe(false)
  })
})
