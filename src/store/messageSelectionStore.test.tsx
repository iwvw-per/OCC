import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageSelectionStore, useMessageSelection } from './messageSelectionStore'

describe('useMessageSelection', () => {
  afterEach(() => {
    messageSelectionStore.ensureSession(null)
    vi.restoreAllMocks()
  })

  it('切换会话时不在渲染期通知订阅组件，并为新会话返回空选择', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useMessageSelection(sessionId),
      { initialProps: { sessionId: 'session-a' } },
    )
    act(() => {
      messageSelectionStore.toggle('m1')
    })
    expect(result.current.selectedIds).toEqual(['m1'])

    rerender({ sessionId: 'session-b' })
    expect(result.current.active).toBe(false)
    expect(result.current.selectedIds).toEqual([])
    expect(messageSelectionStore.getSnapshot().sessionId).toBe('session-b')
    expect(errorSpy).not.toHaveBeenCalled()
  })
})
