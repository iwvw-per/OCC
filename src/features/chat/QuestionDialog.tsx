import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { QuestionIcon, CheckIcon, ChevronDownIcon, TimerIcon } from '../../components/Icons'
import { Button, NativeTooltip } from '../../components/ui'
import type { ApiQuestionRequest, ApiQuestionInfo, QuestionAnswer } from '../../api'
import { keybindingStore, matchesKeybinding } from '../../store/keybindingStore'
import { useQuestionAutoSelect } from '../../hooks/useQuestionAutoSelect'
import { buildAutoSelectAnswers, canAutoSelect } from '../../utils/questionAutoSelect'
import { OptionCopyFeedback } from './OptionCopyFeedback'
import { PlanQuestionnaireCard } from './PlanQuestionnaireCard'
import { extractMcodePlanQuestionnaire } from './planQuestionnaire'
import { useOptionCopy } from './useOptionCopy'

interface QuestionDialogProps {
  request: ApiQuestionRequest
  onReply: (answers: QuestionAnswer[]) => void
  onReject: () => void
  queueLength?: number
  isReplying?: boolean
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
}

export function QuestionDialog(props: QuestionDialogProps) {
  if (extractMcodePlanQuestionnaire(props.request)) {
    return (
      <PlanQuestionnaireCard
        request={props.request}
        onReply={(requestId, answers) => {
          void requestId
          props.onReply(answers)
        }}
        onReject={props.onReject}
        isReplying={props.isReplying ?? false}
        variant="dialog"
      />
    )
  }
  return <QuestionDialogStandard {...props} />
}

