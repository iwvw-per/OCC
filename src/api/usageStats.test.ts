import { beforeEach, describe, expect, it, vi } from 'vitest'

// ============================================
// usageStats API — 请求构造 / 解析 / 降级判定
// ============================================

const fetchMock = vi.fn()

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
    getServerBaseUrl: () => 'http://127.0.0.1:4096',
  },
  getUnifiedFetch: async () => fetchMock,
}))

vi.mock('./sdk', () => ({
  buildHeaders: () => ({ Authorization: 'Basic abc' }),
}))

import {
  getUsageStats,
  isUsageStatsUnsupported,
  localTimezone,
  UsageStatsUnsupportedError,
} from './usageStats'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

beforeEach(() => {
  fetchMock.mockReset()
})

describe('getUsageStats', () => {
  it('omits the query string when no options are given', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { sessions: 0 } }))
    const info = await getUsageStats({}, 'local')
    expect(info).toEqual({ sessions: 0 })
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:4096/api/experimental/session/stats', {
      method: 'GET',
      headers: { Authorization: 'Basic abc', Accept: 'application/json' },
    })
  })

  it('encodes every supported query parameter', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: {} }))
    await getUsageStats(
      { from: 1000, to: 2000, project: 'proj 1', timezone: 'Asia/Shanghai', tools: 'detail' },
      'local',
    )
    const [url] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'http://127.0.0.1:4096/api/experimental/session/stats?from=1000&to=2000&project=proj+1&timezone=Asia%2FShanghai&tools=detail',
    )
  })

  it('falls back to the whole payload when the server does not wrap it in data', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ sessions: 3, steps: 9 }))
    await expect(getUsageStats({}, 'local')).resolves.toEqual({ sessions: 3, steps: 9 })
  })

  it('treats 403 and 404 as unsupported so the UI can degrade', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: 'nope' }, 403))
    await expect(getUsageStats({}, 'local')).rejects.toBeInstanceOf(UsageStatsUnsupportedError)

    fetchMock.mockResolvedValue(jsonResponse({ message: 'nope' }, 404))
    const error = await getUsageStats({}, 'local').catch(e => e)
    expect(isUsageStatsUnsupported(error)).toBe(true)
  })

  it('surfaces other failures as plain errors carrying the server message', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: 'boom' }, 500))
    const error = await getUsageStats({}, 'local').catch(e => e)
    expect(isUsageStatsUnsupported(error)).toBe(false)
    expect((error as Error).message).toBe('boom')
  })
})

describe('localTimezone', () => {
  it('returns a non-empty IANA zone', () => {
    expect(localTimezone().length).toBeGreaterThan(0)
  })
})
