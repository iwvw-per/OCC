import { describe, expect, it } from 'vitest'
import { countLeaves, formatPercent, measureAll, measureTree } from './progress.ts'
import type { Status, Task } from './types.ts'

const AT = 1

function task(id: string, parent: string | null, extra: Partial<Task> = {}): Task {
  return {
    id,
    parent,
    title: id,
    description: '',
    status: 'pending' as Status,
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

describe('measureTree 基础', () => {
  it('空树进度为 0', () => {
    expect(measureTree([]).progress).toBe(0)
  })

  it('全部 done 为 1', () => {
    const tasks = [task('a', null, { status: 'done', done: [1, 1] }), task('b', null, { status: 'done', done: [1, 1] })]
    expect(measureTree(tasks).progress).toBe(1)
  })

  it('叶子按 done 比例计算', () => {
    const tasks = [task('a', null, { status: 'active', done: [1, 4] })]
    expect(measureTree(tasks).progress).toBe(0.25)
  })

  it('加权平均：权重 3 完成 + 权重 1 未开始 = 75%', () => {
    const tasks = [
      task('a', null, { status: 'done', done: [1, 1], timeShare: 3 }),
      task('b', null, { status: 'pending', done: [0, 1], timeShare: 1 }),
    ]
    expect(measureTree(tasks).progress).toBe(0.75)
  })

  it('等权三任务：1 完成 + 1 部分 + 1 未开始 = 44.4%', () => {
    const tasks = [
      task('a', null, { status: 'done', done: [1, 1] }),
      task('b', null, { status: 'active', done: [1, 3] }),
      task('c', null, { status: 'pending', done: [0, 2] }),
    ]
    expect(measureTree(tasks).progress).toBeCloseTo(0.4444, 4)
  })

  it('retired 任务被排除', () => {
    const tasks = [
      task('a', null, { status: 'done', done: [1, 1] }),
      task('b', null, { status: 'retired', done: [0, 1] }),
    ]
    expect(measureTree(tasks).progress).toBe(1)
  })

  it('全 retired 时进度为 0', () => {
    const tasks = [task('a', null, { status: 'retired' })]
    expect(measureTree(tasks).progress).toBe(0)
  })
})

describe('measureTree 树结构', () => {
  it('父任务从子任务派生进度', () => {
    const tasks = [
      task('p', null),
      task('c1', 'p', { status: 'done', done: [1, 1] }),
      task('c2', 'p', { status: 'pending', done: [0, 1] }),
    ]
    const measure = measureTree(tasks)
    expect(measure.progress).toBe(0.5)
  })

  it('拆分子任务不改变父任务的权重占比', () => {
    const before = [
      task('a', null, { status: 'done', done: [1, 1], timeShare: 3 }),
      task('b', null, { status: 'pending', done: [0, 1], timeShare: 1 }),
    ]
    const after = [
      task('a', null, { status: 'active', timeShare: 3 }),
      task('a1', 'a', { status: 'pending', done: [0, 1] }),
      task('a2', 'a', { status: 'pending', done: [0, 1] }),
      task('b', null, { status: 'pending', done: [0, 1], timeShare: 1 }),
    ]
    expect(measureTree(before).progress).toBe(0.75)
    expect(measureTree(after).progress).toBe(0)
  })

  it('深层嵌套递归计算', () => {
    const tasks = [
      task('a', null),
      task('b', 'a'),
      task('c', 'b'),
      task('d', 'c', { status: 'done', done: [1, 1] }),
    ]
    expect(measureTree(tasks).progress).toBe(1)
  })

  it('进度永远不超过 0.9999（除全部完成）', () => {
    const tasks = [
      task('a', null, { status: 'done', done: [1, 1] }),
      task('b', null, { status: 'pending', done: [0, 1] }),
    ]
    const measure = measureTree(tasks)
    expect(measure.progress).toBeLessThan(1)
    expect(measure.progress).toBe(0.5)
  })
})

describe('measureTree 状态推导', () => {
  it('全部 done 才是 done', () => {
    const tasks = [task('a', null, { status: 'done', done: [1, 1] })]
    expect(measureTree(tasks).status).toBe('done')
  })

  it('有 active 优先为 active', () => {
    const tasks = [
      task('a', null, { status: 'active', done: [1, 2] }),
      task('b', null, { status: 'pending' }),
    ]
    expect(measureTree(tasks).status).toBe('active')
  })

  it('无 active 有 blocked 时为 blocked', () => {
    const tasks = [
      task('a', null, { status: 'blocked', done: [0, 1] }),
      task('b', null, { status: 'pending' }),
    ]
    expect(measureTree(tasks).status).toBe('blocked')
  })

  it('无 active/blocked 有 paused 时为 paused', () => {
    const tasks = [task('a', null, { status: 'paused' }), task('b', null, { status: 'pending' })]
    expect(measureTree(tasks).status).toBe('paused')
  })
})

describe('measureTree remaining 聚合', () => {
  it('serial 求剩余之和', () => {
    const tasks = [
      task('a', null, { status: 'active', done: [1, 2], remaining: 10 }),
      task('b', null, { status: 'pending', remaining: 20 }),
    ]
    expect(measureTree(tasks).remaining).toBe(30)
  })

  it('parallel 取最大值', () => {
    const tasks = [
      task('g', null, { mode: 'parallel' }),
      task('a', 'g', { status: 'active', done: [1, 2], remaining: 10 }),
      task('b', 'g', { status: 'pending', remaining: 20 }),
    ]
    expect(measureAll(tasks).get('g')?.remaining).toBe(20)
  })

  it('任一 remaining 为 null 则整体 null', () => {
    const tasks = [
      task('a', null, { status: 'active', done: [1, 2], remaining: 10 }),
      task('b', null, { status: 'pending', remaining: null }),
    ]
    expect(measureTree(tasks).remaining).toBeNull()
  })

  it('全部 done 时 remaining 为 0', () => {
    const tasks = [task('a', null, { status: 'done', done: [1, 1], remaining: 0 })]
    expect(measureTree(tasks).remaining).toBe(0)
  })
})

describe('measureTree 分段进度', () => {
  it('四段之和为 1', () => {
    const tasks = [
      task('a', null, { status: 'done', done: [1, 1] }),
      task('b', null, { status: 'active', done: [1, 2] }),
      task('c', null, { status: 'pending' }),
      task('d', null, { status: 'blocked' }),
    ]
    const parts = measureTree(tasks).parts
    if (!parts) throw new Error('missing parts')
    const sum = parts.done.fraction + parts.active.fraction + parts.pending.fraction + parts.blocked.fraction
    expect(sum).toBeCloseTo(1, 6)
    expect(parts.done.fraction).toBe(measureTree(tasks).progress)
  })

  it('全部完成时分段只落在 done', () => {
    const tasks = [task('a', null, { status: 'done', done: [1, 1] })]
    const parts = measureTree(tasks).parts
    if (!parts) throw new Error('missing parts')
    expect(parts.done.fraction).toBe(1)
    expect(parts.active.fraction + parts.pending.fraction + parts.blocked.fraction).toBe(0)
  })
})

describe('measureTree 异常输入', () => {
  it('timeShare 为 0 或负数时按 1 处理', () => {
    const tasks = [
      task('a', null, { status: 'done', done: [1, 1], timeShare: 0 }),
      task('b', null, { status: 'pending', timeShare: -5 }),
    ]
    expect(measureTree(tasks).progress).toBe(0.5)
  })

  it('done 总量为 0 时按 0 处理不崩溃', () => {
    const tasks = [task('a', null, { status: 'active', done: [0, 0] })]
    expect(() => measureTree(tasks)).not.toThrow()
    expect(measureTree(tasks).progress).toBe(0)
  })

  it('存在环时不死循环', () => {
    const tasks = [task('a', 'b'), task('b', 'a')]
    expect(() => measureTree(tasks)).not.toThrow()
  })
})

describe('formatPercent', () => {
  it('保留一位小数', () => {
    expect(formatPercent(0.44444)).toBe('44.4')
  })

  it('未完成不会显示 100', () => {
    expect(formatPercent(0.99999)).toBe('99.9')
  })

  it('完成显示 100', () => {
    expect(formatPercent(1)).toBe('100.0')
  })

  it('零进度显示 0.0', () => {
    expect(formatPercent(0)).toBe('0.0')
  })
})

describe('countLeaves', () => {
  it('统计叶子数量与状态', () => {
    const tasks = [
      task('p', null),
      task('c1', 'p', { status: 'done', done: [1, 1] }),
      task('c2', 'p', { status: 'active', done: [1, 2] }),
      task('x', null, { status: 'done', done: [1, 1] }),
    ]
    expect(countLeaves(tasks)).toEqual({ total: 3, done: 2, active: 1 })
  })

  // 回归:模型 retire 父节点但没带 subtree 时,子任务仍挂在它下面。
  // 只跳过 retired 节点本身会让这些子任务既不计入父级、也永远访问不到,
  // 插件端与前端的叶子数/百分比就会分成两个数。
  it('retire 父节点时连同整棵子树一起剔除', () => {
    const tasks = [
      task('p', null, { status: 'retired' }),
      task('c1', 'p', { status: 'done', done: [1, 1] }),
      task('c2', 'p', { status: 'active', done: [0, 1] }),
      task('x', null, { status: 'done', done: [1, 1] }),
    ]
    expect(countLeaves(tasks)).toEqual({ total: 1, done: 1, active: 0 })
    expect(measureTree(tasks).progress).toBe(1)
  })
})
