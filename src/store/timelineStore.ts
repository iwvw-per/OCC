// ============================================
// timelineStore — 会话任务树(`opencode.timeline`)的客户端缓存
// ============================================
//
// 任务树没有 REST 端点:读走插件 RPC(`opencode.timeline/get`),
// 变更由 `rpc.opencode.timeline.changed` 事件推送(见 api/v2/events.ts)。
//
// 与 goalStore 同构的三处写入点:
//   - 首屏 `getSessionTimeline` 的 RPC 读取;
//   - `useGlobalEvents` 收到 changed 事件时的实时更新;
//   - 组件通过 `useTimeline` 读。
//
// `available === false` 表示该服务端没有这个插件,UI 直接隐藏面板而不是显示空态。

import { useSyncExternalStore } from 'react'
import type { TimelineState } from '../api/timeline'

export interface TimelineEntry {
  state: TimelineState
  /** 该服务端是否提供 timeline RPC(未知时按 true 处理) */
  available: boolean
  /** 读取失败的原因,用于在空态里直接显示,免得只能翻控制台 */
  error?: string
}

const entries = new Map<string, TimelineEntry>()
const listeners = new Set<() => void>()

function sameState(a: TimelineState, b: TimelineState): boolean {
  if (a === b) return true
  if (a.selected !== b.selected) return false
  // 批注与报告是「只追加」的旁路数据:任务树没变时它们仍可能变化,
  // 漏比这一层会让「写讨论成功但界面不刷新」。
  if (!sameList(a.annotations, b.annotations, sameAnnotation)) return false
  if (!sameList(a.reports, b.reports, sameReport)) return false
  if (a.trees.length !== b.trees.length) return false
  for (let index = 0; index < a.trees.length; index += 1) {
    if (!sameTree(a.trees[index], b.trees[index])) return false
  }
  return true
}

function sameTree(
  left: TimelineState['trees'][number],
  right: TimelineState['trees'][number],
): boolean {
  if (left === right) return true
  if (
    left.id !== right.id ||
    left.updatedAt !== right.updatedAt ||
    left.title !== right.title ||
    left.description !== right.description ||
    left.tasks.length !== right.tasks.length
  ) {
    return false
  }
  for (let index = 0; index < left.tasks.length; index += 1) {
    const a = left.tasks[index]
    const b = right.tasks[index]
    if (a === b) continue
    if (
      a.id !== b.id ||
      a.updatedAt !== b.updatedAt ||
      a.parent !== b.parent ||
      a.title !== b.title ||
      a.description !== b.description ||
      a.status !== b.status ||
      a.done[0] !== b.done[0] ||
      a.done[1] !== b.done[1] ||
      a.timeShare !== b.timeShare ||
      a.remaining !== b.remaining ||
      a.mode !== b.mode ||
      a.note !== b.note ||
      a.details !== b.details ||
      a.priority !== b.priority ||
      a.history.length !== b.history.length
    ) {
      return false
    }
  }
  return true
}

function sameAnnotation(
  left: TimelineState['annotations'][number],
  right: TimelineState['annotations'][number],
): boolean {
  if (left === right) return true
  if (
    left.id !== right.id ||
    left.text !== right.text ||
    left.createdAt !== right.createdAt ||
    left.target.kind !== right.target.kind ||
    left.target.tree !== right.target.tree ||
    left.target.task !== right.target.task ||
    left.target.report !== right.target.report
  ) {
    return false
  }
  if (left.reply !== right.reply) {
    if (!left.reply || !right.reply) return false
    if (left.reply.text !== right.reply.text || left.reply.createdAt !== right.reply.createdAt) return false
  }
  if (left.control === right.control) return true
  if (!left.control || !right.control) return false
  return (
    left.control.action === right.control.action &&
    left.control.delivery === right.control.delivery &&
    left.control.state === right.control.state &&
    left.control.at === right.control.at
  )
}

function sameReport(
  left: TimelineState['reports'][number],
  right: TimelineState['reports'][number],
): boolean {
  if (left === right) return true
  if (
    left.id !== right.id ||
    left.level !== right.level ||
    left.start !== right.start ||
    left.end !== right.end ||
    left.createdAt !== right.createdAt ||
    left.source !== right.source ||
    left.toolCount !== right.toolCount ||
    left.covered !== right.covered ||
    left.summary !== right.summary ||
    left.children.length !== right.children.length
  ) {
    return false
  }
  for (let index = 0; index < left.children.length; index += 1) {
    if (left.children[index] !== right.children[index]) return false
  }
  return true
}

/**
 * 逐项比较两条追加型列表。
 *
 * 优先比引用:同一引用直接跳过,省掉逐项遍历;引用不同时退回逐项内容比较,
 * 插件每次返回新对象也能收敛成「内容没变」,而回复/控制状态这类同 id 字段
 * 更新不会被误判成未变化。
 */
function sameList<T>(a: readonly T[], b: readonly T[], equal: (left: T, right: T) => boolean): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (!equal(a[index], b[index])) return false
  }
  return true
}

export const timelineStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  /** 未加载过时返回 undefined(与「已加载但还没有任务树」区分开)。 */
  get(sessionKey: string): TimelineEntry | undefined {
    return entries.get(sessionKey)
  },

  set(sessionKey: string, entry: TimelineEntry): void {
    const prev = entries.get(sessionKey)
    if (
      prev &&
      prev.available === entry.available &&
      prev.error === entry.error &&
      sameState(prev.state, entry.state)
    ) {
      return
    }
    entries.set(sessionKey, entry)
    listeners.forEach(listener => listener())
  },

  clear(sessionKey: string): void {
    if (!entries.delete(sessionKey)) return
    listeners.forEach(listener => listener())
  },

  reset(): void {
    entries.clear()
    listeners.forEach(listener => listener())
  },
}

export function useTimeline(sessionKey: string | null): TimelineEntry | undefined {
  return useSyncExternalStore(
    timelineStore.subscribe,
    () => (sessionKey ? timelineStore.get(sessionKey) : undefined),
    () => undefined,
  )
}
