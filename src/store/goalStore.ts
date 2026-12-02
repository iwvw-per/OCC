// ============================================
// goalStore — 会话持久目标(`/goal`)的客户端缓存
// ============================================
//
// 目标没有 REST 端点:读走插件 RPC(`opencode.goal/get`),写走 `/goal` 命令,
// 变更由 `rpc.opencode.goal.changed` 事件推送(见 api/v2/events.ts)。
//
// 用一个极小的 store 存「最近一次已知值」,让三处保持一致:
//   - `useSessionGoal` 的初次 RPC 读取;
//   - `useGlobalEvents` 收到 changed 事件时的实时更新;
//   - 任何订阅方(如目标条)通过 `useGoal` 读。
//
// 为什么不用轮询:`changed` 是服务端主动推的,轮询只会多打请求。

import { useSyncExternalStore } from 'react'
import type { GoalStatePayload } from '../types/api/event'

export interface GoalEntry {
  goal: GoalStatePayload | null
  /** 该服务端是否提供 goal RPC(未知时按 true 处理) */
  available: boolean
}

const entries = new Map<string, GoalEntry>()
const listeners = new Set<() => void>()

export const goalStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  /** 未加载过时返回 undefined(与「已加载但没有目标」区分开)。 */
  get(sessionKey: string): GoalEntry | undefined {
    return entries.get(sessionKey)
  },

  set(sessionKey: string, entry: GoalEntry): void {
    const prev = entries.get(sessionKey)
    if (prev && prev.available === entry.available && sameGoal(prev.goal, entry.goal)) return
    entries.set(sessionKey, entry)
    listeners.forEach(l => l())
  },

  clear(sessionKey: string): void {
    if (!entries.delete(sessionKey)) return
    listeners.forEach(l => l())
  },

  /** 测试用:清空全部 */
  reset(): void {
    entries.clear()
    listeners.forEach(l => l())
  },
}

function sameGoal(a: GoalStatePayload | null, b: GoalStatePayload | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.id === b.id &&
    a.objective === b.objective &&
    a.status === b.status &&
    a.rounds === b.rounds &&
    // maxRounds / stalls / boot 也会被服务端单独推进(自动轮次、连续无进展计数、
    // 会话重启),漏掉它们会让「只剩这几个字段变化」的推送被当成没变而丢掉。
    a.maxRounds === b.maxRounds &&
    a.stalls === b.stalls &&
    a.boot === b.boot &&
    a.reason === b.reason &&
    a.updatedAt === b.updatedAt
  )
}

export function useGoal(sessionKey: string | null): GoalEntry | undefined {
  return useSyncExternalStore(
    goalStore.subscribe,
    () => (sessionKey ? goalStore.get(sessionKey) : undefined),
    () => undefined,
  )
}
