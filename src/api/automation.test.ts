import { beforeEach, describe, expect, it, vi } from 'vitest'

// ============================================
// automation API — 请求构造 / 解析 / 错误降级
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
  AutomationRequestError,
  createAutomation,
  deleteAutomation,
  listAutomations,
  pauseAutomation,
  resumeAutomation,
} from './automation'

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

describe('listAutomations', () => {
  it('omits the query string when no filter is given', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))
    await expect(listAutomations('local')).resolves.toEqual([])
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:4096/api/experimental/automation', {
      method: 'GET',
      headers: { Authorization: 'Basic abc', Accept: 'application/json' },
      body: undefined,
    })
  })

  it('encodes sessionID and directory filters', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))
    await listAutomations('local', { sessionID: 'ses_1', directory: '/tmp/a b' })
    const [url] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'http://127.0.0.1:4096/api/experimental/automation?sessionID=ses_1&directory=%2Ftmp%2Fa+b',
    )
  })
})

describe('createAutomation', () => {
  it('posts the payload and unwraps data', async () => {
    const info = { id: 'aut_1', name: 'x' }
    const input = {
      name: 'x',
      trigger: { type: 'every', every: '1 hour' } as const,
      action: { type: 'shell', command: 'echo hi' } as const,
    }
    fetchMock.mockResolvedValue(jsonResponse({ data: info }))
    await expect(createAutomation('local', input)).resolves.toBe(info)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:4096/api/experimental/automation')
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual(input)
  })
})

describe('pause / resume / delete', () => {
  it('calls the paused and resume sub-resources', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: {} }))
    await pauseAutomation(undefined, 'aut_1')
    await resumeAutomation(undefined, 'aut_1')
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:4096/api/experimental/automation/aut_1/pause')
    expect(fetchMock.mock.calls[1][0]).toBe('http://127.0.0.1:4096/api/experimental/automation/aut_1/resume')
  })

  it('accepts 204 with no body', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 204,
      json: async () => {
        throw new Error('no body')
      },
    } as unknown as Response)
    await expect(deleteAutomation('local', 'aut_1')).resolves.toBeUndefined()
  })
})

describe('error handling', () => {
  it('reads the server message and marks 403 as unsupported', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: 'Automations are disabled' }, 403))
    const error = await listAutomations('local').catch(e => e)
    expect(error).toBeInstanceOf(AutomationRequestError)
    expect(error.message).toBe('Automations are disabled')
    expect(error.status).toBe(403)
    expect(error.unsupported).toBe(true)
  })

  it('marks 400 as a normal (non-unsupported) failure', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: 'Invalid time' }, 400))
    const error = await listAutomations('local').catch(e => e)
    expect(error.status).toBe(400)
    expect(error.unsupported).toBe(false)
  })
})