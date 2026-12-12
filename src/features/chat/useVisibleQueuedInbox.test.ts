// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUEUED_INBOX_REVEAL_DELAY_MS, useVisibleQueuedInbox } from './useVisibleQueuedInbox'
import type { QueuedInboxItem } from '../../store/messageStoreTypes'

describe('useVisibleQueuedInbox', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('单条刚入队且在滞留阈值内投递时全程不展示，超时后再展示', () => {
    const item: QueuedInboxItem = { id: 'q1', text: 'hello', createdAt: 10_000, receivedAt: 10_000 }
    const { result, rerender } = renderHook(
      ({ sessionId, items }: { sessionId: string | null; items: QueuedInboxItem[] | undefined }) =>
        useVisibleQueuedInbox(sessionId, items),
      { initialProps: { sessionId: 'ses-1', items: [item] as QueuedInboxItem[] | undefined } },
    )

    expect(result.current).toBeUndefined()

    act(() => {
      vi.advanceTimersByTime(QUEUED_INBOX_REVEAL_DELAY_MS - 1)
    })
    expect(result.current).toBeUndefined()

    // 在阈值内被 delivered 移除：全程保持隐藏
    rerender({ sessionId: 'ses-1', items: undefined })
    expect(result.current).toBeUndefined()

    // 另一条真正排队超时的消息：超过 delayMs 后展示
    const stuckItem: QueuedInboxItem = {
      id: 'q2',
      text: 'stuck',
      createdAt: Date.now(),
      receivedAt: Date.now(),
    }
    rerender({ sessionId: 'ses-1', items: [stuckItem] })
    expect(result.current).toBeUndefined()

    act(() => {
      vi.advanceTimersByTime(QUEUED_INBOX_REVEAL_DELAY_MS)
    })
    expect(result.current).toEqual([stuckItem])
  })

  it('两条及以上立即展示，队头投递后剩一条时无缝保持展示不闪烁', () => {
    const q1: QueuedInboxItem = { id: 'q1', text: 'first', createdAt: 10_000, receivedAt: 10_000 }
    const q2: QueuedInboxItem = { id: 'q2', text: 'second', createdAt: 10_050, receivedAt: 10_050 }

    const { result, rerender } = renderHook(
      ({ items }: { items: QueuedInboxItem[] | undefined }) => useVisibleQueuedInbox('ses-1', items),
      { initialProps: { items: [q1, q2] as QueuedInboxItem[] | undefined } },
    )

    expect(result.current).toEqual([q1, q2])

    // 触发 0ms effect 登记多条 key
    act(() => {
      vi.advanceTimersByTime(0)
    })

    // q1 被取走，只剩刚入队的 q2（elapsed < delayMs）——仍保持可见
    rerender({ items: [q2] })
    expect(result.current).toEqual([q2])
  })

  it('重连恢复快照（receivedAt 缺失或 <= 0）立即展示', () => {
    const snapshotNoReceivedAt: QueuedInboxItem = { id: 'q1', text: 'recovered', createdAt: 10_000 }
    const { result, rerender } = renderHook(
      ({ items }: { items: QueuedInboxItem[] | undefined }) => useVisibleQueuedInbox('ses-1', items),
      { initialProps: { items: [snapshotNoReceivedAt] as QueuedInboxItem[] | undefined } },
    )
    expect(result.current).toEqual([snapshotNoReceivedAt])

    const snapshotZero: QueuedInboxItem = { id: 'q2', text: 'zero', createdAt: 10_000, receivedAt: 0 }
    rerender({ items: [snapshotZero] })
    expect(result.current).toEqual([snapshotZero])
  })

  it('切换会话时不继承其它会话的显隐状态；切回已超时旧项时 0ms effect 后立即可见', () => {
    const oldItem: QueuedInboxItem = { id: 'q-shared', text: 'old', createdAt: 10_000, receivedAt: 10_000 }
    const freshOtherSession: QueuedInboxItem = { id: 'q-shared', text: 'fresh', createdAt: 10_700, receivedAt: 10_700 }

    const { result, rerender } = renderHook(
      ({ sessionId, items }: { sessionId: string | null; items: QueuedInboxItem[] | undefined }) =>
        useVisibleQueuedInbox(sessionId, items),
      { initialProps: { sessionId: 'ses-1', items: [oldItem] as QueuedInboxItem[] | undefined } },
    )

    act(() => {
      vi.advanceTimersByTime(QUEUED_INBOX_REVEAL_DELAY_MS)
    })
    expect(result.current).toEqual([oldItem])

    // 切到 ses-2（即便消息 id 相同，sessionId 不同，也不应立刻显示）
    rerender({ sessionId: 'ses-2', items: [freshOtherSession] })
    expect(result.current).toBeUndefined()

    // 再过 200ms，切回 ses-1（oldItem 已超过阈值，remaining === 0）
    act(() => {
      vi.advanceTimersByTime(200)
    })
    rerender({ sessionId: 'ses-1', items: [oldItem] })
    act(() => {
      vi.advanceTimersByTime(0)
    })
    expect(result.current).toEqual([oldItem])
  })
})
