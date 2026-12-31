import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestMock, serverBackendMock } = vi.hoisted(() => ({
  requestMock: vi.fn(),
  serverBackendMock: vi.fn(),
}))

vi.mock('./mcodeClient', () => ({
  mcodeRequest: (...args: unknown[]) => requestMock(...args),
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path.startsWith('/') ? path : `/${path}`}`,
}))

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'srv',
    getServerBackend: (serverId: string) => serverBackendMock(serverId),
    getServerBaseUrl: () => 'http://127.0.0.1:4097',
  },
  getUnifiedFetch: async () => fetch,
}))

vi.mock('./sdkV2', () => ({ getV2Client: vi.fn() }))

import { getShellOutput } from './shell'

describe('getShellOutput (mcode)', () => {
  beforeEach(() => {
    requestMock.mockReset()
    serverBackendMock.mockReset()
    serverBackendMock.mockReturnValue('mcode')
  })

  it('reads background task output through the mcode offset endpoint', async () => {
    requestMock.mockResolvedValue({
      content: 'line one\n',
      next_offset: 129,
      truncated: false,
      status: 1,
    })
    const page = await getShellOutput('bg_1', {
      serverId: 'srv',
      sessionID: 'mcode-local::mvs_1',
      cursor: 50,
      limit: 1000,
    })
    expect(requestMock).toHaveBeenCalledWith(
      'srv',
      '/minimax-desktop/api/v1/session/mvs_1/background-tasks/bg_1/output?offset=50&limit=1000',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(page).toEqual({ output: 'line one\n', cursor: 129, size: 129, truncated: false })
  })

  it('requires a session id for mcode background output', async () => {
    await expect(getShellOutput('bg_1', { serverId: 'srv' })).rejects.toThrow(/session id/)
  })
})
