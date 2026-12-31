import { describe, expect, it } from 'vitest'
import { composeSidebarProjects, type ProjectItem } from './useProjectGroups'

function project(path: string, extra: Partial<ProjectItem> = {}): ProjectItem {
  return { id: path, worktree: path, name: path.split('/').pop() || path, ...extra }
}

describe('composeSidebarProjects', () => {
  it('only lists saved projects plus the current route directory', () => {
    const saved = [project('/opt/code/OCC'), project('/opt/code/API-Monitor')]
    const currentProject = project('/opt/code/OCC')

    const rows = composeSidebarProjects(saved, undefined, currentProject, new Set())

    expect(rows.map(item => item.worktree)).toEqual(['/opt/code/OCC', '/opt/code/API-Monitor'])
    // 服务器 pathInfo 的 cwd（/opt/api-monitor-agent）不再作为派生项目混入列表。
    expect(rows.some(item => item.worktree === '/opt/api-monitor-agent')).toBe(false)
  })

  it('adds the current route directory when it is not saved yet', () => {
    const saved = [project('/opt/code/OCC')]
    const currentProject = project('/tmp/unsaved', { isDerived: true })

    const rows = composeSidebarProjects(saved, '/tmp/unsaved', currentProject, new Set())

    expect(rows.map(item => item.worktree)).toEqual(['/opt/code/OCC', '/tmp/unsaved'])
    expect(rows[1].canReorder).toBe(false)
  })

  it('hides projects in the hidden set after composing', () => {
    const saved = [project('/opt/code/OCC'), project('/opt/komidash')]
    const currentProject = project('/opt/code/OCC')

    const rows = composeSidebarProjects(saved, undefined, currentProject, new Set(['/opt/komidash']))

    expect(rows.map(item => item.worktree)).toEqual(['/opt/code/OCC'])
  })
})
