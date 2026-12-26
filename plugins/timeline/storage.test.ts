import { describe, expect, it } from 'vitest'
import {
  NUDGE_PREFIX,
  clearNudge,
  findTree,
  normalizeTimeline,
  readNudge,
  readTimeline,
  removeTimeline,
  storageKey,
  writeNudge,
  writeTimeline,
} from './storage.ts'
import { LIMITS } from './types.ts'
import type { SessionTimeline, Task, Tree } from './types.ts'

function memoryStorage(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial))
  return {
    store,
    async get(key: string) {
      return store.get(key)
    },
    async set(key: string, value: unknown) {
      store.set(key, value)
    },
    async remove(key: string) {
      store.delete(key)
    },
  }
}

function task(id: string): Task {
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
  }
}

function tree(id: string, tasks: Task[] = []): Tree {
  return { id, sessionID: 's', title: id, description: '', tasks, createdAt: 1, updatedAt: 1 }
}

describe('storageKey', () => {
  it('按会话分键', () => {
    expect(storageKey('ses_a')).toBe('timeline/session:ses_a')
  })
})

describe('wrap-up nudge state', () => {
  it('按会话读写并清除签名', async () => {
    const storage = memoryStorage()
    await expect(readNudge(storage, 'ses_a')).resolves.toBeNull()
    await writeNudge(storage, 'ses_a', 'tree-1:a:active:0/1')
    await writeNudge(storage, 'ses_b', 'tree-2:b:pending:0/1')
    expect(storage.store.get(NUDGE_PREFIX + 'ses_a')).toBe('tree-1:a:active:0/1')
    await expect(readNudge(storage, 'ses_a')).resolves.toBe('tree-1:a:active:0/1')
    await expect(readNudge(storage, 'ses_b')).resolves.toBe('tree-2:b:pending:0/1')
    await clearNudge(storage, 'ses_a')
    await expect(readNudge(storage, 'ses_a')).resolves.toBeNull()
    await expect(readNudge(storage, 'ses_b')).resolves.toBe('tree-2:b:pending:0/1')
  })
})

describe('readTimeline / writeTimeline', () => {
  it('空存储返回空时间线', async () => {
    const storage = memoryStorage()
    await expect(readTimeline(storage, 'ses_a')).resolves.toEqual({ trees: [], selected: null })
  })

  it('写入后能读回', async () => {
    const storage = memoryStorage()
    const timeline: SessionTimeline = { trees: [tree('t1', [task('a')])], selected: 't1' }
    await writeTimeline(storage, 'ses_a', timeline)
    const back = await readTimeline(storage, 'ses_a')
    expect(back.trees).toHaveLength(1)
    expect(back.selected).toBe('t1')
  })

  it('不同会话互不影响', async () => {
    const storage = memoryStorage()
    await writeTimeline(storage, 'ses_a', { trees: [tree('t1')], selected: 't1' })
    await writeTimeline(storage, 'ses_b', { trees: [tree('t2')], selected: 't2' })
    expect((await readTimeline(storage, 'ses_a')).trees[0].id).toBe('t1')
    expect((await readTimeline(storage, 'ses_b')).trees[0].id).toBe('t2')
  })

  it('损坏数据不抛错，返回空时间线', async () => {
    const storage = memoryStorage({ [storageKey('ses_a')]: 'not an object' })
    await expect(readTimeline(storage, 'ses_a')).resolves.toEqual({ trees: [], selected: null })
  })

  it('读取失败时不抛错', async () => {
    const storage = {
      async get() {
        throw new Error('boom')
      },
      async set() {},
      async remove() {},
    }
    await expect(readTimeline(storage, 'ses_a')).resolves.toEqual({ trees: [], selected: null })
  })

  it('树数量超限时拒绝写入', async () => {
    const storage = memoryStorage()
    const trees = Array.from({ length: LIMITS.treesPerSession + 1 }, (_, index) => tree(`t${index}`))
    await expect(writeTimeline(storage, 'ses_a', { trees, selected: null })).rejects.toThrow(/At most/)
  })

  it('单树任务超限时拒绝写入', async () => {
    const storage = memoryStorage()
    const tasks = Array.from({ length: LIMITS.treeTasks + 1 }, (_, index) => task(`x${index}`))
    await expect(writeTimeline(storage, 'ses_a', { trees: [tree('t', tasks)], selected: 't' })).rejects.toThrow(
      /At most/,
    )
  })

  it('载荷超限时拒绝写入', async () => {
    const storage = memoryStorage()
    const big = tree('t', [task('a')])
    big.description = 'x'.repeat(LIMITS.payloadBytes)
    await expect(writeTimeline(storage, 'ses_a', { trees: [big], selected: 't' })).rejects.toThrow(/limited to/)
  })
})

describe('removeTimeline', () => {
  it('删除后读取为空', async () => {
    const storage = memoryStorage()
    await writeTimeline(storage, 'ses_a', { trees: [tree('t1')], selected: 't1' })
    await removeTimeline(storage, 'ses_a')
    await expect(readTimeline(storage, 'ses_a')).resolves.toEqual({ trees: [], selected: null })
  })

  it('删除失败不抛错', async () => {
    const storage = {
      async get() {
        return undefined
      },
      async set() {},
      async remove() {
        throw new Error('boom')
      },
    }
    await expect(removeTimeline(storage, 'ses_a')).resolves.toBeUndefined()
  })
})

describe('normalizeTimeline', () => {
  it('缺失字段补默认值', () => {
    const result = normalizeTimeline({ trees: [{ id: 't' }] })
    expect(result.trees[0]).toMatchObject({ id: 't', tasks: [], title: 't', description: '' })
  })

  it('selected 指向不存在的树时置空', () => {
    const result = normalizeTimeline({ trees: [{ id: 't' }], selected: 'missing' })
    expect(result.selected).toBeNull()
  })

  it('非法任务被过滤', () => {
    const result = normalizeTimeline({ trees: [{ id: 't', tasks: [{ noId: true }, { id: 'ok' }] }] })
    expect(result.trees[0].tasks.map(item => item.id)).toEqual(['ok'])
  })

  // 回归:旧数据或手写数据可能带任意字符串。裸断言会让 "in_progress" 一路
  // 落到 pending 静默误报状态,让 "P9" 参与优先级排序静默错排。
  it('非法 status 与 priority 回落到默认值', () => {
    const result = normalizeTimeline({
      trees: [{ id: 't', tasks: [{ id: 'a', status: 'in_progress', priority: 'P9' }] }],
    })
    expect(result.trees[0].tasks[0]).toMatchObject({ status: 'pending', priority: null })
  })

  it('合法 status 与 priority 原样保留', () => {
    const result = normalizeTimeline({
      trees: [{ id: 't', tasks: [{ id: 'a', status: 'blocked', priority: 'P1' }] }],
    })
    expect(result.trees[0].tasks[0]).toMatchObject({ status: 'blocked', priority: 'P1' })
  })
})

describe('findTree', () => {
  const timeline: SessionTimeline = { trees: [tree('t1'), tree('t2')], selected: 't2' }

  it('显式 id 优先', () => {
    expect(findTree(timeline, 't1')?.id).toBe('t1')
  })

  it('未指定时返回选中的树', () => {
    expect(findTree(timeline, null)?.id).toBe('t2')
  })

  it('找不到返回 undefined', () => {
    expect(findTree(timeline, 'missing')).toBeUndefined()
  })
})
