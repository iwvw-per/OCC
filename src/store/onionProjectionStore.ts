// ============================================
// onionProjectionStore — 洋葱分层投影按节点缓存
// ============================================
//
// 每个 session/turn/block/part 独立缓存状态与 inflight 合并；
// 只保存已展开层的摘要/明细，不保存整轮原始消息。
// 失败保留错误供 UI 重试；不支持 onion 的错误由调用方回退旧 hydrate。

import { useSyncExternalStore } from 'react'
import {
  fetchBlockProjection,
  fetchPartProjection,
  fetchTurnProjection,
  type BlockProjectionData,
  type PartProjectionData,
  type PartProjectionDetail,
  type ProjectionFieldChunk,
  type TurnProjectionData,
} from '../api/onionProjection'

export interface OnionTurnEntry {
  status: 'loading' | 'loaded' | 'error'
  data?: TurnProjectionData
  error?: string
  loadingMore?: boolean
}

export interface OnionBlockEntry {
  status: 'loading' | 'loaded' | 'error'
  data?: BlockProjectionData
  error?: string
  loadingMore?: boolean
}

export interface OnionPartEntry {
  status: 'loading' | 'loaded' | 'error'
  data?: PartProjectionData
  error?: string
  loadingMore?: boolean
}

const turnKeyOf = (sessionKey: string, turnKey: string) => `${sessionKey}|${turnKey}`
const blockKeyOf = (sessionKey: string, turnKey: string, blockId: string) => `${sessionKey}|${turnKey}|${blockId}`
const partKeyOf = (sessionKey: string, nodeId: string) => `${sessionKey}|${nodeId}`

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function appendPartFields(current: PartProjectionDetail, next: PartProjectionDetail): PartProjectionDetail {
  const merge = (oldField: ProjectionFieldChunk | undefined, newField: ProjectionFieldChunk | undefined) => {
    if (!newField) return oldField
    if (!oldField) return newField
    return {
      ...oldField,
      value: oldField.value + newField.value,
      totalChars: newField.totalChars,
      truncated: newField.truncated,
      nextOffset: newField.nextOffset,
    }
  }
  return {
    ...current,
    ...(next.input ? { input: merge(current.input, next.input) } : {}),
    ...(next.output ? { output: merge(current.output, next.output) } : {}),
    ...(next.thinking ? { thinking: merge(current.thinking, next.thinking) } : {}),
    ...(next.text ? { text: merge(current.text, next.text) } : {}),
    hasMore: next.hasMore,
    nextOffset: next.nextOffset,
  }
}

class OnionProjectionStore {
  private turns = new Map<string, OnionTurnEntry>()
  private blocks = new Map<string, OnionBlockEntry>()
  private parts = new Map<string, OnionPartEntry>()
  private turnPromises = new Map<string, Promise<TurnProjectionData | undefined>>()
  private blockPromises = new Map<string, Promise<BlockProjectionData | undefined>>()
  private partPromises = new Map<string, Promise<PartProjectionData | undefined>>()
  private listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private setTurn(key: string, entry: OnionTurnEntry): void {
    this.turns.set(key, entry)
    this.emit()
  }

  private setBlock(key: string, entry: OnionBlockEntry): void {
    this.blocks.set(key, entry)
    this.emit()
  }

  private setPart(key: string, entry: OnionPartEntry): void {
    this.parts.set(key, entry)
    this.emit()
  }

  getTurn(sessionKey: string, turnKey: string): OnionTurnEntry | undefined {
    return this.turns.get(turnKeyOf(sessionKey, turnKey))
  }

  getBlock(sessionKey: string, turnKey: string, blockId: string): OnionBlockEntry | undefined {
    return this.blocks.get(blockKeyOf(sessionKey, turnKey, blockId))
  }

  getPart(sessionKey: string, nodeId: string): OnionPartEntry | undefined {
    return this.parts.get(partKeyOf(sessionKey, nodeId))
  }

