// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkStatusVisibility } from './useWorkStatusVisibility'
import { WORK_STATUS_REQUIRED_ROW_WIDTH } from './WorkStatusPanel'

let resizeCallback: ResizeObserverCallback | null = null

class MockResizeObserver {
  constructor(cb: ResizeObserverCallback) {
    resizeCallback = cb
  }
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
}

function emitWidth(width: number) {
  act(() => {
    resizeCallback?.(
      [{ contentRect: { width } } as ResizeObserverEntry],
      {} as ResizeObserver,
    )
  })
}

describe('useWorkStatusVisibility', () => {
  beforeEach(() => {
    resizeCallback = null
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('auto-hides when chat area width drops below threshold and restores when widened', () => {
    const div = document.createElement('div')
    const { result } = renderHook(({ disabled, enabled }) => useWorkStatusVisibility({ disabled, enabled }), {
      initialProps: { disabled: false, enabled: true },
    })

    act(() => {
      result.current.rowRef(div)
    })

    emitWidth(WORK_STATUS_REQUIRED_ROW_WIDTH)
    expect(result.current.visible).toBe(true)

    emitWidth(WORK_STATUS_REQUIRED_ROW_WIDTH - 1)
    expect(result.current.visible).toBe(false)

    emitWidth(WORK_STATUS_REQUIRED_ROW_WIDTH + 100)
    expect(result.current.visible).toBe(true)
  })

  it('auto-hides when disabled (e.g. right panel opens) and restores once re-enabled', () => {
    const div = document.createElement('div')
    const { result, rerender } = renderHook(({ disabled, enabled }) => useWorkStatusVisibility({ disabled, enabled }), {
      initialProps: { disabled: false, enabled: true },
    })

    act(() => {
      result.current.rowRef(div)
    })
    emitWidth(WORK_STATUS_REQUIRED_ROW_WIDTH + 200)
    expect(result.current.visible).toBe(true)

    rerender({ disabled: true, enabled: true })
    expect(result.current.visible).toBe(false)

    rerender({ disabled: false, enabled: true })
    expect(result.current.visible).toBe(true)
  })
})
