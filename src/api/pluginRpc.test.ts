import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn()

vi.mock('../store/serverStore', () => ({
  getUnifiedFetch: () => Promise.resolve(fetchMock),
  serverStore: {
    getActiveServerId: () => 'local',
    getServerBaseUrl: () => 'http://127.0.0.1:4096',
  },
}))

vi.mock('./sdk', () => ({
  buildHeaders: () => ({ Authorization: 'Basic x' }),
}))

const { callPluginRpc, getSessionGoal, isGoalRpcAvailable, PluginRpcError } = await import('./pluginRpc')

function respondJson(body: unknown, ok = true, status = 200) {
  fetchMock.mockResolvedValueOnce({ ok, status, json: async () => body })
}

describe('callPluginRpc', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })

  it('posts to /api/rpc/:id/:method and unwraps output', async () => {
    respondJson({ output: { hello: 'world' } })
    const out = await callPluginRpc<{ hello: string }>('opencode.goal', 'get', { sessionID: 's' }, '/w', 'local')

    expect(out).toEqual({ hello: 'world' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/api/rpc/opencode.goal/get')
    expect(url).toContain('location%5Bdirectory%5D=%2Fw')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ input: { sessionID: 's' } })
  })

  it('returns 204 as undefined', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204 })
    await expect(callPluginRpc('x', 'y')).resolves.toBeUndefined()
  })

  it('marks 404 as unavailable', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 })
    await expect(callPluginRpc('missing', 'get')).rejects.toSatisfy(
      (e: unknown) => e instanceof PluginRpcError && e.unavailable === true && e.status === 404,
    )
  })

  it('marks 500 as an error but not unavailable', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 })
    await expect(callPluginRpc('x', 'y')).rejects.toSatisfy(
      (e: unknown) => e instanceof PluginRpcError && e.unavailable === false,
    )
  })
})

describe('goal helpers', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })

  it('returns the goal state', async () => {
    respondJson({
      output: {
        id: 'g1',
        objective: 'ship it',
        status: 'active',
        rounds: 2,
        maxRounds: 50,
        boot: 'b',
        updatedAt: 10,
      },
    })
    const goal = await getSessionGoal('ses_1')
    expect(goal?.objective).toBe('ship it')
    expect(goal?.status).toBe('active')
  })

  it('returns null when the session has no goal', async () => {
    respondJson({ output: null })
    await expect(getSessionGoal('ses_1')).resolves.toBeNull()
  })

  it('isGoalRpcAvailable is false when the RPC is missing', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 })
    await expect(isGoalRpcAvailable()).resolves.toBe(false)
  })

  it('isGoalRpcAvailable is true when the RPC answers', async () => {
    respondJson({ output: null })
    await expect(isGoalRpcAvailable()).resolves.toBe(true)
  })
})