  ensureTurn(
    sessionKey: string,
    serverId: string | undefined,
    turnKey: string,
  ): Promise<TurnProjectionData | undefined> {
    const key = turnKeyOf(sessionKey, turnKey)
    const existing = this.turns.get(key)
    if (existing?.status === 'loaded') return Promise.resolve(existing.data)
    const inflight = this.turnPromises.get(key)
    if (inflight) return inflight
    this.setTurn(key, { status: 'loading' })
    const promise = fetchTurnProjection(sessionKey, turnKey, { serverId })
      .then(data => {
        this.setTurn(key, { status: 'loaded', data })
        return data
      })
      .catch(error => {
        this.setTurn(key, { status: 'error', error: errorMessage(error) })
        throw error
      })
      .finally(() => {
        this.turnPromises.delete(key)
      })
    this.turnPromises.set(key, promise)
    return promise
  }

  async loadMoreTurnBlocks(sessionKey: string, serverId: string | undefined, turnKey: string): Promise<void> {
    const key = turnKeyOf(sessionKey, turnKey)
    const existing = this.turns.get(key)
    if (!existing?.data || existing.loadingMore || !existing.data.page.hasMore) return
    const cursor = existing.data.page.cursor
    this.setTurn(key, { ...existing, loadingMore: true })
    try {
      const page = await fetchTurnProjection(sessionKey, turnKey, { serverId, cursor })
      const current = this.turns.get(key)
      if (!current?.data) return
      const merged: TurnProjectionData = {
        ...current.data,
        children: [...current.data.children, ...page.children],
        page: page.page,
      }
      this.setTurn(key, { status: 'loaded', data: merged })
    } catch (error) {
      const current = this.turns.get(key)
      if (current) this.setTurn(key, { ...current, loadingMore: false, error: errorMessage(error) })
    }
  }

  ensureBlock(
    sessionKey: string,
    serverId: string | undefined,
    turnKey: string,
    blockId: string,
  ): Promise<BlockProjectionData | undefined> {
    const key = blockKeyOf(sessionKey, turnKey, blockId)
    const existing = this.blocks.get(key)
    if (existing?.status === 'loaded') return Promise.resolve(existing.data)
    const inflight = this.blockPromises.get(key)
    if (inflight) return inflight
    this.setBlock(key, { status: 'loading' })
    const promise = fetchBlockProjection(sessionKey, turnKey, blockId, { serverId })
      .then(data => {
        this.setBlock(key, { status: 'loaded', data })
        return data
      })
      .catch(error => {
        this.setBlock(key, { status: 'error', error: errorMessage(error) })
        throw error
      })
      .finally(() => {
        this.blockPromises.delete(key)
      })
    this.blockPromises.set(key, promise)
    return promise
  }

  async loadMoreBlockRows(
    sessionKey: string,
    serverId: string | undefined,
    turnKey: string,
    blockId: string,
  ): Promise<void> {
    const key = blockKeyOf(sessionKey, turnKey, blockId)
    const existing = this.blocks.get(key)
    if (!existing?.data || existing.loadingMore || !existing.data.page.hasMore) return
    const cursor = existing.data.page.cursor
    this.setBlock(key, { ...existing, loadingMore: true })
    try {
      const page = await fetchBlockProjection(sessionKey, turnKey, blockId, { serverId, cursor })
      const current = this.blocks.get(key)
      if (!current?.data) return
      const merged: BlockProjectionData = {
        ...current.data,
        children: [...current.data.children, ...page.children],
        page: page.page,
      }
      this.setBlock(key, { status: 'loaded', data: merged })
    } catch (error) {
      const current = this.blocks.get(key)
      if (current) this.setBlock(key, { ...current, loadingMore: false, error: errorMessage(error) })
    }
  }

