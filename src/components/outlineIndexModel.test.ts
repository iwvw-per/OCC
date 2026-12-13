import { describe, expect, it } from 'vitest'
import {
  bucketOutlineEntries,
  buildOutlineSourceEntries,
  computeOutlineMaxBuckets,
  extractTurnOutlineEntries,
  findBiasedVisibleIndex,
  findBucketIndexForEntry,
} from './outlineIndexModel'
import type { Message, UserMessageInfo } from '../types/message'

function userMessage(id: string, text: string, created: number, summaryTitle?: string): Message {
  return {
    info: {
      id,
      sessionID: 'ses-1',
      role: 'user',
      time: { created },
      agent: 'build',
      model: { providerID: 'p', modelID: 'm' },
      summary: summaryTitle ? { title: summaryTitle } : undefined,
    } as UserMessageInfo,
    content: [{ id: `part-${id}`, sessionID: 'ses-1', messageID: id, type: 'text', text }],
  }
}

describe('outlineIndexModel', () => {
  it('builds outline entries from user messages with summary title preferred', () => {
    const entries = buildOutlineSourceEntries([
      userMessage('u1', 'body text', 1, 'Summary Title'),
      userMessage('u2', 'first line\nsecond', 2),
    ])
    expect(entries).toEqual([
      { messageId: 'u1', title: 'Summary Title' },
      { messageId: 'u2', title: 'first line' },
    ])
  })

  it('extracts turn outline entries with createdAt and skips empty titles', () => {
    const entries = extractTurnOutlineEntries([
      userMessage('u1', 'hello', 10),
      { info: { id: 'a1', sessionID: 'ses-1', role: 'assistant', time: { created: 11 } } as never, content: [] },
      userMessage('u2', '   ', 20),
    ])
    expect(entries).toEqual([{ messageId: 'u1', title: 'hello', createdAt: 10 }])
  })
})

describe('findBiasedVisibleIndex', () => {
  const entries = [{ messageId: 'u0' }, { messageId: 'u1' }, { messageId: 'u2' }, { messageId: 'u3' }, { messageId: 'u4' }]

  it('focuses the first entry when scrolled to the top even if lower turns are also visible', () => {
    expect(findBiasedVisibleIndex(entries, new Set(['u0', 'u1', 'u2']))).toBe(0)
    expect(findBiasedVisibleIndex(entries, new Set(['u0']))).toBe(0)
  })

  it('keeps the last entry focused when scrolled to the bottom', () => {
    expect(findBiasedVisibleIndex(entries, new Set(['u3', 'u4']))).toBe(4)
    expect(findBiasedVisibleIndex(entries, new Set(['u4']))).toBe(4)
  })

  it('picks the second visible entry in the middle of a long conversation', () => {
    expect(findBiasedVisibleIndex(entries, new Set(['u1', 'u2', 'u3']))).toBe(2)
    expect(findBiasedVisibleIndex(entries, new Set(['u1', 'u2']))).toBe(2)
    expect(findBiasedVisibleIndex(entries, new Set(['u2']))).toBe(2)
  })

  it('returns -1 when nothing is visible', () => {
    expect(findBiasedVisibleIndex(entries, new Set())).toBe(-1)
  })
})

describe('bucketOutlineEntries', () => {
  const makeEntries = (n: number) => Array.from({ length: n }, (_, i) => ({ messageId: `u${i}` }))

  it('keeps 1:1 entries when count does not exceed maxBuckets', () => {
    const buckets = bucketOutlineEntries(makeEntries(5), 10)
    expect(buckets).toHaveLength(5)
    expect(buckets.every(b => !b.isGrouped && b.items.length === 1)).toBe(true)
    expect(findBucketIndexForEntry(buckets, 3)).toBe(3)
  })

  it('groups older history into ~10-turn top segments and keeps recent turns as bottom single dots', () => {
    const all = makeEntries(100)
    const buckets = bucketOutlineEntries(all, 30)
    expect(buckets.length).toBeLessThanOrEqual(30)
    expect(buckets[0].startIndex).toBe(0)
    expect(buckets[buckets.length - 1].endIndex).toBe(99)
    expect(buckets.flatMap(b => b.items)).toEqual(all)

    // 顶部 8 段各 10 轮（#1–80），底部 20 个近期单轮圆点（#81–100），绝不交错
    const firstDotIdx = buckets.findIndex(b => !b.isGrouped)
    expect(firstDotIdx).toBe(8)
    expect(buckets.slice(0, firstDotIdx).every(b => b.isGrouped && b.items.length === 10)).toBe(true)
    expect(buckets.slice(firstDotIdx).every(b => !b.isGrouped && b.items.length === 1)).toBe(true)

    expect(findBucketIndexForEntry(buckets, 0)).toBe(0)
    expect(findBucketIndexForEntry(buckets, 99)).toBe(buckets.length - 1)
  })

  it('creates 10-turn segments even when moderately over maxBuckets', () => {
    const all = makeEntries(45)
    const buckets = bucketOutlineEntries(all, 30)
    expect(buckets.length).toBeLessThanOrEqual(30)
    expect(buckets.flatMap(b => b.items)).toEqual(all)
    const firstDotIdx = buckets.findIndex(b => !b.isGrouped)
    expect(firstDotIdx).toBe(2)
    expect(buckets.slice(0, firstDotIdx).every(b => b.isGrouped && b.items.length === 10)).toBe(true)
    expect(buckets.slice(firstDotIdx).every(b => !b.isGrouped && b.items.length === 1)).toBe(true)
  })

  it('adapts maxBuckets to viewport height within safe bounds', () => {
    expect(computeOutlineMaxBuckets(400, 10.5, 40)).toBe(17)
    expect(computeOutlineMaxBuckets(900, 10.5, 40)).toBe(40)
    expect(computeOutlineMaxBuckets(200, 10.5, 40)).toBe(13)
  })
})
