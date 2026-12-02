import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addPending,
  cleanupExpired,
  drainPending,
  getScopeKey,
  LATE_PENDING_TIMEOUT,
  pruneLatePendingRequests,
  removePendingByRequestId,
  PENDING_TIMEOUT,
  type LatePendingRequest,
  type PendingRequest,
} from './pendingRequests'

type Req = { id: string }

function makeMap() {
  return new Map<string, PendingRequest<Req>[]>()
}

describe('pendingRequests', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('adds and drains per session', () => {
    const map = makeMap()
    addPending(map, 's1', { id: 'p1' })
    addPending(map, 's1', { id: 'p2' })
    addPending(map, 's2', { id: 'p3' })

    expect(drainPending(map, 's1').map(r => r.id)).toEqual(['p1', 'p2'])
    expect(map.has('s1')).toBe(false)
    expect(drainPending(map, 's1')).toEqual([])
  })

  it('cleanupExpired drops entries older than the timeout', () => {
    const map = makeMap()
    const now = 1_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    addPending(map, 's1', { id: 'old' })
    vi.spyOn(Date, 'now').mockReturnValue(now + PENDING_TIMEOUT + 1)
    addPending(map, 's1', { id: 'new' })

    cleanupExpired(map)

    expect(map.get('s1')?.map(item => item.request.id)).toEqual(['new'])
  })

  it('removePendingByRequestId removes only the target and clears an empty session', () => {
    const map = makeMap()
    addPending(map, 's1', { id: 'a' })
    addPending(map, 's1', { id: 'b' })

    removePendingByRequestId(map, 's1', 'a')
    expect(map.get('s1')?.map(item => item.request.id)).toEqual(['b'])

    removePendingByRequestId(map, 's1', 'b')
    expect(map.has('s1')).toBe(false)
  })

  it('pruneLatePendingRequests enforces the TTL', () => {
    const map = new Map<string, LatePendingRequest>()
    const now = 1_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    map.set('old', {
      requestId: 'old',
      sessionId: 's',
      type: 'permission',
      scopeKey: 'k',
      timestamp: now - LATE_PENDING_TIMEOUT - 1,
    })
    map.set('fresh', {
      requestId: 'fresh',
      sessionId: 's',
      type: 'question',
      scopeKey: 'k',
      timestamp: now,
    })

    pruneLatePendingRequests(map)

    expect([...map.keys()]).toEqual(['fresh'])
  })

  it('getScopeKey falls back to a global key', () => {
    expect(getScopeKey()).toBe('__global__')
    expect(getScopeKey([])).toBe('__global__')
    expect(getScopeKey(['a', 'b'])).toBe('a|b')
  })
})
