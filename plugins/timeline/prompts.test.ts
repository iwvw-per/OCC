import { describe, expect, it } from 'vitest'
import { PLANNING_PROMPT, REMINDER_TEMPLATE, renderContextSummary, renderReminder } from './prompts.ts'
import type { Tree } from './types.ts'

function tree(overrides: Partial<Tree> = {}): Tree {
  return {
    id: 'tree-1',
    sessionID: 'ses_1',
    title: 'Plan',
    description: '',
    tasks: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('PLANNING_PROMPT', () => {
  it('treats the task tree as the plan of record and keeps todowrite aligned', () => {
    expect(PLANNING_PROMPT).toContain('plan of record')
    expect(PLANNING_PROMPT).toContain('todowrite')
    expect(PLANNING_PROMPT).toContain('same status as the tree')
  })

  it('requires a wrap-up check before the final reply', () => {
    expect(PLANNING_PROMPT).toContain('Before writing your final reply')
    expect(PLANNING_PROMPT).toContain('Never end a turn with tasks still')
    expect(PLANNING_PROMPT).toContain('Do not send a separate wrap-up message after your final reply')
  })
})

describe('renderContextSummary', () => {
  it('returns an empty string without live tasks', () => {
    expect(renderContextSummary([])).toBe('')
    expect(renderContextSummary([tree()])).toBe('')
  })

  it('lists unfinished tasks with status and progress', () => {
    const summary = renderContextSummary([
      tree({
        tasks: [
          {
            id: 'a',
            parent: null,
            title: 'Root',
            description: '',
            status: 'active',
            done: [1, 3],
            timeShare: 1,
            remaining: null,
            mode: 'serial',
            note: '',
            details: '',
            priority: 'P1',
            createdAt: 1,
            updatedAt: 1,
            history: [],
          },
        ],
      }),
    ])
    expect(summary).toContain('Tree "Plan" (tree-1)')
    expect(summary).toContain('[a] Root · active · 1/3 · P1')
    expect(summary).toContain('Wrap-up: before your final reply')
  })
})

describe('renderReminder', () => {
  it('fills the step count into the reminder template', () => {
    expect(renderReminder(8)).toBe(REMINDER_TEMPLATE.replace('{steps}', '8'))
  })
})
