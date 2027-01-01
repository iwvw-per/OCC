// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  getActiveModelsMock,
  syncKnownModelsMock,
  hasKnownModelsMock,
  serverChangeListeners,
  serverSubscribeListeners,
  connectionListeners,
  healthMap,
} = vi.hoisted(() => ({
  getActiveModelsMock: vi.fn(),
  syncKnownModelsMock: vi.fn(),
  hasKnownModelsMock: vi.fn(() => true),
  serverChangeListeners: new Set<(serverId: string) => void>(),
  serverSubscribeListeners: new Set<() => void>(),
  connectionListeners: new Map<string, Set<(info: { state: string }) => void>>(),
  healthMap: new Map<string, { status: string; lastCheck?: number }>(),
}))

vi.mock('../api', () => ({
  getActiveModels: getActiveModelsMock,
  subscribeToServerConnectionState: (serverId: string, fn: (info: { state: string }) => void) => {
    let set = connectionListeners.get(serverId)
    if (!set) {
      set = new Set()
      connectionListeners.set(serverId, set)
    }
    set.add(fn)
    fn({ state: 'disconnected' })
    return () => {
      set?.delete(fn)
    }
  },
}))
vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
    onServerChange: (fn: (serverId: string) => void) => {
      serverChangeListeners.add(fn)
      return () => {
        serverChangeListeners.delete(fn)
      }
    },
    subscribe: (fn: () => void) => {
      serverSubscribeListeners.add(fn)
      return () => {
        serverSubscribeListeners.delete(fn)
      }
    },
    getHealth: (serverId: string) => healthMap.get(serverId) ?? null,
  },
}))
vi.mock('../store/modelVisibilityStore', () => ({
  modelVisibilityStore: { syncKnownModels: syncKnownModelsMock, hasKnownModels: hasKnownModelsMock },
}))
vi.mock('../i18n', () => ({ default: { t: (key: string) => key } }))

const MODEL = { id: 'm1', name: 'M1', providerId: 'p1', providerName: 'P1' }

