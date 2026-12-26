import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { updateSessionMock, useSessionsMock, sessionState } = vi.hoisted(() => ({
  updateSessionMock: vi.fn(),
  useSessionsMock: vi.fn(),
  sessionState: {
    sessions: [] as Array<{ id: string; title: string; directory: string; time?: { updated?: number } }>,
  },
}))

vi.mock('../../../api', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../api')>()
  return {
    ...actual,
    updateSession: (...args: unknown[]) => updateSessionMock(...args),
  }
})

vi.mock('../../../hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../hooks')>()
  return {
    ...actual,
    useSessions: (...args: unknown[]) => useSessionsMock(...args),
    useDelayedRender: () => true,
    useVcsInfo: () => ({ vcsInfo: null, isLoading: false }),
  }
})

vi.mock('../../../hooks/useInputCapabilities', () => ({
  useInputCapabilities: () => ({ preferTouchUi: false }),
}))

vi.mock('../../../hooks/useLongPress', () => ({
  useLongPress: () => ({}),
}))

vi.mock('../../../hooks/useInView', () => ({
  useInView: () => ({ ref: () => {}, inView: true }),
}))

vi.mock('../../../contexts/useDirectory', () => ({
  useDirectory: () => ({ recentProjects: {} }),
}))

vi.mock('../../../store', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../store')>()
  return {
    ...actual,
    useLayoutSelector: (selector: (state: { sidebarFolderRecentsShowDiff: boolean }) => unknown) =>
      selector({ sidebarFolderRecentsShowDiff: false }),
  }
})

vi.mock('../../sessions', () => ({
  SessionListItem: ({
    session,
    onArchive,
  }: {
    session: { id: string }
    onArchive?: () => void | Promise<void>
  }) => (
    <button data-testid={`archive-${session.id}`} onClick={() => void onArchive?.()}>
      archive
    </button>
  ),
}))

const { FolderRecentList } = await import('./FolderRecentList')

describe('FolderRecentList 归档会话', () => {
  beforeEach(() => {
    updateSessionMock.mockReset().mockResolvedValue({})
    sessionState.sessions = [
      { id: 'session-a', title: '会话 A', directory: '/workspace/demo', time: { updated: 2 } },
    ]
    useSessionsMock.mockReset().mockImplementation(() => ({
      sessions: sessionState.sessions,
      isLoading: false,
      isLoadingMore: false,
      error: null,
      hasMore: false,
      loadMore: vi.fn(),
      collapse: vi.fn(),
      refresh: vi.fn(async () => {}),
      patchLocalSession: vi.fn(),
      removeLocalSession: vi.fn(),
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function renderList(selectedSessionId: string | null, onArchivedSelectedSession: () => void) {
    return (
      <FolderRecentList
        projects={[{ id: 'project-1', name: 'Demo', worktree: '/workspace/demo', canReorder: false }]}
        serverId="local"
        selectedSessionId={selectedSessionId}
        expandedProjectIds={['project-1']}
        onExpandedProjectIdsChange={vi.fn()}
        onSelectProject={vi.fn()}
        onSelectSession={vi.fn()}
        onRenameSession={vi.fn(async () => {})}
        onDeleteSession={vi.fn(async () => {})}
        onArchivedSelectedSession={onArchivedSelectedSession}
        onReorderProject={vi.fn()}
      />
    )
  }

  it('归档完成前切到别的会话时，不跳回欢迎页', async () => {
    vi.useFakeTimers()
    let resolveArchive: (() => void) | undefined
    updateSessionMock.mockReturnValue(
      new Promise<void>(resolve => {
        resolveArchive = () => resolve()
      }),
    )
    const onArchivedSelectedSession = vi.fn()
    const { getByTestId, rerender } = render(renderList('local::session-a', onArchivedSelectedSession))

    fireEvent.click(getByTestId('archive-session-a'))
    rerender(renderList('local::session-b', onArchivedSelectedSession))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(updateSessionMock).toHaveBeenCalled()
    await act(async () => {
      resolveArchive?.()
      await Promise.resolve()
    })

    expect(onArchivedSelectedSession).not.toHaveBeenCalled()
  })

  it('仍停留在被归档会话时，归档完成后触发回欢迎页', async () => {
    vi.useFakeTimers()
    const onArchivedSelectedSession = vi.fn()
    const { getByTestId } = render(renderList('local::session-a', onArchivedSelectedSession))

    fireEvent.click(getByTestId('archive-session-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })

    expect(onArchivedSelectedSession).toHaveBeenCalledTimes(1)
  })
})
