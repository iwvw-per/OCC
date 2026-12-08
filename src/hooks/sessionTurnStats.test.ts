import { describe, expect, it } from 'vitest'
import { computeSessionTurnStats, computeSessionTurnStatsCached, mergeIntervalMs, EMPTY_SESSION_TURN_STATS } from './sessionTurnStats'
import type { Message, Content, Part } from '../types/message'

function userMessage(created: number): Message {
  return {
    info: { role: 'user', time: { created } } as Message['info'],
    content: [],
  }
}

interface AssistantOptions {
  created: number
  /** 首 token 到达时刻（来自 session.step.first-token 或实时兜底） */
  firstToken?: number
  /**
   * 流式结束时刻（官方 tok/s 的分母来源）。
   * 不填则退回 text part 窗口 / 整条消息时长。
   */
  streamed?: number
  completed?: number
  input?: number
  output?: number
  reasoning?: number
  cacheRead?: number
  cacheWrite?: number
  textWindows?: { start: number; end: number }[]
  tools?: { start: number; end: number }[]
}

function assistantMessage(options: AssistantOptions): Message {
  const { created, firstToken, completed, streamed, textWindows = [], tools = [] } = options
  const content: Content[] = []

  for (const window of textWindows) {
    content.push({ type: 'text', text: 'x', time: window } as Part)
  }
  for (const window of tools) {
    content.push({
      type: 'tool',
      callID: `call-${window.start}`,
      tool: 'bash',
      state: { status: 'completed', time: window },
    } as Part)
  }

  return {
    info: {
      role: 'assistant',
      time: {
        created,
        ...(firstToken !== undefined ? { firstToken } : {}),
        ...(streamed !== undefined ? { streamed } : {}),
        ...(completed !== undefined ? { completed } : {}),
      },
      tokens: {
        input: options.input ?? 0,
        output: options.output ?? 0,
        reasoning: options.reasoning ?? 0,
        cache: { read: options.cacheRead ?? 0, write: options.cacheWrite ?? 0 },
      },
      cost: 0,
    } as Message['info'],
    content,
  }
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

  it('does not depend on input order', () => {
    expect(
      mergeIntervalMs([
        { start: 3000, end: 4000 },
        { start: 0, end: 1000 },
      ]),
    ).toBe(2000)
  })
})

