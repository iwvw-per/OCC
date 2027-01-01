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
  it('触发型轮次（目标模式/自动化）作为独立轮次并透传 trigger 元数据', () => {
    const goalUser = {
      ...user('g1', 2000, '继续执行目标：完成所有任务'),
      info: {
        ...user('g1', 2000, 'x').info,
        triggerKind: 'goal',
        triggerLabel: '目标模式',
        triggerPlacement: 'user',
        triggerTitle: '继续执行目标：完成所有任务',
        mcodeSource: 'thread-goal',
        turnId: 'turn_2',
      },
    } as unknown as ApiMessageWithParts
    const built = buildTurnSummariesFromMessages([
      user('u1', 1000, '开始'),
      assistant('a1', 1100, { text: '第一轮结论', finish: 'stop' }),
      goalUser,
      assistant('a2', 2100, { text: '续跑结论', finish: 'stop' }),
    ])
    expect(built.entries).toHaveLength(2)
    expect(built.entries[1]!.user.triggerKind).toBe('goal')
    expect(built.entries[1]!.user.triggerPlacement).toBe('user')
    expect(built.entries[1]!.user.turnId).toBe('turn_2')
    expect(built.entries[1]!.replies.map(r => r.text)).toEqual(['续跑结论'])
  })

  it('无可见 user 的后端续跑（turnId 变化）也切出独立轮次', () => {
    const a1 = {
      ...assistant('a1', 1100, { text: '第一轮结论', finish: 'stop' }),
      info: { ...assistant('a1', 1100, {}).info, turnId: 'turn_1', mcodeSource: 'thread-goal' },
    } as unknown as ApiMessageWithParts
    const a2 = {
      ...assistant('a2', 2100, { text: '续跑结论', finish: 'stop' }),
      info: { ...assistant('a2', 2100, {}).info, turnId: 'turn_2', mcodeSource: 'thread-goal' },
    } as unknown as ApiMessageWithParts
    const built = buildTurnSummariesFromMessages([
      user('u1', 1000, '开始'),
      a1,
      a2,
    ])
    expect(built.entries).toHaveLength(2)
    expect(built.entries[1]!.user.triggerKind).toBe('goal')
    expect(built.entries[1]!.user.triggerPlacement).toBe('user')
    expect(built.entries[1]!.user.triggerTitle).toBe('目标模式续跑')
    expect(built.entries[1]!.replies.map(r => r.text)).toEqual(['续跑结论'])
  })

})
