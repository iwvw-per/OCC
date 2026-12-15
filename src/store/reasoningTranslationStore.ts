// ============================================
// ReasoningTranslationStore — 思考过程机器翻译偏好
// ============================================
//
// 控制展开的思考过程是否自动机器翻译、所用匿名翻译服务（Bing / Google）
// 与目标语言（auto 跟随界面语言，或填写 zh / en / ja 等语言代码）。
//
// 与 largeTextPasteStore 同构：localStorage 持久化 + useSyncExternalStore 订阅。

import { useSyncExternalStore } from 'react'
import { writeStorageJson } from '../utils/storageUtils'
import {
  LANGUAGE_PREFERENCE_PATTERN,
  type ReasoningTranslationProvider,
} from '../utils/reasoningTranslator'

export interface ReasoningTranslationSettings {
  readonly enabled: boolean
  readonly provider: ReasoningTranslationProvider
  readonly targetLanguage: string
}

export const REASONING_TRANSLATION_STORAGE_KEY = 'opencode:reasoning-translation'

export const DEFAULT_REASONING_TRANSLATION_SETTINGS: ReasoningTranslationSettings = {
  enabled: false,
  provider: 'bing',
  targetLanguage: 'auto',
}

type Subscriber = () => void

export function isReasoningTranslationProvider(value: unknown): value is ReasoningTranslationProvider {
  return value === 'bing' || value === 'google'
}

export function isValidTargetLanguage(value: string): boolean {
  return LANGUAGE_PREFERENCE_PATTERN.test(value.trim())
}

function normalizeTargetLanguage(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_REASONING_TRANSLATION_SETTINGS.targetLanguage
  const trimmed = value.trim()
  return isValidTargetLanguage(trimmed) ? trimmed : DEFAULT_REASONING_TRANSLATION_SETTINGS.targetLanguage
}

function loadSettings(): ReasoningTranslationSettings {
  try {
    const raw = localStorage.getItem(REASONING_TRANSLATION_STORAGE_KEY)
    if (!raw) return DEFAULT_REASONING_TRANSLATION_SETTINGS
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_REASONING_TRANSLATION_SETTINGS.enabled,
      provider: isReasoningTranslationProvider(parsed.provider)
        ? parsed.provider
        : DEFAULT_REASONING_TRANSLATION_SETTINGS.provider,
      targetLanguage: normalizeTargetLanguage(parsed.targetLanguage),
    }
  } catch {
    return DEFAULT_REASONING_TRANSLATION_SETTINGS
  }
}

class ReasoningTranslationStore {
  private settings: ReasoningTranslationSettings = loadSettings()
  private subscribers = new Set<Subscriber>()

  subscribe = (cb: Subscriber): (() => void) => {
    this.subscribers.add(cb)
    return () => this.subscribers.delete(cb)
  }

  getSnapshot = (): ReasoningTranslationSettings => this.settings

  private update(next: ReasoningTranslationSettings): void {
    if (
      next.enabled === this.settings.enabled &&
      next.provider === this.settings.provider &&
      next.targetLanguage === this.settings.targetLanguage
    ) {
      return
    }
    this.settings = next
    writeStorageJson(REASONING_TRANSLATION_STORAGE_KEY, this.settings)
    this.subscribers.forEach(cb => cb())
  }

  setEnabled(enabled: boolean): void {
    this.update({ ...this.settings, enabled })
  }

  setProvider(provider: ReasoningTranslationProvider): void {
    if (!isReasoningTranslationProvider(provider)) return
    this.update({ ...this.settings, provider })
  }

  setTargetLanguage(targetLanguage: string): boolean {
    const trimmed = targetLanguage.trim()
    if (!isValidTargetLanguage(trimmed)) return false
    this.update({ ...this.settings, targetLanguage: trimmed })
    return true
  }

  /** 从 localStorage 重读（供偏好同步拉取后调用） */
  reloadFromStorage(): void {
    this.settings = loadSettings()
    this.subscribers.forEach(cb => cb())
  }
}

export const reasoningTranslationStore = new ReasoningTranslationStore()

export function useReasoningTranslationSettings(): ReasoningTranslationSettings {
  return useSyncExternalStore(reasoningTranslationStore.subscribe, reasoningTranslationStore.getSnapshot)
}
