import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getActiveModelsMock, syncKnownModelsMock } = vi.hoisted(() => ({
  getActiveModelsMock: vi.fn(),
  syncKnownModelsMock: vi.fn(),
}))

vi.mock('../api', () => ({ getActiveModels: getActiveModelsMock }))
vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
    onServerChange: () => () => {},
  },
}))
vi.mock('../store/modelVisibilityStore', () => ({
  modelVisibilityStore: { syncKnownModels: syncKnownModelsMock },
}))
vi.mock('../i18n', () => ({ default: { t: (key: string) => key } }))

const MODEL = { id: 'm1', name: 'M1', providerId: 'p1', providerName: 'P1' }

describe('useModels 拉取与重试', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    getActiveModelsMock.mockReset()
    syncKnownModelsMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('失败后不设次数上限，持续重试直到成功', async () => {
    getActiveModelsMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([MODEL])

    await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 8_000 + 15_000 + 30_000)

    expect(getActiveModelsMock.mock.calls.length).toBeGreaterThan(5)
  })

  it('回到前台时对空列表补拉一次', async () => {
    getActiveModelsMock.mockRejectedValue(new Error('offline'))

    await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    const before = getActiveModelsMock.mock.calls.length

    getActiveModelsMock.mockResolvedValue([MODEL])
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)

    expect(getActiveModelsMock.mock.calls.length).toBeGreaterThan(before)
  })
})
