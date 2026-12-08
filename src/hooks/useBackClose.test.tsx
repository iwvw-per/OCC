import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isBackCloseCleanupInProgress,
  notifyBackCloseHashReplaced,
  resetBackCloseStateForTest,
  useBackClose,
} from './useBackClose'

interface MockHistoryEntry {
  state: unknown
  hash: string
}

/**
 * 模拟浏览器历史栈（含 pushState / replaceState / back 及同步 popstate + hashchange 派发），
 * 精确复现手机端侧滑返回与抽屉关闭回收守卫项的完整时序。
 */
function installMockHistory(initialHash: string) {
  const entries: MockHistoryEntry[] = [{ state: null, hash: initialHash }]
  let index = 0

  const setLocationHash = (hash: string) => {
    window.history.replaceState(entries[index].state, '', hash)
  }

  // 初始 hash 同步到 jsdom location
  window.history.replaceState(null, '', initialHash)

  const realReplaceState = window.history.replaceState.bind(window.history)

  const pushStateSpy = vi.spyOn(window.history, 'pushState').mockImplementation((state, _unused, url) => {
    const nextHash = typeof url === 'string' && url.length > 0 ? url : entries[index].hash
    entries.splice(index + 1)
    entries.push({ state, hash: nextHash })
    index = entries.length - 1
    realReplaceState(state, '', nextHash)
  })

  const replaceStateSpy = vi.spyOn(window.history, 'replaceState').mockImplementation((state, _unused, url) => {
    const nextHash = typeof url === 'string' && url.length > 0 ? url : entries[index].hash
    entries[index] = { state, hash: nextHash }
    realReplaceState(state, '', nextHash)
  })

  const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {
    if (index <= 0) return
    const prevHash = entries[index].hash
    index -= 1
    const target = entries[index]
    realReplaceState(target.state, '', target.hash)
    window.dispatchEvent(new PopStateEvent('popstate', { state: target.state }))
    if (window.location.hash !== prevHash) {
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    }
  })

  return {
    entries,
    getIndex: () => index,
    pushStateSpy,
    replaceStateSpy,
    backSpy,
    setLocationHash,
    /** 模拟用户侧滑返回 */
    swipeBack: () => window.history.back(),
    /** 模拟外部直接修改 window.location.hash（推入无 __occBackClose 的新历史项） */
    pushExternalHash: (hash: string) => {
      entries.splice(index + 1)
      entries.push({ state: null, hash })
      index = entries.length - 1
      realReplaceState(null, '', hash)
    },
  }
}

describe('useBackClose mobile back-navigation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetBackCloseStateForTest()
  })

  afterEach(() => {
    resetBackCloseStateForTest()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('keeps the newly selected session and cleans history when switching sessions inside mobile sidebar', () => {
    const history = installMockHistory('#/session/A')
    const onCloseSidebar = vi.fn()

    // 1. 在会话 A 打开侧边栏抽屉
    const sidebar = renderHook(
      ({ isOpen }) => useBackClose(isOpen, onCloseSidebar),
      { initialProps: { isOpen: true } },
    )
    expect(history.entries).toHaveLength(2)
    expect(window.location.hash).toBe('#/session/A')

    // 2. 在侧边栏内点击切换到会话 B（useRouter 移动端走 replaceState 保留 state）
    window.history.replaceState(window.history.state, '', '#/session/B')
    notifyBackCloseHashReplaced('#/session/B')
    expect(window.location.hash).toBe('#/session/B')

    // 3. 侧边栏关闭，回收守卫历史项
    sidebar.rerender({ isOpen: false })
    act(() => {
      vi.runAllTimers()
    })

    // 历史栈回到深度 1，且停留在会话 B（绝不回弹到会话 A）
    expect(history.getIndex()).toBe(0)
    expect(window.location.hash).toBe('#/session/B')
    expect(isBackCloseCleanupInProgress()).toBe(false)

    // 4. 在会话 B 打开设置弹窗再侧滑返回：只关闭弹窗，仍停留在会话 B
    const onCloseSettings = vi.fn()
    const settings = renderHook(
      ({ isOpen }) => useBackClose(isOpen, onCloseSettings),
      { initialProps: { isOpen: true } },
    )
    expect(history.entries).toHaveLength(2)

    act(() => {
      history.swipeBack()
    })

    expect(onCloseSettings).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('#/session/B')
    expect(history.getIndex()).toBe(0)

    settings.unmount()
    sidebar.unmount()
  })

  it('preserves the updated hash when swiping back to close an overlay after navigating inside it', () => {
    const history = installMockHistory('#/session/A')
    const onCloseSettings = vi.fn()

    const settings = renderHook(
      ({ isOpen }) => useBackClose(isOpen, onCloseSettings),
      { initialProps: { isOpen: true } },
    )

    // 在设置弹窗内切换主机/工作区（replaceState 改写为会话 C）
    window.history.replaceState(window.history.state, '', '#/session/C')
    notifyBackCloseHashReplaced('#/session/C')

    // 用户直接侧滑返回关闭设置弹窗
    act(() => {
      history.swipeBack()
    })

    expect(onCloseSettings).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('#/session/C')

    settings.unmount()
  })

  it('recovers when external hash navigation overwrites the guard state while an overlay is open', () => {
    const history = installMockHistory('#/session/A')
    const onCloseFirst = vi.fn()

    const first = renderHook(
      ({ isOpen }) => useBackClose(isOpen, onCloseFirst),
      { initialProps: { isOpen: true } },
    )

    // 外部直接推入一个无 __occBackClose 标记的新历史项
    history.pushExternalHash('#/session/B')
    first.rerender({ isOpen: false })
    act(() => {
      vi.runAllTimers()
    })

    // 后续打开新弹层仍能正常推入守卫项，侧滑返回只关闭新弹层而不退回会话 A
    const onCloseSecond = vi.fn()
    const second = renderHook(
      ({ isOpen }) => useBackClose(isOpen, onCloseSecond),
      { initialProps: { isOpen: true } },
    )

    act(() => {
      history.swipeBack()
    })

    expect(onCloseSecond).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('#/session/B')

    second.unmount()
    first.unmount()
  })
})
