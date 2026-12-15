import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_REASONING_TRANSLATION_SETTINGS,
  isValidTargetLanguage,
  REASONING_TRANSLATION_STORAGE_KEY,
  reasoningTranslationStore,
} from './reasoningTranslationStore'

describe('reasoningTranslationStore', () => {
  beforeEach(() => {
    localStorage.clear()
    reasoningTranslationStore.reloadFromStorage()
  })

  it('starts with safe defaults (disabled, bing, auto)', () => {
    expect(reasoningTranslationStore.getSnapshot()).toEqual(DEFAULT_REASONING_TRANSLATION_SETTINGS)
  })

  it('persists enabled, provider, and targetLanguage changes to localStorage', () => {
    const listener = vi.fn()
    const unsubscribe = reasoningTranslationStore.subscribe(listener)

    reasoningTranslationStore.setEnabled(true)
    reasoningTranslationStore.setProvider('google')
    expect(reasoningTranslationStore.setTargetLanguage('ja')).toBe(true)

    expect(reasoningTranslationStore.getSnapshot()).toEqual({
      enabled: true,
      provider: 'google',
      targetLanguage: 'ja',
    })
    expect(JSON.parse(localStorage.getItem(REASONING_TRANSLATION_STORAGE_KEY) || '{}')).toEqual({
      enabled: true,
      provider: 'google',
      targetLanguage: 'ja',
    })
    expect(listener).toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('rejects invalid target language codes without mutating state', () => {
    expect(isValidTargetLanguage('auto')).toBe(true)
    expect(isValidTargetLanguage('zh')).toBe(true)
    expect(isValidTargetLanguage('zh-CN')).toBe(true)
    expect(isValidTargetLanguage('en-US')).toBe(true)
    expect(isValidTargetLanguage('')).toBe(false)
    expect(isValidTargetLanguage('123')).toBe(false)
    expect(isValidTargetLanguage('zh CN')).toBe(false)

    expect(reasoningTranslationStore.setTargetLanguage('bad lang!')).toBe(false)
    expect(reasoningTranslationStore.getSnapshot().targetLanguage).toBe('auto')
  })

  it('reloads normalized settings from localStorage', () => {
    localStorage.setItem(
      REASONING_TRANSLATION_STORAGE_KEY,
      JSON.stringify({ enabled: true, provider: 'google', targetLanguage: 'zh-Hans' }),
    )
    reasoningTranslationStore.reloadFromStorage()
    expect(reasoningTranslationStore.getSnapshot()).toEqual({
      enabled: true,
      provider: 'google',
      targetLanguage: 'zh-Hans',
    })
  })
})
