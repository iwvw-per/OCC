import { describe, expect, it } from 'vitest'
import {
  aggregateThroughput,
  mergeIntervalMs,
  splitTurns,
  stepGenerationWindow,
  stepThroughput,
  turnThroughput,
} from './stepThroughput'
import type { Message } from '../types/message'

const BASE = 1_700_000_000_000

function makeMessage(options: {
  role?: 'user' | 'assistant'
  id?: string
  created?: number
  firstToken?: number
  streamed?: number
  completed?: number
  output?: number
  reasoning?: number
  textWindows?: { start: number; end: number }[]
  toolWindows?: { start: number; end: number }[]
}): Message {
  const role = options.role ?? 'assistant'
  if (role === 'user') {
    return {
      info: { id: options.id ?? 'u1', role: 'user', time: { created: BASE + (options.created ?? 0) } },
      content: [],
    } as unknown as Message
  }
  const content: unknown[] = []
  for (const window of options.textWindows ?? []) {
    content.push({ id: `t-${window.start}`, type: 'text', text: 'x', time: window })
  }
  for (const window of options.toolWindows ?? []) {
    content.push({
      id: `c-${window.start}`,
      type: 'tool',
      tool: 'bash',
      state: { status: 'completed', time: window },
    })
  }
  return {
    info: {
      id: options.id ?? 'a1',
      role: 'assistant',
      time: {
        created: BASE + (options.created ?? 0),
        ...(options.firstToken !== undefined ? { firstToken: BASE + options.firstToken } : {}),
        ...(options.streamed !== undefined ? { streamed: BASE + options.streamed } : {}),
        ...(options.completed !== undefined ? { completed: BASE + options.completed } : {}),
      },
      tokens: {
        input: 0,
        output: options.output ?? 0,
        reasoning: options.reasoning ?? 0,
        cache: { read: 0, write: 0 },
      },
    },
    content,
  } as unknown as Message
}

describe('mergeIntervalMs', () => {
  it('returns zero for no intervals', () => {
    expect(mergeIntervalMs([])).toBe(0)
  })

  it('sums disjoint intervals without the gaps', () => {
    expect(
      mergeIntervalMs([
        { start: 0, end: 1000 },
        { start: 3000, end: 4000 },
      ]),
    ).toBe(2000)
  })

  it('merges overlapping intervals instead of double counting', () => {
    expect(
      mergeIntervalMs([
        { start: 0, end: 1000 },
        { start: 500, end: 1500 },
      ]),
    ).toBe(1500)
  })
})

describe('stepGenerationWindow', () => {
  it('prefers streamed-created and marks it authoritative', () => {
    const result = stepGenerationWindow(makeMessage({ created: 0, streamed: 1500, completed: 9000 }))
    expect(result).toEqual({ durationMs: 1500, authoritative: true })
  })

  it('excludes the first-token wait from the decode window', () => {
    // created→firstToken = 400ms TTFT，firstToken→streamed = 1100ms 才是解码时间
    const result = stepGenerationWindow(
      makeMessage({ created: 0, firstToken: 400, streamed: 1500, completed: 9000 }),
    )
    expect(result).toEqual({ durationMs: 1100, authoritative: true })
  })

  it('ignores completed-created when streamed is present', () => {
    // completed 比 streamed 晚 7.5s（工具收尾），不能算进生成时间
    const result = stepGenerationWindow(makeMessage({ created: 0, streamed: 500, completed: 8000 }))
    expect(result.durationMs).toBe(500)
  })

  it('falls back to text part windows when streamed is absent', () => {
    const result = stepGenerationWindow(
      makeMessage({
        created: 0,
        completed: 9000,
        textWindows: [
          { start: 0, end: 1000 },
          { start: 5000, end: 6000 },
        ],
      }),
    )
    expect(result).toEqual({ durationMs: 2000, authoritative: false })
  })

  it('falls back to completed-created when nothing else is available', () => {
    const result = stepGenerationWindow(makeMessage({ created: 1000, completed: 3000 }))
    expect(result).toEqual({ durationMs: 2000, authoritative: false })
  })

  it('ignores tool-only windows for the generation denominator', () => {
    const result = stepGenerationWindow(
      makeMessage({ created: 0, completed: 4000, toolWindows: [{ start: 0, end: 4000 }] }),
    )
    expect(result.durationMs).toBe(4000)
    expect(result.authoritative).toBe(false)
  })

  it('subtracts valid tool execution windows from completed-created fallback', () => {
    // 5s 总时长含 3s 工具执行 → 兜底生成窗口应只保留 2s 模型时间
    const result = stepGenerationWindow(
      makeMessage({
        created: 0,
        completed: 5000,
        toolWindows: [{ start: BASE + 1000, end: BASE + 4000 }],
      }),
    )
    expect(result).toEqual({ durationMs: 2000, authoritative: false })
  })

  it('excludes the first-token wait from the completed fallback when firstToken exists', () => {
    // completed − firstToken = 4s 解码，再扣 2.5s 工具 → 1.5s
    const result = stepGenerationWindow(
      makeMessage({
        created: 0,
        firstToken: 1000,
        completed: 5000,
        toolWindows: [{ start: BASE + 1500, end: BASE + 4000 }],
      }),
    )
    expect(result).toEqual({ durationMs: 1500, authoritative: false })
  })

  it('returns zero duration for an unsettled message', () => {
    expect(stepGenerationWindow(makeMessage({ created: 1000 })).durationMs).toBe(0)
  })
})

