// ============================================
// automationStore — 服务端自动化任务的内存缓存
// ============================================
//
// 数据真相在 OpenCode 服务端(/api/experimental/automation),这里只做
// 按服务器隔离的进程内缓存 + React 订阅,不落 localStorage。
//
// 服务端没有 automation 总线事件,因此刷新策略由使用方决定:
// 打开面板时拉取一次、面板可见时低频轮询、写操作后用返回值就地更新。

import { useSyncExternalStore } from 'react'
import { serverStore } from './serverStore'
import {
  AutomationRequestError,
  createAutomation,
  deleteAutomation,
  listAutomations,
  pauseAutomation,
  resumeAutomation,
} from '../api/automation'
import type {
  AutomationCreateInput,
  AutomationID,
  AutomationInfo,
  AutomationListQuery,
} from '../types/domain/automation'

export type AutomationLoadStatus = 'idle' | 'loading' | 'ready' | 'unsupported' | 'error'

export interface AutomationState {
  items: AutomationInfo[]
  status: AutomationLoadStatus
  error?: string
  /** 最近一次成功/失败拉取的时间(epoch 毫秒) */
  loadedAt?: number
}

const EMPTY_STATE: AutomationState = { items: [], status: 'idle' }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

class AutomationStore {
  private states = new Map<string, AutomationState>()
  private listeners = new Set<() => void>()
  private inflight = new Map<string, Promise<void>>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  get = (serverId: string): AutomationState => this.states.get(serverId) ?? EMPTY_STATE

  private publish(serverId: string, next: AutomationState) {
    this.states.set(serverId, next)
    this.listeners.forEach(listener => listener())
  }

  private patchItem(serverId: string, info: AutomationInfo) {
    const current = this.get(serverId)
    const exists = current.items.some(item => item.id === info.id)
    const items = exists
      ? current.items.map(item => (item.id === info.id ? info : item))
      : [...current.items, info]
    this.publish(serverId, { ...current, items, status: 'ready', error: undefined, loadedAt: Date.now() })
  }

  /** 拉取列表。同一服务器的并发调用合并为一次请求。 */
  refresh = async (serverId: string, query: AutomationListQuery = {}): Promise<void> => {
    const pending = this.inflight.get(serverId)
    if (pending) return pending

    const run = (async () => {
      const before = this.get(serverId)
      this.publish(serverId, {
        ...before,
        status: before.items.length > 0 ? before.status : 'loading',
        error: undefined,
      })
      try {
        const items = await listAutomations(serverId, query)
        this.publish(serverId, { items, status: 'ready', loadedAt: Date.now() })
      } catch (error) {
        const current = this.get(serverId)
        if (error instanceof AutomationRequestError && error.unsupported) {
          this.publish(serverId, {
            items: current.items,
            status: 'unsupported',
            error: error.message,
            loadedAt: Date.now(),
          })
        } else {
          this.publish(serverId, {
            items: current.items,
            status: 'error',
            error: errorText(error),
            loadedAt: Date.now(),
          })
        }
      }
    })()

    this.inflight.set(serverId, run)
    try {
      await run
    } finally {
      this.inflight.delete(serverId)
    }
  }

  create = async (serverId: string, input: AutomationCreateInput): Promise<AutomationInfo> => {
    const info = await createAutomation(serverId, input)
    this.patchItem(serverId, info)
    return info
  }

  pause = async (serverId: string, id: AutomationID): Promise<AutomationInfo> => {
    const info = await pauseAutomation(serverId, id)
    this.patchItem(serverId, info)
    return info
  }

  resume = async (serverId: string, id: AutomationID): Promise<AutomationInfo> => {
    const info = await resumeAutomation(serverId, id)
    this.patchItem(serverId, info)
    return info
  }

  remove = async (serverId: string, id: AutomationID): Promise<void> => {
    await deleteAutomation(serverId, id)
    const current = this.get(serverId)
    this.publish(serverId, { ...current, items: current.items.filter(item => item.id !== id) })
  }

  /** 测试用:清空所有服务器缓存。 */
  reset(): void {
    this.states.clear()
    this.inflight.clear()
    this.listeners.forEach(listener => listener())
  }
}

export const automationStore = new AutomationStore()

export function useAutomations(serverId?: string): AutomationState {
  const sid = serverId ?? serverStore.getActiveServerId()
  return useSyncExternalStore(
    automationStore.subscribe,
    () => automationStore.get(sid),
    () => automationStore.get(sid),
  )
}