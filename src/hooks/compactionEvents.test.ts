import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleSessionCompacted } from './compactionEvents'
import { messageStore } from '../store/messageStore'
import { activeSessionStore } from '../store/activeSessionStore'

vi.mock('../api/contextBackfill', () => ({
  refreshContextSnapshot: vi.fn(),
}))

const scope = (id: string) => `srv::${id}`
const dispatch = vi.fn()

describe('handleSessionCompacted 状态机回归', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    messageStore.clearAll()
    activeSessionStore.initialize({})
    activeSessionStore.initializePendingRequests([], [])
    messageStore.setMessages('srv::s1', [], {})
  })

  it('restores the previous compaction boundary when a second compaction fails', () => {
    // 第一次压缩成功，落下边界 msg_c1
    handleSessionCompacted(
      { sessionID: 's1', status: 'started', inputID: 'msg_c1', reason: 'manual', time: 100 },
      scope,
      dispatch,
    )
    handleSessionCompacted(
      { sessionID: 's1', status: 'completed', inputID: 'msg_c1', reason: 'manual', time: 110, summaryChars: 500 },
      scope,
      dispatch,
    )
    expect(messageStore.getCompactionMarker('srv::s1')?.id).toBe('msg_c1')

    // 第二次压缩开始暂落 msg_c2，随后失败 → 必须恢复到 msg_c1，而不是清空为 undefined
    handleSessionCompacted(
      { sessionID: 's1', status: 'started', inputID: 'msg_c2', reason: 'manual', time: 200 },
      scope,
      dispatch,
    )
    expect(messageStore.getCompactionMarker('srv::s1')?.id).toBe('msg_c2')

    handleSessionCompacted(
      { sessionID: 's1', status: 'failed', inputID: 'msg_c2', reason: 'manual', time: 210, error: 'boom' },
      scope,
      dispatch,
    )
    expect(messageStore.getCompactionMarker('srv::s1')?.id).toBe('msg_c1')
  })

  it('does not overwrite a valid started boundary with older tailStartID on auto compaction completion', () => {
    handleSessionCompacted(
      { sessionID: 's1', status: 'started', eventID: 'evt_auto_1', reason: 'auto', time: 100 },
      scope,
      dispatch,
    )
    expect(messageStore.getCompactionMarker('srv::s1')?.id).toBe('msg_auto_1')

    // 自动压缩完成时缺少 inputID，但带了更早的 tailStartID（keepID）→ 不得覆盖 msg_auto_1
    handleSessionCompacted(
      { sessionID: 's1', status: 'completed', tailStartID: 'msg_old_keep', reason: 'auto', time: 120, summaryChars: 300 },
      scope,
      dispatch,
    )
    expect(messageStore.getCompactionMarker('srv::s1')?.id).toBe('msg_auto_1')
  })

  it('inserts a terminal compaction row when the started event was missed', () => {
    handleSessionCompacted(
      {
        sessionID: 's1',
        status: 'completed',
        inputID: 'msg_missed_start',
        reason: 'manual',
        time: 300,
        summaryChars: 420,
      },
      scope,
      dispatch,
    )

    const rows = messageStore.getSessionState('srv::s1')?.compactions ?? []
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'msg_missed_start',
      status: 'completed',
      summaryChars: 420,
    })
  })
})