describe('stepThroughput', () => {
  it('counts output plus reasoning', () => {
    const result = stepThroughput(makeMessage({ created: 0, streamed: 1000, output: 100, reasoning: 50 }))
    expect(result?.tokens).toBe(150)
  })

  it('keeps a step with zero tokens (it still contributes duration)', () => {
    // 官方只按 streamed === undefined 过滤，token 为 0 的 step 仍参与：
    // 它贡献时长、不贡献 token。若因 token=0 丢弃，整轮速度会被虚高。
    expect(stepThroughput(makeMessage({ created: 0, streamed: 1000 }))).toEqual({
      durationMs: 1000,
      tokens: 0,
      authoritative: true,
    })
  })

  it('returns null when there is no generation window', () => {
    expect(stepThroughput(makeMessage({ created: 1000, output: 100 }))).toBeNull()
  })

  it('returns null for a user message', () => {
    expect(stepThroughput(makeMessage({ role: 'user' }))).toBeNull()
  })
})

describe('aggregateThroughput', () => {
  it('aggregates before dividing so长步按自身时长加权', () => {
    // 100tok/1s + 100tok/4s = 200/5s = 40（不是各步平均的 62.5）
    const rate = aggregateThroughput([
      { durationMs: 1000, tokens: 100, authoritative: true },
      { durationMs: 4000, tokens: 100, authoritative: true },
    ])
    expect(rate).toBe(40)
  })

  it('returns null for empty input', () => {
    expect(aggregateThroughput([])).toBeNull()
  })

  it('returns null when total tokens are zero', () => {
    expect(aggregateThroughput([{ durationMs: 1000, tokens: 0, authoritative: true }])).toBeNull()
  })
})

