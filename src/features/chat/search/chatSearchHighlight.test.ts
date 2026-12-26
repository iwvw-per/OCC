// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyChatSearchHighlights,
  CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME,
  CHAT_SEARCH_HIGHLIGHT_NAME,
  clearChatSearchHighlights,
  collectChatSearchRanges,
  findOccurrenceRangeInElement,
} from './chatSearchHighlight'

class FakeHighlight {
  ranges: Range[]
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
}

describe('chatSearchHighlight', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('finds the requested occurrence inside an element', () => {
    const node = document.createElement('div')
    node.innerHTML = '<span>foo bar</span><span>Foo baz foo</span>'
    document.body.appendChild(node)

    const first = findOccurrenceRangeInElement(node, 'foo', 0)
    const second = findOccurrenceRangeInElement(node, 'foo', 1)
    const third = findOccurrenceRangeInElement(node, 'foo', 2)

    expect(first?.toString()).toBe('foo')
    expect(second?.toString()).toBe('Foo')
    expect(third?.toString()).toBe('foo')
    expect(findOccurrenceRangeInElement(node, 'foo', 3)).toBeNull()
    expect(findOccurrenceRangeInElement(node, '   ', 0)).toBeNull()
  })

  it('collects ranges only for matched message roots', () => {
    const root = document.createElement('div')
    const matched = document.createElement('div')
    matched.setAttribute('data-message-id', 'm1')
    matched.innerHTML = '<p>alpha beta</p><p>alpha</p>'
    const unmatched = document.createElement('div')
    unmatched.setAttribute('data-message-id', 'm2')
    unmatched.textContent = 'alpha'
    root.append(matched, unmatched)
    document.body.appendChild(root)

    const result = collectChatSearchRanges(root, 'alpha', new Set(['m1']))

    expect([...result.keys()]).toEqual(['m1'])
    expect(result.get('m1')).toHaveLength(2)
    expect(result.get('m2')).toBeUndefined()
  })

  it('applies and clears CSS custom highlights including the active range', () => {
    const highlights = new Map<string, unknown>()
    vi.stubGlobal('CSS', { highlights })
    vi.stubGlobal('Highlight', FakeHighlight)

    const root = document.createElement('div')
    const message = document.createElement('div')
    message.setAttribute('data-message-id', 'm1')
    message.innerHTML = '<p>foo foo</p>'
    root.appendChild(message)
    document.body.appendChild(root)

    const active = applyChatSearchHighlights(root, 'foo', new Set(['m1']), 'm1', 1)

    const all = highlights.get(CHAT_SEARCH_HIGHLIGHT_NAME) as FakeHighlight
    const current = highlights.get(CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME) as FakeHighlight
    expect(all.ranges).toHaveLength(2)
    expect(current.ranges).toHaveLength(1)
    expect(active?.toString()).toBe('foo')

    clearChatSearchHighlights()
    expect(highlights.has(CHAT_SEARCH_HIGHLIGHT_NAME)).toBe(false)
    expect(highlights.has(CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME)).toBe(false)
  })

  it('falls back gracefully when CSS custom highlights are unavailable', () => {
    vi.stubGlobal('CSS', {})
    vi.stubGlobal('Highlight', undefined)
    const root = document.createElement('div')
    const message = document.createElement('div')
    message.setAttribute('data-message-id', 'm1')
    message.textContent = 'foo'
    root.appendChild(message)

    expect(applyChatSearchHighlights(root, 'foo', new Set(['m1']), 'm1', 0)).toBeNull()
  })
})
