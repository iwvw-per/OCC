// ============================================
// LiveTurnStore — 活动轮实时 patch 批处理 store（阶段 4）
// ============================================
// 设计文档 §8.7：
// - 高频 token delta 不逐帧 dispatch，按 16~50ms 合批后一次应用；
// - 每个会话独立持有 LiveConversationState（snapshot + lastSeq + needsResync）；
// - needsResync 时调用方应重拉活动轮权威快照并用 replaceSnapshot 覆盖。

import { useSyncExternalStore } from 'react'
import {
  batchApplyLivePatches,
  createLiveConversationState,
  replaceLiveSnapshot,
  settleConversationTurn,
  type ConversationPatch,
  type LiveConnectionState,
  type LiveConversationState,
} from '../../../api/conversation/livePatch'
import type { ConversationSnapshot, TurnSummary } from '../../../api/conversation/canonical'
import { assembleTurn, buildTurnSummaryFromResolved } from '../projection/turnAssembler'
import type { ResolvedTurn } from '../projection/rowModel'

export interface LiveTurnStoreOptions {
  /** 合批窗口（默认 32ms） */
  throttleMs?: number
  /** 可注入调度器（测试/自定义 rAF 用）；返回取消函数 */
  schedule?: (callback: () => void) => () => void
  /** 是否自动调度 flush（默认 true） */
  autoFlush?: boolean
}

export interface LiveTurnStore {
  subscribe(listener: () => void): () => void
  get(sessionKey: string): LiveConversationState | undefined
  init(
    sessionKey: string,
    snapshot: ConversationSnapshot,
    options?: { lastSeq?: number; lastNativeSeq?: number; connection?: LiveConnectionState },
  ): LiveConversationState
  enqueue(sessionKey: string, patch: ConversationPatch): void
  enqueueMany(sessionKey: string, patches: ConversationPatch[]): void
  flush(sessionKey: string): LiveConversationState | undefined
  flushAll(): void
  hasPending(sessionKey: string): boolean
  replaceSnapshot(
    sessionKey: string,
    snapshot: ConversationSnapshot,
    options?: { lastSeq?: number; lastNativeSeq?: number; connection?: LiveConnectionState },
  ): LiveConversationState
  clear(sessionKey: string): void
  /**
   * settle 活动轮：flush 队列 → 将 running turn 冻结为终态 → 产出 ResolvedTurn 与 TurnSummary。
   * 供 idle 事件后与历史投影原子替换使用；重复 settle 不再产出结果。
   */
  settle(
    sessionKey: string,
    outcome: 'succeeded' | 'failed' | 'interrupted' | 'no-final',
    options?: { turnId?: string; noFinalReason?: string },
  ): { state: LiveConversationState; resolved?: ResolvedTurn; summary?: TurnSummary } | undefined
  reset(): void
}

function defaultSchedule(throttleMs: number): (callback: () => void) => () => void {
  return callback => {
    const timer = setTimeout(callback, throttleMs)
    return () => clearTimeout(timer)
  }
}

