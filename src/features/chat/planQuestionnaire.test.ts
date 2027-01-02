import { describe, expect, it } from 'vitest'
import { buildPlanQuestionnaireAnswers, extractMcodePlanQuestionnaire } from './planQuestionnaire'

describe('planQuestionnaire', () => {
  it('extracts plan review markdown/path from adapted metadata', () => {
    const meta = extractMcodePlanQuestionnaire({
      title: 'Review implementation plan',
      questions: [{ question: 'Approve this plan?', fieldKey: 'plan-review' }],
      mcodeMode: 'plan',
      mcodePlanReview: { markdown: '# Plan\n- step', path: '/repo/.minimax/plan.md' },
      mcode: { steps: [{ id: 'plan-review', options: [{ id: 'approve' }] }] },
    })
    expect(meta).toMatchObject({
      kind: 'review',
      stepIndex: 0,
      markdown: '# Plan\n- step',
      path: '/repo/.minimax/plan.md',
      optionIds: ['approve'],
    })
  })

  it('extracts plan entry from mcode mode/step id', () => {
    const meta = extractMcodePlanQuestionnaire({
      questions: [{ question: 'Enter Plan Mode?', fieldKey: 'plan-enter' }],
      mcode: {
        mode: 'plan',
        steps: [{ id: 'plan-enter', options: [{ id: 'confirm' }, { id: 'decline' }] }],
      },
    })
    expect(meta).toMatchObject({
      kind: 'entry',
      stepIndex: 0,
      optionIds: ['confirm', 'decline'],
    })
    expect(meta?.prompt).toContain('Enter Plan Mode')
  })

  it('returns null for normal questionnaires and builds answer arrays', () => {
    expect(extractMcodePlanQuestionnaire({ questions: [{ question: 'pick one' }], mcode: { mode: 'ask' } })).toBeNull()
    expect(buildPlanQuestionnaireAnswers(2, 1, ['approve'])).toEqual([[], ['approve']])
  })
})