describe('computeSessionTurnStats', () => {
  it('returns the empty shape with hasData false for no messages', () => {
    const stats = computeSessionTurnStats([])
    expect(stats).toEqual(EMPTY_SESSION_TURN_STATS)
  })

  it('counts turns from user messages and steps from settled assistant messages', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000, completed: 2000, output: 100 }),
      userMessage(3000),
      assistantMessage({ created: 4000, completed: 5000, output: 100 }),
    ])
    expect(stats.turns).toBe(2)
    expect(stats.steps).toBe(2)
    expect(stats.hasData).toBe(true)
  })

  it('excludes a streaming assistant message from steps and timing', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000 }), // no completed => still streaming
    ])
    expect(stats.steps).toBe(0)
    expect(stats.modelMs).toBe(0)
    expect(stats.tokensPerSec).toBeNull()
    expect(stats.hasData).toBe(true) // user turn still counts
  })

  it('counts skeleton turn steps from compressedStats instead of message count', () => {
    // 轮次骨架路径：一整轮的 124 次工具调用被聚合成**一条**助手消息。
    // 若按消息数计步，统计面板会显示「182 轮 · 0 步」。
    const skeletonAssistant: Message = {
      info: {
        role: 'assistant',
        time: { created: 1000, completed: 2000 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0,
      } as Message['info'],
      content: [{ type: 'text', text: '改好了。', time: { start: 1100, end: 1900 } } as Part],
      isCompressed: true,
      compressedStats: { reasoningCount: 50, stepCount: 124 },
    }
    const stats = computeSessionTurnStats([userMessage(0), skeletonAssistant])
    expect(stats.turns).toBe(1)
    // 1（助手消息本身）+ 124（骨架带回的工具调用数）
    expect(stats.steps).toBe(125)
  })

  it('subtracts tool time from model time', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        completed: 11_000, // 10s total
        output: 500,
        tools: [
          { start: 2000, end: 5000 }, // 3s
          { start: 7000, end: 8000 }, // 1s
        ],
      }),
    ])
    expect(stats.toolMs).toBe(4000)
    expect(stats.modelMs).toBe(6000)
  })

  it('accumulates tool time even while the message is still streaming', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        tools: [{ start: 2000, end: 4500 }],
      }),
    ])
    expect(stats.toolMs).toBe(2500)
    expect(stats.modelMs).toBe(0)
  })

  it('never reports negative model time when tool time exceeds message time', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        completed: 2000, // 1s message
        tools: [{ start: 500, end: 5000 }], // 4.5s tool
      }),
    ])
    expect(stats.modelMs).toBe(0)
  })

  /**
   * 回归：v2 历史消息缺时间字段时 start 曾被补成 0，`end - start` 于是等于
   * 整个 epoch（≈两万天）。统计面板显示「工具调用用时 20763d 2h 53m」。
   * 0 起点必须被丢弃，不能计入工具用时，也不能把模型用时压成 0。
   */
  it('ignores a zero tool start instead of counting the whole epoch', () => {
    const now = 1_793_934_084_499
    const message = assistantMessage({ created: now - 5000, completed: now, output: 10 })
    message.content.push({
      type: 'tool',
      callID: 'call-zero',
      tool: 'shell',
      state: { status: 'completed', time: { start: 0, end: now } },
    } as Part)
    const stats = computeSessionTurnStats([userMessage(now - 6000), message])
    expect(stats.toolMs).toBe(0)
    // 整条消息 5s 全部算回模型用时，而不是被假工具时长吃掉
    expect(stats.modelMs).toBe(5000)
  })

  /**
   * 同一消息里并行调用的工具各自计时。直接把时长相加会超过消息本身跨度，
   * `max(0, messageMs - toolMs)` 于是把模型用时压成 0 —— 实测一轮常有
   * 2 个 shell/read 同时跑，这条路径命中率很高。
   */
  it('deduplicates overlapping tool windows before subtracting from model time', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        completed: 5000, // 4s message
        output: 100,
        tools: [
          { start: 1000, end: 3000 },
          { start: 1500, end: 2500 }, // 完全被上一个覆盖
        ],
      }),
    ])
    // 逐次相加是 3s；合并后仍是 2s
    expect(stats.modelMs).toBe(2000)
  })

  it('sums disjoint tool windows without the gaps', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        completed: 5000,
        output: 100,
        tools: [
          { start: 1000, end: 2000 },
          { start: 3500, end: 4500 }, // 中间 1.5s 是模型生成
        ],
      }),
    ])
    expect(stats.modelMs).toBe(2000)
  })

  it('averages TTFT across settled messages that produced a part', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      // first part at 1500 => 500ms after created
      assistantMessage({ created: 1000, completed: 3000, textWindows: [{ start: 1500, end: 2900 }] }),
      // first part at 6100 => 1100ms after created
      assistantMessage({ created: 5000, completed: 7000, textWindows: [{ start: 6100, end: 6900 }] }),
    ])
    expect(stats.ttftMs).toBe(800)
  })

  it('leaves TTFT null when no message produced a timed part', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000, completed: 2000, output: 10 }),
    ])
    expect(stats.ttftMs).toBeNull()
  })

  it('uses the earliest part start when reasoning precedes text', () => {
    const message = assistantMessage({ created: 1000, completed: 5000 })
    message.content = [
      { type: 'reasoning', text: 'thinking', time: { start: 1200, end: 2000 } } as Part,
      { type: 'text', text: 'answer', time: { start: 2000, end: 4900 } } as Part,
    ]
    const stats = computeSessionTurnStats([userMessage(0), message])
    expect(stats.ttftMs).toBe(200)
  })

  it('prefers info.time.firstToken for TTFT even when v2 text parts have no time', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000, firstToken: 1450, streamed: 3000, completed: 3500, output: 100 }),
    ])
    expect(stats.ttftMs).toBe(450)
  })

  it('computes TTFT from part start without end and falls back to tool start for pure tool steps', () => {
    const reasoningNoEnd = assistantMessage({ created: 1000, completed: 4000, output: 50 })
    reasoningNoEnd.content = [{ type: 'reasoning', text: 'thinking', time: { start: 1300 } } as Part]

    const pureToolStep = assistantMessage({
      created: 5000,
      completed: 8000,
      output: 20,
      tools: [{ start: 5700, end: 7500 }],
    })

    const stats = computeSessionTurnStats([userMessage(0), reasoningNoEnd, pureToolStep])
    // (300 + 700) / 2 = 500ms
    expect(stats.ttftMs).toBe(500)
  })

  it('skips synthetic assistant messages from steps and timing', () => {
    const synthetic: Message = {
      info: {
        role: 'assistant',
        time: { created: 2000, completed: 2500 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0,
      } as Message['info'],
      content: [{ type: 'text', text: '<shell state="completed"/>', synthetic: true } as Part],
    }
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000, streamed: 2000, completed: 2000, output: 100 }),
      synthetic,
    ])
    expect(stats.steps).toBe(1)
    expect(stats.modelMs).toBe(1000)
    expect(stats.tokensPerSec).toBe(100)
  })

  it('does not dilute TPS with unbackfilled zero-token compressed skeleton messages', () => {
    const skeleton: Message = {
      info: {
        role: 'assistant',
        time: { created: 1000, completed: 11_000 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0,
      } as Message['info'],
      content: [{ type: 'text', text: 'summary' } as Part],
      isCompressed: true,
      compressedStats: { reasoningCount: 1, stepCount: 5 },
    }
    const stats = computeSessionTurnStats([
      userMessage(0),
      skeleton,
      userMessage(12_000),
      assistantMessage({ created: 12_000, streamed: 14_000, completed: 14_000, output: 200 }),
    ])
    // 只有第 2 轮（200 tok / 2s = 100 tok/s）计入速度，不被 10s 的 0-token 骨架稀释
    expect(stats.tokensPerSec).toBe(100)
  })

  it('用骨架带回的每轮 timing 聚合还原压缩轮的模型/工具/TTFT/TPS', () => {
    const skeleton: Message = {
      info: {
        role: 'assistant',
        time: { created: 1000, completed: 1000 },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0,
      } as Message['info'],
      content: [{ type: 'text', text: 'done' } as Part],
      isCompressed: true,
      compressedStats: {
        reasoningCount: 3,
        stepCount: 6,
        timing: {
          llmMs: 12_000,
          toolMs: 5_000,
          ttftMs: 800,
          ttftSteps: 4,
          decodeMs: 10_000,
          decodeTokens: 1_000,
        },
      },
    }
    const stats = computeSessionTurnStats([userMessage(0), skeleton])
    // 步数 = 1 + stepCount
    expect(stats.steps).toBe(7)
    expect(stats.modelMs).toBe(12_000)
    expect(stats.toolMs).toBe(5_000)
    // TTFT 平均 = 800 / 4
    expect(stats.ttftMs).toBe(200)
    // TPS = 1000 / 10s，且不含 TTFT
    expect(stats.tokensPerSec).toBe(100)
  })

  it('computes tokens per second from the streamed window (legacy 口径，无 firstToken)', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        // 无 firstToken 的老数据：分母退化为 streamed-created = 2000ms
        streamed: 3000,
        completed: 11_000,
        output: 200,
      }),
    ])
    expect(stats.tokensPerSec).toBe(100)
  })

  it('excludes the first-token wait from the throughput denominator (official 口径)', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        firstToken: 1500, // TTFT = 500ms
        streamed: 3000, // 解码窗口 = 1500ms → 150 tok / 1.5s = 100
        completed: 11_000,
        output: 150,
      }),
    ])
    // 若仍按 streamed-created（2s）会得到 75，验证已排除 TTFT
    expect(stats.tokensPerSec).toBe(100)
    expect(stats.ttftMs).toBe(500)
  })

  it('prefers streamed over text part windows', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        streamed: 3000, // 2000ms → 200/2s = 100
        completed: 11_000,
        output: 200,
        // part 窗口若被采用会得到 200/1s = 200，验证优先级
        textWindows: [{ start: 1000, end: 2000 }],
      }),
    ])
    expect(stats.tokensPerSec).toBe(100)
  })

  it('falls back to text part windows when streamed is absent', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        completed: 11_000,
        output: 200,
        // 1s + 1s of generation = 2s => 100 tok/s
        textWindows: [
          { start: 1000, end: 2000 },
          { start: 9000, end: 10_000 },
        ],
      }),
    ])
    expect(stats.tokensPerSec).toBe(100)
  })

  it('falls back to whole message duration when nothing carries timing', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000, completed: 3000, output: 100 }),
    ])
    expect(stats.tokensPerSec).toBe(50)
  })

  it('counts reasoning tokens in the speed numerator (official口径)', () => {
    // 官方 turnTokensPerSecond 用 output+reasoning：
    // (100+900) / 1s = 1000 tok/s，只算 output 会得到 100
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        streamed: 2000,
        completed: 3000,
        output: 100,
        reasoning: 900,
      }),
    ])
    expect(stats.tokensPerSec).toBe(1000)
    // outputTokens（口径为「输出 token 总数」）仍然只统计 output
    expect(stats.outputTokens).toBe(100)
  })

  it('aggregates token totals and computes cache hit percent', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({
        created: 1000,
        completed: 2000,
        input: 100,
        cacheRead: 800,
        cacheWrite: 100,
        output: 50,
      }),
    ])
    // denominator = 100 + 800 + 100 = 1000
    expect(stats.inputTokens).toBe(1000)
    expect(stats.cacheReadTokens).toBe(800)
    expect(stats.cacheHitPercent).toBe(80)
    expect(stats.outputTokens).toBe(50)
  })

  it('leaves cache hit percent null when there is no billed input', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 1000, completed: 2000, output: 10 }),
    ])
    expect(stats.cacheHitPercent).toBeNull()
  })

  it('treats a zero-length or reversed assistant window as unsettled', () => {
    const stats = computeSessionTurnStats([
      userMessage(0),
      assistantMessage({ created: 2000, completed: 2000, output: 10 }),
      assistantMessage({ created: 3000, completed: 2500, output: 10 }),
    ])
    expect(stats.steps).toBe(0)
    expect(stats.tokensPerSec).toBeNull()
  })
})

describe('computeSessionTurnStatsCached', () => {
  it('reuses the result for the same array reference', () => {
    const messages = [userMessage(0), assistantMessage({ created: 1000, completed: 2000, output: 10 })]
    const first = computeSessionTurnStatsCached(messages)
    const second = computeSessionTurnStatsCached(messages)
    expect(second).toBe(first)
  })

  it('recomputes when the array reference changes', () => {
    const first = computeSessionTurnStatsCached([userMessage(0)])
    const second = computeSessionTurnStatsCached([userMessage(0), userMessage(1)])
    expect(second).not.toBe(first)
    expect(second.turns).toBe(2)
  })
})
