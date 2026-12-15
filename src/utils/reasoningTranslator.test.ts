import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearTranslationCache,
  DEFAULT_TRANSLATOR_CONFIG,
  normalizeLanguageTag,
  reasoningFragments,
  ReasoningTranslationController,
  resolveTargetLanguage,
  translateText,
  TranslationError,
  type TranslationRequest,
  type TranslationState,
} from './reasoningTranslator'

describe('reasoningTranslator', () => {
  beforeEach(() => {
    clearTranslationCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('normalizeLanguageTag', () => {
    it('normalizes simplified and traditional Chinese tags per provider', () => {
      expect(normalizeLanguageTag('zh', 'bing')).toBe('zh-Hans')
      expect(normalizeLanguageTag('zh-CN', 'bing')).toBe('zh-Hans')
      expect(normalizeLanguageTag('zh-TW', 'bing')).toBe('zh-Hant')
      expect(normalizeLanguageTag('zh-HK', 'bing')).toBe('zh-Hant')

      expect(normalizeLanguageTag('zh', 'google')).toBe('zh-CN')
      expect(normalizeLanguageTag('zh-Hans', 'google')).toBe('zh-CN')
      expect(normalizeLanguageTag('zh-Hant', 'google')).toBe('zh-TW')
      expect(normalizeLanguageTag('zh-MO', 'google')).toBe('zh-TW')
    })

    it('passes through non-Chinese tags trimmed', () => {
      expect(normalizeLanguageTag(' ja ', 'bing')).toBe('ja')
      expect(normalizeLanguageTag('en-US', 'google')).toBe('en-US')
    })
  })

  describe('resolveTargetLanguage', () => {
    it('follows UI language when preference is auto', () => {
      expect(resolveTargetLanguage('auto', 'zh-CN')).toBe('zh-CN')
      expect(resolveTargetLanguage('auto', 'en')).toBe('en')
      expect(resolveTargetLanguage('auto', '')).toBe('en')
      expect(resolveTargetLanguage('auto', undefined)).toBe('en')
    })

    it('returns explicit language preference when set', () => {
      expect(resolveTargetLanguage('ja', 'zh-CN')).toBe('ja')
      expect(resolveTargetLanguage(' zh ', 'en')).toBe('zh')
    })
  })

  describe('reasoningFragments', () => {
    it('splits paragraphs on blank lines and preserves exact separators', () => {
      const text = 'First paragraph.\nLine 2.\n\nSecond paragraph.\n  \nThird paragraph.'
      const frags = reasoningFragments(text, false, 4000)
      expect(frags).toEqual([
        { text: 'First paragraph.\nLine 2.', suffix: '\n\n', complete: true },
        { text: 'Second paragraph.', suffix: '\n  \n', complete: true },
        { text: 'Third paragraph.', suffix: '', complete: true },
      ])
      expect(frags.map(f => f.text + f.suffix).join('')).toBe(text)
    })

    it('marks the final paragraph incomplete while streaming', () => {
      const frags = reasoningFragments('Done para.\n\nStill typing', true, 4000)
      expect(frags).toEqual([
        { text: 'Done para.', suffix: '\n\n', complete: true },
        { text: 'Still typing', suffix: '', complete: false },
      ])
    })

    it('splits oversized paragraphs at whitespace and avoids cutting UTF-16 surrogate pairs', () => {
      const emoji = '😀' // length 2 in UTF-16
      const text = `aa ${emoji} bb`
      const frags = reasoningFragments(text, false, 4)
      expect(frags.map(f => f.text + f.suffix).join('')).toBe(text)
      for (const f of frags) {
        expect(f.text.length).toBeLessThanOrEqual(4)
      }
    })
  })

  describe('translateText', () => {
    it('sends Bing Edge JSON request and parses response', async () => {
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe(
          'https://edge.microsoft.com/translate/translatetext?to=zh-Hans&isEnterpriseClient=false',
        )
        expect(init?.method).toBe('POST')
        expect(init?.body).toBe(JSON.stringify(['Hello world']))
        expect(init?.credentials).toBe('omit')
        expect(init?.redirect).toBe('error')
        return new Response(JSON.stringify([{ translations: [{ text: '你好，世界' }] }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })

      const controller = new AbortController()
      const result = await translateText(
        { provider: 'bing', text: 'Hello world', targetLanguage: 'zh-CN' },
        controller.signal,
        DEFAULT_TRANSLATOR_CONFIG,
        fetchMock as unknown as typeof globalThis.fetch,
      )
      expect(result).toBe('你好，世界')
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // Second call hits in-memory cache
      const cached = await translateText(
        { provider: 'bing', text: 'Hello world', targetLanguage: 'zh-CN' },
        controller.signal,
        DEFAULT_TRANSLATOR_CONFIG,
        fetchMock as unknown as typeof globalThis.fetch,
      )
      expect(cached).toBe('你好，世界')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('sends Google form request and joins translated segments', async () => {
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe('https://translate.googleapis.com/translate_a/single')
        expect(init?.method).toBe('POST')
        const params = new URLSearchParams(String(init?.body))
        expect(params.get('client')).toBe('gtx')
        expect(params.get('sl')).toBe('auto')
        expect(params.get('tl')).toBe('zh-CN')
        expect(params.get('q')).toBe('Line 1. Line 2.')
        return new Response(JSON.stringify([[['第一行。', 'Line 1.'], ['第二行。', ' Line 2.']]]), {
          status: 200,
        })
      })

      const result = await translateText(
        { provider: 'google', text: 'Line 1. Line 2.', targetLanguage: 'zh' },
        new AbortController().signal,
        DEFAULT_TRANSLATOR_CONFIG,
        fetchMock as unknown as typeof globalThis.fetch,
      )
      expect(result).toBe('第一行。第二行。')
    })

    it('throws typed TranslationError on HTTP error, invalid payload, and limits', async () => {
      const signal = new AbortController().signal

      await expect(
        translateText(
          { provider: 'bing', text: 'abcdef', targetLanguage: 'zh' },
          signal,
          { ...DEFAULT_TRANSLATOR_CONFIG, maxTextChars: 4 },
          vi.fn() as unknown as typeof globalThis.fetch,
        ),
      ).rejects.toMatchObject({ code: 'TRANSLATION_TEXT_LIMIT' })

      const httpErrFetch = vi.fn(async () => new Response('rate limited', { status: 429 }))
      await expect(
        translateText(
          { provider: 'bing', text: 'hi', targetLanguage: 'zh' },
          signal,
          DEFAULT_TRANSLATOR_CONFIG,
          httpErrFetch as unknown as typeof globalThis.fetch,
        ),
      ).rejects.toMatchObject({ code: 'TRANSLATION_HTTP_ERROR' })

      const badJsonFetch = vi.fn(async () => new Response('not json', { status: 200 }))
      await expect(
        translateText(
          { provider: 'google', text: 'hi2', targetLanguage: 'zh' },
          signal,
          DEFAULT_TRANSLATOR_CONFIG,
          badJsonFetch as unknown as typeof globalThis.fetch,
        ),
      ).rejects.toBeInstanceOf(TranslationError)
    })
  })

  describe('ReasoningTranslationController', () => {
    it('translates completed paragraphs sequentially and leaves streaming tail untranslated until complete', async () => {
      const calls: string[] = []
      const translate = vi.fn(async (req: TranslationRequest) => {
        calls.push(req.text)
        return `[ZH] ${req.text}`
      })
      const states: TranslationState[] = []
      const controller = new ReasoningTranslationController(
        { provider: 'bing', targetLanguage: 'zh-CN' },
        translate,
        state => states.push(state),
      )

      controller.update('Para 1\n\nPara 2 streaming', true)
      await vi.waitFor(() => {
        expect(states.at(-1)?.pending).toBe(false)
        expect(states.at(-1)?.text).toBe('[ZH] Para 1\n\nPara 2 streaming')
      })
      expect(calls).toEqual(['Para 1'])

      controller.update('Para 1\n\nPara 2 done', false)
      await vi.waitFor(() => {
        expect(states.at(-1)?.pending).toBe(false)
        expect(states.at(-1)?.text).toBe('[ZH] Para 1\n\n[ZH] Para 2 done')
      })
      expect(calls).toEqual(['Para 1', 'Para 2 done'])
      controller.dispose()
    })

    it('sets failed state on error and recovers on retry', async () => {
      let attempt = 0
      const translate = vi.fn(async (req: TranslationRequest) => {
        attempt += 1
        if (attempt === 1) throw new Error('network error')
        return `[ZH] ${req.text}`
      })
      const states: TranslationState[] = []
      const controller = new ReasoningTranslationController(
        { provider: 'google', targetLanguage: 'zh-CN' },
        translate,
        state => states.push(state),
      )

      controller.update('Check auth.ts', false)
      await vi.waitFor(() => {
        expect(states.at(-1)?.failed).toBe(true)
        expect(states.at(-1)?.pending).toBe(false)
      })

      controller.retry()
      await vi.waitFor(() => {
        expect(states.at(-1)?.failed).toBe(false)
        expect(states.at(-1)?.pending).toBe(false)
        expect(states.at(-1)?.text).toBe('[ZH] Check auth.ts')
      })
      controller.dispose()
    })

    it('translates multiple paragraphs concurrently up to the concurrency limit and deduplicates identical paragraphs', async () => {
      let active = 0
      let maxActive = 0
      const resolvers = new Map<string, (value: string) => void>()

      const translate = vi.fn((req: TranslationRequest) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        return new Promise<string>(resolve => {
          resolvers.set(req.text, value => {
            active -= 1
            resolve(value)
          })
        })
      })

      const states: TranslationState[] = []
      const controller = new ReasoningTranslationController(
        { provider: 'bing', targetLanguage: 'zh-CN' },
        translate,
        state => states.push(state),
        4000,
        3,
      )

      controller.update('P1\n\nP2\n\nP3\n\nP4\n\nP2', false)

      // Immediately launches 3 concurrent requests (P1, P2, P3) without waiting for P1 to finish
      expect(translate).toHaveBeenCalledTimes(3)
      expect(maxActive).toBe(3)
      expect(states.at(-1)?.pending).toBe(true)

      // Resolving P2 updates both P2 occurrences and launches P4
      resolvers.get('P2')?.('[ZH] P2')
      await vi.waitFor(() => {
        expect(translate).toHaveBeenCalledTimes(4)
        expect(states.at(-1)?.text).toBe('P1\n\n[ZH] P2\n\nP3\n\nP4\n\n[ZH] P2')
      })

      resolvers.get('P1')?.('[ZH] P1')
      resolvers.get('P3')?.('[ZH] P3')
      resolvers.get('P4')?.('[ZH] P4')

      await vi.waitFor(() => {
        expect(states.at(-1)?.pending).toBe(false)
        expect(states.at(-1)?.text).toBe('[ZH] P1\n\n[ZH] P2\n\n[ZH] P3\n\n[ZH] P4\n\n[ZH] P2')
      })
      // Identical P2 paragraph was never requested twice
      expect(translate).toHaveBeenCalledTimes(4)
      controller.dispose()
    })

    it('preserves completed sibling translations on partial failure and retries only remaining paragraphs', async () => {
      const requested: string[] = []
      let resolveP1: ((value: string) => void) | undefined
      let rejectP2: ((error: Error) => void) | undefined
      let failP2 = true

      const translate = vi.fn((req: TranslationRequest) => {
        requested.push(req.text)
        if (req.text === 'P1') {
          return new Promise<string>(resolve => {
            resolveP1 = resolve
          })
        }
        if (req.text === 'P2' && failP2) {
          return new Promise<string>((_resolve, reject) => {
            rejectP2 = reject
          })
        }
        return Promise.resolve(`[ZH] ${req.text}`)
      })

      const states: TranslationState[] = []
      const controller = new ReasoningTranslationController(
        { provider: 'bing', targetLanguage: 'zh-CN' },
        translate,
        state => states.push(state),
        4000,
        2,
      )

      controller.update('P1\n\nP2\n\nP3', false)
      expect(requested).toEqual(['P1', 'P2'])

      // P2 fails first, stopping P3 from being scheduled; P1 still completes and gets cached
      rejectP2?.(new Error('boom'))
      resolveP1?.('[ZH] P1')

      await vi.waitFor(() => {
        expect(states.at(-1)?.pending).toBe(false)
        expect(states.at(-1)?.failed).toBe(true)
      })
      expect(requested).toEqual(['P1', 'P2'])

      failP2 = false
      controller.retry()
      await vi.waitFor(() => {
        expect(states.at(-1)?.pending).toBe(false)
        expect(states.at(-1)?.failed).toBe(false)
        expect(states.at(-1)?.text).toBe('[ZH] P1\n\n[ZH] P2\n\n[ZH] P3')
      })
      // P1 was reused from cache; only P2 and P3 were requested after retry
      expect(requested).toEqual(['P1', 'P2', 'P2', 'P3'])
      controller.dispose()
    })
  })
})