describe('turnThroughput', () => {
  it('aggregates every step in the turn, weighted by its own window', () => {
    // 100tok/1s + 300tok/3s = 400/4s = 100
    const messages = [
      makeMessage({ id: 'a1', created: 0, streamed: 1000, output: 100 }),
      makeMessage({ id: 'a2', created: 1000, streamed: 4000, output: 300 }),
    ]
    expect(turnThroughput(messages)).toBe(100)
  })

  it('uses the decode window so the first-token wait does not dilute the rate', () => {
    // 解码窗口 1s（firstToken→streamed），200 tok → 200 tok/s（含 TTFT 会是 100）
    const messages = [
      makeMessage({ id: 'a1', created: 0, firstToken: 1000, streamed: 2000, output: 200 }),
    ]
    expect(turnThroughput(messages)).toBe(200)
  })

  it('returns null when any step has no generation window (still streaming)', () => {
    // 最后一步还在流式：没有 streamed/completed → 整轮不可用（显示上一轮的值）
    const messages = [
      makeMessage({ id: 'a1', created: 0, streamed: 1000, output: 100 }),
      makeMessage({ id: 'a2', created: 1000, output: 300 }),
    ]
    expect(turnThroughput(messages)).toBeNull()
  })

  it('ignores non-assistant messages', () => {
    const messages = [
      makeMessage({ role: 'user', id: 'u1', created: 0 }),
      makeMessage({ id: 'a1', created: 0, streamed: 1000, output: 100 }),
    ]
    expect(turnThroughput(messages)).toBe(100)
  })

  it('returns null for a turn without assistant steps', () => {
    expect(turnThroughput([makeMessage({ role: 'user', id: 'u1' })])).toBeNull()
  })

  it('returns null when every step produced no tokens (so caller falls back to previous turn)', () => {
    const messages = [makeMessage({ id: 'a1', created: 0, streamed: 1000 })]
    expect(turnThroughput(messages)).toBeNull()
  })

  it('ignores synthetic notifications and empty aborted placeholders inside a turn', () => {
    const synthetic: Message = {
      info: {
        id: 'syn-1',
        role: 'assistant',
        time: { created: BASE + 1500, completed: BASE + 1500 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      content: [{ id: 'syn-1-text', type: 'text', text: '<shell state="completed"/>', synthetic: true }],
    } as unknown as Message
    const abortedPlaceholder: Message = {
      info: {
        id: 'u1-interrupted',
        role: 'assistant',
        finish: 'error',
        time: { created: BASE + 2000, completed: BASE + 2000 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      content: [],
    } as unknown as Message

    const messages = [
      makeMessage({ id: 'a1', created: 0, streamed: 1000, output: 100 }),
      synthetic,
      abortedPlaceholder,
    ]
    expect(turnThroughput(messages)).toBe(100)
  })

  it('ignores unbackfilled skeleton placeholder with zero duration while keeping settled steps', () => {
    const skeletonPlaceholder: Message = {
      info: {
        id: 'skel-1',
        role: 'assistant',
        time: { created: BASE + 500, completed: BASE + 500 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      content: [{ id: 't1', type: 'text', text: 'done' }],
      isCompressed: true,
    } as unknown as Message

    const messages = [
      skeletonPlaceholder,
      makeMessage({ id: 'a2', created: 1000, streamed: 3000, output: 200 }),
    ]
    expect(turnThroughput(messages)).toBe(100)
  })

  it('uses the per-turn timing aggregate for skeleton turns instead of the reply-only window', () => {
    // 骨架轮：整轮 token 靠回填、解码窗口靠 Agent 聚合（10s）。
    // 若只拿回复那一步的窗口（1s）去除整轮 token，会虚高 10 倍。
    const skeletonTurn: Message = {
      info: {
        id: 'skel-turn',
        role: 'assistant',
        time: { created: BASE + 1000, completed: BASE + 2000 },
        tokens: { input: 0, output: 800, reasoning: 200, cache: { read: 0, write: 0 } },
        finish: 'stop',
      },
      content: [{ id: 't1', type: 'text', text: 'done' }],
      isCompressed: true,
      compressedStats: {
        reasoningCount: 2,
        stepCount: 8,
        timing: {
          llmMs: 12_000,
          toolMs: 30_000,
          ttftMs: 400,
          ttftSteps: 2,
          decodeMs: 10_000,
          decodeTokens: 1_000,
        },
      },
    } as unknown as Message

    // 没有 timing 时：单步窗口 1s → 1000/1 = 1000（明显偏高）
    const withoutTiming: Message = {
      ...skeletonTurn,
      compressedStats: { reasoningCount: 2, stepCount: 8 },
    } as unknown as Message
    expect(turnThroughput([withoutTiming])).toBe(1000)
    // 有 timing 时：1000 tok / 10s = 100
    expect(turnThroughput([skeletonTurn])).toBe(100)
  })
})

describe('splitTurns', () => {
  it('starts a new turn at each user message', () => {
    const turns = splitTurns([
      makeMessage({ role: 'user', id: 'u1', created: 0 }),
      makeMessage({ id: 'a1', created: 1, streamed: 100, output: 10 }),
      makeMessage({ role: 'user', id: 'u2', created: 200 }),
      makeMessage({ id: 'a2', created: 201, streamed: 300, output: 10 }),
    ])
    expect(turns).toHaveLength(2)
    expect(turns[0].map(m => m.info.id)).toEqual(['a1'])
    expect(turns[1].map(m => m.info.id)).toEqual(['a2'])
  })

  it('ignores assistant messages that appear before any user message', () => {
    const turns = splitTurns([makeMessage({ id: 'orphan', created: 1 })])
    expect(turns).toHaveLength(0)
  })
})
