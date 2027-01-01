import { beforeEach, describe, expect, it } from 'vitest'
import { conversationCacheConstants, conversationSummaryCache, turnDetailCache } from './conversationCache'
import type { TurnSummary } from '../api/conversation/canonical'
import { buildTurnSummaries, normalizeMessagesToSnapshot } from '../api/conversation/normalize'
import type { Message, TextContent } from '../types/message'

function text(id: string, value: string): TextContent {
  return { id, sessionID: 's', messageID: id, type: 'text', text: value, synthetic: false } as TextContent
}

function summary(turnId: string): TurnSummary {
  return {
    turnId,
    outcome: 'succeeded',
    finalAnswers: [{ stepId: `${turnId}-a`, partIds: [`${turnId}-p`], text: 'done' }],
    processStats: { stepCount: 1, reasoningCount: 0, toolCount: 0, messageCount: 2 },
    time: { startedAt: 1, finishedAt: 2, durationMs: 1 },
  }
}

describe('conversationSummaryCache / turnDetailCache', () => {
  beforeEach(() => {
    conversationSummaryCache.clearMemory()
    turnDetailCache.clearMemory()
  })

  it('摘要内存缓存：写入可读，TTL 过期后失效', async () => {
    const now = 1_000_000
    await conversationSummaryCache.put('srv::s1', [summary('t1')], { now })
    expect(conversationSummaryCache.get('srv::s1', now + 1000)).toHaveLength(1)
    expect(conversationSummaryCache.get('srv::s1', now + 1000 + conversationCacheConstants.DEFAULT_TTL_MS + 1)).toBeNull()
  })

  it('LRU：超过上限淘汰最久未访问会话', async () => {
    const max = conversationCacheConstants.MAX_SUMMARY_SESSIONS
    for (let i = 0; i < max; i++) {
      await conversationSummaryCache.put(`srv::s${i}`, [summary(`t${i}`)], { now: 1000 + i })
    }
    // 访问 s0 使其变为最近使用
    expect(conversationSummaryCache.get('srv::s0', 2000)).not.toBeNull()
    await conversationSummaryCache.put('srv::extra', [summary('extra')], { now: 3000 })
    expect(conversationSummaryCache.get('srv::s0', 3001)).not.toBeNull()
    expect(conversationSummaryCache.get('srv::s1', 3001)).toBeNull()
  })

  it('invalidate 清空内存摘要缓存', async () => {
    await conversationSummaryCache.put('srv::s1', [summary('t1')], { now: 1000 })
    await conversationSummaryCache.invalidate('srv::s1')
    expect(conversationSummaryCache.get('srv::s1', 1001)).toBeNull()
  })

  it('展开明细缓存按 session/turn/segment 键存取并支持按会话清空内存', async () => {
    const payload = { messages: [{ id: 'm1' }] }
    await turnDetailCache.put('srv::s1', 'turn_1', payload, { segmentId: 'seg-1', now: 1000 })
    expect(turnDetailCache.get('srv::s1', 'turn_1', 'seg-1', 1001)).toEqual(payload)
    expect(turnDetailCache.get('srv::s1', 'turn_2', undefined, 1001)).toBeNull()
    await turnDetailCache.invalidate('srv::s1')
    expect(turnDetailCache.get('srv::s1', 'turn_1', 'seg-1', 1001)).toBeNull()
  })

  it('buildTurnSummaries 由 Canonical 快照生成首屏摘要列表', () => {
    const user: Message = {
      info: { id: 'u1', sessionID: 's', role: 'user', time: { created: 1 } },
      content: [text('u1', '你好')],
    } as unknown as Message
    const assistant: Message = {
      info: { id: 'a1', sessionID: 's', role: 'assistant', time: { created: 2, completed: 3 }, finish: 'stop' },
      content: [text('a1', '回复')],
    } as unknown as Message
    const snapshot = normalizeMessagesToSnapshot([user, assistant], 's')
    const summaries = buildTurnSummaries(snapshot)
    expect(summaries).toHaveLength(1)
    expect(summaries[0]!.user?.text).toBe('你好')
    expect(summaries[0]!.finalAnswers.map(a => a.text)).toEqual(['回复'])
  })
})
