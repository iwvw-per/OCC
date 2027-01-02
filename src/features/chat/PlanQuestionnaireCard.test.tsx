import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { PlanQuestionnaireCard } from './PlanQuestionnaireCard'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const baseRequest = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'q1',
    sessionID: 's1',
    questions: [{ question: 'Approve this plan?', fieldKey: 'plan-review', options: [] }],
    mcodeMode: 'plan',
    mcodePlanReview: { markdown: '# Plan\n- ship it', path: '/repo/plan.md' },
    mcode: { steps: [{ id: 'plan-review', options: [{ id: 'approve' }] }] },
    ...overrides,
  }) as never

describe('PlanQuestionnaireCard', () => {
  it('renders plan markdown and submits approve/skip/feedback answers', () => {
    const onReply = vi.fn()
    render(<PlanQuestionnaireCard request={baseRequest()} onReply={onReply} isReplying={false} />)
    expect(screen.getByTestId('plan-review-markdown').textContent).toContain('ship it')
    fireEvent.click(screen.getByText('planQuestionnaire.approve'))
    expect(onReply).toHaveBeenCalledWith('q1', [['approve']])

    onReply.mockReset()
    fireEvent.click(screen.getByText('planQuestionnaire.skip'))
    expect(onReply).toHaveBeenCalledWith('q1', [[]])

    onReply.mockReset()
    fireEvent.click(screen.getByText('planQuestionnaire.addFeedback'))
    fireEvent.change(screen.getByTestId('plan-review-feedback'), { target: { value: 'split step 2' } })
    fireEvent.click(screen.getByText('planQuestionnaire.sendFeedback'))
    expect(onReply).toHaveBeenCalledWith('q1', [['split step 2']])
  })

  it('renders plan entry confirm/decline actions', () => {
    const onReply = vi.fn()
    render(
      <PlanQuestionnaireCard
        request={
          {
            id: 'q2',
            sessionID: 's1',
            questions: [{ question: 'Enter Plan Mode?', fieldKey: 'plan-enter', options: [] }],
            mcodeMode: 'plan',
            mcodePlanEntry: true,
            mcode: { steps: [{ id: 'plan-enter', options: [{ id: 'confirm' }, { id: 'decline' }] }] },
          } as never
        }
        onReply={onReply}
        isReplying={false}
      />,
    )
    fireEvent.click(screen.getByText('planQuestionnaire.confirm'))
    expect(onReply).toHaveBeenCalledWith('q2', [['confirm']])
  })
})
