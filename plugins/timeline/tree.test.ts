import { describe, expect, it } from 'vitest'
import { createTree, leafTasks, patchTasks, recordHistory, TreeError, unfinishedTopLevel } from './tree.ts'
import { LIMITS } from './types.ts'
import type { Task, TaskPatch } from './types.ts'

const AT = 1_700_000_000_000

function base(id: string, parent: string | null = null, extra: Partial<Task> = {}): Task {
  return {
    id,
    parent,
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
    createdAt: AT,
    updatedAt: AT,
    history: [],
    ...extra,
  }
}

function patch(id: string, extra: Partial<TaskPatch> = {}): TaskPatch {
  return { id, ...extra }
}

describe('patchTasks 基础', () => {
  it('新增任务只填 title 即可', () => {
    const next = patchTasks([], [patch('a', { title: 'Design' })], AT)
    expect(next).toHaveLength(1)
    expect(next[0]).toMatchObject({ id: 'a', title: 'Design', status: 'pending', done: [0, 1] })
  })

  it('新任务缺少 title 时报错', () => {
    expect(() => patchTasks([], [patch('a')], AT)).toThrow(TreeError)
  })

  it('空补丁数组被拒绝', () => {
    expect(() => patchTasks([], [], AT)).toThrow(/non-empty/)
  })

  it('同一批次重复 id 被拒绝', () => {
    expect(() => patchTasks([], [patch('a', { title: 'A' }), patch('a', { title: 'B' })], AT)).toThrow(/Duplicate/)
  })

  it('父级不存在时报错', () => {
    expect(() => patchTasks([], [patch('a', { title: 'A', parent: 'missing' })], AT)).toThrow(/Unknown parent/)
  })

  it('父级和子级同批次可以创建', () => {
    const next = patchTasks([], [patch('p', { title: 'P' }), patch('c', { title: 'C', parent: 'p' })], AT)
    expect(next.find(task => task.id === 'c')?.parent).toBe('p')
  })
})

describe('patchTasks 环检测', () => {
  it('自引用被拒绝', () => {
    const previous = [base('a'), base('b', 'a')]
    expect(() => patchTasks(previous, [patch('a', { parent: 'b', note: 'move' })], AT)).toThrow(/cycle/)
  })

  it('三节点成环被拒绝', () => {
    const previous = [base('a'), base('b', 'a'), base('c', 'b')]
    expect(() => patchTasks(previous, [patch('a', { parent: 'c', note: 'move' })], AT)).toThrow(/cycle/)
  })

  it('把子孙挂到祖先下不构成环', () => {
    const previous = [base('a'), base('b', 'a'), base('c', 'b')]
    const next = patchTasks(previous, [patch('c', { parent: 'a', note: 'move up' })], AT)
    expect(next.find(task => task.id === 'c')?.parent).toBe('a')
  })
})

describe('patchTasks note 强制', () => {
  it('更新 status 时缺少 note 报错', () => {
    const previous = [base('a')]
    expect(() => patchTasks(previous, [patch('a', { status: 'active' })], AT)).toThrow(/needs a note/)
  })

  it('更新 status 且带 note 通过', () => {
    const previous = [base('a')]
    const next = patchTasks(previous, [patch('a', { status: 'active', note: 'started' })], AT)
    expect(next[0].status).toBe('active')
  })

  it('更新 done 时缺少 note 报错', () => {
    const previous = [base('a')]
    expect(() => patchTasks(previous, [patch('a', { done: [1, 2] })], AT)).toThrow(/needs a note/)
  })

  it('更新 parent 时缺少 note 报错', () => {
    const previous = [base('p'), base('a')]
    expect(() => patchTasks(previous, [patch('a', { parent: 'p' })], AT)).toThrow(/needs a note/)
  })

  it('更新 timeShare 时缺少 note 报错', () => {
    const previous = [base('a')]
    expect(() => patchTasks(previous, [patch('a', { timeShare: 3 })], AT)).toThrow(/needs a note/)
  })

  it('进入 blocked 需要 note', () => {
    const previous = [base('a', null, { status: 'active' })]
    expect(() => patchTasks(previous, [patch('a', { status: 'blocked' })], AT)).toThrow(/needs a note/)
  })

  it('retired 任务恢复必须显式给 status', () => {
    const previous = [base('a', null, { status: 'retired' })]
    expect(() => patchTasks(previous, [patch('a', { note: 'try restore' })], AT)).toThrow(/explicit status/)
  })
})

