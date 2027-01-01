// ============================================
// editTransactionStore — 每会话单例 EditTransaction 状态机（阶段 4.5 核心）
// ============================================
// 设计文档 §8.8：撤回/编辑事务是本地第一公民，服务端 revert/rewind 只是需要
// 同步的副作用。本 store 持有每会话当前事务，所有异步结果必须带 revertTxId
// 校验后才能落状态；草稿版本 draftRev 与撤回生命周期解耦。

import { useSyncExternalStore } from 'react'
import {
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
  transitionEditPhase,
  type CreateEditTransactionInput,
  type EditPhase,
  type EditTransaction,
} from '../api/conversation/editTransaction'

import { editDraftStore, type StoredEditDraft } from './conversationCache'

const transactions = new Map<string, EditTransaction>()
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach(listener => listener())
}

function serializeTransaction(tx: EditTransaction): StoredEditDraft {
  return {
    key: '',
    updatedAt: 0,
    revertTxId: tx.revertTxId,
    draftRev: tx.draftRev,
    phase: tx.phase,
    retryCount: tx.retryCount,
    ...(tx.lastError ? { lastError: tx.lastError } : {}),
    target: {
      messageId: tx.target.messageId,
      createdAt: tx.target.createdAt,
      boundaryIndex: tx.target.boundaryIndex,
      hiddenMessageIds: [...tx.target.hiddenMessageIds],
      history: tx.target.history,
      ...(tx.target.turnId ? { turnId: tx.target.turnId } : {}),
    },
    ...(tx.stack && tx.stack.length > 0
      ? {
          stack: tx.stack.map(boundary => ({
            messageId: boundary.messageId,
            boundaryIndex: boundary.boundaryIndex,
            hiddenMessageIds: [...boundary.hiddenMessageIds],
            ...(boundary.turnId ? { turnId: boundary.turnId } : {}),
          })),
        }
      : {}),
  }
}

function deserializeTransaction(sessionKey: string, record: StoredEditDraft): EditTransaction {
  // 活动中的事务在刷新后已无在途请求可确认：恢复为 synced（保留隐藏边界与草稿）。
  // failed 保持 failed，允许用户显式重试或取消。
  const phase = record.phase === 'failed' ? 'failed' : 'synced'
  return {
    revertTxId: record.revertTxId,
    draftRev: record.draftRev,
    sessionId: sessionKey,
    target: {
      messageId: record.target.messageId,
      createdAt: record.target.createdAt,
      boundaryIndex: record.target.boundaryIndex,
      hiddenMessageIds: new Set(record.target.hiddenMessageIds),
      history: record.target.history as EditTransaction['target']['history'],
      ...(record.target.turnId ? { turnId: record.target.turnId } : {}),
    },
    ...(record.stack && record.stack.length > 0
      ? {
          stack: record.stack.map(boundary => ({
            messageId: boundary.messageId,
            boundaryIndex: boundary.boundaryIndex,
            hiddenMessageIds: new Set(boundary.hiddenMessageIds),
            ...(boundary.turnId ? { turnId: boundary.turnId } : {}),
          })),
        }
      : {}),
    phase,
    retryCount: record.retryCount,
    ...(record.lastError ? { lastError: record.lastError } : {}),
  }
}

function setTransaction(sessionKey: string, transaction: EditTransaction | null): void {
  if (transaction) {
    transactions.set(sessionKey, transaction)
    void editDraftStore.save(sessionKey, serializeTransaction(transaction)).catch(() => {})
  } else {
    transactions.delete(sessionKey)
    void editDraftStore.clear(sessionKey).catch(() => {})
  }
  emit()
}

