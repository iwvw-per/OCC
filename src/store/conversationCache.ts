// ============================================
// 对话摘要 / 展开明细缓存（阶段 3）
// ============================================
// 设计文档 §7 / 阶段 3：
// - 摘要与展开明细放 IndexedDB，不用 localStorage（大会话会撑爆同步存储配额）；
// - 内存 LRU 做热缓存；IndexedDB 做跨刷新持久化；不可用时静默退化为纯内存；
// - 会话 updatedAt / revision 变化时由调用方 invalidate，或 TTL 过期自然淘汰。

import type { TurnSummary } from '../api/conversation/canonical'

const DB_NAME = 'occ-conversation-cache'
const DB_VERSION = 2
const SUMMARY_STORE = 'summaries'
const DETAIL_STORE = 'details'
const EDIT_DRAFT_STORE = 'editDrafts'
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_SUMMARY_SESSIONS = 200
const MAX_DETAIL_ENTRIES = 500

interface SummaryRecord {
  key: string
  summaries: TurnSummary[]
  updatedAt: number
  revision?: number
}

interface DetailRecord {
  key: string
  payload: unknown
  updatedAt: number
}

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDB()) return Promise.resolve(null)
  return new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(SUMMARY_STORE)) db.createObjectStore(SUMMARY_STORE, { keyPath: 'key' })
        if (!db.objectStoreNames.contains(DETAIL_STORE)) db.createObjectStore(DETAIL_STORE, { keyPath: 'key' })
        if (!db.objectStoreNames.contains(EDIT_DRAFT_STORE)) db.createObjectStore(EDIT_DRAFT_STORE, { keyPath: 'key' })
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise(resolve => {
    try {
      const tx = db.transaction(storeName, 'readonly')
      const request = tx.objectStore(storeName).get(key)
      request.onsuccess = () => resolve((request.result as T) ?? null)
      request.onerror = () => resolve(null)
      tx.oncomplete = () => db.close()
    } catch {
      resolve(null)
    }
  })
}

async function idbPut(storeName: string, value: unknown): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(storeName, 'readwrite')
      tx.objectStore(storeName).put(value)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      resolve()
    }
  })
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(storeName, 'readwrite')
      tx.objectStore(storeName).delete(key)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      resolve()
    }
  })
}

const summaryMemory = new Map<string, SummaryRecord>()
const detailMemory = new Map<string, DetailRecord>()

function pruneSummaryMemory(now: number, ttlMs: number): void {
  for (const [key, record] of summaryMemory) {
    if (now - record.updatedAt > ttlMs) summaryMemory.delete(key)
  }
  while (summaryMemory.size > MAX_SUMMARY_SESSIONS) {
    const oldest = summaryMemory.keys().next().value
    if (oldest == null) break
    summaryMemory.delete(oldest)
  }
}

function pruneDetailMemory(now: number, ttlMs: number): void {
  for (const [key, record] of detailMemory) {
    if (now - record.updatedAt > ttlMs) detailMemory.delete(key)
  }
  while (detailMemory.size > MAX_DETAIL_ENTRIES) {
    const oldest = detailMemory.keys().next().value
    if (oldest == null) break
    detailMemory.delete(oldest)
  }
}

function touchMemory<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
}

export const conversationSummaryCache = {
  /** 同步读取内存热缓存；过期返回 null。 */
  get(sessionKey: string, now = Date.now(), ttlMs = DEFAULT_TTL_MS): TurnSummary[] | null {
    const record = summaryMemory.get(sessionKey)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) {
      summaryMemory.delete(sessionKey)
      return null
    }
    touchMemory(summaryMemory, sessionKey, record)
    return record.summaries
  },

  /** 先读内存，再读 IndexedDB；命中后回填内存。 */
  async load(sessionKey: string, now = Date.now(), ttlMs = DEFAULT_TTL_MS): Promise<TurnSummary[] | null> {
    const cached = this.get(sessionKey, now, ttlMs)
    if (cached) return cached
    const record = await idbGet<SummaryRecord>(SUMMARY_STORE, sessionKey)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) {
      await idbDelete(SUMMARY_STORE, sessionKey)
      return null
    }
    touchMemory(summaryMemory, sessionKey, record)
    return record.summaries
  },

  /** 读取内存缓存元信息（revision / updatedAt），用于判断是否过期失效。 */
  getMeta(
    sessionKey: string,
    now = Date.now(),
    ttlMs = DEFAULT_TTL_MS,
  ): { revision?: number; updatedAt: number } | null {
    const record = summaryMemory.get(sessionKey)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) return null
    return {
      ...(record.revision != null ? { revision: record.revision } : {}),
      updatedAt: record.updatedAt,
    }
  },

  /** 读取持久化缓存元信息（IndexedDB）。 */
  async loadMeta(
    sessionKey: string,
    now = Date.now(),
    ttlMs = DEFAULT_TTL_MS,
  ): Promise<{ revision?: number; updatedAt: number } | null> {
    const memoryMeta = this.getMeta(sessionKey, now, ttlMs)
    if (memoryMeta) return memoryMeta
    const record = await idbGet<SummaryRecord>(SUMMARY_STORE, sessionKey)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) return null
    return {
      ...(record.revision != null ? { revision: record.revision } : {}),
      updatedAt: record.updatedAt,
    }
  },

  async put(
    sessionKey: string,
    summaries: TurnSummary[],
    options: { revision?: number; now?: number } = {},
  ): Promise<void> {
    const now = options.now ?? Date.now()
    const record: SummaryRecord = {
      key: sessionKey,
      summaries,
      updatedAt: now,
      ...(options.revision != null ? { revision: options.revision } : {}),
    }
    touchMemory(summaryMemory, sessionKey, record)
    pruneSummaryMemory(now, DEFAULT_TTL_MS)
    await idbPut(SUMMARY_STORE, record)
  },

  async invalidate(sessionKey: string): Promise<void> {
    summaryMemory.delete(sessionKey)
    await idbDelete(SUMMARY_STORE, sessionKey)
  },

  clearMemory(): void {
    summaryMemory.clear()
  },
}

