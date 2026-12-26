import { describe, expect, it } from 'vitest'
import {
  PLANNING_PROMPT,
  REMINDER_TEMPLATE,
  hasStartedWork,
  pendingWrapUpTasks,
  renderContextSummary,
  renderIdleNudge,
  renderReminder,
} from './prompts.ts'
import type { Task, Tree } from './types.ts'

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    parent: null,
    title: id,
    description: '',
    status: 'pending',
    done: [0, 1],
    timeShare: 1,
    remaining: null,
    mode: 'serial',
    note: '',
    details: '',
    priority: null,
    createdAt: 1,
    updatedAt: 1,
    history: [],
    ...extra,
  }
}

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

describe('pendingWrapUpTasks', () => {
  it('returns active and pending leaves only', () => {
    const tasks = [
      task('group', { status: 'active' }),
      task('a', { parent: 'group', status: 'done', done: [1, 1] }),
      task('b', { parent: 'group', status: 'active' }),
      task('c', { status: 'pending' }),
      task('paused', { status: 'paused' }),
      task('blocked', { status: 'blocked' }),
      task('retired', { status: 'retired' }),
    ]
    expect(pendingWrapUpTasks(tasks).map(item => item.id)).toEqual(['b', 'c'])
  })
})

describe('hasStartedWork', () => {
  it('is false for a fresh all-pending tree and true once any task started', () => {
    expect(hasStartedWork([task('a', { status: 'pending' }), task('b', { status: 'pending' })])).toBe(false)
    expect(hasStartedWork([task('a', { status: 'done' })])).toBe(true)
    expect(hasStartedWork([task('a', { status: 'active' })])).toBe(true)
    expect(hasStartedWork([task('a', { status: 'pending', done: [1, 3] })])).toBe(true)
    expect(hasStartedWork([task('a', { status: 'retired', done: [1, 1] })])).toBe(false)
  })
})

describe('renderIdleNudge', () => {
  it('lists unfinished tasks and asks for reconciliation', () => {
    const text = renderIdleNudge(tree({ title: 'Release' }), [
      task('build', { title: 'Build', status: 'active', done: [0, 1] }),
    ])
    expect(text).toContain('task tree "Release"')
    expect(text).toContain('[build] Build (active, 0/1)')
    expect(text).toContain('timeline_plan')
  })
})

describe('renderReminder', () => {
  it('fills the step count into the reminder template', () => {
    expect(renderReminder(8)).toBe(REMINDER_TEMPLATE.replace('{steps}', '8'))
  })
})
