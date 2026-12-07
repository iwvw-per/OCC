import { beforeEach, describe, expect, it } from 'vitest'
import { activeSessionStore } from './activeSessionStore'

describe('activeSessionStore scoped refresh handling', () => {
  beforeEach(() => {
    activeSessionStore.initialize({})
    activeSessionStore.initializePendingRequests([], [])
  })

  it('preserves existing busy child sessions when merging scoped status refreshes', () => {
    activeSessionStore.initialize({
      root: { type: 'busy' },
      child: { type: 'busy' },
    })

    activeSessionStore.mergeStatusRefresh({
      root: { type: 'busy' },
    })

    expect(activeSessionStore.getBusySessions().map(entry => entry.sessionId)).toEqual(['root', 'child'])
  })

  it('drops missing sessions on full status replacement refreshes', () => {
    activeSessionStore.initialize({
      root: { type: 'busy' },
      child: { type: 'busy' },
    })

    activeSessionStore.initialize({
      root: { type: 'busy' },
    })

    expect(activeSessionStore.getBusySessions().map(entry => entry.sessionId)).toEqual(['root'])
  })

  it('keeps existing pending child requests during scoped pending refresh merges', () => {
    activeSessionStore.addPendingRequest('req-child', 'child', 'question', 'Need approval')

    activeSessionStore.mergePendingRequests([], [])

    expect(activeSessionStore.getBusySessions().map(entry => entry.sessionId)).toEqual(['child'])
    expect(activeSessionStore.getBusySessions()[0]?.pendingAction).toEqual({
      type: 'question',
      description: 'Need approval',
    })
  })

  it('reuses the busySessions array reference when content is unchanged', () => {
    activeSessionStore.initialize({
      root: { type: 'busy' },
    })
    activeSessionStore.setSessionMeta('root', 'Root', '/repo')

    const first = activeSessionStore.getBusySessionsSnapshot()
    activeSessionStore.mergeStatusRefresh({
      root: { type: 'busy' },
    })
    const second = activeSessionStore.getBusySessionsSnapshot()

    expect(second).toBe(first)
    expect(second).toEqual([
      {
        sessionId: 'root',
        status: { type: 'busy' },
        source: 'server',
        title: 'Root',
        directory: '/repo',
        pendingAction: undefined,
      },
    ])
  })

  it('replaces the busySessions array reference when status content changes', () => {
    activeSessionStore.initialize({
      root: { type: 'busy' },
    })
    const first = activeSessionStore.getBusySessionsSnapshot()

    activeSessionStore.updateStatus('root', {
      type: 'retry',
      attempt: 1,
      message: 'retrying',
      next: 1000,
    })
    const second = activeSessionStore.getBusySessionsSnapshot()

    expect(second).not.toBe(first)
    expect(second[0]?.status).toEqual({
      type: 'retry',
      attempt: 1,
      message: 'retrying',
      next: 1000,
    })
  })

  describe('updateStatus idle return value', () => {
    it('returns true when an idle status clears the session', () => {
      activeSessionStore.initialize({ root: { type: 'busy' } })

      const cleared = activeSessionStore.updateStatus('root', { type: 'idle' })

      expect(cleared).toBe(true)
      expect(activeSessionStore.getSessionStatus('root')).toBeUndefined()
    })

    it('returns false when an idle status is deferred by a pending request', () => {
      activeSessionStore.initialize({ root: { type: 'busy' } })
      activeSessionStore.addPendingRequest('req-1', 'root', 'permission', 'Approve')

      const cleared = activeSessionStore.updateStatus('root', { type: 'idle' })

      expect(cleared).toBe(false)
      expect(activeSessionStore.getSessionStatus('root')).toEqual({ type: 'busy' })
    })

    it('returns true for an idle status even when the session was never tracked', () => {
      activeSessionStore.initialize({})

      const cleared = activeSessionStore.updateStatus('root', { type: 'idle' })

      expect(cleared).toBe(true)
      expect(activeSessionStore.getSessionStatus('root')).toBeUndefined()
    })
  })

  describe('replaceServerStatus', () => {
    it('clears stale busy entries for the replaced server', () => {
      activeSessionStore.initialize({
        'srv::a': { type: 'busy' },
        'srv::b': { type: 'busy' },
      })

      activeSessionStore.replaceServerStatus('srv', { 'srv::a': { type: 'busy' } })

      expect(activeSessionStore.getBusySessions().map(entry => entry.sessionId)).toEqual(['srv::a'])
    })

    it('preserves other servers status', () => {
      activeSessionStore.initialize({
        'srv::a': { type: 'busy' },
        'other::x': { type: 'busy' },
      })

      activeSessionStore.replaceServerStatus('srv', {})

      expect(activeSessionStore.getBusySessions().map(entry => entry.sessionId)).toEqual(['other::x'])
    })

    it('keeps sessions with unresolved pending requests even if absent from the snapshot', () => {
      activeSessionStore.initialize({
        'srv::a': { type: 'busy' },
      })
      activeSessionStore.addPendingRequest('req-1', 'srv::a', 'permission', 'Approve')

      activeSessionStore.replaceServerStatus('srv', {})

      expect(activeSessionStore.getBusySessions().map(entry => entry.sessionId)).toEqual(['srv::a'])
      expect(activeSessionStore.getBusySessions()[0]?.pendingAction).toEqual({
        type: 'permission',
        description: 'Approve',
      })
    })
  })

  describe('scoped initialize (D1 多服务器并发首连)', () => {
    it('keeps other servers status when initializing with a serverId', () => {
      activeSessionStore.initialize({ 'srv-a::a': { type: 'busy' } }, 'srv-a')
      activeSessionStore.initialize({ 'srv-b::b': { type: 'busy' } }, 'srv-b')

      expect(
        activeSessionStore
          .getBusySessions()
          .map(entry => entry.sessionId)
          .sort(),
      ).toEqual(['srv-a::a', 'srv-b::b'])
    })

    it('replaces only the named server on re-initialize', () => {
      activeSessionStore.initialize({ 'srv-a::old': { type: 'busy' } }, 'srv-a')
      activeSessionStore.initialize({ 'srv-b::keep': { type: 'busy' } }, 'srv-b')
      activeSessionStore.initialize({ 'srv-a::new': { type: 'busy' } }, 'srv-a')

      expect(
        activeSessionStore
          .getBusySessions()
          .map(entry => entry.sessionId)
          .sort(),
      ).toEqual(['srv-a::new', 'srv-b::keep'])
    })

    it('keeps other servers pending requests when initializing with a serverId', () => {
      activeSessionStore.initializePendingRequests(
        [{ id: 'p-a', sessionID: 'srv-a::a', permission: 'edit' }],
        [],
        'srv-a',
      )
      activeSessionStore.initializePendingRequests(
        [{ id: 'p-b', sessionID: 'srv-b::b', permission: 'read' }],
        [],
        'srv-b',
      )

      const ids = activeSessionStore
        .getBusySessions()
        .map(entry => entry.sessionId)
        .sort()
      expect(ids).toEqual(['srv-a::a', 'srv-b::b'])
    })

    it('clears pending-only session after replaceServerStatus once pending is resolved', () => {
      activeSessionStore.initialize({ 'srv-a::s1': { type: 'busy' } }, 'srv-a')
      activeSessionStore.addPendingRequest('req-1', 'srv-a::s1', 'permission', 'Approve')
      // 服务端快照不再包含 s1（服务端已 idle），但 pending 仍在
      activeSessionStore.replaceServerStatus('srv-a', {})
      expect(activeSessionStore.getBusySessionEntry('srv-a::s1')?.source).toBe('pending')

      // 用户回复 pending 后，必须从 busy 中移出而不是永久残留
      activeSessionStore.resolvePendingRequest('req-1')
      expect(activeSessionStore.getSessionStatus('srv-a::s1')).toBeUndefined()
      expect(activeSessionStore.getBusySessionEntry('srv-a::s1')).toBeUndefined()
    })

    it('updates retry fields during replaceServerStatus when attempt/next/message change', () => {
      activeSessionStore.initialize(
        { 'srv-a::s1': { type: 'retry', attempt: 1, message: 'rate limit', next: 1000 } },
        'srv-a',
      )
      activeSessionStore.replaceServerStatus('srv-a', {
        'srv-a::s1': { type: 'retry', attempt: 2, message: 'rate limit again', next: 2500 },
      })

      expect(activeSessionStore.getSessionStatus('srv-a::s1')).toEqual({
        type: 'retry',
        attempt: 2,
        message: 'rate limit again',
        next: 2500,
      })
    })

    it('does not clear active turn when resolving an old pending after applyOptimisticBusy or touchSession', () => {
      activeSessionStore.initialize({ 'srv-a::s1': { type: 'busy' } }, 'srv-a')
      activeSessionStore.addPendingRequest('req-1', 'srv-a::s1', 'permission', 'Approve')
      activeSessionStore.updateStatus('srv-a::s1', { type: 'idle' })
      // 新一轮开始（乐观置忙 + 收到事件佐证）
      activeSessionStore.applyOptimisticBusy('srv-a::s1')
      activeSessionStore.touchSession('srv-a::s1')

      activeSessionStore.resolvePendingRequest('req-1')
      expect(activeSessionStore.getSessionStatus('srv-a::s1')).toEqual({ type: 'busy' })
      expect(activeSessionStore.getBusySessionEntry('srv-a::s1')?.source).toBe('server')
    })

    it('preserves pending sessions and drops stale serverBusySessions on scoped re-initialize', () => {
      activeSessionStore.initialize({ 'srv-a::old': { type: 'busy' } }, 'srv-a')
      activeSessionStore.initializePendingRequests(
        [{ id: 'p-1', sessionID: 'srv-a::pending', permission: 'edit' }],
        [],
        'srv-a',
      )
      activeSessionStore.initialize({}, 'srv-a')

      // pending 会话仍保留且回复后可清理
      expect(activeSessionStore.getBusySessionEntry('srv-a::pending')?.source).toBe('pending')
      activeSessionStore.resolvePendingRequest('p-1')
      expect(activeSessionStore.getSessionStatus('srv-a::pending')).toBeUndefined()

      // 旧的 srv-a::old 不应保留 serverBusySessions 残留
      activeSessionStore.applyOptimisticBusy('srv-a::old')
      expect(activeSessionStore.getBusySessionEntry('srv-a::old')?.source).toBe('local')
    })
  })
})
