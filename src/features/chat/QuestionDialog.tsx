import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { QuestionIcon, CheckIcon, ReturnIcon, ChevronDownIcon, TimerIcon } from '../../components/Icons'
import { NativeTooltip } from '../../components/ui'
import type { ApiQuestionRequest, ApiQuestionInfo, QuestionAnswer } from '../../api'
import { usePresence } from '../../hooks'
import { useChatViewport } from './chatViewport'
import { chatContentMaxWidthStyle } from './contentWidth'
import { keybindingStore, matchesKeybinding } from '../../store/keybindingStore'
import { useQuestionAutoSelect } from '../../hooks/useQuestionAutoSelect'
import { buildAutoSelectAnswers, canAutoSelect } from '../../utils/questionAutoSelect'

interface QuestionDialogProps {
  request: ApiQuestionRequest
  onReply: (answers: QuestionAnswer[]) => void
  onReject: () => void
  queueLength?: number
  isReplying?: boolean
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
}

export function QuestionDialog({
  request,
  onReply,
  onReject,
  queueLength = 1,
  isReplying = false,
  collapsed = false,
  onCollapsedChange,
}: QuestionDialogProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { presentation } = useChatViewport()
  const isCompact = presentation.isCompact
  // 兜底：任何来源的请求都必须带 questions 数组（v2 表单已由事件层转成 questions）。
  const questions = useMemo(() => (Array.isArray(request.questions) ? request.questions : []), [request.questions])
  // 每个问题选中的选项 labels
  const [answers, setAnswers] = useState<Map<number, Set<string>>>(() => {
    const map = new Map<number, Set<string>>()
    questions.forEach((_, idx) => map.set(idx, new Set()))
    return map
  })

  // 每个问题是否启用了自定义输入
  const [customEnabled, setCustomEnabled] = useState<Map<number, boolean>>(() => {
    const map = new Map<number, boolean>()
    questions.forEach((_, idx) => map.set(idx, false))
    return map
  })

  // 每个问题的自定义输入值
  const [customValues, setCustomValues] = useState<Map<number, string>>(() => {
    const map = new Map<number, string>()
    questions.forEach((_, idx) => map.set(idx, ''))
    return map
  })

  // 单选：选择一个选项
  const selectOption = useCallback((qIdx: number, label: string) => {
    setAnswers(prev => {
      const newMap = new Map(prev)
      newMap.set(qIdx, new Set([label]))
      return newMap
    })
    // 取消自定义
    setCustomEnabled(prev => {
      const newMap = new Map(prev)
      newMap.set(qIdx, false)
      return newMap
    })
  }, [])

  // 单选：选择自定义
  const selectCustom = useCallback((qIdx: number) => {
    setAnswers(prev => {
      const newMap = new Map(prev)
      newMap.set(qIdx, new Set())
      return newMap
    })
    setCustomEnabled(prev => {
      const newMap = new Map(prev)
      newMap.set(qIdx, true)
      return newMap
    })
  }, [])

  // 多选：toggle 选项
  const toggleOption = useCallback((qIdx: number, label: string) => {
    setAnswers(prev => {
      const newMap = new Map(prev)
      const current = new Set(prev.get(qIdx) || [])
      if (current.has(label)) {
        current.delete(label)
      } else {
        current.add(label)
      }
      newMap.set(qIdx, current)
      return newMap
    })
  }, [])

  // 多选：toggle 自定义启用状态
  const toggleCustom = useCallback((qIdx: number) => {
    setCustomEnabled(prev => {
      const newMap = new Map(prev)
      newMap.set(qIdx, !prev.get(qIdx))
      return newMap
    })
  }, [])

  // 更新自定义输入值
  const updateCustomValue = useCallback((qIdx: number, value: string) => {
    setCustomValues(prev => {
      const newMap = new Map(prev)
      newMap.set(qIdx, value)
      return newMap
    })
  }, [])

  // 提交
  const handleSubmit = useCallback(() => {
    const result: QuestionAnswer[] = questions.map((q, idx) => {
      const selected = Array.from(answers.get(idx) || [])
      const isCustomEnabled = customEnabled.get(idx)
      const customValue = customValues.get(idx)?.trim()

      if (q.multiple) {
        // 多选：合并选中的选项 + 启用的自定义值
        if (isCustomEnabled && customValue && q.custom !== false) {
          return [...selected, customValue]
        }
        return selected
      } else {
        // 单选：要么是选中的选项，要么是自定义值
        if (isCustomEnabled && customValue) {
          return [customValue]
        }
        return selected
      }
    })
    onReply(result)
  }, [questions, answers, customEnabled, customValues, onReply])

  // 检查能否提交
  const canSubmit = questions.every((q, idx) => {
    const selected = answers.get(idx) || new Set()
    const isCustomEnabled = customEnabled.get(idx)
    const customValue = customValues.get(idx)?.trim()

    if (q.multiple) {
      // 多选：有选项或（启用自定义且有值）
      return selected.size > 0 || (isCustomEnabled && customValue)
    } else {
      // 单选：有选项，或（选了自定义且有值）
      return selected.size > 0 || (isCustomEnabled && customValue)
    }
  })

  const handleAutoSelect = useCallback(() => {
    if (canAutoSelect(request)) {
      onReply(buildAutoSelectAnswers(request))
    } else {
      onReject()
    }
  }, [request, onReply, onReject])

  const autoSelectRemaining = useQuestionAutoSelect(request.id, handleAutoSelect, !isReplying)

  // 键盘快捷键：和主输入框一致的 send keybinding 提交，Escape 跳过
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Escape → 跳过
      if (e.key === 'Escape') {
        e.preventDefault()
        onReject()
        return
      }
      // send keybinding → 提交（仅在可提交时）
      const sendKey = keybindingStore.getKey('sendMessage')
      if (sendKey && matchesKeybinding(e.nativeEvent, sendKey)) {
        e.preventDefault()
        if (canSubmit && !isReplying) {
          handleSubmit()
        }
      }
    },
    [onReject, canSubmit, isReplying, handleSubmit],
  )

  // 弹出/收起动画
  const { shouldRender, ref: animRef } = usePresence<HTMLDivElement>(!collapsed, {
    from: { opacity: 0, transform: 'translateY(16px)' },
    to: { opacity: 1, transform: 'translateY(0px)' },
    duration: 0.2,
  })

  if (!shouldRender) return null

  return (
    <div ref={animRef} className="absolute bottom-0 left-0 right-0 z-[10]" onKeyDown={handleKeyDown}>
      <div
        className="mx-auto pointer-events-auto chat-content-width-transition pb-2"
        style={{
          ...chatContentMaxWidthStyle,
          paddingLeft: isCompact ? 6 : 14,
          paddingRight: isCompact ? 6 : 14,
          paddingBottom: 'max(8px, var(--safe-area-inset-bottom, 8px))',
        }}
      >
        <div className="border border-edge-strong rounded-xl shadow-float bg-bg-100 overflow-hidden">
          <div className="bg-bg-000 rounded-t-xl">
            {/* Header */}
            <div className="flex items-center justify-between py-3 px-4">
              <div className="flex items-center gap-2">
                <div className="flex items-center justify-center text-text-100 w-5 h-5">
                  <QuestionIcon />
                </div>
                <h3 className="text-ui-base leading-none font-medium text-text-100">{t('questionDialog.title')}</h3>
                {queueLength > 1 && (
                  <span className="text-ui-caption text-text-400 bg-bg-200 px-1.5 py-0.5 rounded">
                    {t('questionDialog.moreCount', { count: queueLength - 1 })}
                  </span>
                )}
                {autoSelectRemaining !== null && (
                  <span className="inline-flex items-center gap-1 tabular-nums text-ui-caption text-text-400">
                    <TimerIcon size={13} className="shrink-0" />
                    {t('questionDialog.autoSelectIn', { seconds: autoSelectRemaining })}
                  </span>
                )}
              </div>
              <NativeTooltip>
                <button
                  type="button"
                  onClick={() => onCollapsedChange?.(true)}
                  className="p-1 rounded-md text-text-400 hover:text-text-200 hover:bg-hover transition-colors"
                  title={t('questionDialog.minimize')}
                  aria-label={t('questionDialog.minimize')}
                >
                  <ChevronDownIcon size={16} />
                </button>
              </NativeTooltip>
            </div>

            <div className="border-t border-edge-strong" />

            {/* Questions */}
            <div className="px-4 py-3 space-y-5 max-h-[50vh] overflow-y-auto custom-scrollbar">
              {questions.map((question, qIdx) => (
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
              ))}
            </div>

            {/* Actions */}
            <div className="px-3 py-3 space-y-[6px]">
              <button
                onClick={handleSubmit}
                disabled={!canSubmit || isReplying}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md bg-primary text-primary-foreground shadow-[inset_0_1px_0_hsl(var(--always-white)/0.14),0_1px_2px_hsl(var(--always-black)/0.18)] hover:bg-primary/90 active:bg-primary/80 transition-colors font-medium text-ui-base disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{isReplying ? t('common:sending') : t('common:submit')}</span>
                {!isReplying && <ReturnIcon />}
              </button>

              <button
                onClick={onReject}
                disabled={isReplying}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md text-text-300 hover:bg-hover active:bg-selected transition-colors text-ui-base disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{t('common:skip')}</span>
                <span className="text-ui-caption text-text-500">{t('common:esc')}</span>
              </button>
            </div>
          </div>
        </div>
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
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // 自动调整 textarea 高度
  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current
    if (textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`
    }
  }, [])

  // 单选模式下，选中自定义时自动聚焦
  useEffect(() => {
    if (!isMultiple && isCustomEnabled && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [isMultiple, isCustomEnabled])

  // 多选模式下，启用自定义时自动聚焦
  useEffect(() => {
    if (isMultiple && isCustomEnabled && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [isMultiple, isCustomEnabled])

  return (
    <div className="space-y-2.5">
      {/* Question text */}
      <div>
        <p className="text-ui-caption text-text-400 mb-0.5">{question.header}</p>
        <p className="text-ui-base text-text-100">{question.question}</p>
      </div>

      {/* Options */}
      <div className="space-y-1.5">
        {question.options.map((option, idx) => {
          const isSelected = selected.has(option.label)

          return (
            <button
              key={idx}
              onClick={() => (isMultiple ? onToggleOption(option.label) : onSelectOption(option.label))}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border transition-colors text-left ${
                isSelected ? 'border-text-100 bg-bg-200' : 'border-edge hover:bg-hover'
              }`}
            >
              <Indicator type={isMultiple ? 'checkbox' : 'radio'} checked={isSelected} />

              <div className="flex-1 min-w-0">
                <span className="text-ui-base text-text-100">{option.label}</span>
                {option.description && <p className="text-ui-caption text-text-400 mt-0.5">{option.description}</p>}
              </div>
            </button>
          )
        })}

        {/* Custom option */}
        {allowCustom && (
          <div
            onClick={() => (isMultiple ? onToggleCustom() : onSelectCustom())}
            data-haptic="light"
            className={`w-full flex items-start gap-3 px-3 py-2.5 rounded-lg border transition-colors cursor-pointer ${
              isCustomEnabled ? 'border-text-100 bg-bg-200' : 'border-edge hover:bg-hover active:bg-selected'
            }`}
          >
            <div className="pt-0.5">
              <Indicator type={isMultiple ? 'checkbox' : 'radio'} checked={isCustomEnabled} />
            </div>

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
              className="flex-1 bg-transparent text-ui-base text-text-100 placeholder:text-text-500 focus:outline-none resize-none min-h-[20px]"
            />
          </div>
        )}
      </div>
    </div>
  )
}

// Radio / Checkbox indicator
function Indicator({ type, checked }: { type: 'radio' | 'checkbox'; checked: boolean }) {
  const baseClass = `flex-shrink-0 w-[18px] h-[18px] border-2 flex items-center justify-center transition-colors`
  const shapeClass = type === 'radio' ? 'rounded-full' : 'rounded'
  const stateClass = checked ? 'border-text-100 bg-text-100 text-bg-000' : 'border-edge-strong'

  return <span className={`${baseClass} ${shapeClass} ${stateClass}`}>{checked && <CheckIcon />}</span>
}
