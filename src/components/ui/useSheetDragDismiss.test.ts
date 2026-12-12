// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useSheetDragDismiss } from './useSheetDragDismiss'

function touchEvent(target: HTMLElement, clientY: number, clientX = 100) {
  return {
    target,
    touches: [{ clientX, clientY }],
  } as unknown as React.TouchEvent<HTMLDivElement>
}

describe('useSheetDragDismiss', () => {
  it('closes when dragged down past threshold from handle or body top', () => {
    const container = document.createElement('div')
    const body = document.createElement('div')
    container.appendChild(body)
    const onClose = vi.fn()

    const { result } = renderHook(() =>
      useSheetDragDismiss({
        enabled: true,
        onClose,
        containerRef: { current: container },
      }),
    )

    act(() => {
      result.current.handlers.onTouchStart(touchEvent(body, 100))
      result.current.handlers.onTouchMove(touchEvent(body, 190))
    })
    expect(result.current.isDragging).toBe(true)
    expect(result.current.dragY).toBe(90)

    vi.useFakeTimers()
    try {
      act(() => {
        result.current.handlers.onTouchEnd(touchEvent(body, 190))
      })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(result.current.isDragging).toBe(false)
      expect(result.current.dragY).toBe(90)

      act(() => {
        vi.advanceTimersByTime(119)
      })
      expect(result.current.dragY).toBe(90)

      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(result.current.dragY).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('yields to native scroll when a nested scrollable ancestor has scrollTop > 0', () => {
    const container = document.createElement('div')
    const scroller = document.createElement('div')
    Object.defineProperty(scroller, 'scrollTop', { value: 40, configurable: true })
    const item = document.createElement('div')
    scroller.appendChild(item)
    container.appendChild(scroller)
    const onClose = vi.fn()

    const { result } = renderHook(() =>
      useSheetDragDismiss({
        enabled: true,
        onClose,
        containerRef: { current: container },
      }),
    )

    act(() => {
      result.current.handlers.onTouchStart(touchEvent(item, 100))
      result.current.handlers.onTouchMove(touchEvent(item, 220))
      result.current.handlers.onTouchEnd(touchEvent(item, 220))
    })
    expect(result.current.isDragging).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('resets drag state cleanly on touchcancel without closing', () => {
    const container = document.createElement('div')
    const handle = document.createElement('div')
    container.appendChild(handle)
    const onClose = vi.fn()

    const { result } = renderHook(() =>
      useSheetDragDismiss({
        enabled: true,
        onClose,
        containerRef: { current: container },
        handleRef: { current: handle },
      }),
    )

    act(() => {
      result.current.handlers.onTouchStart(touchEvent(handle, 100))
      result.current.handlers.onTouchMove(touchEvent(handle, 200))
    })
    expect(result.current.isDragging).toBe(true)

    act(() => {
      result.current.handlers.onTouchCancel(touchEvent(handle, 200))
    })
    expect(result.current.isDragging).toBe(false)
    expect(result.current.dragY).toBe(0)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('rebounds dragY back to 0 without closing on short slow drag', () => {
    vi.useFakeTimers()
    try {
      const container = document.createElement('div')
      const handle = document.createElement('div')
      container.appendChild(handle)
      const onClose = vi.fn()

      const { result } = renderHook(() =>
        useSheetDragDismiss({
          enabled: true,
          onClose,
          containerRef: { current: container },
          handleRef: { current: handle },
        }),
      )

      act(() => {
        result.current.handlers.onTouchStart(touchEvent(handle, 100))
      })
      act(() => {
        vi.advanceTimersByTime(200)
        result.current.handlers.onTouchMove(touchEvent(handle, 140))
      })
      expect(result.current.isDragging).toBe(true)
      expect(result.current.dragY).toBe(40)

      act(() => {
        result.current.handlers.onTouchEnd(touchEvent(handle, 140))
      })
      expect(onClose).not.toHaveBeenCalled()
      expect(result.current.isDragging).toBe(false)
      expect(result.current.dragY).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
