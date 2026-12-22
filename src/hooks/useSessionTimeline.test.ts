// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getSessionTimelineMock = vi.fn()

vi.mock('../api/timeline', () => ({
  getSessionTimeline: (...args: unknown[]) => getSessionTimelineMock(...args),
}))

vi.mock('../api/pluginRpc', () => {
  class PluginRpcError extends Error {
    readonly status: number
    readonly unavailable: boolean
    constructor(message: string, status: number, unavailable: boolean) {
      super(message)
      this.name = 'PluginRpcError'
      this.status = status
      this.unavailable = unavailable
    }
  }
  return { PluginRpcError }
})

vi.mock('../utils/sessionKey', () => ({
  sessionKeyToServerId: () => 'local',
  sessionKeyToSessionId: () => 'ses_raw',
}))

const { useSessionTimeline } = await import('./useSessionTimeline')
const { timelineStore } = await import('../store/timelineStore')
const { PluginRpcError } = await import('../api/pluginRpc')

const STATE = {
  trees: [
    {
      id: 't1',
      sessionID: 'ses_raw',
      title: 'Plan',
      description: '',
      tasks: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  selected: 't1',
  annotations: [],
  reports: [],
}

describe('useSessionTimeline', () => {
  beforeEach(() => {
    timelineStore.reset()
    getSessionTimelineMock.mockReset()
  })

  it('loads the timeline for the raw session id', async () => {
    getSessionTimelineMock.mockResolvedValue(STATE)
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(getSessionTimelineMock).toHaveBeenCalledWith('ses_raw', undefined, 'local')
    expect(result.current.state?.trees[0]?.id).toBe('t1')
    expect(result.current.available).toBe(true)
  })

  it('treats a null RPC result as an empty timeline', async () => {
    getSessionTimelineMock.mockResolvedValue(null)
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.state).toEqual({ trees: [], selected: null, annotations: [], reports: [] })
    expect(result.current.available).toBe(true)
  })

  it('reports available=false when the RPC is missing', async () => {
    getSessionTimelineMock.mockRejectedValue(new PluginRpcError('HTTP 404', 404, true))
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))

    await waitFor(() => expect(result.current.available).toBe(false))
    expect(timelineStore.get('local::ses_raw')?.available).toBe(false)
  })

  it('does not permanently degrade on a transient failure', async () => {
    getSessionTimelineMock.mockRejectedValue(new PluginRpcError('HTTP 500', 500, false))
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))

    await waitFor(() => expect(getSessionTimelineMock).toHaveBeenCalled())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(result.current.available).toBe(true)
    expect(timelineStore.get('local::ses_raw')).toBeUndefined()
  })

  it('does not overwrite a newer event value with an older RPC result', async () => {
    let resolveTimeline!: (value: unknown) => void
    getSessionTimelineMock.mockImplementation(() => new Promise(resolve => { resolveTimeline = resolve }))
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))

    const newer = { ...STATE, selected: null }
    timelineStore.set('local::ses_raw', { state: newer, available: true })

    resolveTimeline(STATE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(result.current.state?.selected).toBeNull()
  })

  it('does not refetch when the store already has an entry', () => {
    timelineStore.set('local::ses_raw', { state: STATE, available: true })
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))

    expect(result.current.state?.trees[0]?.id).toBe('t1')
    expect(getSessionTimelineMock).not.toHaveBeenCalled()
  })

  it('reflects live store updates (no polling)', async () => {
    getSessionTimelineMock.mockResolvedValue(STATE)
    const { result } = renderHook(() => useSessionTimeline('local::ses_raw'))
    await waitFor(() => expect(result.current.state?.trees).toHaveLength(1))

    timelineStore.set('local::ses_raw', {
      state: { ...STATE, selected: null },
      available: true,
    })
    await waitFor(() => expect(result.current.state?.selected).toBeNull())
  })

  it('returns an empty state without a session', () => {
    const { result } = renderHook(() => useSessionTimeline(null))
    expect(result.current.state).toBeNull()
    expect(result.current.loading).toBe(false)
    expect(getSessionTimelineMock).not.toHaveBeenCalled()
  })
})
