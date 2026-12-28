import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invalidateMicroCache } from '../utils/microCache'
import { getActiveModels } from './client'

const { nativeGetProvidersMock } = vi.hoisted(() => ({ nativeGetProvidersMock: vi.fn() }))

vi.mock('./v2NativeConfig', () => ({
  nativeGetProviders: (...args: unknown[]) => nativeGetProvidersMock(...args),
  nativeGetConfig: vi.fn(),
  nativeGetConfigEntries: vi.fn(),
  nativeReloadLocations: vi.fn(),
}))

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
    getServerBaseUrl: () => 'http://127.0.0.1:4096',
    getActiveBaseUrl: () => 'http://127.0.0.1:4096',
    getServerAuth: () => undefined,
    getActiveAuth: () => undefined,
    getEnabledServers: () => [],
    onServerChange: () => () => {},
    subscribe: () => () => {},
    getApiVersion: () => 'v2',
    getHealth: () => undefined,
    checkHealth: async () => ({ status: 'online' }),
  },
  makeAuthHeader: () => ({}),
  getUnifiedFetch: async () => globalThis.fetch,
}))

const providersPayload = {
  providers: [
    {
      id: 'p1',
      name: 'P1',
      models: { m1: { id: 'm1', name: 'M1', status: 'active', limit: {}, capabilities: {} } },
    },
  ],
}

describe('getActiveModels 缓存', () => {
  beforeEach(() => {
    invalidateMicroCache('providers-models:')
    nativeGetProvidersMock.mockReset()
    nativeGetProvidersMock.mockResolvedValue(providersPayload)
  })

  it('同一 server 的 provider/model 只拉一次(模块预取 + 组件挂载合并)', async () => {
    // 回归:此前仅在途合并,没有结果缓存;模块级预取与组件挂载先后触发时
    // 会各发一次 provider.list + model.list(经隧道每次约 1.1s)。
    vi.useFakeTimers()
    try {
      const first = await getActiveModels(undefined, 'local')
      const second = await getActiveModels(undefined, 'local')

      expect(nativeGetProvidersMock).toHaveBeenCalledTimes(1)
      expect(first).toEqual(second)
      expect(first[0]).toMatchObject({ id: 'm1', providerId: 'p1' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('force=true 时绕过 TTL 缓存重新拉取模型', async () => {
    vi.useFakeTimers()
    try {
      await getActiveModels(undefined, 'local')
      await getActiveModels(undefined, 'local', { force: true })

      expect(nativeGetProvidersMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('返回空模型列表时立即失效缓存，下一次调用直达后端', async () => {
    vi.useFakeTimers()
    try {
      nativeGetProvidersMock
        .mockResolvedValueOnce({ providers: [] })
        .mockResolvedValueOnce(providersPayload)

      const first = await getActiveModels(undefined, 'local')
      const second = await getActiveModels(undefined, 'local')

      expect(first).toEqual([])
      expect(second).toHaveLength(1)
      expect(nativeGetProvidersMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('收录 beta/enabled 的模型，仅排除显式 disabled 与 deprecated', async () => {
    nativeGetProvidersMock.mockResolvedValue({
      providers: [
        {
          id: 'p1',
          name: 'P1',
          models: {
            activeM: { id: 'activeM', status: 'active', limit: {}, capabilities: {} },
            betaM: { id: 'betaM', status: 'beta', limit: {}, capabilities: {} },
            disabledM: { id: 'disabledM', status: 'active', enabled: false, limit: {}, capabilities: {} },
            deprecatedM: { id: 'deprecatedM', status: 'deprecated', limit: {}, capabilities: {} },
          },
        },
      ],
    })

    const models = await getActiveModels(undefined, 'local', { force: true })
    expect(models.map(m => m.id)).toEqual(['activeM', 'betaM'])
  })
})
