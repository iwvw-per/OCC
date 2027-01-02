import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchTurnProjection: vi.fn(),
  fetchBlockProjection: vi.fn(),
  fetchPartProjection: vi.fn(),
}))

vi.mock('../api/onionProjection', () => ({
  fetchTurnProjection: (...args: unknown[]) => mocks.fetchTurnProjection(...args),
  fetchBlockProjection: (...args: unknown[]) => mocks.fetchBlockProjection(...args),
  fetchPartProjection: (...args: unknown[]) => mocks.fetchPartProjection(...args),
}))

import { onionProjectionStore, resetOnionProjectionStoreForTest } from './onionProjectionStore'

function turnPage(children: unknown[], cursor?: string) {
  return {
    projectionVersion: 1,
    revision: '2:a1',
    turn: { id: 'u1' },
    node: { id: 'turn:u1', depth: 0, kind: 'turn', summary: { title: 'q' }, childCount: children.length },
    children,
    page: { total: 2, hasMore: Boolean(cursor), ...(cursor ? { cursor } : {}) },
  }
}

function blockPage(children: unknown[], cursor?: string) {
  return {
    projectionVersion: 1,
    revision: '2:a1',
    node: { id: 'b1', depth: 1, kind: 'read-group', summary: { title: 'read' }, childCount: children.length },
    children,
    page: { total: 2, hasMore: Boolean(cursor), ...(cursor ? { cursor } : {}) },
  }
}

const block1 = { id: 'b1', depth: 1, kind: 'read-group', summary: { title: 'b1' }, childCount: 1 }
const block2 = { id: 'b2', depth: 1, kind: 'shell-group', summary: { title: 'b2' }, childCount: 1 }
const row1 = { id: 'part:a1:call_1', depth: 2, kind: 'tool', summary: { title: 'read' }, childCount: 0 }
const row2 = { id: 'part:a1:call_2', depth: 2, kind: 'tool', summary: { title: 'read' }, childCount: 0 }

describe('onionProjectionStore', () => {
  beforeEach(() => {
    resetOnionProjectionStoreForTest()
    mocks.fetchTurnProjection.mockReset()
    mocks.fetchBlockProjection.mockReset()
    mocks.fetchPartProjection.mockReset()
  })

  it('dedupes turn loads and appends later block pages', async () => {
    mocks.fetchTurnProjection.mockResolvedValueOnce(turnPage([block1], '1')).mockResolvedValueOnce(turnPage([block2]))
    const first = onionProjectionStore.ensureTurn('srv::s1', 'srv', 'u1')
    const second = onionProjectionStore.ensureTurn('srv::s1', 'srv', 'u1')
    expect(second).toBe(first)
    await first
    expect(onionProjectionStore.getTurn('srv::s1', 'u1')?.data?.children.map(b => b.id)).toEqual(['b1'])
    expect(mocks.fetchTurnProjection).toHaveBeenCalledTimes(1)

    await onionProjectionStore.loadMoreTurnBlocks('srv::s1', 'srv', 'u1')
    expect(onionProjectionStore.getTurn('srv::s1', 'u1')?.data?.children.map(b => b.id)).toEqual(['b1', 'b2'])
    expect(onionProjectionStore.getTurn('srv::s1', 'u1')?.data?.page.hasMore).toBe(false)
    expect(mocks.fetchTurnProjection).toHaveBeenLastCalledWith('srv::s1', 'u1', { serverId: 'srv', cursor: '1' })
  })

  it('loads block rows lazily and appends pages', async () => {
    mocks.fetchBlockProjection.mockResolvedValueOnce(blockPage([row1], '1')).mockResolvedValueOnce(blockPage([row2]))
    await onionProjectionStore.ensureBlock('srv::s1', 'srv', 'u1', 'b1')
    expect(onionProjectionStore.getBlock('srv::s1', 'u1', 'b1')?.data?.children).toHaveLength(1)
    await onionProjectionStore.loadMoreBlockRows('srv::s1', 'srv', 'u1', 'b1')
    expect(onionProjectionStore.getBlock('srv::s1', 'u1', 'b1')?.data?.children.map(r => r.id)).toEqual([
      'part:a1:call_1',
      'part:a1:call_2',
    ])
  })

  it('loads part detail and merges chunk continuations', async () => {
    const base = {
      projectionVersion: 1,
      revision: '2:a1',
      node: { id: 'part:a1:call_1', depth: 3, kind: 'tool', summary: { title: 'read' }, childCount: 0 },
    }
    mocks.fetchPartProjection
      .mockResolvedValueOnce({
        ...base,
        detail: {
          messageId: 'a1',
          partId: 'part:a1:call_1',
          kind: 'tool',
          toolName: 'read',
          input: { value: 'in', totalChars: 2, truncated: false, nextOffset: null },
          output: { value: 'part1', totalChars: 9, truncated: true, nextOffset: 5 },
          hasMore: true,
          nextOffset: 5,
        },
      })
      .mockResolvedValueOnce({
        ...base,
        detail: {
          messageId: 'a1',
          partId: 'part:a1:call_1',
          kind: 'tool',
          toolName: 'read',
          output: { value: 'part2', totalChars: 9, truncated: false, nextOffset: null },
          hasMore: false,
          nextOffset: null,
        },
      })
    await onionProjectionStore.ensurePart('srv::s1', 'srv', 'u1', 'part:a1:call_1')
    await onionProjectionStore.loadMorePart('srv::s1', 'srv', 'u1', 'part:a1:call_1')
    const detail = onionProjectionStore.getPart('srv::s1', 'part:a1:call_1')?.data?.detail
    expect(detail?.output?.value).toBe('part1part2')
    expect(detail?.hasMore).toBe(false)
    expect(mocks.fetchPartProjection).toHaveBeenLastCalledWith('srv::s1', 'part:a1:call_1', {
      serverId: 'srv',
      turnKey: 'u1',
      offset: 5,
    })
  })

  it('clears only the requested session', async () => {
    mocks.fetchTurnProjection.mockResolvedValue(turnPage([block1]))
    await onionProjectionStore.ensureTurn('srv::s1', 'srv', 'u1')
    await onionProjectionStore.ensureTurn('srv::s2', 'srv', 'u2')
    onionProjectionStore.clearSession('srv::s1')
    expect(onionProjectionStore.getTurn('srv::s1', 'u1')).toBeUndefined()
    expect(onionProjectionStore.getTurn('srv::s2', 'u2')).toBeDefined()
  })
})
