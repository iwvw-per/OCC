// ============================================
// EditTransaction 最小状态机契约（阶段 1）
// ============================================
// 设计文档 §8.8 / 阶段 1：撤回/编辑事务只依赖 {messageId, turnId, createdAt,
// boundaryIndex}，先把契约与纯函数规则落地，UI 接入放到阶段 4.5。
//
// 核心保证：
// - 异步结果用 revertTxId 校验（不是 draftRev）：输入框草稿变化不会失效在途撤回；
// - 同会话同时只允许一个活动事务，重复点击合并/忽略；
// - 失败/重试不破坏隐藏与草稿；
// - 屏蔽迟到消息只按精确 hiddenMessageIds / 同 turnId+边界，不按时间范围误伤通知。

export type EditPhase = 'idle' | 'aborting' | 'pending' | 'syncing' | 'synced' | 'failed'

export interface EditHistoryItem {
  messageId: string
  text: string
  attachments: unknown[]
  model?: { providerID: string; modelID: string; variant?: string }
  variant?: string
  agent?: string
}

export interface EditTarget {
  messageId: string
  /** 辅助边界：仅离线/找不到 id 时降级使用 */
  createdAt: number
  /** 目标在有序消息列表中的位置，用于精确截断 */
  boundaryIndex: number
  /** 需要隐藏的 messageId 集合（点击瞬间快照） */
  hiddenMessageIds: Set<string>
  /** 点击瞬间快照好的回填内容，绝不在 await 后重算 */
  history: EditHistoryItem[]
  /** 可选：用于「同 turnId 且 orderKey >= boundary」的迟到消息屏蔽 */
  turnId?: string
}

export interface EditBoundary {
  messageId: string
  boundaryIndex: number
  hiddenMessageIds: Set<string>
  turnId?: string
}

export interface EditTransaction {
  /** 服务端撤回事务标识：创建时生成，撤回确认/取消前不变 */
  revertTxId: string
  /** 输入框草稿版本：与撤回事务生命周期解耦 */
  draftRev: number
  sessionId: string
  target: EditTarget
  /** 连续撤回栈：最近一次事务前的边界（用于 redo / 多步撤销） */
  stack?: EditBoundary[]
  phase: EditPhase
  retryCount: number
  lastError?: string
}

export interface CreateEditTransactionInput {
  sessionId: string
  revertTxId?: string
  draftRev?: number
  phase?: EditPhase
  target: {
    messageId: string
    createdAt: number
    boundaryIndex: number
    hiddenMessageIds: Iterable<string>
    history: EditHistoryItem[]
    turnId?: string
  }
  stack?: EditBoundary[]
}

let fallbackCounter = 0

