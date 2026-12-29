import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_RESUME_RUNNING_STORAGE_KEY,
  sessionAutoResumeStore,
} from './sessionAutoResumeStore'

describe('sessionAutoResumeStore', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionAutoResumeStore.resetForTest()
  })

  it('detects previously running sessions that are no longer busy on startup', () => {
    const now = Date.now()
    localStorage.setItem(
      AUTO_RESUME_RUNNING_STORAGE_KEY,
      JSON.stringify([
        { sessionId: 's-interrupted', title: 'Fix auth', directory: '/repo', serverId: 'local', updatedAt: now - 5000 },
        { sessionId: 's-still-busy', title: 'Build app', directory: '/repo', serverId: 'local', updatedAt: now - 5000 },
      ]),
    )
    sessionAutoResumeStore.resetForTest()

    sessionAutoResumeStore.reconcileOnStartup(new Set(['s-still-busy']), 'local', now)

    const snap = sessionAutoResumeStore.getSnapshot()
    expect(snap.items).toHaveLength(1)
    expect(snap.items[0]).toMatchObject({
      sessionId: 's-interrupted',
      title: 'Fix auth',
      status: 'awaiting-decision',
    })
  })

  it('clears awaiting candidates once the server marks the session running again', () => {
    const now = Date.now()
    localStorage.setItem(
      AUTO_RESUME_RUNNING_STORAGE_KEY,
      JSON.stringify([
        { sessionId: 's1', title: 'Task 1', serverId: 'local', updatedAt: now - 1000 },
        { sessionId: 's2', title: 'Task 2', serverId: 'local', updatedAt: now - 1000 },
        { sessionId: 's3', title: 'Task 3', serverId: 'other', updatedAt: now - 1000 },
      ]),
    )
    sessionAutoResumeStore.resetForTest()
    sessionAutoResumeStore.reconcileOnStartup(new Set(), 'local', now)
    expect(sessionAutoResumeStore.getSnapshot().items).toHaveLength(2)

    sessionAutoResumeStore.clearAwaitingForRunning(new Set(['s1']), 'local')

    expect(sessionAutoResumeStore.getSnapshot().items.map(item => item.sessionId)).toEqual(['s2'])
  })

  it('does not drop progress items when the server reports them running', async () => {
    const now = Date.now()
    localStorage.setItem(
      AUTO_RESUME_RUNNING_STORAGE_KEY,
      JSON.stringify([{ sessionId: 's1', title: 'Task 1', serverId: 'local', updatedAt: now - 1000 }]),
    )
    sessionAutoResumeStore.resetForTest()
    sessionAutoResumeStore.reconcileOnStartup(new Set(), 'local', now)
    await sessionAutoResumeStore.resumeSelected(['s1'], async () => {})

    sessionAutoResumeStore.clearAwaitingForRunning(new Set(['s1']), 'local')

    expect(sessionAutoResumeStore.getSnapshot().items).toEqual([
      expect.objectContaining({ sessionId: 's1', status: 'resumed' }),
    ])
  })

  it('resumes selected sessions sequentially and reports resumed/failed outcomes', async () => {
    const now = Date.now()
    localStorage.setItem(
      AUTO_RESUME_RUNNING_STORAGE_KEY,
      JSON.stringify([
        { sessionId: 's1', title: 'Task 1', serverId: 'local', updatedAt: now - 1000 },
        { sessionId: 's2', title: 'Task 2', serverId: 'local', updatedAt: now - 1000 },
        { sessionId: 's3', title: 'Task 3', serverId: 'local', updatedAt: now - 1000 },
      ]),
    )
    sessionAutoResumeStore.resetForTest()
    sessionAutoResumeStore.reconcileOnStartup(new Set(), 'local', now)

    const executor = vi.fn(async (item: { sessionId: string }) => {
      if (item.sessionId === 's2') throw new Error('server rejected')
    })

    await sessionAutoResumeStore.resumeSelected(['s1', 's2'], executor)

    const snap = sessionAutoResumeStore.getSnapshot()
    expect(executor).toHaveBeenCalledTimes(2)
    expect(snap.items).toEqual([
      expect.objectContaining({ sessionId: 's1', status: 'resumed' }),
      expect.objectContaining({ sessionId: 's2', status: 'failed', error: 'server rejected' }),
    ])

    sessionAutoResumeStore.closeReport()
    expect(sessionAutoResumeStore.getSnapshot().items).toHaveLength(0)
  })
})
