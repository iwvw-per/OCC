import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitWorkspaceCatalog } from '../../../hooks/useGitWorkspaceCatalog'

const rootDir = '/opt/code/OCC'
const worktreeDir = '/root/.local/share/opencode/worktree/523b0c/mobile-ux-opt'
const savedDirectories = [
  { path: rootDir, name: 'OCC', addedAt: 1 },
  { path: worktreeDir, name: 'mobile-ux-opt', addedAt: 2 },
]

const hiddenProjects: string[] = []
const noMissingDirectories = new Set<string>()

const mocks = vi.hoisted(() => ({
  useGitWorkspaceCatalog: vi.fn(),
  useMissingDirectories: vi.fn(),
}))

vi.mock('../../../hooks', () => ({
  useDirectory: () => ({ savedDirectories, recentProjects: {} }),
  useGitWorkspaceCatalog: (...args: unknown[]) => mocks.useGitWorkspaceCatalog(...args),
  useMissingDirectories: (...args: unknown[]) => mocks.useMissingDirectories(...args),
}))

vi.mock('../../../hooks/useProjectLastUsedAt', () => ({
  useProjectLastUsedAt: () => ({}),
}))

vi.mock('../../../store', () => ({
  layoutStore: { setSidebarExpandedProjects: vi.fn() },
  useLayoutSelector: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      sidebarExpandedProjects: [],
      sidebarProjectSortField: 'updated',
      sidebarProjectSortDesc: true,
    }),
}))

vi.mock('../../../store/sessionActivityStore', () => ({
  sessionActivityStore: {
    subscribe: () => () => {},
    getVersion: () => 0,
    getDirectoryAnchor: () => undefined,
  },
}))

vi.mock('../../../storage/appData', () => ({
  hiddenProjectsStore: {
    subscribe: () => () => {},
    get: () => hiddenProjects,
  },
  hideProject: vi.fn(),
  unhideProject: vi.fn(),
}))

import { useProjectGroups } from './useProjectGroups'

describe('useProjectGroups git workspace catalog', () => {
  beforeEach(() => {
    mocks.useGitWorkspaceCatalog.mockReset()
    mocks.useMissingDirectories.mockReset()
    mocks.useMissingDirectories.mockReturnValue(noMissingDirectories)
    const catalog: GitWorkspaceCatalog = new Map([
      [
        rootDir,
        {
          isGit: true,
          rootDirectory: rootDir,
          workspaces: [rootDir, worktreeDir],
          rootExists: true,
        },
      ],
      [
        worktreeDir,
        {
          isGit: true,
          rootDirectory: rootDir,
          workspaces: [rootDir, worktreeDir],
          rootExists: true,
        },
      ],
    ])
    mocks.useGitWorkspaceCatalog.mockReturnValue({ catalog })
  })

  it('queries git workspace metadata from host storage server instead of active mcode server', () => {
    const { result } = renderHook(() =>
      useProjectGroups({
        activeServerId: 'arm-mcode',
        storageServerId: 'arm-opencode',
        currentDirectory: rootDir,
      }),
    )

    expect(mocks.useGitWorkspaceCatalog).toHaveBeenCalledWith(
      expect.arrayContaining([rootDir, worktreeDir]),
      'arm-opencode',
    )
    expect(mocks.useMissingDirectories).toHaveBeenCalledWith([rootDir, worktreeDir], 'arm-opencode')
    // 两个目录都属于 OCC 仓库：worktree 被聚合进同一项目，不能再裂成
    // 「OCC」和「mobile-ux-opt」两行并重复展示同一批会话。
    expect(result.current.folderProjects).toHaveLength(1)
    expect(result.current.folderProjects[0].id).toBe(rootDir)
    expect(result.current.folderProjects[0].memberDirectories).toEqual([rootDir, worktreeDir])
    expect(result.current.workspaceDirectoriesByProjectId.get(rootDir)).toEqual([rootDir, worktreeDir])
  })

  it('falls back to active server when host storage server is not provided', () => {
    mocks.useGitWorkspaceCatalog.mockReturnValue({ catalog: new Map() })
    renderHook(() =>
      useProjectGroups({
        activeServerId: 'arm-mcode',
        currentDirectory: rootDir,
      }),
    )

    expect(mocks.useGitWorkspaceCatalog).toHaveBeenCalledWith(expect.any(Array), 'arm-mcode')
  })
})
