import { describe, expect, it } from 'vitest'
import { patchTree, selectTree, startTree } from './tools.ts'
import { readTimeline, writeTimeline } from './storage.ts'
import { annotate, saveReport } from './writes.ts'
import { createTree } from './tree.ts'
import type { SessionTimeline, Task, Tree } from './types.ts'

const SESSION = 's'
const AT = 1000

function memoryStorage() {
  const store = new Map<string, unknown>()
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

function repository() {
  const storage = memoryStorage()
  return {
    storage,
    async notify() {},
  }
}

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
    createdAt: AT,
    updatedAt: AT,
    history: [],
    ...extra,
  }
}

async function seed(repo: ReturnType<typeof repository>, tasks: Task[]) {
  const tree: Tree = { ...createTree({ id: 't1', sessionID: SESSION, title: 'T', description: '', at: AT }), tasks }
  const timeline: SessionTimeline = { trees: [tree], selected: 't1' }
  await writeTimeline(repo.storage, SESSION, timeline)
  return tree
}

// 回归:writeTimeline 是整对象覆盖。写树的三个工具一旦新建对象时漏掉
// annotations / reports,模型每动一次树就会把用户的讨论和区间报告全部抹掉,
// 表现为「报告一直是空的」而写入接口本身返回成功。
describe('写树不丢旁路数据', () => {
  it('patchTree 保留已有的报告与讨论', async () => {
    const repo = repository()
    const tree = await seed(repo, [task('a')])
    await saveReport(repo, { sessionID: SESSION, tree: tree.id, start: AT, end: AT + 1000, level: 1, summary: '第一段' })
    await annotate(repo, { sessionID: SESSION, tree: tree.id, text: '先看缓存层' })

    await patchTree(repo, { sessionID: SESSION, tree: tree.id, tasks: [{ id: 'a', status: 'active', note: '开始' }] })

    const stored = await readTimeline(repo.storage, SESSION)
    expect(stored.reports).toHaveLength(1)
    expect(stored.annotations).toHaveLength(1)
    expect(stored.trees[0].tasks[0].status).toBe('active')
  })

  it('selectTree 保留已有的报告与讨论', async () => {
    const repo = repository()
    const tree = await seed(repo, [task('a')])
    await saveReport(repo, { sessionID: SESSION, tree: tree.id, start: AT, end: AT + 1000, level: 1, summary: '第一段' })

    await selectTree(repo, { sessionID: SESSION, tree: tree.id })

    const stored = await readTimeline(repo.storage, SESSION)
    expect(stored.reports).toHaveLength(1)
  })

  it('startTree 保留已有的报告与讨论', async () => {
    const repo = repository()
    const tree = await seed(repo, [task('a')])
    await saveReport(repo, { sessionID: SESSION, tree: tree.id, start: AT, end: AT + 1000, level: 1, summary: '第一段' })

    await startTree(repo, { sessionID: SESSION, title: '第二棵' })

    const stored = await readTimeline(repo.storage, SESSION)
    expect(stored.trees).toHaveLength(2)
    expect(stored.reports).toHaveLength(1)
  })
})

describe('并发写入串行化', () => {
  function delayedStorage() {
    const store = new Map<string, unknown>()
    const tick = () => new Promise<void>(resolve => setTimeout(resolve, 5))
    return {
      store,
      async get(key: string) {
        await tick()
        return store.get(key)
      },
      async set(key: string, value: unknown) {
        await tick()
        store.set(key, value)
      },
      async remove(key: string) {
        await tick()
        store.delete(key)
      },
    }
  }

  it('patchTree 与 saveReport 并发时不互相覆盖', async () => {
    const repo = { storage: delayedStorage(), async notify() {} }
    const tree = await seed(repo, [task('a', { status: 'active' })])
    await Promise.all([
      patchTree(repo, { sessionID: SESSION, tree: tree.id, tasks: [{ id: 'a', status: 'done', note: '完成' }] }),
      saveReport(repo, { sessionID: SESSION, tree: tree.id, start: AT, end: AT + 1000, level: 1, summary: '报告' }),
    ])

    const stored = await readTimeline(repo.storage, SESSION)
    expect(stored.trees[0].tasks[0].status).toBe('done')
    expect(stored.reports).toHaveLength(1)
  })

  it('一次写入失败不阻塞排队的后续写入', async () => {
    const repo = repository()
    const tree = await seed(repo, [task('a')])
    const results = await Promise.allSettled([
      patchTree(repo, { sessionID: SESSION, tree: tree.id, tasks: [{ id: 'missing', status: 'done' }] }),
      patchTree(repo, { sessionID: SESSION, tree: tree.id, tasks: [{ id: 'a', status: 'active', note: '继续' }] }),
    ])
    expect(results[0].status).toBe('rejected')
    expect(results[1].status).toBe('fulfilled')
    const stored = await readTimeline(repo.storage, SESSION)
    expect(stored.trees[0].tasks[0].status).toBe('active')
  })
})
