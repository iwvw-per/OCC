// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { highlightHtmlCache, highlightTokensCache } from './codeCache'
import {
  BACKGROUND_TRIM_HTML_KEEP,
  BACKGROUND_TRIM_TOKENS_KEEP,
  initBackgroundMemoryTrim,
  trimBackgroundCaches,
} from './memoryTrim'

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: hidden,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('memoryTrim', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    highlightHtmlCache.clear()
    highlightTokensCache.clear()
    setDocumentHidden(false)
  })

  afterEach(() => {
    vi.useRealTimers()
    highlightHtmlCache.clear()
    highlightTokensCache.clear()
    setDocumentHidden(false)
  })

  it('trimBackgroundCaches shrinks highlight LRU caches to target size', () => {
    for (let i = 0; i < 60; i++) {
      highlightHtmlCache.set(`h-${i}`, `<pre>${i}</pre>`)
    }
    for (let i = 0; i < 40; i++) {
      highlightTokensCache.set(`t-${i}`, { stable: [], unstable: [] })
    }

    trimBackgroundCaches()

    expect(highlightHtmlCache.size).toBe(BACKGROUND_TRIM_HTML_KEEP)
    expect(highlightTokensCache.size).toBe(BACKGROUND_TRIM_TOKENS_KEEP)
    // 最旧条目被淘汰，最新条目保留
    expect(highlightHtmlCache.has('h-0')).toBe(false)
    expect(highlightHtmlCache.has('h-59')).toBe(true)
  })

  it('trims caches after staying hidden for delayMs', () => {
    for (let i = 0; i < 55; i++) {
      highlightHtmlCache.set(`h-${i}`, `<pre>${i}</pre>`)
    }

    const cleanup = initBackgroundMemoryTrim(5_000)
    setDocumentHidden(true)

    vi.advanceTimersByTime(4_999)
    expect(highlightHtmlCache.size).toBe(55)

    vi.advanceTimersByTime(1)
    expect(highlightHtmlCache.size).toBe(BACKGROUND_TRIM_HTML_KEEP)
    cleanup()
  })

  it('cancels pending trim when returning to foreground before delayMs', () => {
    for (let i = 0; i < 55; i++) {
      highlightHtmlCache.set(`h-${i}`, `<pre>${i}</pre>`)
    }

    const cleanup = initBackgroundMemoryTrim(5_000)
    setDocumentHidden(true)
    vi.advanceTimersByTime(3_000)
    setDocumentHidden(false)
    vi.advanceTimersByTime(5_000)

    expect(highlightHtmlCache.size).toBe(55)
    cleanup()
  })
})
