import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18n from '../i18n'

const mocks = vi.hoisted(() => ({
  getCurrentProject: vi.fn(async () => ({ id: 'p1', worktree: '/repo', vcs: 'git' })),
  listWorktreeEntries: vi.fn(async () => [
    { directory: '/repo', strategy: undefined },
    { directory: '/repo-wt/clean', strategy: 'worktree' },
    { directory: '/repo-wt/dirty', strategy: 'worktree' },
  ]),
  listWorktreeDetails: vi.fn(async () => [
    { directory: '/repo', name: 'repo', branch: 'main', changedCount: 0 },
    { directory: '/repo-wt/clean', name: 'clean', branch: 'wt-clean', changedCount: 0 },
    { directory: '/repo-wt/dirty', name: 'dirty', branch: 'wt-dirty', changedCount: 3 },
  ]),
  inspectWorktreeState: vi.fn(async (dir: string) => ({
    branch: 'main',
    changedCount: dir.includes('dirty') ? 3 : 0,
  })),
  createWorktree: vi.fn(async () => ({ directory: '/repo-wt/new' })),
  removeWorktree: vi.fn(async () => true),
  refreshWorktrees: vi.fn(async () => true),
  listPtySessions: vi.fn(async () => [{ id: 'pty-1' }]),
  removePtySession: vi.fn(async () => true),
  disposeInstance: vi.fn(async () => true),
  subscribeToServerEvents: vi.fn(() => () => {}),
  setCurrentDirectory: vi.fn(),
  navigateToDirectory: vi.fn(),
  restoreWorkspace: vi.fn(),
  setActiveServer: vi.fn(),
  setFocusedServerId: vi.fn(),
  activeServerId: 'srv-active',
}))

vi.mock('../api/client', () => ({ getCurrentProject: mocks.getCurrentProject }))
vi.mock('../api/worktree', () => ({
  listWorktreeEntries: mocks.listWorktreeEntries,
  listWorktreeDetails: mocks.listWorktreeDetails,
  inspectWorktreeState: mocks.inspectWorktreeState,
  createWorktree: mocks.createWorktree,
  removeWorktree: mocks.removeWorktree,
  refreshWorktrees: mocks.refreshWorktrees,
}))
vi.mock('../api/pty', () => ({
  listPtySessions: mocks.listPtySessions,
  removePtySession: mocks.removePtySession,
}))
vi.mock('../api/global', () => ({ disposeInstance: mocks.disposeInstance }))
vi.mock('../api/events', () => ({ subscribeToServerEvents: mocks.subscribeToServerEvents }))
vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => mocks.activeServerId,
    setActiveServer: (id: string) => {
      mocks.activeServerId = id
      mocks.setActiveServer(id)
      return true
    },
  },
}))
vi.mock('../store/multiServerStore', () => ({
  multiServerStore: { setFocusedServerId: mocks.setFocusedServerId },
}))
vi.mock('../hooks', () => ({
  useDirectory: () => ({
    currentDirectory: '/other',
    addDirectory: vi.fn(),
    setCurrentDirectory: mocks.setCurrentDirectory,
  }),
  useRouter: () => ({
    setDirectory: mocks.navigateToDirectory,
    restoreWorkspace: mocks.restoreWorkspace,
  }),
  useVcsInfo: () => ({ vcsInfo: { branch: 'main' }, refresh: vi.fn() }),
  requestGitWorkspaceCatalogRefresh: vi.fn(),
}))

import { WorktreePanel } from './WorktreePanel'