function QuestionDialogStandard({
  request,
  onReply,
  onReject,
  queueLength = 1,
  isReplying = false,
  onCollapsedChange,
}: QuestionDialogProps) {
  const { t } = useTranslation(['chat', 'common'])
  // 兜底：任何来源的请求都必须带 questions 数组（v2 表单已由事件层转成 questions）。
  const questions = useMemo(() => (Array.isArray(request.questions) ? request.questions : []), [request.questions])
  const totalQuestions = questions.length
  const isPaged = totalQuestions > 1
  const [page, setPage] = useState(0)
  const safePage = Math.min(page, Math.max(0, totalQuestions - 1))
  const isLastPage = !isPaged || safePage === totalQuestions - 1

  const [answers, setAnswers] = useState<Map<number, Set<string>>>(() => {
    const map = new Map<number, Set<string>>()
    questions.forEach((_, idx) => map.set(idx, new Set()))
    return map
  })

  const [customEnabled, setCustomEnabled] = useState<Map<number, boolean>>(() => {
    const map = new Map<number, boolean>()
    questions.forEach((_, idx) => map.set(idx, false))
    return map
  })

  const [customValues, setCustomValues] = useState<Map<number, string>>(() => {
    const map = new Map<number, string>()
    questions.forEach((_, idx) => map.set(idx, ''))
    return map
  })

  const selectOption = useCallback((qIdx: number, label: string) => {
    setAnswers(prev => {
      const next = new Map(prev)
      next.set(qIdx, new Set([label]))
      return next
    })
    setCustomEnabled(prev => {
      const next = new Map(prev)
      next.set(qIdx, false)
      return next
    })
  }, [])

  const selectCustom = useCallback((qIdx: number) => {
    setAnswers(prev => {
      const next = new Map(prev)
      next.set(qIdx, new Set())
      return next
    })
    setCustomEnabled(prev => {
      const next = new Map(prev)
      next.set(qIdx, true)
      return next
    })
  }, [])

  const toggleOption = useCallback((qIdx: number, label: string) => {
    setAnswers(prev => {
      const next = new Map(prev)
      const set = new Set(prev.get(qIdx) || [])
      if (set.has(label)) set.delete(label)
      else set.add(label)
      next.set(qIdx, set)
      return next
    })
  }, [])

  const toggleCustom = useCallback((qIdx: number) => {
    setCustomEnabled(prev => {
      const next = new Map(prev)
      next.set(qIdx, !prev.get(qIdx))
      return next
    })
  }, [])

  const updateCustomValue = useCallback((qIdx: number, value: string) => {
    setCustomValues(prev => {
      const next = new Map(prev)
      next.set(qIdx, value)
      return next
    })
  }, [])

  const handleSubmit = useCallback(() => {
    const result: QuestionAnswer[] = questions.map((q, idx) => {
      const selected = Array.from(answers.get(idx) || [])
      const isCustom = customEnabled.get(idx)
      const customValue = customValues.get(idx)?.trim()
      if (q.multiple) {
        return isCustom && customValue && q.custom !== false ? [...selected, customValue] : selected
      }
      return isCustom && customValue ? [customValue] : selected
    })
    onReply(result)
  }, [questions, answers, customEnabled, customValues, onReply])

  const handleAutoSelect = useCallback(() => {
    if (canAutoSelect(request)) {
      onReply(buildAutoSelectAnswers(request))
    }
  }, [request, onReply])

  const autoSelectRemaining = useQuestionAutoSelect(request.id, handleAutoSelect, !isReplying && canAutoSelect(request))

  const canSubmit = questions.some((q, idx) => {
    const selected = answers.get(idx)
    const isCustom = customEnabled.get(idx)
    const customValue = customValues.get(idx)?.trim()
    if (q.multiple) {
      return (selected && selected.size > 0) || (isCustom && customValue && q.custom !== false)
    }
    return (selected && selected.size > 0) || (isCustom && customValue)
  })

  const answeredCount = useMemo(() => {
    return questions.filter((q, idx) => {
      const selected = answers.get(idx)
      const isCustom = customEnabled.get(idx)
      const customValue = customValues.get(idx)?.trim()
      if (q.multiple) {
        return (selected && selected.size > 0) || (isCustom && customValue && q.custom !== false)
      }
      return (selected && selected.size > 0) || (isCustom && customValue)
    }).length
  }, [questions, answers, customEnabled, customValues])

  const goPrev = useCallback(() => setPage(p => Math.max(0, p - 1)), [])
  const goNext = useCallback(() => setPage(p => Math.min(totalQuestions - 1, p + 1)), [totalQuestions])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
      if (e.key === 'Escape' && !isReplying) {
        e.preventDefault()
        onReject()
        return
      }
      const sendKey = keybindingStore.getKey('sendMessage')
      if (sendKey && matchesKeybinding(e.nativeEvent, sendKey)) {
        e.preventDefault()
        if (isPaged && !isLastPage) {
          goNext()
          return
        }
        if (canSubmit && !isReplying) {
          handleSubmit()
        }
      }
    },
    [onReject, canSubmit, isReplying, handleSubmit, isPaged, isLastPage, goNext],
  )

  const visibleQuestions = isPaged ? [questions[safePage]] : questions

  return (
    <div
      onKeyDown={handleKeyDown}
      className="pointer-events-auto w-full min-w-0 rounded-composer-dock border border-edge-muted/90 bg-bg-000/85 px-4 py-3 shadow-inset-raised overflow-hidden"
    >
      {/* Header — 遵循 InputDockCard 的轻量层次：靠字号与色彩区分，不加硬分隔线与通栏灰底 */}
      <div className="flex items-center justify-between gap-2 pb-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <QuestionIcon size={13} className="shrink-0 text-info-100" />
          <h3 className="text-ui-caption leading-none font-medium text-text-300 truncate">
            {t('questionDialog.title')}
          </h3>
          {queueLength > 1 && (
            <span className="text-ui-xs text-text-400 bg-bg-200/80 px-1.5 py-0.5 rounded-md tabular-nums">
              {t('questionDialog.moreCount', { count: queueLength - 1 })}
            </span>
          )}
          {autoSelectRemaining !== null && (
            <span className="inline-flex items-center gap-1 tabular-nums text-ui-xs text-text-400">
              <TimerIcon size={12} className="shrink-0" />
              {t('questionDialog.autoSelectIn', { seconds: autoSelectRemaining })}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isPaged && (
            <div className="flex items-center gap-1.5">
              <span className="tabular-nums text-ui-xs text-text-400">
                {t('questionDialog.pageOf', { current: safePage + 1, total: totalQuestions })}
              </span>
              <span className="flex items-center gap-1">
                {questions.map((_q, idx) => {
                  const hasAnswer =
                    (answers.get(idx)?.size ?? 0) > 0 ||
                    (Boolean(customEnabled.get(idx)) && Boolean(customValues.get(idx)?.trim()))
                  const isCurrent = idx === safePage
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setPage(idx)}
                      aria-label={t('questionDialog.pageOf', { current: idx + 1, total: totalQuestions })}
                      className={`h-1.5 rounded-full transition-all duration-200 ${
                        isCurrent
                          ? 'w-3.5 bg-accent-main-100'
                          : hasAnswer
                            ? 'w-1.5 bg-accent-main-100/45 hover:bg-accent-main-100/70'
                            : 'w-1.5 bg-text-500/35 hover:bg-text-400/60'
                      }`}
                    />
                  )
                })}
              </span>
            </div>
          )}

          <NativeTooltip>
            <button
              type="button"
              onClick={() => onCollapsedChange?.(true)}
              className="flex h-6 w-6 items-center justify-center rounded-full text-text-400 hover:text-text-100 hover:bg-hover active:bg-selected transition-colors"
              title={t('questionDialog.minimize')}
              aria-label={t('questionDialog.minimize')}
            >
              <ChevronDownIcon size={14} />
            </button>
          </NativeTooltip>
        </div>
      </div>

      {/* Questions */}
      <div className="space-y-3 max-h-[38vh] overflow-y-auto custom-scrollbar">
        {visibleQuestions.map((question, i) => {
          const qIdx = isPaged ? safePage : i
          if (!question) return null
          return (
            <QuestionItem
              key={qIdx}
              question={question}
              selected={answers.get(qIdx) || new Set()}
              isCustomEnabled={customEnabled.get(qIdx) || false}
              customValue={customValues.get(qIdx) || ''}
              onSelectOption={label => selectOption(qIdx, label)}
              onSelectCustom={() => selectCustom(qIdx)}
              onToggleOption={label => toggleOption(qIdx, label)}
              onToggleCustom={() => toggleCustom(qIdx)}
              onCustomValueChange={value => updateCustomValue(qIdx, value)}
            />
          )
        })}
      </div>

      {/* Actions — 同心圆角按钮行 */}
      <div className="flex items-center gap-2 pt-3">
        {isPaged && (
          <Button
            variant="outline"
            size="md"
            onClick={goPrev}
            disabled={safePage === 0 || isReplying}
            className="rounded-xl"
          >
            {t('common:previous')}
          </Button>
        )}

        {isPaged && !isLastPage ? (
          <Button variant="primary" size="md" onClick={goNext} disabled={isReplying} className="rounded-xl">
            {t('common:next')}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="md"
            onClick={handleSubmit}
            disabled={!canSubmit || isReplying}
            data-haptic="medium"
            className="rounded-xl"
          >
            {isReplying ? t('common:sending') : t('common:submit')}
          </Button>
        )}

        <Button
          variant="ghost"
          size="md"
          onClick={onReject}
          disabled={isReplying}
          data-haptic="strong"
          className="rounded-xl"
        >
          {t('common:skip')}
        </Button>

        <span className="ml-auto text-ui-xs text-text-400 tabular-nums select-none">
          {isPaged
            ? t('questionDialog.answeredCount', { done: answeredCount, total: totalQuestions })
            : t('common:esc')}
        </span>
      </div>
    </div>
  )
}

