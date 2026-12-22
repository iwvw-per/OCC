import { describe, expect, it } from 'vitest'
import {
  activeLeafTasks,
  countTreeTasks,
  estimateRemainingMs,
  flattenTree,
  formatTreePercent,
  measureAllTasks,
  measureTaskTree,
  parentIds,
  pickTree,
} from './taskTreeProgress'
import type { TimelineTask, TimelineTree } from '../../api/timeline'

function task(id: string, extra: Partial<TimelineTask> = {}): TimelineTask {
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

describe('measureTaskTree 基础', () => {
  it('空树进度为 0', () => {
    expect(measureTaskTree([]).progress).toBe(0)
  })

  it('全部完成才是 1', () => {
    expect(measureTaskTree([task('a', { status: 'done' }), task('b', { status: 'done' })]).progress).toBe(1)
  })

  it('叶子按 done 比例', () => {
    expect(measureTaskTree([task('a', { status: 'active', done: [1, 4] })]).progress).toBe(0.25)
  })

  it('按 timeShare 加权平均', () => {
    const tasks = [task('a', { status: 'done', timeShare: 3 }), task('b', { status: 'pending', timeShare: 1 })]
    expect(measureTaskTree(tasks).progress).toBe(0.75)
  })

  it('等权三任务 44.4%', () => {
    const tasks = [task('a', { status: 'done' }), task('b', { status: 'active', done: [1, 3] }), task('c')]
    expect(measureTaskTree(tasks).progress).toBeCloseTo(0.4444, 4)
  })

  it('retired 任务被排除', () => {
    expect(measureTaskTree([task('a', { status: 'done' }), task('b', { status: 'retired' })]).progress).toBe(1)
  })

  it('timeShare 为 0 或负数时按 1 处理', () => {
    const tasks = [task('a', { status: 'done', timeShare: 0 }), task('b', { timeShare: -5 })]
    expect(measureTaskTree(tasks).progress).toBe(0.5)
  })

  it('done 总量为 0 时不崩溃', () => {
    const tasks = [task('a', { status: 'active', done: [0, 0] })]
    expect(() => measureTaskTree(tasks)).not.toThrow()
    expect(measureTaskTree(tasks).progress).toBe(0)
  })
})

describe('measureTaskTree 树结构', () => {
  it('父任务从子任务派生进度', () => {
    const tasks = [task('p'), task('c1', { parent: 'p', status: 'done' }), task('c2', { parent: 'p' })]
    expect(measureTaskTree(tasks).progress).toBe(0.5)
  })

  it('深层嵌套递归', () => {
    const tasks = [task('a'), task('b', { parent: 'a' }), task('c', { parent: 'b' }), task('d', { parent: 'c', status: 'done' })]
    expect(measureTaskTree(tasks).progress).toBe(1)
  })

  it('父任务 retired 时整棵子树排除', () => {
    const tasks = [task('p', { status: 'retired' }), task('c', { parent: 'p' }), task('x', { status: 'done' })]
    expect(measureTaskTree(tasks).progress).toBe(1)
  })

  it('环不死循环', () => {
    expect(() => measureTaskTree([task('a', { parent: 'b' }), task('b', { parent: 'a' })])).not.toThrow()
  })
})

describe('measureTaskTree remaining', () => {
  it('serial 求和', () => {
    const tasks = [task('a', { status: 'active', remaining: 10 }), task('b', { remaining: 20 })]
    expect(measureTaskTree(tasks).remaining).toBe(30)
  })

  it('parallel 取最大', () => {
    const tasks = [
      task('g', { mode: 'parallel' }),
      task('a', { parent: 'g', remaining: 10 }),
      task('b', { parent: 'g', remaining: 20 }),
    ]
    expect(measureTaskTree(tasks).remaining).toBe(20)
  })

  it('任一项为 null 则整体 null', () => {
    const tasks = [task('a', { remaining: 10 }), task('b', { remaining: null })]
    expect(measureTaskTree(tasks).remaining).toBeNull()
  })

  it('全部 done 时 remaining 为 0', () => {
    expect(measureTaskTree([task('a', { status: 'done', remaining: 0 })]).remaining).toBe(0)
  })
})

describe('measureTaskTree 分段', () => {
  it('四段之和为 1 且 done 段等于总进度', () => {
    const tasks = [
      task('a', { status: 'done' }),
      task('b', { status: 'active', done: [1, 2] }),
      task('c'),
      task('d', { status: 'blocked' }),
    ]
    const measure = measureTaskTree(tasks)
    const { done, active, pending, blocked } = measure.parts
    const sum = done.fraction + active.fraction + pending.fraction + blocked.fraction
    expect(sum).toBeCloseTo(1, 6)
    expect(done.fraction).toBeCloseTo(measure.progress, 6)
  })

  it('分段带叶子数与标题', () => {
    const tasks = [task('已完成项', { status: 'done' }), task('待办项')]
    const parts = measureTaskTree(tasks).parts
    expect(parts.done.leaves).toBe(1)
    expect(parts.done.titles).toContain('已完成项')
    expect(parts.pending.leaves).toBe(1)
    expect(parts.pending.titles).toContain('待办项')
  })
})

describe('deriveStatus 通过 measureTaskTree 体现', () => {
  it('有 active 时为 active', () => {
    expect(measureTaskTree([task('a', { status: 'active' }), task('b')]).status).toBe('active')
  })

  it('无 active 有 blocked 时为 blocked', () => {
    expect(measureTaskTree([task('a', { status: 'blocked' }), task('b')]).status).toBe('blocked')
  })

  it('有 paused 时为 paused', () => {
    expect(measureTaskTree([task('a', { status: 'paused' }), task('b')]).status).toBe('paused')
  })

  it('组内只剩 done 时组为 done', () => {
    const tasks = [task('g'), task('c1', { parent: 'g', status: 'done' }), task('c2', { parent: 'g', status: 'done' })]
    expect(measureTaskTree(tasks).status).toBe('done')
  })
})

describe('countTreeTasks', () => {
  it('只统计叶子', () => {
    const tasks = [
      task('p'),
      task('c1', { parent: 'p', status: 'done' }),
      task('c2', { parent: 'p', status: 'active' }),
      task('x', { status: 'done' }),
    ]
    expect(countTreeTasks(tasks)).toEqual({ total: 3, done: 2, active: 1 })
  })

  it('retired 不计入', () => {
    expect(countTreeTasks([task('a', { status: 'done' }), task('b', { status: 'retired' })])).toEqual({
      total: 1,
      done: 1,
      active: 0,
    })
  })
})

describe('formatTreePercent', () => {
  it('保留一位小数', () => {
    expect(formatTreePercent(0.44444)).toBe('44.4')
  })

  it('未完成不显示 100', () => {
    expect(formatTreePercent(0.99999)).toBe('99.9')
  })

  it('满格显示 100.0', () => {
    expect(formatTreePercent(1)).toBe('100.0')
  })

  it('零显示 0.0', () => {
    expect(formatTreePercent(0)).toBe('0.0')
  })
})

describe('pickTree', () => {
  const make = (id: string): TimelineTree => ({
    id,
    sessionID: 's',
    title: id,
    description: '',
    tasks: [],
    createdAt: 1,
    updatedAt: 1,
  })

  it('优先返回选中的树', () => {
    expect(pickTree([make('t1'), make('t2')], 't2')?.id).toBe('t2')
  })

  it('选中值失效时退回第一棵', () => {
    expect(pickTree([make('t1'), make('t2')], 'gone')?.id).toBe('t1')
  })

  it('空列表返回 null', () => {
    expect(pickTree([], 't1')).toBeNull()
  })
})

describe('flattenTree', () => {
  it('深度优先铺平并带层级', () => {
    const tasks = [task('a'), task('a1', { parent: 'a' }), task('b'), task('a1x', { parent: 'a1' })]
    expect(flattenTree(tasks).map(row => [row.task.id, row.depth])).toEqual([
      ['a', 0],
      ['a1', 1],
      ['a1x', 2],
      ['b', 0],
    ])
  })

  it('retired 子树不出现在行里', () => {
    const tasks = [task('a', { status: 'retired' }), task('a1', { parent: 'a' }), task('b')]
    expect(flattenTree(tasks).map(row => row.task.id)).toEqual(['b'])
  })
})

describe('activeLeafTasks', () => {
  it('只返回进行中的叶子任务', () => {
    const tasks = [
      task('group', { status: 'active' }),
      task('a', { parent: 'group', status: 'active' }),
      task('b', { parent: 'group', status: 'pending' }),
      task('c', { status: 'active' }),
    ]
    expect(activeLeafTasks(tasks).map(item => item.id)).toEqual(['a', 'c'])
  })

  it('归档子树里的进行中任务不算', () => {
    const tasks = [task('old', { status: 'retired' }), task('old1', { parent: 'old', status: 'active' })]
    expect(activeLeafTasks(tasks)).toEqual([])
  })
})

describe('estimateRemainingMs', () => {
  it('按已完成速率线性外推', () => {
    expect(estimateRemainingMs(10 * 60_000, 0.5)).toBe(10 * 60_000)
  })

  it('没有进展时不猜', () => {
    expect(estimateRemainingMs(60_000, 0)).toBeNull()
  })

  it('已完成时不显示剩余', () => {
    expect(estimateRemainingMs(60_000, 1)).toBeNull()
  })
})

describe('parentIds', () => {
  it('标注有子任务的任务', () => {
    const tasks = [task('p'), task('c', { parent: 'p' }), task('x')]
    expect([...parentIds(tasks)]).toEqual(['p'])
  })

  it('归档父任务不算父级', () => {
    const tasks = [task('p', { status: 'retired' }), task('c', { parent: 'p' }), task('x')]
    expect(parentIds(tasks).has('p')).toBe(false)
  })
})

describe('measureAllTasks', () => {
  it('逐任务给出测量结果', () => {
    const measures = measureAllTasks([task('a', { status: 'done' }), task('b', { status: 'active', done: [1, 2] })])
    expect(measures.get('a')?.progress).toBe(1)
    expect(measures.get('b')?.progress).toBe(0.5)
  })

  it('跳过 retired 子树', () => {
    const measures = measureAllTasks([task('a', { status: 'retired' }), task('b', { parent: 'a' })])
    expect(measures.size).toBe(0)
  })
})
