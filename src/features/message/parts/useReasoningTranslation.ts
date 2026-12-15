import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useReasoningTranslationSettings } from '../../../store/reasoningTranslationStore'
import {
  ReasoningTranslationController,
  resolveTargetLanguage,
  translateText,
  type TranslateTextFn,
  type TranslationState,
} from '../../../utils/reasoningTranslator'

export interface UseReasoningTranslationOptions {
  readonly text: string
  readonly running: boolean
  /** 仅在思考内容实际展开可见时为 true，避免折叠态发无用请求 */
  readonly visible: boolean
  /** 测试注入用，默认走 translateText */
  readonly translate?: TranslateTextFn
}

export interface UseReasoningTranslationResult {
  readonly active: boolean
  readonly displayText: string
  readonly showOriginal: boolean
  readonly pending: boolean
  readonly failed: boolean
  readonly toggleView: () => void
  readonly retry: () => void
}

const defaultTranslate: TranslateTextFn = (request, signal) => translateText(request, signal)

export function useReasoningTranslation({
  text,
  running,
  visible,
  translate = defaultTranslate,
}: UseReasoningTranslationOptions): UseReasoningTranslationResult {
  const { i18n } = useTranslation()
  const settings = useReasoningTranslationSettings()
  const active = settings.enabled && visible && text.trim().length > 0
  const targetLanguage = resolveTargetLanguage(settings.targetLanguage, i18n?.language)

  const [state, setState] = useState<TranslationState>({ text, pending: false, failed: false })
  const [preferOriginal, setPreferOriginal] = useState(false)
  const controllerRef = useRef<ReasoningTranslationController | null>(null)

  useEffect(() => {
    if (!active) {
      controllerRef.current?.dispose()
      controllerRef.current = null
      return
    }
    const controller = new ReasoningTranslationController(
      { provider: settings.provider, targetLanguage },
      translate,
      setState,
    )
    controllerRef.current = controller
    return () => {
      controller.dispose()
      controllerRef.current = null
    }
  }, [active, settings.provider, targetLanguage, translate])

  useEffect(() => {
    if (!active) return
    controllerRef.current?.update(text, running)
  }, [active, text, running, settings.provider, targetLanguage, translate])

  const showOriginal = preferOriginal || state.failed

  const toggleView = useCallback(() => {
    setPreferOriginal(prev => !prev)
  }, [])

  const retry = useCallback(() => {
    controllerRef.current?.retry()
  }, [])

  if (!active) {
    return {
      active: false,
      displayText: text,
      showOriginal: false,
      pending: false,
      failed: false,
      toggleView,
      retry,
    }
  }

  return {
    active: true,
    displayText: showOriginal ? text : state.text,
    showOriginal,
    pending: state.pending,
    failed: state.failed,
    toggleView,
    retry,
  }
}
