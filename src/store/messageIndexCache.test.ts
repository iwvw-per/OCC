import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearMessageIndices,
  getMessageIndex,
  getPartIndex,
  invalidateMessageIndex,
  invalidateSessionIndices,
} from './messageIndexCache'
import type { Content, Message } from '../types/message'

const msg = (id: string): Message => ({ info: { id }, content: [] }) as unknown as Message
const part = (id: string): Content => ({ id, type: 'text', text: '' }) as unknown as Content

describe('messageIndexCache', () => {
  beforeEach(() => {
    clearMessageIndices()
  })

  it('reuses the index while the messages array reference is unchanged', () => {
    const messages = [msg('a'), msg('b')]
    const first = getMessageIndex('s', messages)
    expect([...first.entries()]).toEqual([
      ['a', 0],
      ['b', 1],
    ])

    // 同一引用 → 复用同一 Map 实例
    expect(getMessageIndex('s', messages)).toBe(first)
    // 新引用(即便内容相同)→ 重建
    expect(getMessageIndex('s', [msg('a'), msg('b')])).not.toBe(first)
  })

  it('invalidateMessageIndex drops only the message index', () => {
    const messages = [msg('a')]
    const first = getMessageIndex('s', messages)
    invalidateMessageIndex('s')
    expect(getMessageIndex('s', messages)).not.toBe(first)
  })

  it('indexes parts per message and reuses on the same parts reference', () => {
    const parts = [part('p1'), part('p2')]
    const first = getPartIndex('s', 'm1', parts)
    expect(first.get('p2')).toBe(1)
    expect(getPartIndex('s', 'm1', parts)).toBe(first)
    expect(getPartIndex('s', 'm2', parts)).not.toBe(first) // 每个 message 独立的 part 索引
  })

  it('invalidateSessionIndices drops both message and part indexes', () => {
    const messages = [msg('a')]
    const parts = [part('p1')]
    const mIndex = getMessageIndex('s', messages)
    const pIndex = getPartIndex('s', 'a', parts)

    invalidateSessionIndices('s')

    expect(getMessageIndex('s', messages)).not.toBe(mIndex)
    expect(getPartIndex('s', 'a', parts)).not.toBe(pIndex)
  })
})
