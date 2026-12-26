// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { extractUrlAtOffset, resolveUrlAtPoint, trimUrlTrailingPunctuation } from './urlAtPoint'

describe('urlAtPoint', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'caretRangeFromPoint')
    document.body.innerHTML = ''
  })

  it('extracts a URL around the caret offset in plain text', () => {
    const text = 'see https://example.com/docs/intro#setup for details'
    expect(extractUrlAtOffset(text, 10)).toBe('https://example.com/docs/intro#setup')
    expect(extractUrlAtOffset(text, 0)).toBeNull()
  })

  it('supports www URLs and strips trailing punctuation', () => {
    const text = 'visit www.example.com/path, (https://example.com/a_(b)) now'
    expect(extractUrlAtOffset(text, 10)).toBe('www.example.com/path')
    expect(extractUrlAtOffset(text, 38)).toBe('https://example.com/a_(b)')
    expect(trimUrlTrailingPunctuation('https://example.com/x).')).toBe('https://example.com/x')
  })

  it('resolves the URL from the caret position at a point', () => {
    const paragraph = document.createElement('p')
    const textNode = document.createTextNode('open https://occ.example.dev now')
    paragraph.appendChild(textNode)
    document.body.appendChild(paragraph)
    const range = document.createRange()
    range.setStart(textNode, 12)
    range.collapse(true)
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: () => range,
    })

    expect(resolveUrlAtPoint(20, 20)).toBe('https://occ.example.dev')
  })

  it('returns null when no caret API or text node is available', () => {
    expect(resolveUrlAtPoint(10, 10)).toBeNull()
  })
})
