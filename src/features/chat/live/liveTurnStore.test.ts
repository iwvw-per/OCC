import { describe, expect, it, vi } from 'vitest'
import { createLiveTurnStore } from './liveTurnStore'
import type { ConversationSnapshot } from '../../../api/conversation/canonical'

function snapshot(): ConversationSnapshot {
  return { sessionId: 's1', revision: 1, turns: [], compactions: [], notices: [] }
}

function manualScheduler() {
  const callbacks: Array<() => void> = []
  const cancels: Array<ReturnType<typeof vi.fn>> = []
  const schedule = (callback: () => void) => {
    callbacks.push(callback)
    const cancel = vi.fn()
    cancels.push(cancel)
    return cancel
  }
  return { callbacks, cancels, schedule }
}

describe('liveTurnStore', () => {
  it('高频 patch 合批：多次 enqueue 只调度一次，flush 后一次应用全部', () => {
    const scheduler = manualScheduler()
    const store = createLiveTurnStore({ schedule: scheduler.schedule })
    store.init('srv::s1', snapshot(), { lastSeq: 0, lastNativeSeq: 0 })

    store.enqueue('srv::s1', { type: 'turn.started', seq: 1, nativeSeq: 1, sessionId: 's1', turnId: 't1' })
    store.enqueue('srv::s1', {
      type: 'segment.started',
      seq: 2,
      nativeSeq: 2,
      turnId: 't1',
      segment: {
        id: 'seg-1',
        turnId: 't1',
        ordinal: 0,
        trigger: { kind: 'user' },
        steps: [],
        outcome: 'running',
        range: { messageCount: 0 },
      },
      startedBy: 'user',
    })
    store.enqueue('srv::s1', {
      type: 'step.started',
      seq: 3,
      nativeSeq: 3,
      turnId: 't1',
      segmentId: 'seg-1',
      step: { id: 'a1', turnId: 't1', ordinal: 0, outcome: 'tool-calls', time: {}, parts: [] },
    })

    expect(scheduler.callbacks).toHaveLength(1)
    expect(store.hasPending('srv::s1')).toBe(true)
    expect(store.get('srv::s1')?.snapshot.turns).toHaveLength(0)

    const flushed = store.flush('srv::s1')
    expect(flushed?.snapshot.turns[0]?.id).toBe('t1')
    expect(flushed?.snapshot.turns[0]?.segments[0]?.steps[0]?.id).toBe('a1')
    expect(flushed?.lastSeq).toBe(3)
    expect(store.hasPending('srv::s1')).toBe(false)
  })

  it('多会话互不干扰；flushAll 清理所有队列', () => {
    const scheduler = manualScheduler()
    const store = createLiveTurnStore({ schedule: scheduler.schedule })
    store.init('srv::s1', snapshot())
    store.init('srv::s2', snapshot())
    store.enqueue('srv::s1', { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't1' })
    store.enqueue('srv::s2', { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't2' })
    expect(scheduler.callbacks).toHaveLength(2)
    store.flushAll()
    expect(store.get('srv::s1')?.snapshot.turns[0]?.id).toBe('t1')
    expect(store.get('srv::s2')?.snapshot.turns[0]?.id).toBe('t2')
    expect(store.hasPending('srv::s1')).toBe(false)
    expect(store.hasPending('srv::s2')).toBe(false)
  })

  it('nativeSeq 跳号后标记 needsResync，后续 patch 被忽略直到 replaceSnapshot', () => {
    const scheduler = manualScheduler()
    const store = createLiveTurnStore({ schedule: scheduler.schedule })
    store.init('srv::s1', snapshot(), { lastSeq: 1, lastNativeSeq: 1 })
    store.enqueue('srv::s1', { type: 'turn.started', seq: 2, nativeSeq: 5, sessionId: 's1', turnId: 't1' })
    const afterGap = store.flush('srv::s1')!
    expect(afterGap.needsResync).toBe(true)
    expect(afterGap.snapshot.turns).toHaveLength(0)

    // needsResync 期间不再应用 patch
    store.enqueue('srv::s1', { type: 'turn.started', seq: 3, nativeSeq: 6, sessionId: 's1', turnId: 't2' })
    store.flush('srv::s1')
    expect(store.get('srv::s1')?.snapshot.turns).toHaveLength(0)

    // 用权威快照覆盖恢复
    store.replaceSnapshot('srv::s1', snapshot(), { lastSeq: 10, lastNativeSeq: 10, connection: 'connected' })
    expect(store.get('srv::s1')?.needsResync).toBe(false)
    expect(store.get('srv::s1')?.lastSeq).toBe(10)
  })

  it('subscriber 在 init/flush/replace/clear 时收到通知，clear 清空会话状态', () => {
    const scheduler = manualScheduler()
    const store = createLiveTurnStore({ schedule: scheduler.schedule })
    const listener = vi.fn()
    store.subscribe(listener)
    store.init('srv::s1', snapshot())
    expect(listener).toHaveBeenCalledTimes(1)
    store.enqueue('srv::s1', { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't1' })
    expect(listener).toHaveBeenCalledTimes(1)
    store.flush('srv::s1')
    expect(listener).toHaveBeenCalledTimes(2)
    store.replaceSnapshot('srv::s1', snapshot())
    expect(listener).toHaveBeenCalledTimes(3)
    store.clear('srv::s1')
    expect(listener).toHaveBeenCalledTimes(4)
    expect(store.get('srv::s1')).toBeUndefined()
  })

  it('autoFlush 默认通过调度器异步落状态（0ms 定时器）', async () => {
    const store = createLiveTurnStore({ throttleMs: 0 })
    store.init('srv::s1', snapshot())
    store.enqueue('srv::s1', { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't1' })
    expect(store.get('srv::s1')?.snapshot.turns).toHaveLength(0)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(store.get('srv::s1')?.snapshot.turns).toHaveLength(1)
  })
})
