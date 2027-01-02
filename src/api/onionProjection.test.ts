import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class McodeHttpError extends Error {
    status: number
    body: unknown
    constructor(status: number, message: string, body?: unknown) {
      super(message)
      this.name = 'McodeHttpError'
      this.status = status
      this.body = body
    }
  }
  return { mcodeRequest: vi.fn(), McodeHttpError }
})

vi.mock('./mcodeClient', () => ({
  McodeHttpError: mocks.McodeHttpError,
  mcodeRequest: (...args: unknown[]) => mocks.mcodeRequest(...args),
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path}`,
}))

vi.mock('../utils/sessionKey', () => ({
  resolveSessionTarget: (id: string, sid?: string) => ({
    sessionId: id.includes('::') ? id.slice(id.indexOf('::') + 2) : id,
    serverId: sid ?? 'local',
  }),
}))

import {
  OnionProjectionUnsupportedError,
  fetchBlockProjection,
  fetchPartProjection,
  fetchTurnProjection,
  peekOnionProjectionSupport,
  resetOnionProjectionSupportCacheForTest,
  setOnionProjectionSupport,
} from './onionProjection'

const turnData = {
  projectionVersion: 1,
  revision: '2:a1',
  turn: { id: 'u1', turnId: 't1', userMessageId: 'u1' },
  node: { id: 'turn:u1', depth: 0, kind: 'turn', summary: { title: 'q' }, childCount: 1 },
  children: [
    { id: 'block:u1:read-group:x', depth: 1, kind: 'read-group', summary: { title: '读取 × 1' }, childCount: 1 },
  ],
  page: { total: 1, hasMore: false },
}

const blockData = {
  projectionVersion: 1,
  revision: '2:a1',
  node: turnData.children[0],
  children: [
    {
      id: 'part:a1:call_1',
      depth: 2,
      kind: 'tool',
      summary: { title: 'read', preview: 'src/a.ts', status: 'completed' },
      childCount: 0,
      expand: { nodeId: 'part:a1:call_1', layer: 'part' },
    },
  ],
  page: { total: 1, hasMore: false },
}

const partData = {
  projectionVersion: 1,
  revision: '2:a1',
  node: { id: 'part:a1:call_1', depth: 3, kind: 'tool', summary: { title: 'read' }, childCount: 0 },
  detail: {
    messageId: 'a1',
    partId: 'part:a1:call_1',
    kind: 'tool',
    toolName: 'read',
    input: { value: '{"file_path":"src/a.ts"}', totalChars: 25, truncated: false, nextOffset: null },
    output: { value: 'ok', totalChars: 2, truncated: false, nextOffset: null },
    hasMore: false,
    nextOffset: null,
  },
}

describe('onionProjection API', () => {
  beforeEach(() => {
    mocks.mcodeRequest.mockReset()
    resetOnionProjectionSupportCacheForTest()
  })

  it('requests L1/L2/L3 with expected query parameters and validates envelopes', async () => {
    mocks.mcodeRequest.mockResolvedValueOnce({ data: turnData })
    const turn = await fetchTurnProjection('srv::ses_1', 'u1', { serverId: 'srv', limit: 20 })
    expect(turn.children).toHaveLength(1)
    expect(mocks.mcodeRequest).toHaveBeenCalledWith(
      'srv',
      '/minimax-desktop/api/v1/session/ses_1/projection?turn=u1&layer=turn&limit=20',
    )
    expect(peekOnionProjectionSupport('srv')).toBe(true)

    mocks.mcodeRequest.mockResolvedValueOnce({ data: blockData })
    await fetchBlockProjection('srv::ses_1', 'u1', 'block:u1:read-group:x', { serverId: 'srv', cursor: '50' })
    expect(mocks.mcodeRequest).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/session/ses_1/projection?turn=u1&layer=block&node=block%3Au1%3Aread-group%3Ax&cursor=50',
    )

    mocks.mcodeRequest.mockResolvedValueOnce({ data: partData })
    const part = await fetchPartProjection('srv::ses_1', 'part:a1:call_1', {
      serverId: 'srv',
      turnKey: 'u1',
      offset: 1024,
    })
    expect(part.detail.output?.value).toBe('ok')
    expect(mocks.mcodeRequest).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/session/ses_1/projection/part?message=a1&part=part%3Aa1%3Acall_1&turn=u1&offset=1024',
    )
  })

  it('marks support false and throws Unsupported for 404/405/501 and invalid shapes', async () => {
    mocks.mcodeRequest.mockRejectedValueOnce(new mocks.McodeHttpError(404, 'route not found'))
    await expect(fetchTurnProjection('srv::ses_1', 'u1', { serverId: 'srv' })).rejects.toBeInstanceOf(
      OnionProjectionUnsupportedError,
    )
    expect(peekOnionProjectionSupport('srv')).toBe(false)

    resetOnionProjectionSupportCacheForTest()
    mocks.mcodeRequest.mockResolvedValueOnce({ data: {} })
    await expect(fetchTurnProjection('srv::ses_1', 'u1', { serverId: 'srv' })).rejects.toBeInstanceOf(
      OnionProjectionUnsupportedError,
    )
    expect(peekOnionProjectionSupport('srv')).toBe(false)
  })

  it('treats bridge not_found body errors as recoverable rather than unsupported', async () => {
    mocks.mcodeRequest.mockRejectedValueOnce(
      new mocks.McodeHttpError(404, 'turn_not_found', { error: 'turn_not_found' }),
    )
    await expect(fetchTurnProjection('srv::ses_1', 'u1', { serverId: 'srv' })).rejects.toBeInstanceOf(
      mocks.McodeHttpError,
    )
    expect(peekOnionProjectionSupport('srv')).toBeUndefined()
  })

  it('propagates recoverable errors without marking unsupported', async () => {
    mocks.mcodeRequest.mockRejectedValueOnce(new mocks.McodeHttpError(502, 'upstream failed'))
    await expect(fetchTurnProjection('srv::ses_1', 'u1', { serverId: 'srv' })).rejects.toBeInstanceOf(
      mocks.McodeHttpError,
    )
    expect(peekOnionProjectionSupport('srv')).toBeUndefined()
    setOnionProjectionSupport('srv', true)
    expect(peekOnionProjectionSupport('srv')).toBe(true)
  })
})
