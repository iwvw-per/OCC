// ============================================
// Reasoning Translator — 思考过程机器翻译引擎
// ============================================
//
// 参考 deepseek-harness 的 experimental/translator 与 client-ui-cot-translation：
// - 支持 Bing（Microsoft Edge 匿名端点）与 Google（gtx 匿名端点），无需登录或 API key
// - 浏览器环境直接 fetch（两家端点均返回 Access-Control-Allow-Origin: *），
//   Tauri 环境优先走 @tauri-apps/plugin-http，失败时回退原生 fetch
// - 按空行分段、超长段落按 UTF-16 代理对安全边界与空白切分，保留原始空白结构
// - 流式生成期间仅翻译已完成段落，尾段持续增长时不重复发请求
// - 进程内有界 LRU 缓存，收起再展开时复用译文避免重复请求

import { isTauri } from './tauri'

export type ReasoningTranslationProvider = 'bing' | 'google'

export interface TranslationRequest {
  readonly text: string
  readonly targetLanguage: string
  readonly sourceLanguage?: string
  readonly provider: ReasoningTranslationProvider
}

export interface TranslationState {
  readonly text: string
  readonly pending: boolean
  readonly failed: boolean
}

export type TranslateTextFn = (request: TranslationRequest, signal: AbortSignal) => Promise<string>

export type TranslationErrorCode =
  | 'TRANSLATION_TEXT_LIMIT'
  | 'TRANSLATION_HTTP_ERROR'
  | 'TRANSLATION_INVALID_RESPONSE'
  | 'TRANSLATION_RESPONSE_LIMIT'
  | 'TRANSLATION_REQUEST_FAILED'
  | 'TRANSLATION_TIMEOUT'

export class TranslationError extends Error {
  readonly code: TranslationErrorCode

  constructor(code: TranslationErrorCode, message: string) {
    super(message)
    this.name = 'TranslationError'
    this.code = code
  }
}

export interface ReasoningFragment {
  readonly text: string
  readonly suffix: string
  readonly complete: boolean
}

export interface TranslatorConfig {
  readonly bingEndpoint: string
  readonly googleEndpoint: string
  readonly timeoutMs: number
  readonly maxTextChars: number
  readonly maxResponseBytes: number
}

export const DEFAULT_TRANSLATION_CONCURRENCY = 3

export const DEFAULT_TRANSLATOR_CONFIG: TranslatorConfig = {
  bingEndpoint: 'https://edge.microsoft.com/translate/translatetext',
  googleEndpoint: 'https://translate.googleapis.com/translate_a/single',
  timeoutMs: 10_000,
  maxTextChars: 4_000,
  maxResponseBytes: 1024 * 1024,
}