describe('patchTasks 状态推导', () => {
  it('done 达到总量自动推导为 done', () => {
    const next = patchTasks([], [patch('a', { title: 'A', done: [2, 2] })], AT)
    expect(next[0].status).toBe('done')
  })

  it('部分完成自动推导为 active', () => {
    const next = patchTasks([], [patch('a', { title: 'A', done: [1, 3] })], AT)
    expect(next[0].status).toBe('active')
  })

  it('pending 不允许有已完成单位', () => {
    expect(() => patchTasks([], [patch('a', { title: 'A', status: 'pending', done: [1, 2] })], AT)).toThrow(
      /cannot have completed units/,
    )
  })

  it('done 任务的 remaining 归零', () => {
    const next = patchTasks([], [patch('a', { title: 'A', done: [1, 1] })], AT)
    expect(next[0].remaining).toBe(0)
  })

  it('done 任务不接受非零 remaining', () => {
    expect(() => patchTasks([], [patch('a', { title: 'A', status: 'done', remaining: 5 })], AT)).toThrow(
      /no remaining work/,
    )
  })

  it('completed 超过 total 被拒绝', () => {
    expect(() => patchTasks([], [patch('a', { title: 'A', done: [3, 2] })], AT)).toThrow(/cannot exceed/)
  })
})

describe('patchTasks subtree 退休', () => {
  it('subtree retired 连带子孙', () => {
    const previous = [
      base('p', null, { status: 'active' }),
      base('c1', 'p', { status: 'done' }),
      base('c2', 'c1'),
    ]
    const next = patchTasks(previous, [patch('p', { status: 'retired', subtree: true, note: 'drop' })], AT)
    expect(next.every(task => task.status === 'retired')).toBe(true)
  })

  it('subtree 不带 retired 被拒绝', () => {
    const previous = [base('p')]
    expect(() => patchTasks(previous, [patch('p', { subtree: true, note: 'x' })], AT)).toThrow(/requires status/)
  })
})

describe('patchTasks 上限', () => {
  it('超出单树任务数上限被拒绝', () => {
    const many: TaskPatch[] = []
    for (let index = 0; index < LIMITS.treeTasks + 1; index++) {
      many.push(patch(`t${index}`, { title: `T${index}` }))
    }
    expect(() => patchTasks([], many, AT)).toThrow()
  })

  it('超出单批补丁上限被拒绝', () => {
    const many: TaskPatch[] = []
    for (let index = 0; index < LIMITS.batchPatches + 1; index++) {
      many.push(patch(`t${index}`, { title: `T${index}` }))
    }
    expect(() => patchTasks([], many, AT)).toThrow(/At most 32/)
  })
})

describe('recordHistory', () => {
  it('内容变化时追加修订', () => {
    const previous = [base('a')]
    const next = [{ ...previous[0], status: 'active' as const, note: 'started' }]
    const result = recordHistory(previous, next, AT)
    expect(result[0].history).toHaveLength(1)
    expect(result[0].history[0]).toMatchObject({ status: 'active', note: 'started', previousProgress: 0 })
  })

  it('内容未变时不追加', () => {
    const previous = [base('a')]
    const result = recordHistory(previous, [...previous], AT)
    expect(result[0].history).toHaveLength(0)
  })

  it('历史长度受上限约束', () => {
    let tasks = [base('a')]
    for (let index = 0; index < LIMITS.historyLength + 10; index++) {
      const next = [{ ...tasks[0], note: `note ${index}`, updatedAt: AT + index }]
      tasks = recordHistory(tasks, next, AT + index)
    }
    expect(tasks[0].history).toHaveLength(LIMITS.historyLength)
  })
})

describe('createTree', () => {
  it('标题必填', () => {
    expect(() => createTree({ id: 't', sessionID: 's', title: '  ', description: '', at: AT })).toThrow()
  })

  it('标题超长被拒绝', () => {
    expect(() =>
      createTree({ id: 't', sessionID: 's', title: 'x'.repeat(LIMITS.treeTitleLength + 1), description: '', at: AT }),
    ).toThrow()
  })
})

describe('leafTasks 与 unfinishedTopLevel', () => {
  it('叶子任务排除有子节点的', () => {
    const tasks = [base('p'), base('c', 'p')]
    expect(leafTasks(tasks).map(task => task.id)).toEqual(['c'])
  })

  it('retired 不计入叶子', () => {
    const tasks = [base('a', null, { status: 'retired' })]
    expect(leafTasks(tasks)).toHaveLength(0)
  })

  it('未完成顶层按优先级排序并截断', () => {
    const tasks = [
      base('a', null, { priority: 'P3' }),
      base('b', null, { priority: 'P0' }),
      base('c', null, { priority: 'P1' }),
      base('d', null, { status: 'done' }),
    ]
    expect(unfinishedTopLevel(tasks).map(task => task.id)).toEqual(['b', 'c', 'a'])
  })
})
