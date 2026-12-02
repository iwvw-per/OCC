import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getSessionGoalMock = vi.fn()

vi.mock('../api/pluginRpc', () => ({
  getSessionGoal: (...args: unknown[]) => getSessionGoalMock(...args),
}))

vi.mock('../utils/sessionKey', () => ({
  sessionKeyToServerId: () => 'local',
  sessionKeyToSessionId: () => 'ses_raw',
}))

const { useSessionGoal } = await import('./useSessionGoal')

describe('useSessionGoal', () => {
  beforeEach(() => {
    getSessionGoalMock.mockReset()
  })

  it('loads the goal for the raw session id', async () => {
    getSessionGoalMock.mockResolvedValue({ id: 'g1', objective: 'ship', status: 'active', rounds: 0, maxRounds: 50, boot: 'b', updatedAt: 1 })
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(getSessionGoalMock).toHaveBeenCalledWith('ses_raw', undefined, 'local')
    expect(result.current.goal?.objective).toBe('ship')
    expect(result.current.available).toBe(true)
  })

  it('reports available=false when the RPC is missing', async () => {
    getSessionGoalMock.mockRejectedValue(new Error('HTTP 404'))
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.available).toBe(false)
    expect(result.current.goal).toBeNull()
  })

  it('returns no goal without a session', () => {
    const { result } = renderHook(() => useSessionGoal(null))
    expect(result.current.goal).toBeNull()
    expect(getSessionGoalMock).not.toHaveBeenCalled()
  })
})