  ensurePart(
    sessionKey: string,
    serverId: string | undefined,
    turnKey: string,
    nodeId: string,
  ): Promise<PartProjectionData | undefined> {
    const key = partKeyOf(sessionKey, nodeId)
    const existing = this.parts.get(key)
    if (existing?.status === 'loaded') return Promise.resolve(existing.data)
    const inflight = this.partPromises.get(key)
    if (inflight) return inflight
    this.setPart(key, { status: 'loading' })
    const promise = fetchPartProjection(sessionKey, nodeId, { serverId, turnKey })
      .then(data => {
        this.setPart(key, { status: 'loaded', data })
        return data
      })
      .catch(error => {
        this.setPart(key, { status: 'error', error: errorMessage(error) })
        throw error
      })
      .finally(() => {
        this.partPromises.delete(key)
      })
    this.partPromises.set(key, promise)
    return promise
  }

  async loadMorePart(sessionKey: string, serverId: string | undefined, turnKey: string, nodeId: string): Promise<void> {
    const key = partKeyOf(sessionKey, nodeId)
    const existing = this.parts.get(key)
    if (!existing?.data || existing.loadingMore || !existing.data.detail.hasMore) return
    const offset = existing.data.detail.nextOffset
    if (offset == null) return
    this.setPart(key, { ...existing, loadingMore: true })
    try {
      const page = await fetchPartProjection(sessionKey, nodeId, { serverId, turnKey, offset })
      const current = this.parts.get(key)
      if (!current?.data) return
      const merged: PartProjectionData = {
        ...current.data,
        node: { ...current.data.node, ...page.node },
        detail: appendPartFields(current.data.detail, page.detail),
      }
      this.setPart(key, { status: 'loaded', data: merged })
    } catch (error) {
      const current = this.parts.get(key)
      if (current) this.setPart(key, { ...current, loadingMore: false, error: errorMessage(error) })
    }
  }

  clearSession(sessionKey: string): void {
    const prefix = `${sessionKey}|`
    let changed = false
    for (const key of [...this.turns.keys()]) {
      if (key.startsWith(prefix)) {
        this.turns.delete(key)
        changed = true
      }
    }
    for (const key of [...this.blocks.keys()]) {
      if (key.startsWith(prefix)) {
        this.blocks.delete(key)
        changed = true
      }
    }
    for (const key of [...this.parts.keys()]) {
      if (key.startsWith(prefix)) {
        this.parts.delete(key)
        changed = true
      }
    }
    if (changed) this.emit()
  }

  resetForTest(): void {
    this.turns.clear()
    this.blocks.clear()
    this.parts.clear()
    this.turnPromises.clear()
    this.blockPromises.clear()
    this.partPromises.clear()
    this.emit()
  }
}

export const onionProjectionStore = new OnionProjectionStore()

export function useOnionTurn(
  sessionKey: string | null | undefined,
  turnKey: string | null | undefined,
): OnionTurnEntry | undefined {
  const key = sessionKey && turnKey ? turnKeyOf(sessionKey, turnKey) : ''
  return useSyncExternalStore(
    onionProjectionStore.subscribe,
    () => (key ? onionProjectionStore.getTurn(sessionKey!, turnKey!) : undefined),
    () => undefined,
  )
}

export function useOnionBlock(
  sessionKey: string | null | undefined,
  turnKey: string | null | undefined,
  blockId: string,
): OnionBlockEntry | undefined {
  const key = sessionKey && turnKey ? blockKeyOf(sessionKey, turnKey, blockId) : ''
  return useSyncExternalStore(
    onionProjectionStore.subscribe,
    () => (key ? onionProjectionStore.getBlock(sessionKey!, turnKey!, blockId) : undefined),
    () => undefined,
  )
}

export function useOnionPart(sessionKey: string | null | undefined, nodeId: string): OnionPartEntry | undefined {
  const key = sessionKey ? partKeyOf(sessionKey, nodeId) : ''
  return useSyncExternalStore(
    onionProjectionStore.subscribe,
    () => (key ? onionProjectionStore.getPart(sessionKey!, nodeId) : undefined),
    () => undefined,
  )
}

export function resetOnionProjectionStoreForTest(): void {
  onionProjectionStore.resetForTest()
}
