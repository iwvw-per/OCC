import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  nativeRemoveWorktree: vi.fn(async () => true),
  nativeListWorktreeEntries: vi.fn(async () => []),
  nativeListWorktrees: vi.fn(async () => []),
  nativeCreateWorktree: vi.fn(async () => ({ directory: '/repo-wt' })),
  nativeRefreshWorktrees: vi.fn(async () => true),
  nativeGetVcsInfo: vi.fn(async () => ({ branch: 'feature/test' })),
  nativeGetVcsStatus: vi.fn(async () => [{ file: 'a.ts', additions: 1, deletions: 0, status: 'modified' }]),
}))

vi.mock('./v2NativeWorktree', () => ({
  nativeRemoveWorktree: mocks.nativeRemoveWorktree,
  nativeListWorktreeEntries: mocks.nativeListWorktreeEntries,
  nativeListWorktrees: mocks.nativeListWorktrees,
  nativeCreateWorktree: mocks.nativeCreateWorktree,
  nativeRefreshWorktrees: mocks.nativeRefreshWorktrees,
}))

vi.mock('./v2NativeAgent', () => ({
  nativeGetVcsInfo: mocks.nativeGetVcsInfo,
  nativeGetVcsStatus: mocks.nativeGetVcsStatus,
}))

import { removeWorktree, inspectWorktreeState } from './worktree'

describe('worktree api', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('removes worktree without force by default and forwards serverId', async () => {
    await removeWorktree('/repo-wt/a', '/repo', 'srv-2')
    expect(mocks.nativeRemoveWorktree).toHaveBeenCalledWith('srv-2', {
      directory: '/repo',
      worktreeDirectory: '/repo-wt/a',
      force: false,
    })
  })

  it('passes force=true only when explicitly requested', async () => {
    await removeWorktree('/repo-wt/a', '/repo', 'srv-2', { force: true })
    expect(mocks.nativeRemoveWorktree).toHaveBeenCalledWith('srv-2', {
      directory: '/repo',
      worktreeDirectory: '/repo-wt/a',
      force: true,
    })
  })

  it('inspectWorktreeState returns branch and changed count on the given server', async () => {
    const state = await inspectWorktreeState('/repo-wt/a', 'srv-2')
    expect(state).toEqual({ branch: 'feature/test', changedCount: 1 })
    expect(mocks.nativeGetVcsInfo).toHaveBeenCalledWith('srv-2', { directory: '/repo-wt/a' })
    expect(mocks.nativeGetVcsStatus).toHaveBeenCalledWith('srv-2', { directory: '/repo-wt/a' })
  })

  it('reports changedCount=-1 when status request fails', async () => {
    mocks.nativeGetVcsStatus.mockRejectedValueOnce(new Error('network down'))
    const state = await inspectWorktreeState('/repo-wt/a', 'srv-2')
    expect(state.changedCount).toBe(-1)
  })
})
