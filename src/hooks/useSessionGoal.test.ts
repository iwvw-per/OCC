// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getSessionGoalMock = vi.fn()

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
  return {
    PluginRpcError,
    getSessionGoal: (...args: unknown[]) => getSessionGoalMock(...args),
  }
})

vi.mock('../utils/sessionKey', () => ({
  sessionKeyToServerId: () => 'local',
  sessionKeyToSessionId: () => 'ses_raw',
}))

const { useSessionGoal } = await import('./useSessionGoal')
const { goalStore } = await import('../store/goalStore')
const { PluginRpcError } = await import('../api/pluginRpc')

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
    getSessionGoalMock.mockRejectedValue(new PluginRpcError('HTTP 404', 404, true))
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))

    await waitFor(() => expect(result.current.available).toBe(false))
    expect(result.current.goal).toBeNull()
    expect(goalStore.get('local::ses_raw')?.available).toBe(false)
  })

  it('does not permanently degrade on a transient failure', async () => {
    // 网络/5xx 不是「没有该能力」:不能写 available=false,否则一次抖动后
    // 目标条再也不出现(effect 只在 store 为空时跑一次)。
    getSessionGoalMock.mockRejectedValue(new PluginRpcError('HTTP 500', 500, false))
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))

    await waitFor(() => expect(getSessionGoalMock).toHaveBeenCalled())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(result.current.available).toBe(true)
    expect(goalStore.get('local::ses_raw')).toBeUndefined()
  })

  it('does not overwrite a newer event value with an older RPC result', async () => {
    let resolveGoal!: (value: unknown) => void
    getSessionGoalMock.mockImplementation(
      () => new Promise(resolve => { resolveGoal = resolve }),
    )
    const { result } = renderHook(() => useSessionGoal('local::ses_raw'))

    // 事件先到(自动轮次推进)
    const newer = { ...GOAL, rounds: 3, updatedAt: 9 }
    goalStore.set('local::ses_raw', { goal: newer, available: true })

    // 更旧的 RPC 结果后到:必须被丢弃
    resolveGoal(GOAL)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(result.current.goal?.rounds).toBe(3)
    expect(result.current.goal?.updatedAt).toBe(9)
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
