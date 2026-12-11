import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useResumeRefresh } from './useResumeRefresh'

/** jsdom 的 visibilityState 只读,用实例属性覆盖后派发事件模拟切后台/回前台。 */
function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('useResumeRefresh', () => {
  beforeEach(() => {
    setVisibility('visible')
  })

  it('确认开始拉取后才显示刷新态,完成后给出「已更新」', async () => {
    let markPulling: (() => void) | null = null
    let resolvePull: ((value: boolean) => void) | null = null
    const onResume = vi.fn((mark: () => void) => {
      markPulling = mark
      return new Promise<boolean>(resolve => {
        resolvePull = resolve
      })
    })

    const { result } = renderHook(() => useResumeRefresh({ onResume, thresholdMs: 0 }))

    act(() => setVisibility('hidden'))
    act(() => setVisibility('visible'))

    // 轻量校验阶段还没确认要拉取,不应显示状态
    expect(result.current.refreshing).toBe(false)

    // 调用方确认数据过期,开始全量拉取
    act(() => markPulling?.())
    expect(result.current.refreshing).toBe(true)
    expect(result.current.updated).toBe(false)

    await act(async () => resolvePull?.(true))
    expect(result.current.refreshing).toBe(false)
    expect(result.current.updated).toBe(true)

    act(() => result.current.clearUpdated())
    expect(result.current.updated).toBe(false)
  })

  it('轻量校验判定无需补拉时不显示任何状态', async () => {
    const onResume = vi.fn(async () => false)
    const { result } = renderHook(() => useResumeRefresh({ onResume, thresholdMs: 0 }))

    act(() => setVisibility('hidden'))
    await act(async () => setVisibility('visible'))

    expect(onResume).toHaveBeenCalledTimes(1)
    expect(result.current.refreshing).toBe(false)
    expect(result.current.updated).toBe(false)
  })

  it('离开时长不足阈值时不触发校验', () => {
    const onResume = vi.fn(async () => true)
    const { result } = renderHook(() => useResumeRefresh({ onResume, thresholdMs: 60_000 }))

    act(() => setVisibility('hidden'))
    act(() => setVisibility('visible'))

    expect(onResume).not.toHaveBeenCalled()
    expect(result.current.refreshing).toBe(false)
  })

  it('enabled=false 时不监听前台返回', () => {
    const onResume = vi.fn(async () => true)
    renderHook(() => useResumeRefresh({ onResume, enabled: false, thresholdMs: 0 }))

    act(() => setVisibility('hidden'))
    act(() => setVisibility('visible'))

    expect(onResume).not.toHaveBeenCalled()
  })

  it('bfcache 恢复（pageshow persisted=true）即使没有前置 hidden 也触发补拉', async () => {
    const onResume = vi.fn(async (mark: () => void) => {
      mark()
      return true
    })
    const { result } = renderHook(() => useResumeRefresh({ onResume, thresholdMs: 60_000 }))

    const nonPersisted = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(nonPersisted, 'persisted', { value: false })
    await act(async () => {
      window.dispatchEvent(nonPersisted)
    })
    expect(onResume).not.toHaveBeenCalled()

    const persisted = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(persisted, 'persisted', { value: true })
    await act(async () => {
      window.dispatchEvent(persisted)
    })
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(result.current.updated).toBe(true)
  })
})