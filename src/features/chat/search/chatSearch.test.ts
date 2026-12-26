import { describe, expect, it } from 'vitest'
import { countOccurrencesBefore, findChatMatches, normalizeChatSearchQuery } from './chatSearch'

describe('chatSearch', () => {
  it('normalizes queries by trimming and lowercasing', () => {
    expect(normalizeChatSearchQuery('  Hello World  ')).toBe('hello world')
    expect(normalizeChatSearchQuery('   ')).toBe('')
  })

  it('returns no matches for an empty query', () => {
    expect(findChatMatches([{ messageId: 'm1', text: 'hello' }], '')).toEqual([])
    expect(findChatMatches([{ messageId: 'm1', text: 'hello' }], '   ')).toEqual([])
  })

  it('finds case-insensitive non-overlapping matches across messages', () => {
    const matches = findChatMatches(
      [
        { messageId: 'm1', text: 'Hello hello world' },
        { messageId: 'm2', text: 'nothing here' },
        { messageId: 'm3', text: 'HELLO' },
      ],
      ' hello ',
    )

    expect(matches).toEqual([
      { messageId: 'm1', start: 0, end: 5 },
      { messageId: 'm1', start: 6, end: 11 },
      { messageId: 'm3', start: 0, end: 5 },
    ])
  })

  it('does not match overlapping occurrences', () => {
    const matches = findChatMatches([{ messageId: 'm1', text: 'aaa' }], 'aa')
    expect(matches).toEqual([{ messageId: 'm1', start: 0, end: 2 }])
  })

  it('counts occurrences before the active match within the same message', () => {
    const matches = findChatMatches(
      [
        { messageId: 'm1', text: 'foo foo' },
        { messageId: 'm2', text: 'foo' },
        { messageId: 'm1', text: 'foo' },
      ],
      'foo',
    )

    expect(matches).toHaveLength(4)
    expect(countOccurrencesBefore(matches, 0)).toBe(0)
    expect(countOccurrencesBefore(matches, 1)).toBe(1)
    expect(countOccurrencesBefore(matches, 2)).toBe(0)
    expect(countOccurrencesBefore(matches, 3)).toBe(2)
  })
})
