import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSummaryLoaderInflightForTest, loadTurnDetail, loadTurnSummaries } from './summaryLoader'
import { conversationSummaryCache, turnDetailCache } from '../../store/conversationCache'
import type { TurnSummary } from './canonical'

const BASE = Date.now()

function summary(turnId: string): TurnSummary {
  return {
    turnId,
    outcome: 'succeeded',
    finalAnswers: [{ stepId: `${turnId}-a`, partIds: ['p'], text: 'done' }],
    processStats: { stepCount: 1, reasoningCount: 0, toolCount: 0, messageCount: 2 },
    time: { startedAt: 1, finishedAt: 2, durationMs: 1 },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('summaryLoader', () => {
  beforeEach(() => {
    conversationSummaryCache.clearMemory()
    turnDetailCache.clearMemory()
    clearSummaryLoaderInflightForTest()
  })

  it('缓存命中且 revision 一致时不发远端请求', async () => {
    await conversationSummaryCache.put('srv::s1', [summary('t1')], { revision: 1, now: BASE })
    const fetchSummary = vi.fn(async () => ({ summaries: [summary('t2')] }))
    const result = await loadTurnSummaries({ sessionKey: 'srv::s1', revision: 1, fetchSummary })
    expect(result.fromCache).toBe(true)
    expect(result.summaries[0]!.turnId).toBe('t1')
    expect(fetchSummary).not.toHaveBeenCalled()
  })

  it('revision 变化时失效缓存并重拉更新缓存', async () => {
    await conversationSummaryCache.put('srv::s1', [summary('t1')], { revision: 1, now: BASE })
    const fetchSummary = vi.fn(async () => ({ summaries: [summary('t2')], revision: 2 }))
    const result = await loadTurnSummaries({ sessionKey: 'srv::s1', revision: 2, fetchSummary })
    expect(fetchSummary).toHaveBeenCalledTimes(1)
    expect(result.fromCache).toBe(false)
    expect(result.revision).toBe(2)
    expect(conversationSummaryCache.get('srv::s1')?.[0]?.turnId).toBe('t2')
  })

  it('并发加载 inflight 合并：只发一次远端请求', async () => {
    const pending = deferred<{ summaries: TurnSummary[] }>()
    const fetchSummary = vi.fn(() => pending.promise)
    const first = loadTurnSummaries({ sessionKey: 'srv::s1', fetchSummary })
    const second = loadTurnSummaries({ sessionKey: 'srv::s1', fetchSummary })
    pending.resolve({ summaries: [summary('t1')] })
    const [a, b] = await Promise.all([first, second])
    expect(fetchSummary).toHaveBeenCalledTimes(1)
    expect(a.summaries[0]!.turnId).toBe('t1')
    expect(b).toEqual(a)
  })

  it('远端失败/空结果时回退本地旧缓存并标记 stale', async () => {
    await conversationSummaryCache.put('srv::s1', [summary('t1')], { revision: 1, now: BASE })
    const failed = await loadTurnSummaries({
      sessionKey: 'srv::s1',
      revision: 2,
      fetchSummary: async () => {
        throw new Error('network')
      },
    })
    expect(failed).toMatchObject({ fromCache: true, stale: true })
    expect(failed.summaries[0]!.turnId).toBe('t1')

    const empty = await loadTurnSummaries({
      sessionKey: 'srv::s1',
      revision: 2,
      fetchSummary: async () => ({ summaries: [], revision: 2 }),
    })
    expect(empty).toMatchObject({ fromCache: true, stale: true })
  })

  it('forceRefresh 绕过缓存强制重拉；无缓存失败返回空列表', async () => {
    await conversationSummaryCache.put('srv::s1', [summary('t1')], { revision: 1, now: BASE })
    const fetchSummary = vi.fn(async () => ({ summaries: [summary('t2')], revision: 1 }))
    const result = await loadTurnSummaries({
      sessionKey: 'srv::s1',
      revision: 1,
      forceRefresh: true,
      fetchSummary,
    })
    expect(fetchSummary).toHaveBeenCalledTimes(1)
    expect(result.fromCache).toBe(false)
    expect(result.summaries[0]!.turnId).toBe('t2')

    const empty = await loadTurnSummaries({
      sessionKey: 'srv::empty',
      fetchSummary: async () => null,
    })
    expect(empty).toEqual({ summaries: [], fromCache: false })
  })

  it('展开明细：缓存命中复用；并发 inflight 合并；失败回退旧缓存', async () => {
    const pending = deferred<unknown>()
    const fetchDetail = vi.fn(() => pending.promise)
    const first = loadTurnDetail({ sessionKey: 'srv::s1', turnId: 'turn_1', segmentId: 'seg-1', fetchDetail })
    const second = loadTurnDetail({ sessionKey: 'srv::s1', turnId: 'turn_1', segmentId: 'seg-1', fetchDetail })
    pending.resolve({ messages: ['m1'] })
    expect(await Promise.all([first, second])).toEqual([{ messages: ['m1'] }, { messages: ['m1'] }])
    expect(fetchDetail).toHaveBeenCalledTimes(1)

    const cachedFetch = vi.fn(async () => ({ messages: ['new'] }))
    expect(await loadTurnDetail({ sessionKey: 'srv::s1', turnId: 'turn_1', segmentId: 'seg-1', fetchDetail: cachedFetch })).toEqual({
      messages: ['m1'],
    })
    expect(cachedFetch).not.toHaveBeenCalled()

    const failed = await loadTurnDetail({
      sessionKey: 'srv::s1',
      turnId: 'turn_1',
      segmentId: 'seg-1',
      forceRefresh: true,
      fetchDetail: async () => {
        throw new Error('boom')
      },
    })
    expect(failed).toEqual({ messages: ['m1'] })
  })
})
