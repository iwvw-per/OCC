import { act, render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BottomSheet } from './BottomSheet'

describe('BottomSheet', () => {
  it('renders nothing when closed', () => {
    render(
      <BottomSheet isOpen={false} onClose={vi.fn()}>
        <div>Sheet body</div>
      </BottomSheet>,
    )
    expect(screen.queryByText('Sheet body')).toBeNull()
  })

  it('renders dialog content and closes on backdrop click', () => {
    const onClose = vi.fn()
    render(
      <BottomSheet isOpen={true} onClose={onClose} ariaLabel="Model picker">
        <div>Sheet body</div>
      </BottomSheet>,
    )
    expect(screen.getByRole('dialog', { name: 'Model picker' })).toBeInTheDocument()
    expect(screen.getByText('Sheet body')).toBeInTheDocument()

    const backdrop = document.querySelector('[aria-hidden="true"]') as HTMLElement
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes when dragged down past threshold on grabber handle', () => {
    const onClose = vi.fn()
    render(
      <BottomSheet isOpen={true} onClose={onClose}>
        <div>Draggable</div>
      </BottomSheet>,
    )
    const handle = document.querySelector('[data-sheet-handle]') as HTMLElement
    fireEvent.touchStart(handle, { touches: [{ clientY: 100 }] })
    fireEvent.touchMove(handle, { touches: [{ clientY: 200 }] })
    fireEvent.touchEnd(handle)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('transitions straight to translateY(100%) on drag-dismiss without bouncing back to 0px', () => {
    vi.useFakeTimers()
    try {
      const handleClose = vi.fn(() => {
        rerender(
          <BottomSheet isOpen={false} onClose={handleClose}>
            <div>Draggable</div>
          </BottomSheet>,
        )
      })
      const { rerender } = render(
        <BottomSheet isOpen={true} onClose={handleClose}>
          <div>Draggable</div>
        </BottomSheet>,
      )
      const sheet = document.querySelector('[data-bottom-sheet="true"]') as HTMLElement
      act(() => {
        vi.advanceTimersToNextFrame()
      })
      expect(sheet.style.transform).toBe('translateY(0px)')

      const handle = document.querySelector('[data-sheet-handle]') as HTMLElement
      fireEvent.touchStart(handle, { touches: [{ clientY: 100 }] })
      fireEvent.touchMove(handle, { touches: [{ clientY: 210 }] })
      expect(sheet.style.transform).toBe('translateY(110px)')

      fireEvent.touchEnd(handle)
      expect(handleClose).toHaveBeenCalledTimes(1)
      expect(sheet.style.transform).toBe('translateY(100%)')
    } finally {
      vi.useRealTimers()
    }
  })
})