export const LANGUAGE_PREFERENCE_PATTERN = /^(?:auto|[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*)$/

/** 进程内有界 LRU 译文缓存（按 provider + targetLanguage + source text 区分） */
const MAX_CACHE_ENTRIES = 500
const sharedTranslationCache = new Map<string, string>()

function cacheKey(provider: ReasoningTranslationProvider, targetLanguage: string, text: string): string {
  return `${provider}\0${normalizeLanguageTag(targetLanguage, provider)}\0${text}`
}

export function getCachedTranslation(
  provider: ReasoningTranslationProvider,
  targetLanguage: string,
  text: string,
): string | undefined {
  const key = cacheKey(provider, targetLanguage, text)
  const hit = sharedTranslationCache.get(key)
  if (hit !== undefined) {
    // 刷新 LRU 顺序
    sharedTranslationCache.delete(key)
    sharedTranslationCache.set(key, hit)
  }
  return hit
}

export function setCachedTranslation(
  provider: ReasoningTranslationProvider,
  targetLanguage: string,
  text: string,
  translated: string,
): void {
  const key = cacheKey(provider, targetLanguage, text)
  if (sharedTranslationCache.has(key)) {
    sharedTranslationCache.delete(key)
  } else if (sharedTranslationCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = sharedTranslationCache.keys().next().value
    if (oldest !== undefined) sharedTranslationCache.delete(oldest)
  }
  sharedTranslationCache.set(key, translated)
}

export function clearTranslationCache(): void {
  sharedTranslationCache.clear()
}

/** 针对不同翻译服务规范化中文等语言标签 */
export function normalizeLanguageTag(tag: string, provider: ReasoningTranslationProvider): string {
  const lower = tag.trim().toLowerCase()
  if (['zh', 'zh-cn', 'zh-sg', 'zh-hans'].includes(lower)) {
    return provider === 'google' ? 'zh-CN' : 'zh-Hans'
  }
  if (['zh-tw', 'zh-hk', 'zh-mo', 'zh-hant'].includes(lower)) {
    return provider === 'google' ? 'zh-TW' : 'zh-Hant'
  }
  return tag.trim()
}

/** 把 `auto` 解析为当前界面语言，回退 `en` */
export function resolveTargetLanguage(preference: string, uiLanguage: string | undefined): string {
  const trimmed = preference.trim()
  if (trimmed && trimmed !== 'auto') return trimmed
  const ui = (uiLanguage ?? '').trim()
  return ui || 'en'
}

// Tauri plugin-http fetch 缓存（与 configOfficialValidator / sdk 同构）
let cachedTauriFetch: typeof globalThis.fetch | null = null
let tauriFetchPromise: Promise<typeof globalThis.fetch> | null = null

async function getTranslatorFetch(): Promise<typeof globalThis.fetch> {
  if (!isTauri()) return globalThis.fetch
  if (cachedTauriFetch) return cachedTauriFetch
  tauriFetchPromise ??= import('@tauri-apps/plugin-http')
    .then(mod => {
      cachedTauriFetch = mod.fetch as unknown as typeof globalThis.fetch
      return cachedTauriFetch
    })
    .catch(() => {
      tauriFetchPromise = null
      return globalThis.fetch
    })
  return tauriFetchPromise
}

function buildProviderRequest(
  request: TranslationRequest,
  config: TranslatorConfig,
): { url: string; init: RequestInit } {
  const source = normalizeLanguageTag(request.sourceLanguage ?? 'auto', request.provider)
  const target = normalizeLanguageTag(request.targetLanguage, request.provider)

  if (request.provider === 'google') {
    const url = new URL(config.googleEndpoint)
    const form = new URLSearchParams({
      client: 'gtx',
      sl: source,
      tl: target,
      dt: 't',
      q: request.text,
    })
    for (const key of form.keys()) url.searchParams.delete(key)
    return {
      url: url.href,
      init: {
        method: 'POST',
        body: form.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      },
    }
  }

  const url = new URL(config.bingEndpoint)
  if (source !== 'auto') {
    url.searchParams.set('from', source)
  } else {
    url.searchParams.delete('from')
  }
  url.searchParams.set('to', target)
  url.searchParams.set('isEnterpriseClient', 'false')
  return {
    url: url.href,
    init: {
      method: 'POST',
      body: JSON.stringify([request.text]),
      headers: { 'content-type': 'application/json' },
    },
  }
}

function parseProviderPayload(payload: unknown, provider: ReasoningTranslationProvider): string {
  const invalid = () =>
    new TranslationError('TRANSLATION_INVALID_RESPONSE', `${provider} returned an invalid translation response`)

  if (!Array.isArray(payload)) throw invalid()
  const first: unknown = payload[0]

  if (provider === 'google') {
    if (!Array.isArray(first) || first.length === 0) throw invalid()
    return first
      .map(segment => {
        if (!Array.isArray(segment) || typeof segment[0] !== 'string') throw invalid()
        return segment[0]
      })
      .join('')
  }

  if (typeof first !== 'object' || first === null || !('translations' in first) || !Array.isArray(first.translations)) {
    throw invalid()
  }
  const translated: unknown = first.translations[0]
  if (
    typeof translated !== 'object' ||
    translated === null ||
    !('text' in translated) ||
    typeof translated.text !== 'string'
  ) {
    throw invalid()
  }
  return translated.text
}

async function readBoundedJson(
  response: Response,
  maxBytes: number,
  provider: ReasoningTranslationProvider,
): Promise<unknown> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new TranslationError('TRANSLATION_RESPONSE_LIMIT', `${provider} response exceeds ${maxBytes} bytes`)
    }
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new TranslationError('TRANSLATION_INVALID_RESPONSE', `${provider} returned invalid translation JSON`)
    }
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel()
        throw new TranslationError('TRANSLATION_RESPONSE_LIMIT', `${provider} response exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  try {
    return JSON.parse(new TextDecoder('utf-8').decode(merged)) as unknown
  } catch {
    throw new TranslationError('TRANSLATION_INVALID_RESPONSE', `${provider} returned invalid translation JSON`)
  }
}

/**
 * 发送单次有界翻译请求（不携带 Cookie/凭据、禁止重定向、带超时与取消）。
 */
export async function translateText(
  request: TranslationRequest,
  signal: AbortSignal,
  config: TranslatorConfig = DEFAULT_TRANSLATOR_CONFIG,
  fetchImpl?: typeof globalThis.fetch,
): Promise<string> {
  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  if (request.text === '') return ''
  if (request.text.length > config.maxTextChars) {
    throw new TranslationError(
      'TRANSLATION_TEXT_LIMIT',
      `Translation text exceeds ${config.maxTextChars} UTF-16 code units`,
    )
  }

  const cached = getCachedTranslation(request.provider, request.targetLanguage, request.text)
  if (cached !== undefined) return cached

  const timeoutController = new AbortController()
  let timedOut = false
  const onCallerAbort = () => timeoutController.abort(signal.reason)
  signal.addEventListener('abort', onCallerAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    timeoutController.abort(new TranslationError('TRANSLATION_TIMEOUT', `${request.provider} translation timed out`))
  }, config.timeoutMs)

  try {
    const fetcher = fetchImpl ?? (await getTranslatorFetch())
    const { url, init } = buildProviderRequest(request, config)
    const response = await fetcher(url, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      signal: timeoutController.signal,
    })

    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new TranslationError(
        'TRANSLATION_HTTP_ERROR',
        `${request.provider} translation failed (HTTP ${response.status})`,
      )
    }

    const payload = await readBoundedJson(response, config.maxResponseBytes, request.provider)
    if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    const translated = parseProviderPayload(payload, request.provider)
    setCachedTranslation(request.provider, request.targetLanguage, request.text, translated)
    return translated
  } catch (error) {
    if (timedOut && !signal.aborted) {
      throw new TranslationError(
        'TRANSLATION_TIMEOUT',
        `${request.provider} translation timed out after ${config.timeoutMs}ms`,
      )
    }
    if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    if (error instanceof TranslationError) throw error
    throw new TranslationError('TRANSLATION_REQUEST_FAILED', `${request.provider} translation request failed`)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onCallerAbort)
  }
}

/**
 * 将思考过程按空行分段，超长段落按 UTF-16 代理对安全边界与空白切分，完整保留原始空白。
 * 流式进行中（running=true）时，最后一段仍可能继续增长，标记 complete=false 暂不翻译。
 */
export function reasoningFragments(
  text: string,
  running: boolean,
  maxTextChars: number = DEFAULT_TRANSLATOR_CONFIG.maxTextChars,
): ReasoningFragment[] {
  const result: ReasoningFragment[] = []
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g
  let start = 0
  while (true) {
    const match = separator.exec(text)
    let remaining = text.slice(start, match?.index ?? text.length)
    while (remaining.length > maxTextChars) {
      let cut = maxTextChars
      if (/[\uD800-\uDBFF]/.test(remaining.charAt(cut - 1))) cut -= 1
      const whitespace = remaining.slice(0, cut).search(/\s+\S*$/)
      if (whitespace > 0) cut = whitespace
      const source = remaining.slice(0, cut)
      remaining = remaining.slice(cut)
      const suffix = remaining.match(/^\s+/)?.[0] ?? ''
      remaining = remaining.slice(suffix.length)
      result.push({ text: source, suffix, complete: true })
    }
    result.push({ text: remaining, suffix: match?.[0] ?? '', complete: match !== null || !running })
    if (match === null) return result
    start = match.index + match[0].length
  }
}

/**
 * 单个展开思考块的翻译生命周期控制器：
 * 负责有界并发翻译、去重、缓存命中、取消隔离、失败状态与重试。
 */
export class ReasoningTranslationController {
  private readonly controller = new AbortController()
  private readonly localCache = new Map<string, string>()
  private readonly inFlight = new Set<string>()
  private fragments: ReasoningFragment[] = []
  private failed = false

  private readonly selection: Pick<TranslationRequest, 'provider' | 'targetLanguage'>
  private readonly translate: TranslateTextFn
  private readonly publish: (state: TranslationState) => void
  private readonly maxTextChars: number
  private readonly concurrency: number

  constructor(
    selection: Pick<TranslationRequest, 'provider' | 'targetLanguage'>,
    translate: TranslateTextFn,
    publish: (state: TranslationState) => void,
    maxTextChars: number = DEFAULT_TRANSLATOR_CONFIG.maxTextChars,
    concurrency: number = DEFAULT_TRANSLATION_CONCURRENCY,
  ) {
    this.selection = selection
    this.translate = translate
    this.publish = publish
    this.maxTextChars = maxTextChars
    this.concurrency = Math.max(1, Math.floor(concurrency))
  }

  update(text: string, running: boolean): void {
    this.fragments = reasoningFragments(text, running, this.maxTextChars)
    this.emit()
    this.schedule()
  }

  retry(): void {
    this.failed = false
    this.emit()
    this.schedule()
  }

  dispose(): void {
    this.controller.abort()
  }

  private isDisposed(): boolean {
    return this.controller.signal.aborted
  }

  private lookup(source: string): string | undefined {
    const local = this.localCache.get(source)
    if (local !== undefined) return local
    const shared = getCachedTranslation(this.selection.provider, this.selection.targetLanguage, source)
    if (shared !== undefined) {
      this.localCache.set(source, shared)
    }
    return shared
  }

  private emit(): void {
    if (this.isDisposed()) return
    const text = this.fragments
      .map(fragment => {
        const content = fragment.complete ? (this.lookup(fragment.text) ?? fragment.text) : fragment.text
        return content + fragment.suffix
      })
      .join('')
    this.publish({ text, pending: this.inFlight.size > 0, failed: this.failed })
  }

  private nextCandidate(): ReasoningFragment | undefined {
    return this.fragments.find(
      fragment =>
        fragment.complete &&
        fragment.text.trim() !== '' &&
        this.lookup(fragment.text) === undefined &&
        !this.inFlight.has(fragment.text),
    )
  }

  private schedule(): void {
    if (this.failed || this.isDisposed()) return
    let launched = false
    while (this.inFlight.size < this.concurrency) {
      const next = this.nextCandidate()
      if (!next) break
      launched = true
      this.inFlight.add(next.text)
      void this.runFragment(next.text)
    }
    if (launched) this.emit()
  }

  private async runFragment(source: string): Promise<void> {
    try {
      const translated = await this.translate({ ...this.selection, text: source }, this.controller.signal)
      if (this.isDisposed()) return
      this.localCache.set(source, translated)
    } catch {
      if (!this.isDisposed()) this.failed = true
    } finally {
      this.inFlight.delete(source)
      if (!this.isDisposed()) {
        this.emit()
        this.schedule()
      }
    }
  }
}
