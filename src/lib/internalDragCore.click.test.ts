// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { startInternalDrag } from './internalDragCore'

describe('startInternalDrag click compatibility', () => {
  it('does not preventDefault on pointerdown so tab clicks still fire', () => {
    const preventDefault = vi.fn()
    const element = document.createElement('div')
    document.body.appendChild(element)
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10, x: 0, y: 0, toJSON() {} }) as DOMRect
    const event = {
      button: 0,
      isPrimary: true,
      pointerType: 'mouse',
      pointerId: 1,
      clientX: 1,
      clientY: 1,
      currentTarget: element,
      target: element,
      preventDefault,
    } as unknown as React.PointerEvent<HTMLElement>
    startInternalDrag(event, { kind: 'panel-tab', position: 'right', tabId: 'changes' })
    expect(preventDefault).not.toHaveBeenCalled()
    document.dispatchEvent(new Event('pointerup'))
    document.body.removeChild(element)
  })
})
