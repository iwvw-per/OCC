import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

/**
 * 底部主机资源条（HostQuickSwitcher + HostMetricsBar）在折叠/展开侧栏时不能被卸载。
 *
 * 用户报的是「折叠或展开侧栏时主机指标面板总会重新加载」：根因是折叠态直接把整块
 * 条件渲染掉（`{showLabels && (...)}`），展开时重新挂载 HostMetricsBar，于是重建
 * WebSocket 订阅并重拉 REST 与实例列表。
 *
 * 这里锁定修复后的行为：首次展开前不挂载（避免从未展开却常驻连接），一旦展开过就
 * 保持挂载，折叠只加 `hidden`（display:none），实例与数据都留着。
 */

vi.mock('../../../hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../hooks')>()
  return {
    ...actual,
    useDirectory: () => ({
      currentDirectory: undefined,
      setCurrentDirectory: vi.fn(),
      removeDirectory: vi.fn(),
      reorderDirectories: vi.fn(),
      savedDirectories: [],
      pathInfo: null,
      recentProjects: {},
    }),
    useServerStore: () => ({
      servers: [{ id: 'local', name: 'Local', url: 'http://127.0.0.1:4096' }],
      activeServer: { id: 'local', name: 'Local', url: 'http://127.0.0.1:4096' },
    }),
    useGitWorkspaceCatalog: () => new Map(),
    useMissingDirectories: () => new Set<string>(),
  }
})

vi.mock('../../../hooks/useServerStore', () => ({
  useServerStore: () => ({
    servers: [{ id: 'local', name: 'Local', url: 'http://127.0.0.1:4096' }],
    activeServer: { id: 'local', name: 'Local', url: 'http://127.0.0.1:4096' },
  }),
}))

vi.mock('./SidebarFooter', () => ({ SidebarFooter: () => null }))
vi.mock('./FolderRecentList', () => ({ FolderRecentList: () => null }))
vi.mock('./HostMetricsBar', () => ({ HostMetricsBar: () => null }))
vi.mock('./HostQuickSwitcher', () => ({
  HostQuickSwitcher: () => <div data-host-quick-switcher="" />,
}))
vi.mock('./useProjectGroups', () => ({
  useProjectGroups: () => ({
    folderProjects: [],
    savedDirectoryPaths: [],
    hiddenProjectPaths: [],
    hideProjectDirectory: vi.fn(),
    unhideProjectDirectory: vi.fn(),
    sortedFolderProjects: [],
    currentProject: { id: 'local', worktree: '', name: '', canReorder: false },
    expandedProjectIds: [],
    setExpandedProjectIds: vi.fn(),
    allProjectsCollapsed: true,
    workspaceDirectoriesByProjectId: new Map(),
    projectLastUsedAt: {},
  }),
}))
vi.mock('../../../contexts/useSessionContext', () => ({
  useSessionContext: () => ({
    sessions: [],
    isLoading: false,
    refreshSessions: vi.fn(),
    getSession: vi.fn(),
  }),
}))

vi.mock('../../../store', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../store')>()
  return {
    ...actual,
    layoutStore: { ...actual.layoutStore, setSidebarExpandedProjects: vi.fn(), openRightPanel: vi.fn() },
    useLayoutStore: () => ({
      sidebarChildSessions: 'off',
      sidebarFolderRecents: false,
      sidebarFolderRecentsShowDiff: false,
      sidebarProjectSortField: 'updated',
      sidebarProjectSortDesc: true,
    }),
  }
})

const { SidePanel } = await import('./SidePanel')

const baseProps = {
  onNewSession: () => {},
  onSelectSession: () => {},
  selectedSessionId: null,
  onAddProject: () => {},
  onToggleSidebar: () => {},
}

describe('SidePanel host metrics bar mounting', () => {
  it('lazy-mounts on first expand then keeps mounted (hidden) across collapse', () => {
    const { container, rerender } = render(<SidePanel {...baseProps} isMobile={false} isExpanded={false} />)
    expect(container.querySelector('[data-host-quick-switcher]')).toBeNull()

    rerender(<SidePanel {...baseProps} isMobile={false} isExpanded />)
    expect(container.querySelector('[data-host-quick-switcher]')).not.toBeNull()

    rerender(<SidePanel {...baseProps} isMobile={false} isExpanded={false} />)
    const kept = container.querySelector('[data-host-quick-switcher]')
    expect(kept).not.toBeNull()
    expect(kept?.parentElement?.className).toContain('hidden')
  })
})
