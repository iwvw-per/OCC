import { beforeEach, describe, expect, it, vi } from 'vitest'

// ============================================
// opencodeFeatures API — 路径/参数构造与错误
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
  cancelBackgroundJob,
  listBackgroundJobs,
  deleteArtifact,
  deleteSavedPermission,
  exportSession,
  FeatureRequestError,
  getUsageLimits,
  listArtifacts,
  listSavedPermissions,
  putInstructionEntry,
  updatablePluginTargets,
  webSearch,
} from './opencodeFeatures'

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

describe('listBackgroundJobs', () => {
  it('passes sessionID to the server for filtering', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))
    await listBackgroundJobs('local', 'ses_1')
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/experimental/job?sessionID=ses_1')
  })

  it('omits the query without a sessionID', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))
    await listBackgroundJobs('local')
    const url = String(fetchMock.mock.calls[0][0])
    expect(url.endsWith('/api/experimental/job')).toBe(true)
  })

  it('can request descendants', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))
    await listBackgroundJobs('local', 'ses_1', { descendants: true })
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('sessionID=ses_1')
    expect(url).toContain('descendants=true')
  })
})

describe('location scoping', () => {
  it('appends location[directory] for location-scoped endpoints', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))
    await listArtifacts('/repo/app', 'local')
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://127.0.0.1:4096/api/experimental/artifacts?location%5Bdirectory%5D=%2Frepo%2Fapp',
    )
  })

  it('omits the query when no directory is given', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: null }))
    await getUsageLimits(undefined, 'local')
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:4096/api/experimental/usage/limits')
  })
})

describe('unwrapping', () => {
  it('unwraps the data envelope', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'p1', projectID: 'x', action: 'shell', resource: '*' }] }))
    await expect(listSavedPermissions('local')).resolves.toHaveLength(1)
  })

  it('accepts 204 with no body', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 204,
      json: async () => {
        throw new Error('no body')
      },
    } as unknown as Response)
    await expect(cancelBackgroundJob('job-1', 'local')).resolves.toBeUndefined()
    await expect(deleteArtifact('art_1', undefined, 'local')).resolves.toBeUndefined()
    await expect(deleteSavedPermission('perm-1', 'local')).resolves.toBeUndefined()
  })
})

describe('request bodies', () => {
  it('posts a websearch query', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { results: [] } }))
    await webSearch('hello', 'exa', '/repo', 'local')
    const [, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ query: 'hello', providerID: 'exa' })
  })

  it('puts an instruction entry value', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 204, json: async () => ({}) } as unknown as Response)
    await putInstructionEntry('ses_1', 'plan', { step: 1 }, 'local')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:4096/api/experimental/session/ses_1/instructions/entries/plan')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ value: { step: 1 } })
  })

  it('adds the sanitize flag on export', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: {} }))
    await exportSession('ses_1', true, 'local')
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://127.0.0.1:4096/api/experimental/session/ses_1/export?sanitize=true',
    )
  })
})

describe('updatablePluginTargets', () => {
  it('returns only outdated package targets (never builtin/local ids)', () => {
    const plugins = [
      { id: 'opencode.tool.read', source: { type: 'builtin' } },
      { id: 'p1', source: { type: 'package', target: 'pkg-a', version: '1.0.0', outdated: true } },
      { id: 'p2', source: { type: 'package', target: 'pkg-b', version: '1.0.0' } },
      { id: 'l', source: { type: 'local', path: '/x' } },
      { id: 's', source: { type: 'sdk' } },
    ] as never
    expect(updatablePluginTargets(plugins)).toEqual(['pkg-a'])
  })
})

describe('errors', () => {
  it('surfaces the server message and status', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: 'nope' }, 403))
    const error = await listArtifacts(undefined, 'local').catch(e => e)
    expect(error).toBeInstanceOf(FeatureRequestError)
    expect(error.status).toBe(403)
    expect(error.message).toBe('nope')
  })
})