describe('WorktreePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.activeServerId = 'srv-active'
  })

  it('scopes queries and events to the provided serverId and hides delete for root checkout', async () => {
    render(<WorktreePanel directory="/repo-wt/current" serverId="srv-b" />)

    await waitFor(() => expect(mocks.listWorktreeDetails).toHaveBeenCalled())
    expect(mocks.getCurrentProject).toHaveBeenCalledWith('/repo-wt/current', 'srv-b')
    expect(mocks.listWorktreeEntries).toHaveBeenCalledWith('/repo', 'srv-b')
    expect(mocks.subscribeToServerEvents).toHaveBeenCalledWith('srv-b', expect.any(Object))
    expect(mocks.listWorktreeDetails).toHaveBeenCalledWith(expect.any(Array), 'srv-b')

    const removeLabel = i18n.t('components:worktreePanel.removeWorktreeAction')
    expect(screen.getAllByRole('button', { name: removeLabel })).toHaveLength(2)
  })

  it('removes a clean worktree with force=false on the given server', async () => {
    render(<WorktreePanel directory="/repo-wt/clean" serverId="srv-b" />)
    const removeLabel = i18n.t('components:worktreePanel.removeWorktreeAction')
    await waitFor(() => expect(screen.getAllByRole('button', { name: removeLabel })).toHaveLength(2))

    fireEvent.click(screen.getAllByRole('button', { name: removeLabel })[0])
    await waitFor(() => expect(mocks.inspectWorktreeState).toHaveBeenCalledWith('/repo-wt/clean', 'srv-b'))

    const removeText = i18n.t('common:remove')
    const confirmBtn = await screen.findByRole('button', { name: removeText })
    await waitFor(() => expect(confirmBtn).not.toBeDisabled())
    fireEvent.click(confirmBtn)

    await waitFor(() =>
      expect(mocks.removeWorktree).toHaveBeenCalledWith('/repo-wt/clean', '/repo', 'srv-b', { force: false }),
    )
    expect(mocks.listPtySessions).not.toHaveBeenCalled()
    expect(mocks.removePtySession).not.toHaveBeenCalled()
    expect(mocks.restoreWorkspace).toHaveBeenCalledWith('srv-b', null, '/repo')
  })

  it('blocks force removal of a dirty worktree until checkbox is checked and passes force=true', async () => {
    render(<WorktreePanel directory="/repo" serverId="srv-b" />)
    const removeLabel = i18n.t('components:worktreePanel.removeWorktreeAction')
    await waitFor(() => expect(screen.getAllByRole('button', { name: removeLabel })).toHaveLength(2))

    fireEvent.click(screen.getAllByRole('button', { name: removeLabel })[1])
    await waitFor(() => expect(mocks.inspectWorktreeState).toHaveBeenCalledWith('/repo-wt/dirty', 'srv-b'))

    const forceLabel = i18n.t('components:worktreePanel.forceRemoveAction')
    const confirmBtn = await screen.findByRole('button', { name: forceLabel })
    fireEvent.click(confirmBtn)
    expect(mocks.removeWorktree).not.toHaveBeenCalled()

    const checkbox = screen.getByRole('checkbox')
    fireEvent.click(checkbox)
    await waitFor(() => expect(confirmBtn).not.toBeDisabled())
    fireEvent.click(confirmBtn)

    await waitFor(() =>
      expect(mocks.removeWorktree).toHaveBeenCalledWith('/repo-wt/dirty', '/repo', 'srv-b', { force: true }),
    )
    expect(mocks.restoreWorkspace).not.toHaveBeenCalled()
    expect(mocks.listPtySessions).toHaveBeenCalledWith('/repo-wt/dirty', 'srv-b')
  })

  it('opens a worktree on another server with atomic restoreWorkspace and prewritten host snapshot', async () => {
    const { hostWorkspaceStore } = await import('../store/hostWorkspaceStore')
    const spySet = vi.spyOn(hostWorkspaceStore, 'set')
    render(<WorktreePanel directory="/repo" serverId="srv-b" />)

    const openLabel = i18n.t('components:worktreePanel.openSession')
    await waitFor(() => expect(screen.getAllByRole('button', { name: openLabel })).toHaveLength(3))

    fireEvent.click(screen.getAllByRole('button', { name: openLabel })[1])
    expect(mocks.setActiveServer).toHaveBeenCalledWith('srv-b')
    expect(spySet).toHaveBeenCalledWith('srv-b', { sessionKey: null, directory: '/repo-wt/clean' })
    expect(mocks.restoreWorkspace).toHaveBeenCalledWith('srv-b', null, '/repo-wt/clean')
    spySet.mockRestore()
  })

  it('does not apply stale create results to a newly selected directory/server', async () => {
    let resolveCreate: (value: { directory: string }) => void = () => {}
    mocks.createWorktree.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveCreate = resolve
        }),
    )

    const { rerender } = render(<WorktreePanel directory="/repo" serverId="srv-b" />)
    const createLabel = i18n.t('components:worktreePanel.createWorktree')
    await waitFor(() => expect(screen.getAllByRole('button', { name: createLabel }).length).toBeGreaterThan(0))
    fireEvent.click(screen.getAllByRole('button', { name: createLabel })[0])

    const input = await screen.findByPlaceholderText(i18n.t('components:worktreePanel.worktreeNamePlaceholder'))
    fireEvent.change(input, { target: { value: 'feature-x' } })
    const form = input.closest('form')!
    fireEvent.submit(form)

    rerender(<WorktreePanel directory="/other-repo" serverId="srv-c" />)
    await waitFor(() => expect(mocks.getCurrentProject).toHaveBeenCalledWith('/other-repo', 'srv-c'))
    mocks.listWorktreeEntries.mockClear()

    resolveCreate({ directory: '/repo-wt/feature-x' })
    await waitFor(() => expect(mocks.createWorktree).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 20))
    expect(mocks.listWorktreeEntries).not.toHaveBeenCalled()
    expect(mocks.setActiveServer).not.toHaveBeenCalled()
    expect(mocks.restoreWorkspace).not.toHaveBeenCalled()
    expect(mocks.navigateToDirectory).not.toHaveBeenCalled()
  })
})
