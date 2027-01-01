import { describe, expect, it } from 'vitest'
import {
  canApplyRevertResult,
  canRetryTransaction,
  createEditTransaction,
  isRevertResultCurrent,
  isTransactionActive,
  mergeEditTransactionClick,
  popRevertBoundary,
  recordTransactionFailure,
  retryEditTransaction,
  shouldApplyServerSnapshot,
  shouldDropLateMessage,
  shouldWaitForTransactionSync,
  transitionEditPhase,
} from './editTransaction'

const baseInput = {
  sessionId: 's1',
  revertTxId: 'rtx_1',
  draftRev: 3,
  target: {
    messageId: 'u3',
    turnId: 'turn_3',
    createdAt: 1000,
    boundaryIndex: 5,
    hiddenMessageIds: ['u3', 'a3'],
    history: [{ messageId: 'u3', text: '原提问', attachments: [] }],
  },
}

describe('EditTransaction 契约', () => {
  it('同步创建事务并快照边界/历史，初始为活动事务', () => {
    const tx = createEditTransaction(baseInput)
    expect(tx.revertTxId).toBe('rtx_1')
    expect(tx.draftRev).toBe(3)
    expect(tx.phase).toBe('pending')
    expect(tx.target.hiddenMessageIds.has('a3')).toBe(true)
    expect(tx.target.history[0]!.text).toBe('原提问')
    expect(isTransactionActive(tx)).toBe(true)
    expect(shouldWaitForTransactionSync(tx)).toBe(true)
  })

  it('活动中的重复点击合并/忽略；非活动事务再点击推入连续撤回栈', () => {
    const first = createEditTransaction(baseInput)
    const duplicate = mergeEditTransactionClick(first, { ...baseInput, revertTxId: 'rtx_ignored' })
    expect(duplicate.created).toBe(false)
    expect(duplicate.transaction).toBe(first)

    const synced = transitionEditPhase(first, 'synced')
    const next = mergeEditTransactionClick(synced, {
      ...baseInput,
      revertTxId: 'rtx_2',
      target: {
        ...baseInput.target,
        messageId: 'u1',
        boundaryIndex: 1,
        hiddenMessageIds: ['u1', 'a1', 'u2', 'a2', 'u3', 'a3'],
      },
    })
    expect(next.created).toBe(true)
    expect(next.transaction.revertTxId).toBe('rtx_2')
    expect(next.transaction.stack).toHaveLength(1)
    expect(next.transaction.stack![0]!.messageId).toBe('u3')

    // redo 弹出上一次边界
    const popped = popRevertBoundary(next.transaction)
    expect(popped.boundary?.messageId).toBe('u3')
    expect(popped.transaction.target.messageId).toBe('u3')
  })

  it('异步结果按 revertTxId 校验，草稿变化（draftRev）不失效在途撤回', () => {
    const tx = createEditTransaction(baseInput)
    // 用户继续编辑草稿：draftRev 递增，但事务仍按原 revertTxId 有效
    const edited = { ...tx, draftRev: 99 }
    expect(isRevertResultCurrent(edited, 'rtx_1')).toBe(true)
    expect(canApplyRevertResult(edited, 'rtx_1')).toBe(true)
    expect(canApplyRevertResult(edited, 'rtx_stale')).toBe(false)

    const synced = transitionEditPhase(tx, 'synced')
    expect(canApplyRevertResult(synced, 'rtx_1')).toBe(false)
  })

  it('失败/重试不破坏隐藏与历史，达到上限停止重试', () => {
    let tx = createEditTransaction(baseInput)
    tx = recordTransactionFailure(tx, new Error('409 busy'))
    expect(tx.phase).toBe('failed')
    expect(tx.retryCount).toBe(1)
    expect(tx.lastError).toBe('409 busy')
    expect(tx.target.hiddenMessageIds.has('u3')).toBe(true)
    expect(tx.target.history[0]!.text).toBe('原提问')
    expect(canRetryTransaction(tx)).toBe(true)
    tx = retryEditTransaction(tx)
    expect(tx.phase).toBe('pending')
    expect(tx.retryCount).toBe(2)
    for (let i = 0; i < 10; i++) tx = recordTransactionFailure(tx, 'err')
    expect(canRetryTransaction(tx)).toBe(false)
  })

  it('服务端快照仅在无活动事务 + harness 支持持久化 revert + 时间/版本可比时生效', () => {
    const active = createEditTransaction(baseInput)
    expect(
      shouldApplyServerSnapshot({
        transaction: active,
        harnessSupportsPersistentRevert: true,
        serverConfirmedAt: 100,
        snapshotRequestedAt: 200,
      }),
    ).toBe(false)

    const synced = transitionEditPhase(active, 'synced')
    // mcode 不支持持久化 revert：永远不消费服务端快照
    expect(
      shouldApplyServerSnapshot({
        transaction: synced,
        harnessSupportsPersistentRevert: false,
        serverConfirmedAt: 100,
        snapshotRequestedAt: 200,
      }),
    ).toBe(false)
    // 快照请求早于最近服务端确认：陈旧快照丢弃
    expect(
      shouldApplyServerSnapshot({
        transaction: synced,
        harnessSupportsPersistentRevert: true,
        serverConfirmedAt: 300,
        snapshotRequestedAt: 200,
      }),
    ).toBe(false)
    expect(
      shouldApplyServerSnapshot({
        transaction: synced,
        harnessSupportsPersistentRevert: true,
        serverConfirmedAt: 100,
        snapshotRequestedAt: 200,
      }),
    ).toBe(true)
    expect(
      shouldApplyServerSnapshot({
        transaction: null,
        harnessSupportsPersistentRevert: true,
        revisionComparable: true,
      }),
    ).toBe(true)
  })

  it('迟到消息按精确 id 或同 turnId+边界屏蔽，不按时间误伤其他通知', () => {
    const tx = createEditTransaction(baseInput)
    expect(shouldDropLateMessage(tx, { id: 'u3' })).toBe(true)
    expect(shouldDropLateMessage(tx, { id: 'a3' })).toBe(true)
    // 同 turnId 且 orderKey 越过边界
    expect(shouldDropLateMessage(tx, { id: 'late', turnId: 'turn_3', orderKey: 5 })).toBe(true)
    expect(shouldDropLateMessage(tx, { id: 'late-early', turnId: 'turn_3', orderKey: 4 })).toBe(false)
    // 无关轮次/早期后台通知不被时间范围误伤
    expect(shouldDropLateMessage(tx, { id: 'bg-old', turnId: 'turn_1', orderKey: 1 })).toBe(false)
    expect(shouldDropLateMessage(tx, { id: 'bg-notice', orderKey: 999 })).toBe(false)
    expect(shouldDropLateMessage(null, { id: 'u3' })).toBe(false)
  })
})
