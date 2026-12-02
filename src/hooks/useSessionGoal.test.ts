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
const { goalStore } = await import('../store/goalStore')

const GOAL = {
  id: 'g1',
  objective: 'ship',
  status: 'active' as const,
  rounds: 0,
  maxRounds: 50,
  boot: 'b',
  updatedAt: 1,
}

describe('useSessionGoal', () => {
  beforeEach(() => {
    goalStore.reset()
    getSessionGoalMock.mockReset()
  })

  it('loads the goal for the raw session id', async () => {
    getSessionGoalMock.mockResolvedValue(GOAL)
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

  it('does not refetch when the store already has an entry (event came first)', () => {
    goalStore.set('local::ses_raw', { goal: GOAL, available: true })
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))

    expect(result.current.goal?.objective).toBe('ship')
    expect(getSessionGoalMock).not.toHaveBeenCalled()
  })

  it('reflects live goal-store updates (no polling)', async () => {
    getSessionGoalMock.mockResolvedValue(GOAL)
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))
    await waitFor(() => expect(result.current.goal?.status).toBe('active'))

    // 模拟 rpc.opencode.goal.changed 事件写入
    goalStore.set('local::ses_raw', { goal: { ...GOAL, status: 'paused', updatedAt: 2 }, available: true })
    await waitFor(() => expect(result.current.goal?.status).toBe('paused'))
  })

  it('returns no goal without a session', () => {
    const { result } = renderHook(() => useSessionGoal(null))
    expect(result.current.goal).toBeNull()
    expect(result.current.loading).toBe(false)
    expect(getSessionGoalMock).not.toHaveBeenCalled()
  })
})