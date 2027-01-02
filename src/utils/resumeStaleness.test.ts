import { describe, expect, it } from 'vitest'
import { isResumeDataStale, isResumeMessageStale } from './resumeStaleness'

describe('isResumeDataStale', () => {
  it('本地仍在流式时永远判定过期', () => {
    expect(
      isResumeDataStale({ isStreaming: true, lastTurnAt: 10_000 }, { idle: 0, updated: 0 }),
    ).toBe(true)
  })

  it('服务端 idle 晚于本地轮次结束时间时判定过期', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { idle: 20_000 }),
    ).toBe(true)
  })

  it('服务端只有 updated 时也能识别出新内容', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { updated: 20_000 }),
    ).toBe(true)
  })

  it('服务端与本地一致时不判定过期', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { idle: 10_000, updated: 10_000 }),
    ).toBe(false)
  })

  it('容差范围内的轻微领先不判定过期(避免刚拉完又立刻补拉)', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { updated: 11_500 }, 2_000),
    ).toBe(false)
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { updated: 12_001 }, 2_000),
    ).toBe(true)
  })

  it('本地无任何锚点(骨架/空会话)时,服务端有明显更晚的时间即视为过期', () => {
    expect(isResumeDataStale({}, { updated: 1_000_000 })).toBe(true)
    // 仍在容差内则不触发
    expect(isResumeDataStale({}, { updated: 1_000 })).toBe(false)
    expect(isResumeDataStale({}, {})).toBe(false)
  })
})

describe('isResumeMessageStale', () => {
  const localAssistant = (text: string, extra: Record<string, unknown> = {}) => ({
    info: {
      id: 'msg-a1',
      role: 'assistant',
      finish: 'stop',
      time: { created: 1000, completed: 2000 },
      ...extra,
    },
    content: [{ type: 'text', text }],
  })

  it('同一个消息 id 但服务端追加了正文时也判定为过期', () => {
    const local = localAssistant('已经完成一半')
    const server = {
      info: { id: 'msg-a1', role: 'assistant', finish: 'stop', time: { created: 1000, completed: 2000 } },
      parts: [{ type: 'text', text: '已经完成一半，最终回复在这里。' }],
    }
    expect(isResumeMessageStale(local, server)).toBe(true)
  })

  it('本地 content 与服务端 parts 形状一致且内容相同时不判定过期', () => {
    const local = localAssistant('完整的最终回复')
    const server = {
      info: { id: 'msg-a1', role: 'assistant', finish: 'stop', time: { created: 1000, completed: 2000 } },
      parts: [{ type: 'text', text: '完整的最终回复' }],
    }
    expect(isResumeMessageStale(local, server)).toBe(false)
  })

  it('finish 或工具状态变化时判定为过期', () => {
    const localTool = {
      info: { id: 'msg-a2', role: 'assistant', finish: 'tool-calls', time: { created: 1000, completed: 2000 } },
      content: [{ type: 'tool', tool: 'shell', state: { status: 'running' } }],
    }
    const serverTool = {
      info: { id: 'msg-a2', role: 'assistant', finish: 'tool-calls', time: { created: 1000, completed: 2000 } },
      parts: [{ type: 'tool', tool: 'shell', state: { status: 'completed' } }],
    }
    expect(isResumeMessageStale(localTool, serverTool)).toBe(true)
    const serverFinished = {
      info: { id: 'msg-a1', role: 'assistant', finish: 'stop', time: { created: 1000, completed: 3000 } },
      parts: [{ type: 'text', text: '完整的最终回复' }],
    }
    expect(isResumeMessageStale(localAssistant('完整的最终回复'), serverFinished)).toBe(true)
  })

  it('服务端末条换成新消息或缺失时判定为过期', () => {
    const local = localAssistant('旧消息')
    expect(
      isResumeMessageStale(local, {
        info: { id: 'msg-a2', role: 'assistant', finish: 'stop', time: { created: 3000, completed: 4000 } },
        parts: [{ type: 'text', text: '新消息' }],
      }),
    ).toBe(true)
    expect(isResumeMessageStale(local, null)).toBe(true)
    expect(isResumeMessageStale(null, null)).toBe(false)
  })
})