/**
 * InlineQuestion — 融入信息流的提问交互
 *
 * 紧凑的 inline 卡片，选项清晰，自定义输入居中对齐。
 */

import { memo, useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, QuestionIcon, TimerIcon } from '../../components/Icons'
import { ApprovalCard, Button, NativeTooltip } from '../../components/ui'
import type { ApiQuestionRequest, ApiQuestionInfo, QuestionAnswer } from '../../api'
import { keybindingStore, matchesKeybinding } from '../../store/keybindingStore'
import { useQuestionAutoSelect } from '../../hooks/useQuestionAutoSelect'
import { buildAutoSelectAnswers, canAutoSelect } from '../../utils/questionAutoSelect'
import { OptionCopyFeedback } from './OptionCopyFeedback'
import { PlanQuestionnaireCard } from './PlanQuestionnaireCard'
import { extractMcodePlanQuestionnaire } from './planQuestionnaire'
import { useOptionCopy } from './useOptionCopy'

interface InlineQuestionProps {
  request: ApiQuestionRequest
  onReply: (requestId: string, answers: QuestionAnswer[]) => void
  onReject: (requestId: string) => void
  isReplying: boolean
}

export const InlineQuestion = memo(function InlineQuestion(props: InlineQuestionProps) {
  if (extractMcodePlanQuestionnaire(props.request)) {
    return (
      <PlanQuestionnaireCard
        request={props.request}
        onReply={props.onReply}
        onReject={props.onReject}
        isReplying={props.isReplying}
        variant="inline"
      />
    )
  }
  return <InlineQuestionStandard {...props} />
})

