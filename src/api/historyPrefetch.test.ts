import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearHistoryPrefetch,
  pushHistoryPrefetch,
  resetHistoryPrefetch,
  takeHistoryPrefetch,
} from './historyPrefetch'
import type { ApiMessageWithParts } from './types'

function createMessage(id: string): ApiMessageWithParts {
  return {
    info: { id, role: 'user', time: { created: 1 } },
    parts: [],
  } as unknown as ApiMessageWithParts
}

describe('historyPrefetch', () => {
  beforeEach(() => {
    resetHistoryPrefetch()
  })

  it('returns pages in reverse-history cursor order', () => {
    pushHistoryPrefetch('s1', {
      fromCursor: 'c1',
      messages: [createMessage('m1')],
      nextCursor: 'c2',
    })
    pushHistoryPrefetch('s1', {
      fromCursor: 'c2',
      messages: [createMessage('m2')],
      nextCursor: undefined,
    })

    const first = takeHistoryPrefetch('s1', 'c1')
    expect(first?.messages[0].info.id).toBe('m1')
    expect(first?.nextCursor).toBe('c2')

    const second = takeHistoryPrefetch('s1', 'c2')
    expect(second?.messages[0].info.id).toBe('m2')
    expect(second?.nextCursor).toBeUndefined()
    expect(takeHistoryPrefetch('s1', 'c2')).toBeUndefined()
  })

  it('drops pages that no longer match the requested cursor', () => {
    pushHistoryPrefetch('s1', {
      fromCursor: 'c1',
      messages: [createMessage('m1')],
      nextCursor: 'c2',
    })
    pushHistoryPrefetch('s1', {
      fromCursor: 'c2',
      messages: [createMessage('m2')],
      nextCursor: 'c3',
    })

    const page = takeHistoryPrefetch('s1', 'c2')
    expect(page?.messages[0].info.id).toBe('m2')
    expect(takeHistoryPrefetch('s1', 'c1')).toBeUndefined()
  })

  it('clears a session without touching other sessions', () => {
    pushHistoryPrefetch('s1', { fromCursor: 'c1', messages: [createMessage('m1')] })
    pushHistoryPrefetch('s2', { fromCursor: 'c1', messages: [createMessage('m2')] })

    clearHistoryPrefetch('s1')
    expect(takeHistoryPrefetch('s1', 'c1')).toBeUndefined()
    expect(takeHistoryPrefetch('s2', 'c1')?.messages[0].info.id).toBe('m2')
  })
})
