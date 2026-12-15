import { describe, expect, it } from 'vitest'
import type { Message } from '../../types/message'
import { computeSessionStepStats } from './sessionStepStats'

function makeUser(id: string, text: string, created: number): Message {
  return {
    info: { id, sessionID: 's1', role: 'user', time: { created } },
    parts: [{ id: `${id}-p1`, sessionID: 's1', messageID: id, type: 'text', text }],
    content: [{ type: 'text', text }],
  } as unknown as Message
}

function makeAssistant(opts: {
  id: string
  created: number
  completed?: number
  input?: number
  cacheRead?: number
  output?: number
  reasoning?: number
  cost?: number
  text?: string
  tools?: Array<{ id: string; tool: string; start: number; end: number; status?: 'completed' | 'error' }>
}): Message {
  const parts: Record<string, unknown>[] = []
  if (opts.text) {
    parts.push({
      id: `${opts.id}-txt`,
      sessionID: 's1',
      messageID: opts.id,
      type: 'text',
      text: opts.text,
      time: { start: opts.created + 200, end: opts.completed },
    })
  }
  for (const t of opts.tools ?? []) {
    parts.push({
      id: t.id,
      sessionID: 's1',
      messageID: opts.id,
      type: 'tool',
      callID: t.id,
      tool: t.tool,
      state: { status: t.status ?? 'completed', input: {}, time: { start: t.start, end: t.end } },
    })
  }
  return {
    info: {
      id: opts.id,
      sessionID: 's1',
      role: 'assistant',
      modelID: 'claude-sonnet',
      agent: 'build',
      cost: opts.cost ?? 0,
      time: { created: opts.created, completed: opts.completed },
      tokens: {
        input: opts.input ?? 0,
        output: opts.output ?? 0,
        reasoning: opts.reasoning ?? 0,
        cache: { read: opts.cacheRead ?? 0, write: 0 },
      },
    },
    content: parts,
  } as unknown as Message
}

describe('computeSessionStepStats', () => {
  it('folds turns, steps, tool timing, cache hit rate, and context delta accurately', () => {
    const messages: Message[] = [
      makeUser('u1', 'Inspect auth.ts\nsecond line', 1000),
      makeAssistant({
        id: 'a1',
        created: 1000,
        completed: 4000,
        input: 1000,
        cacheRead: 3000,
        output: 200,
        cost: 0.01,
        tools: [{ id: 't1', tool: 'read', start: 1500, end: 2500 }],
      }),
      makeAssistant({
        id: 'a2',
        created: 4000,
        completed: 6000,
        input: 500,
        cacheRead: 4500,
        output: 300,
        cost: 0.02,
        text: 'Found the timeout bug.',
      }),
      makeUser('u2', 'Fix it', 7000),
      makeAssistant({
        id: 'a3',
        created: 7000,
        completed: 10000,
        input: 1000,
        cacheRead: 6000,
        output: 150,
        cost: 0.015,
        tools: [{ id: 't2', tool: 'edit', start: 7500, end: 8000 }],
      }),
    ]

    const snap = computeSessionStepStats(messages)
    expect(snap.turns).toHaveLength(2)

    const t1 = snap.turns[0]
    expect(t1.turnIndex).toBe(1)
    expect(t1.promptExcerpt).toBe('Inspect auth.ts')
    expect(t1.steps).toHaveLength(2)
    expect(t1.latestContextTokens).toBe(5000)
    expect(t1.cumulativeInputTokens).toBe(9000)
    expect(t1.contextDelta).toBeNull()
    expect(t1.toolMs).toBe(1000)
    expect(t1.modelMs).toBe(4000) // (3000 - 1000) + 2000
    expect(t1.cacheHitPercent).toBe(83.3)
    expect(t1.didSummary).toBe('read')

    const t2 = snap.turns[1]
    expect(t2.latestContextTokens).toBe(7000)
    expect(t2.contextDelta).toBe(2000)
    expect(t2.toolCount).toBe(1)

    expect(snap.totals.turns).toBe(2)
    expect(snap.totals.steps).toBe(3)
    expect(snap.totals.latestContextTokens).toBe(7000)
    expect(snap.totals.outputTokens).toBe(650)
    expect(snap.totals.cost).toBeCloseTo(0.045)
  })
})
