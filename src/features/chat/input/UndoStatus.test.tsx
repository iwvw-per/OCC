import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { UndoStatus } from './UndoStatus'

describe('UndoStatus 事务状态 UI', () => {
  it('失败态显示错误、重试与取消并可触发回调', () => {
    const onRetry = vi.fn()
    const onCancel = vi.fn()
    const { container } = render(
      <UndoStatus
        revertSteps={1}
        phase="failed"
        error="409 busy"
        onRetry={onRetry}
        onCancel={onCancel}
      />,
    )
    expect(container.querySelector('[data-edit-phase="failed"]')).toBeTruthy()
    expect(screen.getByText('Undo sync failed')).toBeTruthy()
    expect(screen.getByText('409 busy')).toBeTruthy()
    fireEvent.click(screen.getByText('Retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('同步中显示同步文案与取消按钮；synced 显示编辑中并保留重做', () => {
    const onCancel = vi.fn()
    const { rerender, container } = render(
      <UndoStatus revertSteps={2} phase="syncing" onCancel={onCancel} onRedo={vi.fn()} onRedoAll={vi.fn()} />,
    )
    expect(screen.getByText(/Syncing undo/)).toBeTruthy()
    expect(container.querySelector('[data-edit-phase="failed"]')).toBeNull()
    fireEvent.click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)

    rerender(<UndoStatus revertSteps={2} phase="synced" onRedo={vi.fn()} onRedoAll={vi.fn()} />)
    expect(screen.getByText(/Editing/)).toBeTruthy()
    expect(screen.getByText('Redo')).toBeTruthy()
    expect(screen.getByText('Redo All')).toBeTruthy()
  })
})
