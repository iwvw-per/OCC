import { describe, expect, it } from 'vitest'
import {
  annotate,
  completeTask,
  readView,
  replyAnnotation,
  requestControl,
  saveReport,
  setPriority,
  toView,
} from './writes.ts'
import { createTree, patchTasks, recordHistory } from './tree.ts'
import { readTimeline, storageKey, writeTimeline } from './storage.ts'
import type { SessionTimeline, Task, Tree } from './types.ts'
import { DEFAULT_CONFIG } from './config.ts'
import type { TimelineConfig } from './config.ts'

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

function repository(config?: Partial<TimelineConfig>) {
  const storage = memoryStorage()
  const notices: SessionTimeline[] = []
  return {
    storage,
    notices,
    async notify(_sessionID: string, timeline: SessionTimeline) {
      notices.push(timeline)
    },
    ...(config === undefined
      ? {}
      : { config: async () => ({ ...DEFAULT_CONFIG, ...config }) }),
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
  const tree: Tree = { ...createTree({ id: 't1', sessionID: 's', title: 'T', description: '', at: AT }), tasks }
  const timeline: SessionTimeline = { trees: [tree], selected: 't1' }
  await writeTimeline(repo.storage, 's', timeline)
  return tree
}

// 回归:空 sessionID 会拼出 `timeline/session:` 这个 key,读写都成功,
// 数据却落在错误位置,表面上看不出任何异常。
describe('空 sessionID 被拒绝', () => {
  it('所有写操作都拒绝空 sessionID', async () => {
    const repo = repository()
    const tree = await seed(repo, [task('a')])
    const cases = [
      () => requestControl(repo, { sessionID: '', tree: tree.id, action: 'pause' }),
      () => setPriority(repo, { sessionID: '', tree: tree.id, task: 'a', priority: 'P1' }),
      () => completeTask(repo, { sessionID: '', tree: tree.id, task: 'a' }),
      () => annotate(repo, { sessionID: '', tree: tree.id, text: 'hi' }),
      () => saveReport(repo, { sessionID: '', tree: tree.id, start: AT, end: AT + 1000, level: 1, summary: 'ok' }),
    ]
    for (const run of cases) {
      await expect(run()).rejects.toThrow(/sessionID is required/)
    }
    expect(repo.storage.store.size).toBe(1)
  })
})

describe('toView', () => {
  it('旧数据补上 annotations 与 reports', () => {
    const view = toView({ trees: [], selected: null })
    expect(view.annotations).toEqual([])
    expect(view.reports).toEqual([])
  })
})

describe('requestControl', () => {
  it('写入一条带 control 的批注而不是直接改状态', async () => {
    const repo = repository()
    await seed(repo, [task('a', { status: 'active' })])

    const result = await requestControl(repo, { sessionID: 's', action: 'pause' })

    expect(result.view.annotations).toHaveLength(1)
    expect(result.view.annotations[0].control).toMatchObject({ action: 'pause', state: 'requested' })
    expect(result.view.trees[0].tasks[0].status).toBe('active')
  })

  it('针对单个任务时带上任务标题', async () => {
    const repo = repository()
    await seed(repo, [task('a', { title: '构建' })])

    const result = await requestControl(repo, { sessionID: 's', task: 'a', action: 'resume' })

    expect(result.view.annotations[0].target).toEqual({ kind: 'task', tree: 't1', task: 'a' })
    expect(result.view.annotations[0].text).toContain('构建')
  })

  it('未知任务报错', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    await expect(requestControl(repo, { sessionID: 's', task: 'missing', action: 'pause' })).rejects.toThrow(/Unknown task/)
  })
})

describe('setPriority', () => {
  it('写入优先级并留下变更说明', async () => {
    const repo = repository()
    await seed(repo, [task('a')])

    const result = await setPriority(repo, { sessionID: 's', task: 'a', priority: 'P1' })

    const updated = result.view.trees[0].tasks[0]
    expect(updated.priority).toBe('P1')
    expect(updated.note).toContain('P1')
  })

  it('可以清空优先级', async () => {
    const repo = repository()
    await seed(repo, [task('a', { priority: 'P2' })])

    const result = await setPriority(repo, { sessionID: 's', task: 'a', priority: null })
    expect(result.view.trees[0].tasks[0].priority).toBeNull()
  })
})

