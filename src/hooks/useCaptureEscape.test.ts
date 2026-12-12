// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useCaptureEscape } from './useCaptureEscape'

function pressEscape(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  document.body.dispatchEvent(event)
  return event
}

describe('useCaptureEscape', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('closes on Escape and consumes the event', () => {
    const onClose = vi.fn()
    renderHook(() => useCaptureEscape(true, onClose))

    const event = pressEscape()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('does nothing when inactive', () => {
    const onClose = vi.fn()
    renderHook(() => useCaptureEscape(false, onClose))

    pressEscape()

    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves Escape to an inner open dropdown', () => {
    const onClose = vi.fn()
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    document.body.appendChild(listbox)
    renderHook(() => useCaptureEscape(true, onClose))

    const event = pressEscape()

    expect(onClose).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  // 回归:全局快捷键层在 document 捕获阶段就吃掉 Escape(cancelMessage)。
  // 必须先于它处理,否则用户按 Esc 没反应。
  it('runs before document-capture listeners', () => {
    const onClose = vi.fn()
    const documentHandler = vi.fn()
    renderHook(() => useCaptureEscape(true, onClose))
    // 模拟「后注册的」全局监听:即便它更晚注册,也不能先拿到事件
    document.addEventListener('keydown', documentHandler, { capture: true })

    try {
      pressEscape()
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(documentHandler).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', documentHandler, { capture: true })
    }
  })
})