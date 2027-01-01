import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('../../mcodeClient', () => ({
  mcodeRequest: (...args: unknown[]) => requestMock(...args),
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path.startsWith('/') ? path : `/${path}`}`,
}))

beforeEach(() => {
  requestMock.mockReset()
})

describe('mcode P0 correctness regressions', () => {
  it('never uses last_msg_id (newest) as the next page cursor', async () => {
    const { nativeListMessages } = await import('./native')
    requestMock.mockResolvedValue({
      messages: [
        { msg_id: 'oldest_1', role: 'assistant', msg_content: 'a', timestamp: 1 },
        { msg_id: 'newest_2', role: 'assistant', msg_content: 'b', timestamp: 2 },
      ],
      has_more: true,
      last_msg_id: 'newest_2',
    })
    const page = await nativeListMessages('mcode-server', { sessionID: 'mvs_1', limit: 2 })
    expect(page.nextCursor).toBe('oldest_1')
  })

  it('maps session_projects to projectID during session search', async () => {
    const { nativeListSessions } = await import('./native')
    requestMock.mockResolvedValue({
      sessions: [
        {
          session_id: 'mvs_1',
          workspace_dir: 'E:\\Code\\OCC',
          status: { status_type: 0 },
          created_at: 1,
          updated_at: 2,
        },
      ],
      session_projects: [{ session_id: 'mvs_1', project_key: 'workspace:E:\\Code\\OCC' }],
      has_more: false,
    })
    const result = await nativeListSessions('mcode-server', { directory: 'E:/Code/OCC', limit: 10 })
    expect(result.sessions[0]?.projectID).toBe('workspace:E:\\Code\\OCC')
  })

  it('resolves project id/name from /projects by directory semantics', async () => {
    const { nativeResolveMcodeProject } = await import('./native')
    requestMock.mockResolvedValue({
      projects: [
        {
          project: {
            key: 'workspace:E:\\Code\\OCC',
            workspace_dir: 'E:\\Code\\OCC',
            display_name: 'OCC',
            created_at: 1,
            updated_at: 2,
          },
        },
      ],
    })
    await expect(nativeResolveMcodeProject('mcode-server', 'E:/Code/OCC')).resolves.toEqual({
      id: 'workspace:E:\\Code\\OCC',
      directory: 'E:\\Code\\OCC',
      name: 'OCC',
    })
  })

  it('queries both slash styles for /project/sessions and merges unique sessions', async () => {
    const { nativeGetProjectSessions } = await import('./native')
    requestMock.mockImplementation(async (_serverId: string, url: string) => {
      if (url.includes('workspace_dir=E%3A%5CCode%5COCC') || url.includes('workspace_dir=E:\\Code\\OCC')) {
        return { sessions: [{ session_id: 's_back', workspace_dir: 'E:\\Code\\OCC', created_at: 1, updated_at: 2 }] }
      }
      return {
        sessions: [
          { session_id: 's_forward', workspace_dir: 'E:/Code/OCC', created_at: 1, updated_at: 2 },
          { session_id: 's_back', workspace_dir: 'E:\\Code\\OCC', created_at: 1, updated_at: 2 },
        ],
      }
    })
    const sessions = await nativeGetProjectSessions('mcode-server', { directory: 'E:\\Code\\OCC' })
    expect(sessions.map(session => session.id).sort()).toEqual(['s_back', 's_forward'])
  })
})
