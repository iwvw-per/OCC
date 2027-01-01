import { beforeEach, describe, expect, it } from 'vitest'
import { editTransactionStore } from './editTransactionStore'
import { editDraftStore } from './conversationCache'

const input = (revertTxId: string, messageId = 'u3', boundaryIndex = 5) => ({
  revertTxId,
  draftRev: 1,
  target: {
    messageId,
    turnId: 'turn-3',
    createdAt: 1000,
    boundaryIndex,
    hiddenMessageIds: [messageId, `${messageId}-a`],
    history: [{ messageId, text: '原提问', attachments: [] }],
  },
})

describe('editTransactionStore', () => {
  beforeEach(() => {
    editTransactionStore.reset()
  })

  it('每会话独立持有事务；活动中的重复点击合并/忽略', () => {
    const first = editTransactionStore.start('srv::s1', input('rtx_1'))
    expect(first.created).toBe(true)
    expect(editTransactionStore.get('srv::s1')?.revertTxId).toBe('rtx_1')
    expect(editTransactionStore.get('srv::s2')).toBeNull()

    const duplicate = editTransactionStore.start('srv::s1', input('rtx_ignored'))
    expect(duplicate.created).toBe(false)
    expect(duplicate.transaction.revertTxId).toBe('rtx_1')
    expect(editTransactionStore.isActive('srv::s1')).toBe(true)
  })

  it('异步结果按 revertTxId 校验：陈旧 id 不改变状态', () => {
    editTransactionStore.start('srv::s1', input('rtx_1'))
    expect(editTransactionStore.transition('srv::s1', 'rtx_stale', 'synced')).toBe(false)
    expect(editTransactionStore.fail('srv::s1', 'rtx_stale', 'err')).toBe(false)
    expect(editTransactionStore.cancel('srv::s1', 'rtx_stale')).toBe(false)
    expect(editTransactionStore.get('srv::s1')?.phase).toBe('pending')
  })

  it('失败保持隐藏与草稿并可重试；draftRev 递增不失效在途撤回', () => {
    editTransactionStore.start('srv::s1', input('rtx_1'))
    expect(editTransactionStore.fail('srv::s1', 'rtx_1', new Error('409 busy'))).toBe(true)
    expect(editTransactionStore.get('srv::s1')).toMatchObject({
      phase: 'failed',
      retryCount: 1,
      lastError: '409 busy',
    })
    expect(editTransactionStore.get('srv::s1')?.target.hiddenMessageIds.has('u3')).toBe(true)
    expect(editTransactionStore.get('srv::s1')?.target.history[0]?.text).toBe('原提问')

    // 用户继续编辑草稿：draftRev 增加，事务 revertTxId 不变
    expect(editTransactionStore.bumpDraftRev('srv::s1')).toBe(2)
    expect(editTransactionStore.get('srv::s1')?.revertTxId).toBe('rtx_1')
    expect(editTransactionStore.retry('srv::s1', 'rtx_1')).toBe(true)
    expect(editTransactionStore.get('srv::s1')?.phase).toBe('pending')
    expect(editTransactionStore.markSynced('srv::s1', 'rtx_1')).toBe(true)
    expect(editTransactionStore.get('srv::s1')?.phase).toBe('synced')
    expect(editTransactionStore.shouldWaitForSync('srv::s1')).toBe(false)
  })

  it('cancel 仅在 revertTxId 匹配时移除事务', () => {
    editTransactionStore.start('srv::s1', input('rtx_1'))
    expect(editTransactionStore.cancel('srv::s1', 'rtx_1')).toBe(true)
    expect(editTransactionStore.get('srv::s1')).toBeNull()
  })

  it('服务端快照接受条件：活动事务永不允许；mcode 不支持持久 revert；时间可比才接受', () => {
    editTransactionStore.start('srv::s1', input('rtx_1'))
    expect(
      editTransactionStore.shouldAcceptServerSnapshot('srv::s1', {
        harnessSupportsPersistentRevert: true,
        serverConfirmedAt: 100,
        snapshotRequestedAt: 200,
      }),
    ).toBe(false)
    editTransactionStore.markSynced('srv::s1', 'rtx_1')
    expect(
      editTransactionStore.shouldAcceptServerSnapshot('srv::s1', {
        harnessSupportsPersistentRevert: false,
        serverConfirmedAt: 100,
        snapshotRequestedAt: 200,
      }),
    ).toBe(false)
    expect(
      editTransactionStore.shouldAcceptServerSnapshot('srv::s1', {
        harnessSupportsPersistentRevert: true,
        serverConfirmedAt: 300,
        snapshotRequestedAt: 200,
      }),
    ).toBe(false)
    expect(
      editTransactionStore.shouldAcceptServerSnapshot('srv::s1', {
        harnessSupportsPersistentRevert: true,
        serverConfirmedAt: 100,
        snapshotRequestedAt: 200,
      }),
    ).toBe(true)
  })

  it('迟到消息按精确 id / 同 turnId 边界屏蔽，不误伤无关通知', () => {
    editTransactionStore.start('srv::s1', input('rtx_1'))
    expect(editTransactionStore.shouldDropMessage('srv::s1', { id: 'u3' })).toBe(true)
    expect(editTransactionStore.shouldDropMessage('srv::s1', { id: 'late', turnId: 'turn-3', orderKey: 5 })).toBe(true)
    expect(editTransactionStore.shouldDropMessage('srv::s1', { id: 'bg', turnId: 'turn-1', orderKey: 1 })).toBe(false)
    expect(editTransactionStore.shouldDropMessage('srv::s1', { id: 'bg-notice', orderKey: 99 })).toBe(false)
  })

  it('连续撤回：synced 后再点击推入栈，popStack 回到上一界', () => {
    editTransactionStore.start('srv::s1', input('rtx_1', 'u3', 5))
    editTransactionStore.markSynced('srv::s1', 'rtx_1')
    const next = editTransactionStore.start('srv::s1', input('rtx_2', 'u1', 1))
    expect(next.created).toBe(true)
    expect(editTransactionStore.get('srv::s1')?.stack).toHaveLength(1)
    editTransactionStore.markSynced('srv::s1', 'rtx_2')
    expect(editTransactionStore.popStack('srv::s1')).toBe(true)
    expect(editTransactionStore.get('srv::s1')?.target.messageId).toBe('u3')
  })
  it('waitForSync：等待事务 synced；失败/取消/超时返回 false', async () => {
    const pending = editTransactionStore.start('srv::s1', input('rtx_wait'))
    const waitTrue = editTransactionStore.waitForSync('srv::s1', 'rtx_wait', 1000)
    editTransactionStore.markSynced('srv::s1', pending.transaction.revertTxId)
    await expect(waitTrue).resolves.toBe(true)

    editTransactionStore.reset()
    editTransactionStore.start('srv::s1', input('rtx_fail'))
    const waitFalse = editTransactionStore.waitForSync('srv::s1', 'rtx_fail', 1000)
    editTransactionStore.fail('srv::s1', 'rtx_fail', 'err')
    await expect(waitFalse).resolves.toBe(false)

    editTransactionStore.reset()
    editTransactionStore.start('srv::s1', input('rtx_cancel'))
    const waitCancel = editTransactionStore.waitForSync('srv::s1', 'rtx_cancel', 1000)
    editTransactionStore.cancel('srv::s1', 'rtx_cancel')
    await expect(waitCancel).resolves.toBe(false)

    editTransactionStore.reset()
    editTransactionStore.start('srv::s1', input('rtx_timeout'))
    await expect(editTransactionStore.waitForSync('srv::s1', 'rtx_timeout', 10)).resolves.toBe(false)

    expect(await editTransactionStore.waitForSync('srv::none', 'rtx_none', 10)).toBe(false)
  })

  it('编辑草稿持久化：start/fail/bumpDraftRev 写入草稿，cancel 清除', () => {
    editTransactionStore.start('srv::s1', input('rtx_persist'))
    let stored = editDraftStore.get('srv::s1')
    expect(stored).toMatchObject({
      revertTxId: 'rtx_persist',
      phase: 'pending',
      target: { messageId: 'u3', boundaryIndex: 5, hiddenMessageIds: ['u3', 'u3-a'] },
    })
    editTransactionStore.fail('srv::s1', 'rtx_persist', 'boom')
    stored = editDraftStore.get('srv::s1')
    expect(stored?.phase).toBe('failed')
    expect(stored?.lastError).toBe('boom')
    expect(editTransactionStore.bumpDraftRev('srv::s1')).toBe(2)
    expect(editDraftStore.get('srv::s1')?.draftRev).toBe(2)

    editTransactionStore.cancel('srv::s1', 'rtx_persist')
    expect(editDraftStore.get('srv::s1')).toBeNull()
  })

  it('刷新后 restore：活动阶段恢复为 synced（保留隐藏边界与草稿），failed 保持 failed', async () => {
    await editDraftStore.save('srv::s1', {
      key: 'srv::s1',
      updatedAt: Date.now(),
      revertTxId: 'rtx_restore',
      draftRev: 4,
      phase: 'syncing',
      retryCount: 1,
      target: {
        messageId: 'u3',
        createdAt: 1000,
        boundaryIndex: 5,
        hiddenMessageIds: ['u3', 'u3-a'],
        history: [{ messageId: 'u3', text: '恢复的提问', attachments: [] }],
        turnId: 'turn_3',
      },
    })
    const restored = await editTransactionStore.restore('srv::s1')
    expect(restored).toMatchObject({
      revertTxId: 'rtx_restore',
      draftRev: 4,
      phase: 'synced',
      sessionId: 'srv::s1',
    })
    expect(restored?.target.hiddenMessageIds.has('u3-a')).toBe(true)
    expect(restored?.target.history[0]?.text).toBe('恢复的提问')
    expect(await editTransactionStore.restore('srv::s1')).toBe(restored)

    await editDraftStore.save('srv::s2', {
      key: 'srv::s2',
      updatedAt: Date.now(),
      revertTxId: 'rtx_failed_restore',
      draftRev: 0,
      phase: 'failed',
      retryCount: 2,
      lastError: 'err',
      target: {
        messageId: 'u4',
        createdAt: 1,
        boundaryIndex: 1,
        hiddenMessageIds: ['u4'],
        history: [],
      },
    })
    const failedRestored = await editTransactionStore.restore('srv::s2')
    expect(failedRestored?.phase).toBe('failed')
    expect(failedRestored?.lastError).toBe('err')
  })

})