export const editTransactionStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  get(sessionKey: string | null): EditTransaction | null {
    if (!sessionKey) return null
    return transactions.get(sessionKey) ?? null
  },

  isActive(sessionKey: string | null): boolean {
    return isTransactionActive(this.get(sessionKey))
  },

  /**
   * 点击撤回/停止触发撤回时同步创建事务。
   * 同会话同时只允许一个活动事务，重复点击合并/忽略（返回 created=false）。
   */
  start(sessionKey: string, input: Omit<CreateEditTransactionInput, 'sessionId'>): {
    transaction: EditTransaction
    created: boolean
  } {
    const existing = transactions.get(sessionKey) ?? null
    const merged = mergeEditTransactionClick(existing, { ...input, sessionId: sessionKey })
    if (merged.created) setTransaction(sessionKey, merged.transaction)
    return merged
  },

  /** 仅当 revertTxId 匹配当前事务时才执行状态变更；返回是否生效。 */
  transition(sessionKey: string, revertTxId: string, phase: EditPhase, error?: string): boolean {
    const current = transactions.get(sessionKey)
    if (!isRevertResultCurrent(current, revertTxId)) return false
    setTransaction(sessionKey, transitionEditPhase(current!, phase, error))
    return true
  },

  /** 失败：保持本地隐藏与草稿，记录错误与重试次数。 */
  fail(sessionKey: string, revertTxId: string, error: unknown): boolean {
    const current = transactions.get(sessionKey)
    if (!isRevertResultCurrent(current, revertTxId)) return false
    setTransaction(sessionKey, recordTransactionFailure(current!, error))
    return true
  },

  retry(sessionKey: string, revertTxId: string, maxRetries = 5): boolean {
    const current = transactions.get(sessionKey)
    if (!isRevertResultCurrent(current, revertTxId)) return false
    if (!canRetryTransaction(current!, maxRetries)) return false
    setTransaction(sessionKey, retryEditTransaction(current!))
    return true
  },

  /** 服务端确认撤回完成（phase -> synced）。 */
  markSynced(sessionKey: string, revertTxId: string): boolean {
    return this.transition(sessionKey, revertTxId, 'synced')
  },

  /** 用户显式取消：只有 revertTxId 匹配才移除本地事务。 */
  cancel(sessionKey: string, revertTxId: string): boolean {
    const current = transactions.get(sessionKey)
    if (!isRevertResultCurrent(current, revertTxId)) return false
    setTransaction(sessionKey, null)
    return true
  },

  /** 输入框草稿版本递增：绝不影响在途撤回事务的 revertTxId。 */
  bumpDraftRev(sessionKey: string): number {
    const current = transactions.get(sessionKey)
    if (!current) return 0
    const next = { ...current, draftRev: current.draftRev + 1 }
    setTransaction(sessionKey, next)
    return next.draftRev
  },

  /** 发送编辑稿前等待 synced；此判断不依赖 draftRev。 */
  shouldWaitForSync(sessionKey: string): boolean {
    return isTransactionActive(this.get(sessionKey))
  },

  /**
   * 等待当前事务进入 synced（服务端确认撤回完成）。
   * 发送编辑稿前必须等待该确认，避免服务端未 rewind 就先发 prompt 造成重复轮次。
   * 返回 true=已 synced；false=失败/取消/非活动事务超时。
   */
  waitForSync(sessionKey: string, revertTxId: string, timeoutMs = 15_000): Promise<boolean> {
    const current = transactions.get(sessionKey)
    if (!current || current.revertTxId !== revertTxId) return Promise.resolve(false)
    if (current.phase === 'synced') return Promise.resolve(true)
    if (!isTransactionActive(current)) return Promise.resolve(false)
    return new Promise(resolve => {
      let settled = false
      let unsubscribe: () => void = () => {}
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        unsubscribe()
        resolve(ok)
      }
      unsubscribe = this.subscribe(() => {
        const tx = transactions.get(sessionKey)
        if (!tx || tx.revertTxId !== revertTxId) {
          finish(false)
          return
        }
        if (tx.phase === 'synced') finish(true)
        else if (tx.phase === 'failed' || tx.phase === 'idle') finish(false)
      })
      timer = setTimeout(() => finish(false), timeoutMs)
    })
  },

  /** 服务端快照是否允许覆盖本地 revert 状态（活动事务期间永不允许）。 */
  shouldAcceptServerSnapshot(
    sessionKey: string,
    params: { harnessSupportsPersistentRevert: boolean; serverConfirmedAt?: number; snapshotRequestedAt?: number; revisionComparable?: boolean },
  ): boolean {
    return shouldApplyServerSnapshot({
      transaction: this.get(sessionKey),
      ...params,
    })
  },

  /** 事务期间迟到消息是否应被屏蔽（精确 id / 同 turnId+边界）。 */
  shouldDropMessage(sessionKey: string, message: { id: string; turnId?: string; orderKey?: number }): boolean {
    return shouldDropLateMessage(this.get(sessionKey), message)
  },

  /** 连续撤回 redo：弹出栈中上一边界并替换当前 target（仅非活动事务可操作）。 */
  popStack(sessionKey: string): boolean {
    const current = transactions.get(sessionKey)
    if (!current || isTransactionActive(current)) return false
    const popped = popRevertBoundary(current)
    if (!popped.boundary) return false
    setTransaction(sessionKey, popped.transaction)
    return true
  },

  /** 刷新后恢复未完成事务（隐藏边界 + 编辑草稿）。 */
  async restore(sessionKey: string): Promise<EditTransaction | null> {
    const existing = transactions.get(sessionKey)
    if (existing) return existing
    const record = await editDraftStore.load(sessionKey)
    if (!record) return null
    const tx = deserializeTransaction(sessionKey, record)
    transactions.set(sessionKey, tx)
    emit()
    return tx
  },

  /** 测试用：清空全部会话事务与内存草稿。 */
  reset(): void {
    transactions.clear()
    editDraftStore.clearMemory()
    emit()
  },
}

export function useEditTransaction(sessionKey: string | null): EditTransaction | null {
  return useSyncExternalStore(
    editTransactionStore.subscribe,
    () => editTransactionStore.get(sessionKey),
    () => null,
  )
}

export { createEditTransaction }
