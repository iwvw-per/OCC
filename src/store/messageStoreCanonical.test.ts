import { beforeEach, describe, expect, it } from 'vitest'
import { messageStore } from './messageStore'
import type { ApiMessage, ApiMessageWithParts } from '../api/types'
import type { ConversationSnapshot } from '../api/conversation/canonical'

function userMessage(id: string, text: string): ApiMessageWithParts {
  const info: ApiMessage = {
    id,
    sessionID: 'session-1',
    role: 'user',
    time: { created: 1000 },
    agent: '',
    model: { providerID: '', modelID: '' },
  } as unknown as ApiMessage
  return {
    info,
    parts: [
      {
        id: `${id}-t`,
        sessionID: 'session-1',
        messageID: id,
        type: 'text',
        text,
        synthetic: false,
      } as never,
    ],
  }
}

function assistantMessage(id: string, text: string, finish?: string): ApiMessageWithParts {
  const info: ApiMessage = {
    id,
    sessionID: 'session-1',
    role: 'assistant',
    parentID: '',
    modelID: 'm',
    providerID: 'p',
    mode: '',
    agent: '',
    path: { cwd: '', root: '' },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 2000, completed: 2100 },
    ...(finish ? { finish } : {}),
  } as unknown as ApiMessage
  return {
    info,
    parts: [
      {
        id: `${id}-t`,
        sessionID: 'session-1',
        messageID: id,
        type: 'text',
        text,
        synthetic: false,
      } as never,
    ],
  }
}

describe('messageStore Canonical 快照（阶段 1 懒派生）', () => {
  beforeEach(() => {
    messageStore.clearAll()
  })

  it('按需派生 Canonical snapshot，并缓存到消息变化为止', () => {
    messageStore.setMessages('session-1', [userMessage('u1', '开始'), assistantMessage('a1', '完成', 'stop')])

    const first = messageStore.getCanonicalSnapshot('session-1')
    expect(first).not.toBeNull()
    expect(first!.turns).toHaveLength(1)
    expect(first!.turns[0]!.user?.text).toBe('开始')
    expect(first!.turns[0]!.segments[0]!.steps.map(s => s.id)).toEqual(['a1'])

    // 未变化时复用缓存对象
    expect(messageStore.getCanonicalSnapshot('session-1')).toBe(first)

    // 消息变化后重新派生
    messageStore.setMessages('session-1', [
      userMessage('u1', '开始'),
      assistantMessage('a1', '过程', 'tool-calls'),
      assistantMessage('a2', '新的最终回复', 'stop'),
    ])
    const second = messageStore.getCanonicalSnapshot('session-1')
    expect(second).not.toBe(first)
    expect(second!.turns[0]!.segments[0]!.steps.map(s => s.id)).toEqual(['a1', 'a2'])
  })

  it('把运行时 synthetic 事件载体归一为 Notice，并带入 compaction 记录', () => {
    const eventCarrier = {
      info: {
        id: 'evt_turn_1_runtime_warning_1',
        sessionID: 'session-1',
        role: 'assistant',
        parentID: '',
        modelID: '',
        providerID: '',
        mode: '',
        agent: '',
        path: { cwd: '', root: '' },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1500, completed: 1500 },
        finish: 'stop',
        syntheticSource: 'mcode.runtime-warning',
        syntheticMeta: { eventType: 'runtime.warning', message: '接近上限' },
      },
      parts: [
        {
          id: 'evt_text',
          sessionID: 'session-1',
          messageID: 'evt_turn_1_runtime_warning_1',
          type: 'text',
          text: '接近上限',
          synthetic: true,
        },
      ],
    } as unknown as ApiMessageWithParts
    messageStore.setMessages(
      'session-1',
      [userMessage('u1', '开始'), eventCarrier, assistantMessage('a1', '完成', 'stop')],
      { compactions: [{ id: 'c1', at: 1600, status: 'completed', summaryChars: 0 }] },
    )
    const snapshot = messageStore.getCanonicalSnapshot('session-1')
    expect(snapshot!.turns[0]!.segments[0]!.steps.map(step => step.id)).toEqual(['a1'])
    expect(snapshot!.notices).toEqual([
      expect.objectContaining({
        kind: 'runtime-warning',
        id: 'evt_turn_1_runtime_warning_1',
        text: '接近上限',
        anchor: { orderKey: 1 },
      }),
    ])
    expect(snapshot!.compactions).toEqual([
      expect.objectContaining({
        id: 'c1',
        at: 1600,
        status: 'completed',
        anchor: { orderKey: 2 },
      }),
    ])
  })

  it('支持写入外部 Canonical snapshot（夹具/活跃会话验证）', () => {
    messageStore.setMessages('session-1', [userMessage('u1', '开始')])
    const external: ConversationSnapshot = {
      sessionId: 'session-1',
      revision: 99,
      turns: [],
      compactions: [],
      notices: [],
    }
    messageStore.setCanonicalSnapshot('session-1', external)
    expect(messageStore.getCanonicalSnapshot('session-1')).toBe(external)
  })
})
