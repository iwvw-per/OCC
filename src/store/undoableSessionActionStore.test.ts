import { afterEach, describe, expect, it, vi } from 'vitest'
import { undoableSessionActionStore } from './undoableSessionActionStore'

describe('undoableSessionActionStore', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the session hidden while the delayed action is still executing', async () => {
    vi.useFakeTimers()
    let finish: (() => void) | undefined
    undoableSessionActionStore.schedule({
      sessionId: 'ses-flash',
      kind: 'archive',
      title: 'archived',
      body: 'undo',
      durationMs: 5000,
      execute: () =>
        new Promise<void>(resolve => {
          finish = resolve
        }),
    })

    expect(undoableSessionActionStore.isSessionPending('ses-flash')).toBe(true)
    expect(undoableSessionActionStore.getPendingSessionIds()).toContain('ses-flash')

    await vi.advanceTimersByTimeAsync(5000)
    expect(undoableSessionActionStore.getSnapshot()).toHaveLength(0)
    expect(undoableSessionActionStore.isSessionPending('ses-flash')).toBe(true)

    finish?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(undoableSessionActionStore.isSessionPending('ses-flash')).toBe(false)
    expect(undoableSessionActionStore.getPendingSessionIds()).not.toContain('ses-flash')
  })

  it('clears the pending state after a failed execution', async () => {
    vi.useFakeTimers()
    let fail: ((error: Error) => void) | undefined
    undoableSessionActionStore.schedule({
      sessionId: 'ses-fail',
      kind: 'archive',
      title: 'archived',
      body: 'undo',
      durationMs: 1000,
      execute: () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject
        }),
    })

    await vi.advanceTimersByTimeAsync(1000)
    expect(undoableSessionActionStore.isSessionPending('ses-fail')).toBe(true)

    fail?.(new Error('boom'))
    await Promise.resolve()
    await Promise.resolve()
    expect(undoableSessionActionStore.isSessionPending('ses-fail')).toBe(false)
  })

  it('stops hiding the session when undone before expiry', async () => {
    vi.useFakeTimers()
    const execute = vi.fn()
    const id = undoableSessionActionStore.schedule({
      sessionId: 'ses-undo',
      kind: 'delete',
      title: 'deleted',
      body: 'undo',
      durationMs: 5000,
      execute,
    })

    expect(undoableSessionActionStore.isSessionPending('ses-undo')).toBe(true)
    expect(undoableSessionActionStore.undo(id)).toBe(true)
    expect(undoableSessionActionStore.isSessionPending('ses-undo')).toBe(false)

    await vi.advanceTimersByTimeAsync(6000)
    expect(execute).not.toHaveBeenCalled()
  })
})