describe('useModels 拉取与重试', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    localStorage.removeItem('occ:models-cache:v1')
    getActiveModelsMock.mockReset()
    syncKnownModelsMock.mockReset()
    hasKnownModelsMock.mockReset()
    hasKnownModelsMock.mockReturnValue(true)
    serverChangeListeners.clear()
    serverSubscribeListeners.clear()
    connectionListeners.clear()
    healthMap.clear()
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

  it('已有模型时刷新拿到空数组不会清空已有模型，且后台刷新不置 isLoading 为 true', async () => {
    getActiveModelsMock.mockResolvedValueOnce([MODEL])

    const { useModels, refreshModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)

    const { result } = renderHook(() => useModels('local'))
    expect(result.current.models).toEqual([MODEL])
    expect(result.current.isLoading).toBe(false)

    let resolveSecond!: (value: (typeof MODEL)[]) => void
    getActiveModelsMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSecond = resolve
        }),
    )

    let pendingRefresh!: Promise<void>
    act(() => {
      pendingRefresh = refreshModels('local')
    })

    // 后台静默刷新不应把已有模型变成 loading 态
    expect(result.current.isLoading).toBe(false)
    expect(result.current.models).toEqual([MODEL])

    await act(async () => {
      resolveSecond([])
      await pendingRefresh
    })

    expect(result.current.models).toEqual([MODEL])
    expect(result.current.isLoading).toBe(false)

    // 收到空结果后会调度重试恢复
    getActiveModelsMock.mockResolvedValueOnce([MODEL])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(getActiveModelsMock.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('onServerChange 在微任务中发起刷新，晚于同步中止监听', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])
    const events: string[] = []

    await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    getActiveModelsMock.mockClear()
    getActiveModelsMock.mockImplementation(async () => {
      events.push('refreshModels')
      return [MODEL]
    })

    serverChangeListeners.add(() => {
      events.push('abortInFlight')
    })

    for (const fn of serverChangeListeners) {
      fn('remote-1')
    }

    expect(events).toEqual(['abortInFlight'])
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual(['abortInFlight', 'refreshModels'])
    expect(getActiveModelsMock).toHaveBeenCalledWith(undefined, 'remote-1', { force: true })
  })

  it('健康状态从非 online 变为 online 时立即唤醒空列表重试', async () => {
    getActiveModelsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([MODEL])

    const { useModels } = await import('./useModels')
    const { result } = renderHook(() => useModels('local'))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([])
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)

    healthMap.set('local', { status: 'online' })
    await act(async () => {
      for (const listener of serverSubscribeListeners) listener()
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([MODEL])
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
  })

  it('回前台时能打破超过 5s 的挂起 isLoading 请求重新拉取', async () => {
    getActiveModelsMock.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce([MODEL])

    const { useModels } = await import('./useModels')
    const { result } = renderHook(() => useModels('local'))
    expect(result.current.isLoading).toBe(true)

    await vi.advanceTimersByTimeAsync(5_500)

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([MODEL])
    expect(result.current.isLoading).toBe(false)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
  })

  it('新挂载 useModels 时若列表为空且正处于退避等待，立即打破退避重拉', async () => {
    getActiveModelsMock
      .mockRejectedValueOnce(new Error('boot race 1'))
      .mockRejectedValueOnce(new Error('boot race 2'))
      .mockResolvedValueOnce([MODEL])

    // 模块初始化触发首次拉取并失败进入 1s 退避，1s 后再失败进入 2s 退避
    const { useModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)

    // 处于 2s 退避中（已过 900ms，距离自动重试还有 1.1s），进入新对话挂载 useModels → 立即打破退避拉回模型
    await vi.advanceTimersByTimeAsync(900)
    const { result } = renderHook(() => useModels('local'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([MODEL])
    expect(getActiveModelsMock).toHaveBeenCalledTimes(3)
  })

  it('首拉仍在途时收到健康检查 online，首拉失败后立即重试而非进入退避', async () => {
    let rejectFirst!: (err: Error) => void
    getActiveModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject
          }),
      )
      .mockResolvedValueOnce([MODEL])

    const { useModels } = await import('./useModels')
    const { result } = renderHook(() => useModels('local'))
    expect(result.current.isLoading).toBe(true)

    // 首拉尚未返回时，健康检查已先报 online
    healthMap.set('local', { status: 'online', lastCheck: Date.now() })
    act(() => {
      for (const listener of serverSubscribeListeners) listener()
    })

    // 随后首拉失败：应利用刚才记录的待唤醒标记立即重试，不需要等退避定时器
    await act(async () => {
      rejectFirst(new Error('boot race'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([MODEL])
    expect(result.current.isLoading).toBe(false)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
  })

  it('SSE 状态转为 connected 时立即唤醒空列表重试', async () => {
    getActiveModelsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([MODEL])

    const { useModels } = await import('./useModels')
    const { result } = renderHook(() => useModels('local'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([])
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      for (const fn of connectionListeners.get('local') ?? []) {
        fn({ state: 'connected' })
      }
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([MODEL])
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
  })

  it('窗口重新获得焦点（focus）时对空列表补拉', async () => {
    getActiveModelsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([MODEL])

    const { useModels } = await import('./useModels')
    const { result } = renderHook(() => useModels('local'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([])

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current.models).toEqual([MODEL])
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
  })

  it('从 localStorage 缓存水合的非活动服务器在挂载时仍会后台静默刷新', async () => {
    const UPDATED_MODEL = { ...MODEL, id: 'm2', name: 'M2' }
    localStorage.setItem('occ:models-cache:v1', JSON.stringify({ 'remote-2': [MODEL] }))
    getActiveModelsMock.mockResolvedValue([UPDATED_MODEL])

    const { useModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    getActiveModelsMock.mockClear()

    const { result } = renderHook(() => useModels('remote-2'))
    // 立即呈现缓存且不显示 loading
    expect(result.current.models).toEqual([MODEL])
    expect(result.current.isLoading).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(getActiveModelsMock).toHaveBeenCalledWith(undefined, 'remote-2', { force: false })
    expect(result.current.models).toEqual([UPDATED_MODEL])
  })

  it('拉取成功的非活动服务器也会记录已知模型，避免切过去时整批被隐藏', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])

    await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    syncKnownModelsMock.mockClear()

    getActiveModelsMock.mockResolvedValue([{ ...MODEL, id: 'm9', name: 'M9' }])
    await vi.advanceTimersByTimeAsync(0)
    act(() => {
      serverChangeListeners.forEach(fn => fn('remote-9'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(syncKnownModelsMock).toHaveBeenCalledWith(expect.any(Array), 'remote-9')
  })

  it('ensureModelsLoaded 在列表为空且处于退避等待时立即重拉', async () => {
    getActiveModelsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([MODEL])

    const { ensureModelsLoaded } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)

    await ensureModelsLoaded('local')

    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
    expect(getActiveModelsMock).toHaveBeenLastCalledWith(undefined, 'local', { force: true })
  })

  it('ensureModelsLoaded 已有模型时不重复请求', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])

    const { ensureModelsLoaded } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    getActiveModelsMock.mockClear()

    await ensureModelsLoaded('local')

    expect(getActiveModelsMock).not.toHaveBeenCalled()
  })

  it('ensureModelsLoaded 复用仍在途的有效请求', async () => {
    let resolveFetch!: (value: (typeof MODEL)[]) => void
    getActiveModelsMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveFetch = resolve
        }),
    )

    const { ensureModelsLoaded } = await import('./useModels')
    const pending = ensureModelsLoaded('local')

    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)
    resolveFetch([MODEL])
    await pending
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)
  })

  it('空列表且退避定时器被丢弃后由 watchdog 兜底重拉', async () => {
    getActiveModelsMock.mockRejectedValueOnce(new Error('offline'))

    await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)

    // 模拟系统冻结后台定时器后回到前台：先让重试彻底停摆
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)

    let before = getActiveModelsMock.mock.calls.length
    getActiveModelsMock.mockResolvedValue([MODEL])
    // 只要 watchdog 生效，继续推进时间就一定会再发请求（不依赖 focus/online 事件）
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(getActiveModelsMock.mock.calls.length).toBeGreaterThan(before)
    before = getActiveModelsMock.mock.calls.length
    expect(before).toBeGreaterThanOrEqual(2)
  })

  it('ensureModelsLoaded 传入会话目录时并行补拉项目目录模型并合并去重', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])

    const { ensureModelsLoaded } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    getActiveModelsMock.mockClear()

    const projectModel = { id: 'proj-m', name: 'Proj M', providerId: 'proj-p', providerName: 'ProjP' }
    getActiveModelsMock.mockImplementation(async (dir: string | undefined) => (dir === '/work/proj' ? [projectModel, MODEL] : [MODEL]))

    await ensureModelsLoaded('local', '/work/proj')

    expect(getActiveModelsMock).toHaveBeenCalledWith('/work/proj', 'local')
    const { useModels } = await import('./useModels')
    const { renderHook } = await import('@testing-library/react')
    const { result } = renderHook(() => useModels('local'))
    const keys = result.current.models.map(m => `${m.providerId}:${m.id}`)
    expect(keys).toEqual(expect.arrayContaining(['proj-p:proj-m', 'p1:m1']))
    expect(keys.filter(k => k === 'p1:m1')).toHaveLength(1)
  })

  it('后台刷新返回缺少渠道的残缺列表时保留已有模型并自动复验恢复', async () => {
    const OTHER = { id: 'm2', name: 'M2', providerId: 'p2', providerName: 'P2' }
    getActiveModelsMock.mockResolvedValueOnce([MODEL, OTHER])
    const { useModels, refreshModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    const { result } = renderHook(() => useModels('local'))
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])

    getActiveModelsMock.mockResolvedValueOnce([MODEL])
    await act(async () => {
      await refreshModels('local')
    })
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])

    getActiveModelsMock.mockResolvedValueOnce([MODEL, OTHER])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(getActiveModelsMock).toHaveBeenLastCalledWith(undefined, 'local', { force: true })
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])
  })

  it('渠道短暂缺失持续数秒时仍保留，恢复后自动补回而不需刷新界面', async () => {
    const OTHER = { id: 'm2', name: 'M2', providerId: 'p2', providerName: 'P2' }
    getActiveModelsMock.mockResolvedValueOnce([MODEL, OTHER])
    const { useModels, refreshModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    const { result } = renderHook(() => useModels('local'))

    getActiveModelsMock.mockResolvedValue([MODEL])
    await act(async () => {
      await refreshModels('local')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])

    getActiveModelsMock.mockResolvedValue([MODEL, OTHER])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])
  })

  it('同一模型连续缺失超过宽限期后才确认移除，避免偶发残缺响应永久藏掉渠道', async () => {
    const OTHER = { id: 'm2', name: 'M2', providerId: 'p2', providerName: 'P2' }
    getActiveModelsMock.mockResolvedValueOnce([MODEL, OTHER])
    const { useModels, refreshModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    const { result } = renderHook(() => useModels('local'))

    getActiveModelsMock.mockResolvedValue([MODEL])
    await act(async () => {
      await refreshModels('local')
    })
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000)
    })
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000)
    })
    expect(result.current.models.map(m => m.id)).toEqual(['m1'])
  })

  it('首次拉取只拿到部分渠道时会在复验中自动补齐，不需要刷新界面', async () => {
    const OTHER = { id: 'm2', name: 'M2', providerId: 'p2', providerName: 'P2' }
    getActiveModelsMock.mockResolvedValueOnce([MODEL]).mockResolvedValueOnce([MODEL, OTHER])
    const { useModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    const { result } = renderHook(() => useModels('local'))
    expect(result.current.models.map(m => m.id)).toEqual(['m1'])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(getActiveModelsMock).toHaveBeenCalledTimes(2)
    expect(result.current.models.map(m => m.id)).toEqual(['m1', 'm2'])
  })

  it('全新安装残缺首拉不立即落已知基线，等连续两次列表一致后再同步', async () => {
    hasKnownModelsMock.mockReturnValue(false)
    const OTHER = { id: 'm2', name: 'M2', providerId: 'p2', providerName: 'P2' }
    getActiveModelsMock
      .mockResolvedValueOnce([MODEL])
      .mockResolvedValueOnce([MODEL, OTHER])
      .mockResolvedValueOnce([MODEL, OTHER])
    await import('./useModels')
    await vi.advanceTimersByTimeAsync(0)
    expect(syncKnownModelsMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2_000)
    expect(syncKnownModelsMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2_000)
    expect(syncKnownModelsMock).toHaveBeenCalledTimes(1)
    expect(syncKnownModelsMock.mock.calls[0][0].map((m: typeof MODEL) => m.id)).toEqual(['m1', 'm2'])
  })

  it('页面可见时按间隔自动后台刷新已加载的模型列表', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])
    const { useModels } = await import('./useModels')
    // 完成首拉与首拉后 2s 的复验，避免与轮询计时互相干扰
    await vi.advanceTimersByTimeAsync(2_000)
    getActiveModelsMock.mockClear()

    const { unmount } = renderHook(() => useModels('local'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(getActiveModelsMock).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000)
    })
    expect(getActiveModelsMock).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)
    expect(getActiveModelsMock).toHaveBeenCalledWith(undefined, 'local', { force: true })
    unmount()
  })

  it('窗口聚焦对已加载列表做陈旧复验，阈值内不触发', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])
    const { useModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(2_000)
    getActiveModelsMock.mockClear()

    const { unmount } = renderHook(() => useModels('local'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(getActiveModelsMock).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)
    expect(getActiveModelsMock).toHaveBeenCalledWith(undefined, 'local', { force: true })
    unmount()
  })

  it('模型元数据变化时更新列表，元数据无变化时跳过状态更新', async () => {
    const BASE = {
      ...MODEL,
      family: '',
      contextLimit: 1000,
      inputLimit: 0,
      outputLimit: 100,
      supportsReasoning: false,
      supportsImages: false,
      supportsPdf: false,
      supportsAudio: false,
      supportsVideo: false,
      supportsToolcall: true,
      variants: [],
    }
    getActiveModelsMock.mockResolvedValue([BASE])
    const { useModels, refreshModels } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(2_000)
    const { result, unmount } = renderHook(() => useModels('local'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.models[0].supportsImages).toBe(false)

    const UPDATED = { ...BASE, name: 'M1 Vision', supportsImages: true, contextLimit: 2000 }
    getActiveModelsMock.mockResolvedValueOnce([UPDATED])
    await act(async () => {
      await refreshModels('local')
    })
    expect(result.current.models[0].name).toBe('M1 Vision')
    expect(result.current.models[0].supportsImages).toBe(true)
    expect(result.current.models[0].contextLimit).toBe(2000)

    const beforeRef = result.current.models
    getActiveModelsMock.mockResolvedValue([UPDATED])
    await act(async () => {
      await refreshModels('local')
    })
    // 元数据签名一致时不重建数组、不通知订阅者
    expect(result.current.models).toBe(beforeRef)
    unmount()
  })

  it('refreshModelsDebounced 在窗口内合并多次事件只刷新一次', async () => {
    getActiveModelsMock.mockResolvedValue([MODEL])
    const { refreshModelsDebounced } = await import('./useModels')
    await vi.advanceTimersByTimeAsync(2_000)
    getActiveModelsMock.mockClear()

    refreshModelsDebounced('local', 500)
    refreshModelsDebounced('local', 500)
    refreshModelsDebounced('local', 500)
    await vi.advanceTimersByTimeAsync(499)
    expect(getActiveModelsMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(getActiveModelsMock).toHaveBeenCalledTimes(1)
    expect(getActiveModelsMock).toHaveBeenCalledWith(undefined, 'local', { force: true })
  })
})