function generateRevertTxId(): string {
  fallbackCounter += 1
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${fallbackCounter}`
  return `rtx_${random}`
}

export function createEditTransaction(input: CreateEditTransactionInput): EditTransaction {
  return {
    revertTxId: input.revertTxId ?? generateRevertTxId(),
    draftRev: input.draftRev ?? 0,
    sessionId: input.sessionId,
    target: {
      messageId: input.target.messageId,
      createdAt: input.target.createdAt,
      boundaryIndex: input.target.boundaryIndex,
      hiddenMessageIds: new Set(input.target.hiddenMessageIds),
      history: input.target.history,
      ...(input.target.turnId ? { turnId: input.target.turnId } : {}),
    },
    ...(input.stack && input.stack.length > 0 ? { stack: input.stack } : {}),
    phase: input.phase ?? 'pending',
    retryCount: 0,
  }
}

export function isTransactionActive(tx: EditTransaction | null | undefined): boolean {
  if (!tx) return false
  return tx.phase === 'aborting' || tx.phase === 'pending' || tx.phase === 'syncing'
}

/** 同会话同时只允许一个活动事务：活动中的重复点击合并/忽略（返回现有事务）。 */
export function mergeEditTransactionClick(
  existing: EditTransaction | null | undefined,
  input: CreateEditTransactionInput,
): { transaction: EditTransaction; created: boolean } {
  if (existing && isTransactionActive(existing) && existing.sessionId === input.sessionId) {
    return { transaction: existing, created: false }
  }
  const stack: EditBoundary[] = [
    ...(existing?.stack ?? []),
    ...(existing
      ? [
          {
            messageId: existing.target.messageId,
            boundaryIndex: existing.target.boundaryIndex,
            hiddenMessageIds: new Set(existing.target.hiddenMessageIds),
            ...(existing.target.turnId ? { turnId: existing.target.turnId } : {}),
          },
        ]
      : []),
    ...(input.stack ?? []),
  ]
  return {
    transaction: createEditTransaction({
      ...input,
      ...(stack.length > 0 ? { stack } : {}),
    }),
    created: true,
  }
}

/** 异步结果是否仍属于当前事务（用 revertTxId 校验，不看 draftRev）。 */
export function isRevertResultCurrent(
  current: EditTransaction | null | undefined,
  resultRevertTxId: string,
): boolean {
  return current != null && current.revertTxId === resultRevertTxId
}

export function canApplyRevertResult(
  current: EditTransaction | null | undefined,
  resultRevertTxId: string,
): boolean {
  return isRevertResultCurrent(current, resultRevertTxId) && isTransactionActive(current)
}

export function transitionEditPhase(
  tx: EditTransaction,
  phase: EditPhase,
  error?: string,
): EditTransaction {
  const { lastError: _previousError, ...rest } = tx
  return {
    ...rest,
    phase,
    ...(phase === 'failed' && error ? { lastError: error } : {}),
  }
}

export function recordTransactionFailure(tx: EditTransaction, error: unknown): EditTransaction {
  return {
    ...tx,
    phase: 'failed',
    retryCount: tx.retryCount + 1,
    lastError: error instanceof Error ? error.message : String(error),
  }
}

export function canRetryTransaction(tx: EditTransaction, maxRetries = 5): boolean {
  return tx.phase === 'failed' && tx.retryCount < maxRetries
}

export function retryEditTransaction(tx: EditTransaction): EditTransaction {
  return {
    ...tx,
    phase: 'pending',
    retryCount: tx.retryCount + 1,
  }
}

/**
 * 服务端快照能否修正/清空本地撤回态（§8.8 规则 3）。
 *
 * 必须同时满足：无活动本地事务、harness 原生支持可持久化 revert（mcode 不支持）、
 * 且快照请求晚于最近服务端确认时间或带可比较 revision。
 */
export function shouldApplyServerSnapshot(params: {
  transaction: EditTransaction | null | undefined
  harnessSupportsPersistentRevert: boolean
  serverConfirmedAt?: number
  snapshotRequestedAt?: number
  revisionComparable?: boolean
}): boolean {
  if (isTransactionActive(params.transaction)) return false
  if (!params.harnessSupportsPersistentRevert) return false
  if (params.revisionComparable === true) return true
  if (params.snapshotRequestedAt == null) return false
  if (params.serverConfirmedAt == null) return true
  return params.snapshotRequestedAt > params.serverConfirmedAt
}

/**
 * 事务期间某条迟到消息是否应被屏蔽（§8.8 规则 5）。
 * 只按精确 hiddenMessageIds 或同 turnId 且 orderKey 越过边界，不做时间范围过滤，
 * 避免误伤无关的早期后台任务回执/通知。
 */
export function shouldDropLateMessage(
  tx: EditTransaction | null | undefined,
  message: { id: string; turnId?: string; orderKey?: number },
): boolean {
  if (!tx) return false
  if (tx.target.hiddenMessageIds.has(message.id)) return true
  if (
    tx.target.turnId &&
    message.turnId &&
    tx.target.turnId === message.turnId &&
    message.orderKey != null &&
    message.orderKey >= tx.target.boundaryIndex
  ) {
    return true
  }
  return false
}

/** 发送编辑稿前是否需要等待当前事务 synced（不可跳过，避免服务端尚未 rewind 就发 prompt）。 */
export function shouldWaitForTransactionSync(tx: EditTransaction | null | undefined): boolean {
  return isTransactionActive(tx)
}

/** 连续撤回复用历史栈：弹出最近边界用于 redo（返回新事务与边界）。 */
export function popRevertBoundary(tx: EditTransaction): {
  transaction: EditTransaction
  boundary: EditBoundary | null
} {
  const stack = tx.stack ?? []
  if (stack.length === 0) return { transaction: tx, boundary: null }
  const boundary = stack[stack.length - 1]!
  const rest = stack.slice(0, -1)
  const { stack: _stack, ...withoutStack } = tx
  return {
    transaction: {
      ...withoutStack,
      ...(rest.length > 0 ? { stack: rest } : {}),
      target: {
        ...tx.target,
        messageId: boundary.messageId,
        boundaryIndex: boundary.boundaryIndex,
        hiddenMessageIds: new Set(boundary.hiddenMessageIds),
        ...(boundary.turnId ? { turnId: boundary.turnId } : {}),
      },
    },
    boundary,
  }
}