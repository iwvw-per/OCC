import { describe, expect, it } from 'vitest'
import { appendQuoteText, buildQuoteInsertion, pruneQuoteSources, quotePreview, removeQuoteText } from './quoteDraft'

describe('quoteDraft', () => {
  it('builds quoted blocks with multiline text', () => {
    const { block, insertedText } = buildQuoteInsertion('line one\n\nline two')
    expect(block).toBe('> line one\n>\n> line two')
    expect(insertedText).toBe(`${block}\n`)
  })

  it('appends prompts after the quoted block', () => {
    const { block } = buildQuoteInsertion('quoted', '同意这个方案')
    expect(block).toBe('> quoted\n\n同意这个方案')
  })

  it('appends quote blocks with blank line separation', () => {
    const { insertedText } = buildQuoteInsertion('quoted')
    expect(appendQuoteText('', insertedText)).toBe(insertedText)
    expect(appendQuoteText('draft text', insertedText)).toBe(`draft text\n\n${insertedText}`)
    expect(appendQuoteText('draft text\n\n', insertedText)).toBe(`draft text\n\n${insertedText}`)
  })

  it('removes the matching quote block without touching surrounding draft', () => {
    const { insertedText } = buildQuoteInsertion('quoted')
    expect(removeQuoteText(`before\n\n${insertedText}after`, insertedText)).toBe('before\n\nafter')
    expect(removeQuoteText(insertedText, insertedText)).toBe('')
    expect(removeQuoteText('untouched', insertedText)).toBe('untouched')
  })

  it('extracts a compact single-line preview', () => {
    expect(quotePreview('\n  first   line  \nsecond line')).toBe('first line')
    expect(quotePreview('x'.repeat(200))).toHaveLength(120)
  })

  it('drops quote sources whose block was edited away', () => {
    const kept = { insertedText: '> kept\n' }
    const removed = { insertedText: '> removed\n' }
    const sources = [kept, removed]
    expect(pruneQuoteSources(sources, '> kept\n')).toEqual([kept])
    expect(pruneQuoteSources(sources, '> kept\n> removed\n')).toBe(sources)
    expect(pruneQuoteSources([], 'anything')).toEqual([])
  })
})