const InlineQuestionStandard = memo(function InlineQuestionStandard({
  request,
  onReply,
  onReject,
  isReplying,
}: InlineQuestionProps) {
  const { t } = useTranslation(['chat', 'common'])

  // 兜底：任何来源的请求都必须带 questions 数组（v2 表单已由事件层转成 questions）。
  // 缺省时按空卡片渲染，绝不因 questions 为 undefined 崩溃。
  const questions = useMemo(() => (Array.isArray(request.questions) ? request.questions : []), [request.questions])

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
      const m = new Map(prev)
      m.set(qIdx, new Set([label]))
      return m
    })
    setCustomEnabled(prev => {
      const m = new Map(prev)
      m.set(qIdx, false)
      return m
    })
  }, [])

  const selectCustom = useCallback((qIdx: number) => {
    setAnswers(prev => {
      const m = new Map(prev)
      m.set(qIdx, new Set())
      return m
    })
    setCustomEnabled(prev => {
      const m = new Map(prev)
      m.set(qIdx, true)
      return m
    })
  }, [])

  const toggleOption = useCallback((qIdx: number, label: string) => {
    setAnswers(prev => {
      const m = new Map(prev)
      const s = new Set(prev.get(qIdx) || [])
      if (s.has(label)) s.delete(label)
      else s.add(label)
      m.set(qIdx, s)
      return m
    })
  }, [])

  const toggleCustom = useCallback((qIdx: number) => {
    setCustomEnabled(prev => {
      const m = new Map(prev)
      m.set(qIdx, !prev.get(qIdx))
      return m
    })
  }, [])

  const updateCustomValue = useCallback((qIdx: number, value: string) => {
    setCustomValues(prev => {
      const m = new Map(prev)
      m.set(qIdx, value)
      return m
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
    onReply(request.id, result)
  }, [request, questions, answers, customEnabled, customValues, onReply])

  const handleAutoSelect = useCallback(() => {
    if (canAutoSelect(request)) {
      onReply(request.id, buildAutoSelectAnswers(request))
    }
  }, [request, onReply])

  const autoSelectRemaining = useQuestionAutoSelect(request.id, handleAutoSelect, !isReplying && canAutoSelect(request))

  const canSubmit =
    questions.length > 0 &&
    questions.some((q, idx) => {
      const selected = answers.get(idx)
      const isCustom = customEnabled.get(idx)
      const customValue = customValues.get(idx)?.trim()
      if (q.multiple) {
        return (selected && selected.size > 0) || (isCustom && !!customValue && q.custom !== false)
      }
      return (selected && selected.size > 0) || (isCustom && !!customValue)
    })

  const totalQuestions = questions.length
  const isPaged = totalQuestions > 1
  const [page, setPage] = useState(0)
  const safePage = Math.min(page, Math.max(0, totalQuestions - 1))
  const answeredCount = questions.reduce((acc, _q, idx) => {
    const selected = answers.get(idx) || new Set()
    const isCustom = customEnabled.get(idx)
    const customValue = customValues.get(idx)?.trim()
    return acc + (selected.size > 0 || (isCustom && !!customValue) ? 1 : 0)
  }, 0)
  const isLastPage = safePage >= totalQuestions - 1
  const goPrev = useCallback(() => setPage(p => Math.max(0, p - 1)), [])
  const goNext = useCallback(() => setPage(p => Math.min(totalQuestions - 1, p + 1)), [totalQuestions])

  // 键盘快捷键：和主输入框一致的 send keybinding 翻页/提交，Escape 跳过
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
      if (e.key === 'Escape' && !isReplying) {
        e.preventDefault()
        onReject(request.id)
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
    [onReject, request.id, canSubmit, isReplying, handleSubmit, isPaged, isLastPage, goNext],
  )

  return (
    <ApprovalCard
      className="border-edge-muted/95 shadow-raised transition-[border-color,box-shadow] duration-200 focus-within:border-accent-main-100/60 focus-within:shadow-[var(--elevation-raised),0_0_0_1px_hsl(var(--accent-main-100)/0.16)]"
      header={
        <>
          <QuestionIcon size={15} className="shrink-0 text-info-100" />
          <span className="font-medium text-text-200">{t('chat:questionDialog.title')}</span>
          {isPaged && (
            <span className="ml-auto flex items-center gap-2">
              <span className="tabular-nums text-ui-xs text-text-400">
                {t('chat:questionDialog.pageOf', { current: safePage + 1, total: totalQuestions })}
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
                      aria-label={t('chat:questionDialog.pageOf', { current: idx + 1, total: totalQuestions })}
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
            </span>
          )}
        </>
      }
      footer={
        <>
          {isPaged && (
            <Button variant="outline" size="md" onClick={goPrev} disabled={safePage === 0 || isReplying}>
              {t('common:previous')}
            </Button>
          )}
          {isPaged && !isLastPage ? (
            <Button variant="primary" size="md" onClick={goNext} disabled={isReplying}>
              {t('common:next')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              onClick={handleSubmit}
              disabled={!canSubmit || isReplying}
              data-haptic="medium"
            >
              {t('common:submit')}
            </Button>
          )}
          <Button
            variant="ghost"
            size="md"
            onClick={() => onReject(request.id)}
            disabled={isReplying}
            data-haptic="strong"
          >
            {t('common:skip')}
          </Button>
          {autoSelectRemaining !== null && (
            <span className="ml-auto inline-flex items-center gap-1 tabular-nums text-ui-xs text-text-400">
              <TimerIcon size={12} className="shrink-0" />
              {t('chat:questionDialog.autoSelectIn', { seconds: autoSelectRemaining })}
            </span>
          )}
          {isPaged && (
            <span className={`${autoSelectRemaining === null ? 'ml-auto' : ''} tabular-nums text-ui-xs text-text-400`}>
              {t('chat:questionDialog.answeredCount', { done: answeredCount, total: totalQuestions })}
            </span>
          )}
        </>
      }
    >
      <div className="space-y-3" onKeyDown={handleKeyDown}>
        {(isPaged ? [questions[safePage]] : questions).map((question, i) => {
          const qIdx = isPaged ? safePage : i
          return (
            <InlineQuestionItem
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
    </ApprovalCard>
  )
})

// ============================================
// InlineQuestionItem
// ============================================

interface InlineQuestionItemProps {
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

function InlineQuestionItem({
  question,
  selected,
  isCustomEnabled,
  customValue,
  onSelectOption,
  onSelectCustom,
  onToggleOption,
  onToggleCustom,
  onCustomValueChange,
}: InlineQuestionItemProps) {
  const { t } = useTranslation('chat')
  const isMultiple = question.multiple || false
  const allowCustom = question.custom !== false
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { targetProps, feedback } = useOptionCopy(question)

  useEffect(() => {
    if (isCustomEnabled && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [isCustomEnabled])

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 100)}px`
    }
  }, [])

  const trimmedHeader = question.header?.trim() ?? ''
  const trimmedQuestion = question.question.trim()
  const showHeader = trimmedHeader.length > 0 && trimmedHeader.toLowerCase() !== trimmedQuestion.toLowerCase()

  return (
    <div className="space-y-3 py-0.5" {...targetProps}>
      {/* 问题文字：header 与 question 同文时去重，避免两行重复标题 */}
      <div>
        {showHeader && (
          <div className="mb-1 text-ui-xs font-medium tracking-wide text-text-400">{trimmedHeader}</div>
        )}
        <div className="text-ui-base font-medium leading-relaxed text-text-100">{question.question}</div>
      </div>

      {/* 选项 — 带明确边框与选态高光的胶囊按钮 */}
      <div className="flex flex-wrap gap-2">
        {question.options.map((option, idx) => {
          const isSelected = selected.has(option.label)
          return (
            <NativeTooltip key={idx}>
              <button
                key={idx}
                type="button"
                data-question-option
                data-option-index={idx}
                onClick={() => (isMultiple ? onToggleOption(option.label) : onSelectOption(option.label))}
                title={option.description}
                aria-pressed={isSelected}
                className={`inline-flex min-h-8 items-center rounded-lg border px-3 py-1.5 text-ui-sm leading-5 transition-[background-color,border-color,color,box-shadow] duration-150 ${
                  isSelected
                    ? 'border-accent-main-100/70 bg-accent-main-100/14 text-text-100 shadow-inset-highlight'
                    : 'border-edge-muted/90 bg-tint text-text-200 hover:border-edge-strong/80 hover:bg-hover/80'
                }`}
              >
                <span className="inline-flex min-w-0 items-start gap-2">
                  {isMultiple && (
                    <span className="inline-flex h-5 w-3.5 shrink-0 items-center justify-center">
                      <span
                        className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors ${
                          isSelected ? 'border-accent-main-100 bg-accent-main-100 text-oncolor-100' : 'border-edge-strong'
                        }`}
                      >
                        {isSelected && <CheckIcon size={10} className="shrink-0" />}
                      </span>
                    </span>
                  )}
                  <span className="min-w-0 whitespace-normal break-words text-left">{option.label}</span>
                </span>
              </button>
            </NativeTooltip>
          )
        })}
      </div>

      {/* 自定义输入 — 内凹边框质感，聚焦时强调色描边与柔和外环 */}
      {allowCustom && (
        <div
          onClick={() => {
            if (!isCustomEnabled) {
              if (isMultiple) onToggleCustom()
              else onSelectCustom()
            }
          }}
          data-haptic="light"
          className={`flex min-h-9 items-start gap-2 rounded-lg border px-3 py-2 transition-[background-color,border-color,box-shadow] duration-150 ${
            isCustomEnabled
              ? 'border-accent-main-100/65 bg-bg-000/80 ring-2 ring-accent-main-100/15'
              : 'border-edge-muted/85 bg-bg-000/45 hover:border-edge hover:bg-bg-000/65'
          }`}
        >
          {isMultiple && (
            <span className="inline-flex h-5 w-3.5 shrink-0 items-center justify-center">
              <span
                className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors ${
                  isCustomEnabled ? 'border-accent-main-100 bg-accent-main-100 text-oncolor-100' : 'border-edge-strong'
                }`}
              >
                {isCustomEnabled && <CheckIcon size={10} className="shrink-0" />}
              </span>
            </span>
          )}
          <textarea
            ref={textareaRef}
            value={customValue}
            onChange={e => {
              onCustomValueChange(e.target.value)
              adjustHeight()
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
            className="min-h-5 flex-1 resize-none bg-transparent py-0 text-ui-sm leading-5 text-text-100 placeholder:text-text-500 focus:outline-none"
          />
        </div>
      )}
      <OptionCopyFeedback feedback={feedback} />
    </div>
  )
}