export const turnDetailCache = {
  keyOf(sessionKey: string, turnId: string, segmentId?: string): string {
    return `${sessionKey}::${turnId}${segmentId ? `::${segmentId}` : ''}`
  },

  get(sessionKey: string, turnId: string, segmentId?: string, now = Date.now(), ttlMs = DEFAULT_TTL_MS): unknown | null {
    const key = this.keyOf(sessionKey, turnId, segmentId)
    const record = detailMemory.get(key)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) {
      detailMemory.delete(key)
      return null
    }
    touchMemory(detailMemory, key, record)
    return record.payload
  },

  async load(
    sessionKey: string,
    turnId: string,
    segmentId?: string,
    now = Date.now(),
    ttlMs = DEFAULT_TTL_MS,
  ): Promise<unknown | null> {
    const key = this.keyOf(sessionKey, turnId, segmentId)
    const cached = this.get(sessionKey, turnId, segmentId, now, ttlMs)
    if (cached != null) return cached
    const record = await idbGet<DetailRecord>(DETAIL_STORE, key)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) {
      await idbDelete(DETAIL_STORE, key)
      return null
    }
    touchMemory(detailMemory, key, record)
    return record.payload
  },

  async put(
    sessionKey: string,
    turnId: string,
    payload: unknown,
    options: { segmentId?: string; now?: number } = {},
  ): Promise<void> {
    const now = options.now ?? Date.now()
    const key = this.keyOf(sessionKey, turnId, options.segmentId)
    const record: DetailRecord = { key, payload, updatedAt: now }
    touchMemory(detailMemory, key, record)
    pruneDetailMemory(now, DEFAULT_TTL_MS)
    await idbPut(DETAIL_STORE, record)
  },

  async invalidate(sessionKey: string, turnId?: string, segmentId?: string): Promise<void> {
    if (turnId) {
      const key = this.keyOf(sessionKey, turnId, segmentId)
      detailMemory.delete(key)
      await idbDelete(DETAIL_STORE, key)
      return
    }
    const prefix = `${sessionKey}::`
    for (const key of [...detailMemory.keys()]) {
      if (key.startsWith(prefix)) detailMemory.delete(key)
    }
    // IndexedDB 无前缀删除：按会话逐条清理由调用方在已知 turn 时传入 turnId；
    // 全量会话清理走 clearAll（极少数场景），避免遍历整个对象仓库。
  },

  clearMemory(): void {
    detailMemory.clear()
  },
}

export const conversationCacheConstants = {
  DB_NAME,
  DEFAULT_TTL_MS,
  MAX_SUMMARY_SESSIONS,
  MAX_DETAIL_ENTRIES,
}

export interface StoredEditDraft {
  key: string
  updatedAt: number
  revertTxId: string
  draftRev: number
  phase: 'aborting' | 'pending' | 'syncing' | 'synced' | 'failed' | 'idle'
  retryCount: number
  lastError?: string
  target: {
    messageId: string
    createdAt: number
    boundaryIndex: number
    hiddenMessageIds: string[]
    history: unknown[]
    turnId?: string
  }
  stack?: Array<{
    messageId: string
    boundaryIndex: number
    hiddenMessageIds: string[]
    turnId?: string
  }>
}

const editDraftMemory = new Map<string, StoredEditDraft>()

export const editDraftStore = {
  get(sessionKey: string, now = Date.now(), ttlMs = DEFAULT_TTL_MS): StoredEditDraft | null {
    const record = editDraftMemory.get(sessionKey)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) {
      editDraftMemory.delete(sessionKey)
      return null
    }
    return record
  },

  async load(sessionKey: string, now = Date.now(), ttlMs = DEFAULT_TTL_MS): Promise<StoredEditDraft | null> {
    const cached = this.get(sessionKey, now, ttlMs)
    if (cached) return cached
    const record = await idbGet<StoredEditDraft>(EDIT_DRAFT_STORE, sessionKey)
    if (!record) return null
    if (now - record.updatedAt > ttlMs) {
      await idbDelete(EDIT_DRAFT_STORE, sessionKey)
      return null
    }
    editDraftMemory.set(sessionKey, record)
    return record
  },

  async save(sessionKey: string, draft: StoredEditDraft, now = Date.now()): Promise<void> {
    const record: StoredEditDraft = { ...draft, key: sessionKey, updatedAt: now }
    editDraftMemory.set(sessionKey, record)
    await idbPut(EDIT_DRAFT_STORE, record)
  },

  async clear(sessionKey: string): Promise<void> {
    editDraftMemory.delete(sessionKey)
    await idbDelete(EDIT_DRAFT_STORE, sessionKey)
  },

  clearMemory(): void {
    editDraftMemory.clear()
  },
}