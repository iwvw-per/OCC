import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./sdk', () => ({
  buildHeaders: () => ({}),
}))

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'mcode-srv',
    getServerBaseUrl: () => 'http://bridge.local',
    getServerAuth: () => undefined,
    getActiveAuth: () => undefined,
  },
  makeAuthHeader: () => ({}),
  getUnifiedFetch: async () => globalThis.fetch,
}))

vi.mock('../utils/sessionKey', () => ({
  resolveSessionTarget: (sessionId: string, serverId?: string) => ({ sessionId, serverId: serverId ?? 'mcode-srv' }),
}))

vi.mock('../utils/directoryUtils', () => ({
  formatPathForApi: (dir?: string) => dir,
  directoryCacheKey: (dir?: string | null) => dir ?? '',
}))

vi.mock('../utils/perServerStorage', () => ({
  serverStorage: {
    getJSONFor: () => undefined,
    setJSONFor: () => {},
  },
}))

vi.mock('./harness/registry', () => ({
  getHarnessId: () => 'mcode',
  getHarnessCapabilities: () => ({ turnSummaries: true, lightweightProjection: false }),
  getHarness: () => ({}),
}))

import { getSessionLightweightMessages, resetLightweightInflight } from './message'

function turnEntry(id: string, created: number, reply: string) {
  return {
    type: 'turn',
    id,
    time: { created },
    user: { text: `question ${id}` },
    replies: [{ text: reply, messageID: `${id}-reply` }],
    stats: { reasoningCount: 0, stepCount: 0 },
    settled: true,
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('getSessionLightweightMessages (mcode bridge summary)', () => {
  beforeEach(() => {
    resetLightweightInflight()
    vi.unstubAllGlobals()
  })

  it('merges every summary page on first screen and stops at cursor exhaustion', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('before=')) {
        expect(url).toContain('before=anchor-2')
        expect(url).toContain('limit=100')
        return Promise.resolve(
          jsonResponse({
            data: [turnEntry('u1', 100, 'a1'), turnEntry('u2', 200, 'a2')],
            cursor: {},
          }),
        )
      }
      expect(url).toContain('limit=100')
      return Promise.resolve(
        jsonResponse({
          data: [turnEntry('u3', 300, 'a3')],
          cursor: { next: 'anchor-2' },
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await getSessionLightweightMessages('ses-1', '/dir', 'mcode-srv')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.hasMore).toBe(false)
    expect(result.nextCursor).toBeUndefined()
    expect(result.messages.map(m => m.info.id)).toEqual([
      'u1',
      'u1-reply',
      'u2',
      'u2-reply',
      'u3',
      'u3-reply',
    ])
    expect([...(result.turns?.keys() ?? [])]).toEqual(['u1', 'u2', 'u3'])
  })

  it('keeps single-page semantics when a cursor is provided', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      expect(url).toContain('before=anchor-2')
      expect(url).toContain('limit=3')
      return Promise.resolve(
        jsonResponse({
          data: [turnEntry('u1', 100, 'a1')],
          cursor: { next: 'anchor-1' },
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await getSessionLightweightMessages('ses-1', '/dir', 'mcode-srv', { cursor: 'anchor-2' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.hasMore).toBe(true)
    expect(result.nextCursor).toBe('anchor-1')
    expect(result.messages.map(m => m.info.id)).toEqual(['u1', 'u1-reply'])
  })

  it('surfaces compaction markers returned inside summary pages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          data: [
            turnEntry('u1', 100, 'a1'),
            { type: 'compaction', id: 'comp-1', time: { created: 250 }, status: 'completed', summaryChars: 0 },
            turnEntry('u2', 300, 'a2'),
          ],
          cursor: {},
        }),
      ),
    )

    const result = await getSessionLightweightMessages('ses-1', '/dir', 'mcode-srv')

    expect(result.compactedAt).toBe(250)
    expect(result.compaction?.id).toBe('comp-1')
    expect(result.compactions?.map(row => row.id)).toEqual(['comp-1'])
  })

  it('stops paging if the bridge repeats the same cursor', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [turnEntry('u1', 100, 'a1')],
        cursor: { next: 'stuck' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await getSessionLightweightMessages('ses-1', '/dir', 'mcode-srv')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.hasMore).toBe(true)
    expect(result.nextCursor).toBe('stuck')
  })
})
