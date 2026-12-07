import { render, screen, fireEvent } from '@testing-library/react'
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
})