// 单个问题
interface QuestionItemProps {
  question: ApiQuestionInfo
  selected: Set<string>
  isCustomEnabled: boolean
  customValue: string
  onSelectOption: (label: string) => void
  onSelectCustom: () => void
  onToggleOption: (label: string) => void
  onToggleCustom: () => void
  onCustomValueChange: (value: string) => void
}

function QuestionItem({
  question,
  selected,
  isCustomEnabled,
  customValue,
  onSelectOption,
  onSelectCustom,
  onToggleOption,
  onToggleCustom,
  onCustomValueChange,
}: QuestionItemProps) {
  const { t } = useTranslation('chat')
  const isMultiple = question.multiple || false
  const allowCustom = question.custom !== false
  const hasDescriptions = question.options.some(opt => Boolean(opt.description))
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { targetProps, feedback } = useOptionCopy(question)

  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current
    if (textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 100)}px`
    }
  }, [])

  useEffect(() => {
    if (isCustomEnabled && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [isCustomEnabled])

  return (
    <div className="space-y-2.5" {...targetProps}>
      <div>
        {question.header && question.header !== question.question && (
          <p className="text-ui-xs text-text-400 mb-0.5">{question.header}</p>
        )}
        <p className="text-ui-sm font-medium text-text-100 leading-snug">{question.question}</p>
      </div>

      {/* Options：无描述时用紧凑胶囊横排，有描述时用精致卡片纵排 */}
      {hasDescriptions ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {question.options.map((option, idx) => {
            const isSelected = selected.has(option.label)
            return (
              <button
                key={idx}
                type="button"
                data-question-option
                data-option-index={idx}
                onClick={() => (isMultiple ? onToggleOption(option.label) : onSelectOption(option.label))}
                className={`flex items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors duration-150 ${
                  isSelected
                    ? 'border-accent-main-100/55 bg-accent-main-100/10'
                    : 'border-edge-muted/80 bg-bg-100/55 hover:bg-hover active:bg-selected'
                }`}
              >
                <span className="pt-0.5">
                  <Indicator type={isMultiple ? 'checkbox' : 'radio'} checked={isSelected} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-ui-sm font-medium text-text-100 leading-snug">{option.label}</div>
                  {option.description && (
                    <p className="text-ui-xs text-text-400 mt-0.5 leading-snug line-clamp-2">{option.description}</p>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {question.options.map((option, idx) => {
            const isSelected = selected.has(option.label)
            return (
              <button
                key={idx}
                type="button"
                data-question-option
                data-option-index={idx}
                onClick={() => (isMultiple ? onToggleOption(option.label) : onSelectOption(option.label))}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-ui-sm transition-colors duration-150 ${
                  isSelected
                    ? 'border-accent-main-100/55 bg-accent-main-100/10 text-text-100 font-medium'
                    : 'border-edge-muted/80 bg-bg-100/55 text-text-200 hover:bg-hover active:bg-selected'
                }`}
              >
                <Indicator type={isMultiple ? 'checkbox' : 'radio'} checked={isSelected} />
                <span>{option.label}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Custom option */}
      {allowCustom && (
        <div
          onClick={() => (isMultiple ? onToggleCustom() : onSelectCustom())}
          data-haptic="light"
          className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors duration-150 cursor-text ${
            isCustomEnabled
              ? 'border-accent-main-100/55 bg-accent-main-100/8'
              : 'border-edge-muted/80 bg-bg-100/55 hover:bg-hover'
          }`}
        >
          <Indicator type={isMultiple ? 'checkbox' : 'radio'} checked={isCustomEnabled} />
          <textarea
            ref={textareaRef}
            value={customValue}
            onChange={e => {
              onCustomValueChange(e.target.value)
              adjustTextareaHeight()
            }}
            onClick={e => {
              e.stopPropagation()
              if (!isCustomEnabled) {
                if (isMultiple) onToggleCustom()
                else onSelectCustom()
              }
            }}
            placeholder={t('questionDialog.typeYourAnswer')}
            rows={1}
            className="flex-1 bg-transparent text-ui-sm text-text-100 placeholder:text-text-500 focus:outline-none resize-none leading-snug min-h-[20px]"
          />
        </div>
      )}
      <OptionCopyFeedback feedback={feedback} />
    </div>
  )
}

function Indicator({ type, checked }: { type: 'radio' | 'checkbox'; checked: boolean }) {
  const baseClass = 'flex-shrink-0 w-4 h-4 border-[1.5px] flex items-center justify-center transition-colors'
  const shapeClass = type === 'radio' ? 'rounded-full' : 'rounded-sm'
  const stateClass = checked ? 'border-accent-main-100 bg-accent-main-100 text-oncolor-100' : 'border-edge-strong'

  return <span className={`${baseClass} ${shapeClass} ${stateClass}`}>{checked && <CheckIcon size={10} />}</span>
}