describe('completeTask', () => {
  it('把 done 计数拉满并置为 done', async () => {
    const repo = repository()
    await seed(repo, [task('a', { done: [1, 3] })])

    const result = await completeTask(repo, { sessionID: 's', task: 'a' })

    const updated = result.view.trees[0].tasks[0]
    expect(updated.status).toBe('done')
    expect(updated.done).toEqual([3, 3])
  })
})

describe('annotate / replyAnnotation', () => {
  it('保存讨论', async () => {
    const repo = repository()
    await seed(repo, [task('a')])

    const result = await annotate(repo, { sessionID: 's', task: 'a', text: '这一步想先做验证' })

    expect(result.view.annotations).toHaveLength(1)
    expect(result.view.annotations[0].text).toBe('这一步想先做验证')
    expect(result.view.annotations[0].reply).toBeNull()
  })

  it('空文本被拒绝', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    await expect(annotate(repo, { sessionID: 's', text: '   ' })).rejects.toThrow(/required/)
  })

  it('回复写入 reply 字段', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    const created = await annotate(repo, { sessionID: 's', text: '问题' })
    const id = created.view.annotations[0].id

    const result = await replyAnnotation(repo, { sessionID: 's', annotation: id, text: '已处理' })

    expect(result.view.annotations[0].reply?.text).toBe('已处理')
  })

  it('回复未知批注报错', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    await expect(replyAnnotation(repo, { sessionID: 's', annotation: 'nope', text: 'x' })).rejects.toThrow(
      /Unknown annotation/,
    )
  })
})

describe('saveReport', () => {
  it('保存报告', async () => {
    const repo = repository()
    await seed(repo, [task('a')])

    const result = await saveReport(repo, {
      sessionID: 's',
      level: 0,
      start: AT,
      end: AT + 15 * 60_000,
      summary: '完成插件层',
    })

    expect(result.view.reports).toHaveLength(1)
    expect(result.view.reports[0]).toMatchObject({ level: 0, source: 'model', summary: '完成插件层' })
  })

  it('结束时间必须晚于开始', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    await expect(
      saveReport(repo, { sessionID: 's', level: 0, start: AT, end: AT, summary: 'x' }),
    ).rejects.toThrow(/after start/)
  })

  // 回归:层级上限曾经硬编码为 4,与配置里的层级数脱节。
  it('层级越界按配置的层数拒绝', async () => {
    const repo = repository({ reportPeriods: [15 * 60_000, 60 * 60_000] })
    await seed(repo, [task('a')])
    await expect(
      saveReport(repo, { sessionID: 's', level: 2, start: AT, end: AT + 1000, summary: 'x' }),
    ).rejects.toThrow(/between 0 and 1/)
    await expect(
      saveReport(repo, { sessionID: 's', level: 1, start: AT, end: AT + 1000, summary: 'ok' }),
    ).resolves.toBeTruthy()
  })

  it('设置里关掉报告后拒绝写入', async () => {
    const repo = repository({ reportsEnabled: false })
    await seed(repo, [task('a')])
    await expect(
      saveReport(repo, { sessionID: 's', level: 0, start: AT, end: AT + 1000, summary: 'x' }),
    ).rejects.toThrow(/disabled/)
  })

  it('层级必须在 0..4', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    await expect(
      saveReport(repo, { sessionID: 's', level: 9, start: AT, end: AT + 1, summary: 'x' }),
    ).rejects.toThrow(/level/)
  })
})

describe('readView', () => {
  it('读出树与空批注列表', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    const view = await readView(repo, 's')
    expect(view.trees).toHaveLength(1)
    expect(view.annotations).toEqual([])
  })

  it('只有报告、没有树时仍返回完整视图', async () => {
    const repo = repository()
    await saveReport(repo, { sessionID: 's', level: 0, start: AT, end: AT + 60_000, summary: '只有报告' })
    const view = await readView(repo, 's')
    expect(view.trees).toHaveLength(0)
    expect(view.reports).toHaveLength(1)
  })

  it('每次写入都通知订阅方', async () => {
    const repo = repository()
    await seed(repo, [task('a')])
    await setPriority(repo, { sessionID: 's', task: 'a', priority: 'P0' })
    expect(repo.notices).toHaveLength(1)
  })
})
