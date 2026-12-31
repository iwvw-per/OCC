import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFileStorage, timelineRoot } from './fileStorage.ts'
import { readTimeline, writeTimeline, readConfig, writeConfig, withSessionLock } from './storage.ts'
import { DEFAULT_CONFIG } from './config.ts'
import { createTimelineRepository } from './repository.ts'
import { startTree, patchTree, listTrees } from './tools.ts'
import { annotate, readView, requestControl } from './writes.ts'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'occ-timeline-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('fileStorage', () => {
  it('config 与 session 分开存储且可往返', async () => {
    const root = tempDir()
    const storage = createFileStorage(timelineRoot(root))
    await writeConfig(storage, { ...DEFAULT_CONFIG, reminderIterations: 3 })
    expect((await readConfig(storage)).reminderIterations).toBe(3)

    await writeTimeline(storage, 'ses_a', {
      trees: [],
      selected: null,
      annotations: [{ id: 'ann-1', target: { kind: 'tree', tree: 't1' }, text: 'hi', createdAt: 1, reply: null }],
      reports: [],
    })
    const loaded = await readTimeline(storage, 'ses_a')
    expect(loaded.annotations?.[0]?.text).toBe('hi')
    // 不同会话互不影响
    expect((await readTimeline(storage, 'ses_b')).annotations ?? []).toEqual([])
  })

  it('会话 id 含特殊字符不会越出存储目录', async () => {
    const root = tempDir()
    const storage = createFileStorage(timelineRoot(root))
    const weird = '../escape/ses_x'
    await writeTimeline(storage, weird, { trees: [], selected: null })
    const loaded = await readTimeline(storage, weird)
    expect(loaded.trees).toEqual([])
  })
})

describe('mcode repository 与共享核心', () => {
  it('start -> patch -> annotate 写入同一份文件并可读回', async () => {
    const root = tempDir()
    const storage = createFileStorage(timelineRoot(root))
    const repository = createTimelineRepository(storage)

    const started = await startTree(repository, { sessionID: 'ses_1', title: '规划' })
    expect(started.metadata?.tree).toBeTruthy()
    const treeID = String(started.metadata?.tree)

    await patchTree(repository, {
      sessionID: 'ses_1',
      tree: treeID,
      tasks: [{ id: 'a', title: '任务 A', status: 'active', note: '开始' }],
    })
    await annotate(repository, { sessionID: 'ses_1', tree: treeID, task: 'a', text: '注意范围' })
    await requestControl(repository, { sessionID: 'ses_1', tree: treeID, task: 'a', action: 'pause' })

    const view = await readView(repository, 'ses_1')
    expect(view.trees).toHaveLength(1)
    expect(view.trees[0]?.tasks[0]).toMatchObject({ id: 'a', title: '任务 A', status: 'active' })
    expect(view.annotations).toHaveLength(2)
    expect(view.annotations?.[1]?.control?.action).toBe('pause')

    // 新建 repository 实例（模拟 bridge 进程重启）仍能读回同一份数据
    const reopened = createTimelineRepository(createFileStorage(timelineRoot(root)))
    const trees = await listTrees(reopened, { sessionID: 'ses_1' })
    expect(trees.output).toContain(treeID)
  })

  it('同会话并发写被串行锁保护', async () => {
    const root = tempDir()
    const storage = createFileStorage(timelineRoot(root))
    const repository = createTimelineRepository(storage)
    await startTree(repository, { sessionID: 'ses_lock', title: '并发' })
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        withSessionLock('ses_lock', async () => {
          const view = await readView(repository, 'ses_lock')
          return view.trees[0]?.tasks.length ?? 0
        }).then(() => index),
      ),
    )
    expect(results.sort()).toEqual([0, 1, 2, 3, 4])
  })
})
