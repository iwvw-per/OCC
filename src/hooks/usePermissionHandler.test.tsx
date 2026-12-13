import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePermissionHandler } from './usePermissionHandler'

const { replyPermissionMock, replyQuestionMock, rejectQuestionMock, getPendingPermissionsMock, activeSessionStoreMock } =
  vi.hoisted(() => ({
    replyPermissionMock: vi.fn(() => Promise.resolve(true)),
    replyQuestionMock: vi.fn(() => Promise.resolve(true)),
    rejectQuestionMock: vi.fn(() => Promise.resolve(true)),
    getPendingPermissionsMock: vi.fn(() => Promise.resolve([])),
    activeSessionStoreMock: {
      resolvePendingRequest: vi.fn(),
    },
  }))

vi.mock('../api', () => ({
  replyPermission: replyPermissionMock,
  replyQuestion: replyQuestionMock,
  rejectQuestion: rejectQuestionMock,
  getPendingPermissions: getPendingPermissionsMock,
  getPendingQuestions: vi.fn(() => Promise.resolve([])),
}))

vi.mock('../store', () => ({
  activeSessionStore: activeSessionStoreMock,
}))

vi.mock('../utils', () => ({
  permissionErrorHandler: vi.fn(),
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

describe('usePermissionHandler', () => {
  beforeEach(() => {
    replyPermissionMock.mockReset()
    replyPermissionMock.mockResolvedValue(true)
    replyQuestionMock.mockReset()
    replyQuestionMock.mockResolvedValue(true)
    rejectQuestionMock.mockReset()
    rejectQuestionMock.mockResolvedValue(true)
    getPendingPermissionsMock.mockReset()
    getPendingPermissionsMock.mockResolvedValue([])
    activeSessionStoreMock.resolvePendingRequest.mockClear()
  })

  it('clears pending permission locally after a successful reply', async () => {
    const { result } = renderHook(() => usePermissionHandler('local'))

    act(() => {
      result.current.setPendingPermissionRequests([
        {
          id: 'perm-1',
          sessionID: 'session-1',
          permission: 'bash',
          patterns: ['npm test'],
          metadata: {},
          always: [],
        },
      ])
    })

    let success = false
    await act(async () => {
      success = await result.current.handlePermissionReply('perm-1', 'once', '/workspace', 'session-1')
    })

    expect(success).toBe(true)
    expect(replyPermissionMock).toHaveBeenCalledWith('perm-1', 'once', undefined, '/workspace', 'session-1', 'local')
    expect(result.current.pendingPermissionRequests).toEqual([])
    expect(activeSessionStoreMock.resolvePendingRequest).toHaveBeenCalledWith('perm-1')
  })

  it('clears stale permission when reply fails but server no longer lists it as pending', async () => {
    replyPermissionMock.mockRejectedValue(new Error('permission already handled'))
    getPendingPermissionsMock.mockResolvedValue([])
    const { result } = renderHook(() => usePermissionHandler('local'))

    act(() => {
      result.current.setPendingPermissionRequests([
        {
          id: 'perm-stale',
          sessionID: 'session-1',
          permission: 'bash',
          patterns: ['npm test'],
          metadata: {},
          always: [],
        },
      ])
    })

    let success = false
    await act(async () => {
      success = await result.current.handlePermissionReply('perm-stale', 'once', '/workspace', 'session-1')
    })

    expect(success).toBe(true)
    expect(getPendingPermissionsMock).toHaveBeenCalledWith('session-1', '/workspace', 'local')
    expect(result.current.pendingPermissionRequests).toEqual([])
    expect(activeSessionStoreMock.resolvePendingRequest).toHaveBeenCalledWith('perm-stale')
  })

  it('keeps the permission dialog when the reply was never sent (API returned false)', async () => {
    // replyPermission 在缺少 sessionId 时直接 return false，不抛错。
    // 旧实现忽略返回值，会把「没发出去」当成成功，弹窗消失但服务端仍在等回复。
    replyPermissionMock.mockResolvedValue(false)
    getPendingPermissionsMock.mockResolvedValue([
      {
        id: 'perm-x',
        sessionID: 'session-1',
        permission: 'bash',
        patterns: ['npm test'],
        metadata: {},
        always: [],
      },
    ] as never)
    const { result } = renderHook(() => usePermissionHandler('local'))

    act(() => {
      result.current.setPendingPermissionRequests([
        {
          id: 'perm-x',
          sessionID: 'session-1',
          permission: 'bash',
          patterns: ['npm test'],
          metadata: {},
          always: [],
        },
      ])
    })

    let success = true
    await act(async () => {
      success = await result.current.handlePermissionReply('perm-x', 'once', '/workspace', undefined)
    })

    expect(success).toBe(false)
    expect(result.current.pendingPermissionRequests.map(r => r.id)).toEqual(['perm-x'])
    expect(activeSessionStoreMock.resolvePendingRequest).not.toHaveBeenCalled()
  })

  it('keeps the question dialog when the reply was never sent (no form fields)', async () => {
    replyQuestionMock.mockResolvedValue(false)
    const { result } = renderHook(() => usePermissionHandler('local'))

    act(() => {
      result.current.setPendingQuestionRequests([
        { id: 'q-1', sessionID: 'session-1', questions: [{ header: 'h', question: 'q', options: [] }] },
      ])
    })

    let success = true
    await act(async () => {
      success = await result.current.handleQuestionReply('q-1', [['answer']], '/workspace')
    })

    expect(success).toBe(false)
    expect(result.current.pendingQuestionRequests.map(r => r.id)).toEqual(['q-1'])
    expect(activeSessionStoreMock.resolvePendingRequest).not.toHaveBeenCalled()
  })
})
