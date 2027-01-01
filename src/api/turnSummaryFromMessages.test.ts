import { describe, expect, it } from 'vitest'
import { buildTurnSummariesFromMessages } from './turnSummaryFromMessages'
import type { ApiMessageWithParts } from './types'

function user(id: string, created: number, text: string): ApiMessageWithParts {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created } },
    parts: [{ id: `${id}-t`, sessionID: 's', messageID: id, type: 'text', text, synthetic: false }],
  } as unknown as ApiMessageWithParts
}

function assistant(
  id: string,
  created: number,
  opts: {
    text?: string
    finish?: string
    completed?: number
    tools?: number
    reasoning?: number
    error?: { name?: string; type?: string }
  } = {},
): ApiMessageWithParts {
  const parts: unknown[] = []
  for (let i = 0; i < (opts.reasoning ?? 0); i++) {
    parts.push({ id: `${id}-r${i}`, sessionID: 's', messageID: id, type: 'reasoning', text: 'think' })
  }
  if (opts.text) {
    parts.push({ id: `${id}-t`, sessionID: 's', messageID: id, type: 'text', text: opts.text, synthetic: false })
  }
  for (let i = 0; i < (opts.tools ?? 0); i++) {
    parts.push({
      id: `${id}-c${i}`,
      sessionID: 's',
      messageID: id,
      type: 'tool',
      callID: `${id}-call${i}`,
      tool: 'shell',
      state: { status: 'completed', input: {}, output: 'result' },
    })
  }
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: { created, completed: opts.completed ?? created + 10 },
      ...(opts.finish ? { finish: opts.finish } : {}),
      ...(opts.error ? { error: opts.error } : {}),
    },
    parts,
  } as unknown as ApiMessageWithParts
}

describe('buildTurnSummariesFromMessages', () => {
  it('只保留用户提问、最终回复与过程统计，保留多段 stop 结论', () => {
    const built = buildTurnSummariesFromMessages([
      user('u1', 1000, '修一下'),
      assistant('a1', 1100, { text: '先看看', finish: 'toolUse', tools: 2, reasoning: 1 }),
      assistant('a2', 1200, { text: '第一段结论', finish: 'stop' }),
      assistant('a3', 1300, { text: '第二段结论', finish: 'stop', completed: 1400 }),
      user('u2', 2000, '继续'),
      assistant('a4', 2100, { text: '进行中', finish: 'toolUse', tools: 1 }),
    ])

    expect(built.entries).toHaveLength(2)
    const first = built.entries[0]!
    expect(first.settled).toBe(true)
    expect(first.replies.map(r => r.text)).toEqual(['第一段结论', '第二段结论'])
    expect(first.stats).toEqual({ reasoningCount: 1, stepCount: 2 })
    expect(first.durationMs).toBe(400)

    const second = built.entries[1]!
    expect(second.settled).toBe(false)
    expect(built.tailTurnId).toBe('u2')
    expect(built.tailMessages.map(m => m.info.id)).toEqual(['u2', 'a4'])
  })

  it('最新轮以 stop 收尾时进入摘要且没有 tailMessages', () => {
    const built = buildTurnSummariesFromMessages([
      user('u1', 1000, 'hi'),
      assistant('a1', 1100, { text: 'done', finish: 'stop' }),
    ])
    expect(built.entries[0]!.settled).toBe(true)
    expect(built.tailMessages).toEqual([])
    expect(built.tailTurnId).toBeUndefined()
  })

  it('中断轮保留 aborted 的部分回答并标记 interrupted', () => {
    const built = buildTurnSummariesFromMessages([
      user('u1', 1000, '为什么失败？'),
      assistant('a1', 1100, { text: '先查一下', finish: 'tool-calls', tools: 2 }),
      assistant('a2', 1200, {
        text: '已确认是根证书问题，接下来继续验证。',
        finish: 'error',
        error: { name: 'MessageAbortedError' },
      }),
    ])
    const entry = built.entries[0]!
    expect(entry.interrupted).toBe(true)
    expect(entry.replies.map(r => r.text)).toEqual(['已确认是根证书问题，接下来继续验证。'])
    expect(entry.replies[0]!.messageID).toBe('a2')
  })
})