export function createLiveTurnStore(options: LiveTurnStoreOptions = {}): LiveTurnStore {
  const throttleMs = options.throttleMs ?? 32
  const schedule = options.schedule ?? defaultSchedule(throttleMs)
  const autoFlush = options.autoFlush ?? true

  const states = new Map<string, LiveConversationState>()
  const queues = new Map<string, ConversationPatch[]>()
  const cancels = new Map<string, () => void>()
  const listeners = new Set<() => void>()

  const emit = () => {
    listeners.forEach(listener => listener())
  }

  const cancelPending = (sessionKey: string) => {
    const cancel = cancels.get(sessionKey)
    if (cancel) {
      cancel()
      cancels.delete(sessionKey)
    }
  }

  const scheduleFlush = (sessionKey: string) => {
    if (!autoFlush || cancels.has(sessionKey)) return
    const cancel = schedule(() => {
      cancels.delete(sessionKey)
      store.flush(sessionKey)
    })
    cancels.set(sessionKey, cancel)
  }

  const store: LiveTurnStore = {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    get(sessionKey) {
      return states.get(sessionKey)
    },

    init(sessionKey, snapshot, initOptions) {
      cancelPending(sessionKey)
      queues.delete(sessionKey)
      const state = createLiveConversationState(snapshot, initOptions)
      states.set(sessionKey, state)
      emit()
      return state
    },

    enqueue(sessionKey, patch) {
      const queue = queues.get(sessionKey)
      if (queue) queue.push(patch)
      else queues.set(sessionKey, [patch])
      scheduleFlush(sessionKey)
    },

    enqueueMany(sessionKey, patches) {
      if (patches.length === 0) return
      const queue = queues.get(sessionKey)
      if (queue) queue.push(...patches)
      else queues.set(sessionKey, [...patches])
      scheduleFlush(sessionKey)
    },

    flush(sessionKey) {
      cancelPending(sessionKey)
      const queue = queues.get(sessionKey)
      queues.delete(sessionKey)
      const current = states.get(sessionKey)
      if (!current || !queue || queue.length === 0) return current
      const next = batchApplyLivePatches(current, queue)
      states.set(sessionKey, next)
      emit()
      return next
    },

    flushAll() {
      for (const sessionKey of [...queues.keys()]) store.flush(sessionKey)
      for (const sessionKey of [...cancels.keys()]) {
        if (!queues.has(sessionKey)) cancelPending(sessionKey)
      }
    },

    hasPending(sessionKey) {
      return (queues.get(sessionKey)?.length ?? 0) > 0
    },

    replaceSnapshot(sessionKey, snapshot, replaceOptions) {
      cancelPending(sessionKey)
      queues.delete(sessionKey)
      const existing = states.get(sessionKey)
      const next = existing
        ? replaceLiveSnapshot(existing, snapshot, replaceOptions)
        : createLiveConversationState(snapshot, replaceOptions)
      states.set(sessionKey, next)
      emit()
      return next
    },

    settle(sessionKey, outcome, settleOptions = {}) {
      const currentState = store.flush(sessionKey) ?? states.get(sessionKey)
      if (!currentState) return undefined
      const targetTurnId =
        settleOptions.turnId ??
        [...currentState.snapshot.turns].reverse().find(turn => turn.outcome === 'running')?.id
      if (!targetTurnId) return { state: currentState }
      const nextSnapshot = settleConversationTurn(currentState.snapshot, {
        turnId: targetTurnId,
        outcome,
        ...(settleOptions.noFinalReason ? { noFinalReason: settleOptions.noFinalReason } : {}),
      })
      if (!nextSnapshot) return { state: currentState }
      const nextState: LiveConversationState = { ...currentState, snapshot: nextSnapshot }
      states.set(sessionKey, nextState)
      emit()
      const settledTurn = nextSnapshot.turns.find(turn => turn.id === targetTurnId)
      if (!settledTurn) return { state: nextState }
      const resolved = assembleTurn(settledTurn)
      return {
        state: nextState,
        resolved,
        summary: buildTurnSummaryFromResolved(resolved),
      }
    },

    clear(sessionKey) {
      cancelPending(sessionKey)
      queues.delete(sessionKey)
      if (states.delete(sessionKey)) emit()
    },

    reset() {
      for (const sessionKey of [...cancels.keys()]) cancelPending(sessionKey)
      states.clear()
      queues.clear()
      emit()
    },
  }

  return store
}

export const liveTurnStore = createLiveTurnStore()

export function useLiveTurn(sessionKey: string | null): LiveConversationState | undefined {
  return useSyncExternalStore(
    liveTurnStore.subscribe,
    () => (sessionKey ? liveTurnStore.get(sessionKey) : undefined),
    () => undefined,
  )
}
