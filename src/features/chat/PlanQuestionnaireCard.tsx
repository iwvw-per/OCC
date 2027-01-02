import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui'
import { MarkdownRenderer } from '../../components/MarkdownRenderer'
import { FileIcon } from '../../components/Icons'
import type { ApiQuestionRequest, QuestionAnswer } from '../../api'
import {
  buildPlanQuestionnaireAnswers,
  extractMcodePlanQuestionnaire,
} from './planQuestionnaire'

interface PlanQuestionnaireCardProps {
  request: ApiQuestionRequest
  onReply: (requestId: string, answers: QuestionAnswer[]) => void
  onReject?: (requestId: string) => void
  isReplying: boolean
  variant?: 'inline' | 'dialog'
}

export function PlanQuestionnaireCard({
  request,
  onReply,
  isReplying,
  variant = 'inline',
}: PlanQuestionnaireCardProps) {
  const { t } = useTranslation('chat')
  const meta = extractMcodePlanQuestionnaire(request)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  if (!meta) return null

  const totalQuestions = Array.isArray(request.questions) ? request.questions.length : 1
  const submit = (values: string[]) => {
    if (isReplying) return
    onReply(request.id, buildPlanQuestionnaireAnswers(totalQuestions, meta.stepIndex, values))
  }

  const available = (id: string) => meta.optionIds.length === 0 || meta.optionIds.includes(id)
  const canConfirm = meta.kind === 'entry' && available('confirm')
  const canDecline = meta.kind === 'entry' && available('decline')
  const feedbackText = feedback.trim()

  return (
    <div
      data-testid="plan-questionnaire-card"
      data-plan-kind={meta.kind}
      className={
        variant === 'dialog'
          ? 'pointer-events-auto w-full min-w-0 rounded-composer-dock border border-edge-muted/90 bg-bg-000/85 px-4 py-3 shadow-inset-raised overflow-hidden'
          : 'rounded-xl border border-edge-muted/90 bg-bg-000/85 px-4 py-3 shadow-raised'
      }
    >
      <div className="flex items-center gap-2 pb-2">
        <FileIcon size={14} className="shrink-0 text-accent-main-100" />
        <h3 className="min-w-0 flex-1 truncate text-ui-caption font-medium text-text-200">
          {meta.kind === 'review'
            ? t('planQuestionnaire.reviewTitle', { defaultValue: 'Plan Review' })
            : t('planQuestionnaire.entryTitle', { defaultValue: 'Plan Mode' })}
        </h3>
        {meta.kind === 'review' && meta.path ? (
          <span className="max-w-[50%] truncate font-mono text-ui-xs text-text-500" title={meta.path}>
            {meta.path}
          </span>
        ) : null}
      </div>

      {meta.kind === 'review' ? (
        <>
          {meta.markdown ? (
            <div className="max-h-80 overflow-y-auto rounded-lg border border-edge-muted/60 bg-bg-100/60 px-3 py-2" data-testid="plan-review-markdown">
              <MarkdownRenderer content={meta.markdown} />
            </div>
          ) : (
            <div className="rounded-lg border border-edge-muted/60 bg-bg-100/60 px-3 py-2 text-ui-caption text-text-400">
              {t('planQuestionnaire.emptyPlan', { defaultValue: '计划内容为空，请直接选择是否继续。' })}
            </div>
          )}
          {meta.prompt ? <div className="mt-2 text-ui-caption text-text-400">{meta.prompt}</div> : null}
          {feedbackOpen ? (
            <div className="mt-2 flex flex-col gap-2">
              <textarea
                className="min-h-20 w-full rounded-lg border border-edge-muted/80 bg-bg-100/60 px-2.5 py-2 text-ui-caption text-text-100 outline-none focus-visible:border-edge-strong"
                value={feedback}
                disabled={isReplying}
                placeholder={t('planQuestionnaire.feedbackPlaceholder', { defaultValue: '说明需要如何修改计划…' })}
                onChange={event => setFeedback(event.target.value)}
                data-testid="plan-review-feedback"
              />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" disabled={isReplying} onClick={() => setFeedbackOpen(false)}>
                  {t('planQuestionnaire.cancel', { defaultValue: '取消' })}
                </Button>
                <Button size="sm" disabled={isReplying || !feedbackText} onClick={() => submit([feedbackText])}>
                  {t('planQuestionnaire.sendFeedback', { defaultValue: '发送反馈' })}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={isReplying} onClick={() => setFeedbackOpen(true)}>
                {t('planQuestionnaire.addFeedback', { defaultValue: '补充反馈' })}
              </Button>
              <Button size="sm" variant="secondary" disabled={isReplying} onClick={() => submit([])}>
                {t('planQuestionnaire.skip', { defaultValue: '暂时跳过' })}
              </Button>
              <Button size="sm" disabled={isReplying || !available('approve')} onClick={() => submit(['approve'])}>
                {t('planQuestionnaire.approve', { defaultValue: '批准并开始实现' })}
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="text-ui-base leading-relaxed text-text-100">
            {meta.prompt || t('planQuestionnaire.entryPrompt', { defaultValue: '进入计划模式并先给出实现计划？' })}
          </div>
          <div className="mt-3 flex justify-end gap-2">
            {canDecline ? (
              <Button size="sm" variant="secondary" disabled={isReplying} onClick={() => submit(['decline'])}>
                {t('planQuestionnaire.decline', { defaultValue: '保持默认模式' })}
              </Button>
            ) : null}
            {canConfirm ? (
              <Button size="sm" disabled={isReplying} onClick={() => submit(['confirm'])}>
                {t('planQuestionnaire.confirm', { defaultValue: '确认进入计划模式' })}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  )
}
