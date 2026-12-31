import { describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../mcodeClient', () => ({
  mcodeRequest: request,
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path}`,
}))

import { mcodeTimeline } from './timeline'

describe('mcodeTimeline adapter', () => {
  it('get 走 bridge timeline/get 并编码 session_id', async () => {
    request.mockResolvedValueOnce({ trees: [], selected: null, annotations: [], reports: [] })
    await mcodeTimeline.get('mc', { sessionID: 'ses/a' })
    expect(request).toHaveBeenCalledWith(
      'mc',
      '/minimax-desktop/api/v1/timeline/get?session_id=ses%2Fa',
    )
  })

  it('写操作转发到对应 bridge 路由', async () => {
    request.mockResolvedValue({ output: 'ok', view: { trees: [], selected: null, annotations: [], reports: [] } })
    await mcodeTimeline.control('mc', { sessionID: 's', tree: 't', action: 'pause' })
    expect(request).toHaveBeenLastCalledWith('mc', '/minimax-desktop/api/v1/timeline/control', {
      method: 'POST',
      body: { sessionID: 's', tree: 't', action: 'pause' },
    })
    await mcodeTimeline.annotate('mc', { sessionID: 's', text: 'hi' })
    expect(request).toHaveBeenLastCalledWith('mc', '/minimax-desktop/api/v1/timeline/annotate', {
      method: 'POST',
      body: { sessionID: 's', text: 'hi' },
    })
  })

  it('configGet / configSet 走 timeline/config', async () => {
    request.mockResolvedValue({ reminderIterations: 8 })
    await mcodeTimeline.configGet('mc')
    expect(request).toHaveBeenLastCalledWith('mc', '/minimax-desktop/api/v1/timeline/config')
    await mcodeTimeline.configSet('mc', { reminderIterations: 4 })
    expect(request).toHaveBeenLastCalledWith('mc', '/minimax-desktop/api/v1/timeline/config', {
      method: 'PUT',
      body: { reminderIterations: 4 },
    })
  })
})
