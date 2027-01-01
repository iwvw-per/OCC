import { beforeEach, describe, expect, it } from 'vitest'
import { createLiveTurnStore } from './liveTurnStore'
import type { ConversationSnapshot } from '../../../api/conversation/canonical'

function runningSnapshot(): ConversationSnapshot {
  return {
    sessionId: 's1',
    revision: 1,
    turns: [
      {
        id: 'turn_1',
        ordinal: 0,
        outcome: 'running',
        anchor: { orderKey: 0 },
        segments: [
          {
            id: 'seg-1',
            turnId: 'turn_1',
            ordinal: 0,
            trigger: { kind: 'user' },
            outcome: 'running',
            range: { messageCount: 1 },
            steps: [
              {
                id: 'a1',
                turnId: 'turn_1',
                ordinal: 0,
                outcome: 'tool-calls',
                time: { created: 100, completed: 200 },
                isStreaming: true,
                parts: [{ type: 'text', id: 'p1', text: '已完成的分析结果', kind: 'commentary', isStreaming: true }],
              },
            ],
          },
        ],
      },
    ],
    compactions: [],
    notices: [],
  }
}

describe('liveTurnStore.settle', () => {
  let store: ReturnType<typeof createLiveTurnStore>
  beforeEach(() => {
    store = createLiveTurnStore({ autoFlush: false })
  })

  it('flush 队列并把活动轮冻结为终态，产出 ResolvedTurn 与 TurnSummary', () => {
    store.init('srv::s1', runningSnapshot())
    // settle 前先入队一条 delta，验证 settle 会先 flush 再冻结
    store.enqueue('srv::s1', {
      type: 'part.delta',
      seq: 1,
      turnId: 'turn_1',
      segmentId: 'seg-1',
      stepId: 'a1',
      partId: 'p1',
      field: 'text',
      delta: '！',
      offset: '已完成的分析结果'.length,
    })
    const settled = store.settle('srv::s1', 'succeeded')!
    expect(settled.state.snapshot.turns[0]!.outcome).toBe('succeeded')
    expect(settled.state.snapshot.turns[0]!.segments[0]!.outcome).toBe('succeeded')
    const step = settled.state.snapshot.turns[0]!.segments[0]!.steps[0]!
    expect(step.isStreaming).toBe(false)
    expect(step.parts[0]).toMatchObject({ type: 'text', text: '已完成的分析结果！', isStreaming: false })
    expect(settled.resolved?.outcome).toBe('succeeded')
    expect(settled.summary?.finalAnswers.map(a => a.text)).toEqual(['已完成的分析结果！'])
    expect(settled.summary?.processStats.stepCount).toBe(1)
  })

  it('重复 settle 幂等：没有 running 轮时不再产出 resolved/summary', () => {
    store.init('srv::s1', runningSnapshot())
    expect(store.settle('srv::s1', 'succeeded')?.resolved).toBeTruthy()
    const second = store.settle('srv::s1', 'succeeded')
    expect(second?.resolved).toBeUndefined()
    expect(second?.summary).toBeUndefined()
    expect(second?.state.snapshot.turns[0]!.outcome).toBe('succeeded')
  })

  it('支持显式 turnId 与中断结果', () => {
    store.init('srv::s1', runningSnapshot())
    const result = store.settle('srv::s1', 'interrupted', { turnId: 'turn_1', noFinalReason: 'aborted' })
    expect(result?.resolved?.outcome).toBe('interrupted')
    expect(result?.summary?.noFinalReason).toBe('aborted')
    expect(result?.state.snapshot.turns[0]!.noFinalReason).toBe('aborted')
  })

  it('会话不存在时返回 undefined', () => {
    expect(store.settle('missing', 'succeeded')).toBeUndefined()
  })
})
