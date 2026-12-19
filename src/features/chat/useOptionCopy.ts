import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import type { ApiQuestionInfo, QuestionOption } from '../../api'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { useLongPress, type LongPressPoint } from '../../hooks/useLongPress'
import { copyTextToClipboard } from '../../utils/clipboard'
import { clipboardErrorHandler } from '../../utils/errorHandling'
import { hapticTap } from '../../utils/haptics'
import { formatOptionForCopy } from './optionCopyText'
import type { OptionCopyFeedbackState } from './OptionCopyFeedback'

const OPTION_SELECTOR = '[data-question-option]'
const FEEDBACK_DURATION_MS = 1200

function getOptionElement(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(OPTION_SELECTOR) : null
}

function elementFeedbackPoint(element: HTMLElement): LongPressPoint {
  const rect = element.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top }
}

export function useOptionCopy(question: ApiQuestionInfo) {
  const { preferTouchUi } = useInputCapabilities()
  const touchOptionRef = useRef<HTMLElement | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const feedbackKeyRef = useRef(0)
  const [feedback, setFeedback] = useState<OptionCopyFeedbackState | null>(null)
  const options = question.options

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
  }, [])

  useEffect(() => clearFeedbackTimer, [clearFeedbackTimer])

  const showFeedback = useCallback(
    (point: LongPressPoint) => {
      clearFeedbackTimer()
      feedbackKeyRef.current += 1
      setFeedback({ key: feedbackKeyRef.current, x: point.x, y: point.y })
      feedbackTimerRef.current = setTimeout(() => {
        feedbackTimerRef.current = null
        setFeedback(null)
      }, FEEDBACK_DURATION_MS)
    },
    [clearFeedbackTimer],
  )

  const copyOption = useCallback(
    (option: QuestionOption, point: LongPressPoint) => {
      void copyTextToClipboard(formatOptionForCopy(option))
        .then(() => {
          hapticTap('success')
          showFeedback(point)
        })
        .catch(error => clipboardErrorHandler('copy question option', error))
    },
    [showFeedback],
  )

  const copyFromElement = useCallback(
    (element: HTMLElement | null, point?: LongPressPoint): boolean => {
      if (!element) return false
      const option = options[Number(element.dataset.optionIndex)]
      if (!option) return false
      copyOption(option, point ?? elementFeedbackPoint(element))
      return true
    },
    [copyOption, options],
  )

  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      const optionElement = getOptionElement(event.target)
      if (!optionElement) return
      event.preventDefault()
      event.stopPropagation()
      copyFromElement(optionElement, { x: event.clientX, y: event.clientY })
    },
    [copyFromElement],
  )

  const {
    onTouchStart: longPressStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    suppressClickRef,
  } = useLongPress({
    enabled: preferTouchUi,
    onLongPress: point => {
      copyFromElement(touchOptionRef.current, point)
    },
  })

  const onTouchStart = useCallback(
    (event: React.TouchEvent) => {
      const optionElement = getOptionElement(event.target)
      if (!optionElement) {
        suppressClickRef.current = false
        return
      }
      touchOptionRef.current = optionElement
      longPressStart(event)
    },
    [longPressStart, suppressClickRef],
  )

  const onClickCapture = useCallback(
    (event: React.MouseEvent) => {
      if (!suppressClickRef.current) return
      suppressClickRef.current = false
      if (!event.currentTarget.contains(event.target as Node)) return
      event.preventDefault()
      event.stopPropagation()
    },
    [suppressClickRef],
  )

  return {
    feedback,
    targetProps: {
      onContextMenu: handleContextMenu,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
      onClickCapture,
    },
  }
}