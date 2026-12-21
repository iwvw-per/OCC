import { useEffect, useSyncExternalStore } from 'react'
import { nativeGetConfigEntries, nativeWriteFile } from './v2NativeConfig'
import { deepMergeConfig } from '../utils/deepMerge'
import { isValidCompactionBuffer, type CompactionBuffer } from '../utils/contextWindow'
import { serverStore } from '../store/serverStore'

export interface CompactionConfigState {
  buffer: CompactionBuffer | undefined
  auto: boolean
  background: boolean
  keepTokens: number | undefined
  loaded: boolean
  saving: boolean
  error: string | null
}

const DEFAULT_STATE: CompactionConfigState = {
  buffer: undefined,
  auto: true,
  background: true,
  keepTokens: undefined,
  loaded: false,
  saving: false,
  error: null,
}

const states = new Map<string, CompactionConfigState>()
const listeners = new Set<() => void>()
const inflight = new Map<string, Promise<void>>()

function readCompaction(info: Record<string, unknown>): Partial<CompactionConfigState> {
  const compaction = info.compaction
  if (!compaction || typeof compaction !== 'object' || Array.isArray(compaction)) return {}
  const raw = compaction as Record<string, unknown>
  const keep = raw.keep
  const keepTokens =
    keep &&
    typeof keep === 'object' &&
    !Array.isArray(keep) &&
    typeof (keep as Record<string, unknown>).tokens === 'number'
      ? ((keep as Record<string, unknown>).tokens as number)
      : undefined
  return {
    buffer: isValidCompactionBuffer(raw.buffer) ? raw.buffer : undefined,
    auto: raw.auto !== false,
    background: raw.background !== false,
    keepTokens,
  }
}

function setState(serverId: string, patch: Partial<CompactionConfigState>) {
  const prev = states.get(serverId) ?? DEFAULT_STATE
  states.set(serverId, { ...prev, ...patch })
  listeners.forEach(listener => listener())
}

async function findGlobalConfigDocument(
  serverId: string,
): Promise<{ path: string; info: Record<string, unknown> } | null> {
  const entries = await nativeGetConfigEntries(serverId, {})
  const documents = entries.filter(entry => entry.type === 'document' && entry.path)
  const target = documents.at(-1)
  if (!target?.path) return null
  return { path: target.path, info: target.info }
}

export async function loadCompactionConfig(serverId?: string, force = false): Promise<void> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const current = states.get(sid)
  if (!force && current?.loaded && !current.error) return
  const existing = inflight.get(sid)
  if (existing) return existing
  const promise = (async () => {
    try {
      const doc = await findGlobalConfigDocument(sid)
      setState(sid, { ...(doc ? readCompaction(doc.info) : {}), loaded: true, error: null })
    } catch (error) {
      setState(sid, { loaded: true, error: error instanceof Error ? error.message : String(error) })
    } finally {
      inflight.delete(sid)
    }
  })()
  inflight.set(sid, promise)
  return promise
}

export async function saveCompactionBuffer(buffer: CompactionBuffer | undefined, serverId?: string): Promise<void> {
  const sid = serverId ?? serverStore.getActiveServerId()
  if (buffer !== undefined && !isValidCompactionBuffer(buffer)) {
    throw new Error('Invalid compaction buffer')
  }
  setState(sid, { saving: true, error: null })
  try {
    const doc = await findGlobalConfigDocument(sid)
    if (!doc) throw new Error('No writable config document found')
    const currentCompaction =
      doc.info.compaction && typeof doc.info.compaction === 'object' && !Array.isArray(doc.info.compaction)
        ? (doc.info.compaction as Record<string, unknown>)
        : {}
    if (buffer === undefined && currentCompaction.buffer === undefined) {
      setState(sid, { buffer: undefined, loaded: true, saving: false, error: null })
      return
    }
    const patch = buffer === undefined ? { compaction: { buffer: undefined } } : { compaction: { buffer } }
    const merged = deepMergeConfig(doc.info, patch)
    await nativeWriteFile(sid, { path: doc.path, content: `${JSON.stringify(merged, null, 2)}\n` })
    setState(sid, { buffer, loaded: true, saving: false, error: null })
  } catch (error) {
    setState(sid, { saving: false, error: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

export function compactionConfigStateFor(serverId?: string): CompactionConfigState {
  const sid = serverId ?? serverStore.getActiveServerId()
  return states.get(sid) ?? DEFAULT_STATE
}

export function subscribeCompactionConfig(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCompactionConfig(serverId?: string): CompactionConfigState {
  const activeServerId = useSyncExternalStore(
    cb => serverStore.subscribe(cb),
    () => serverStore.getActiveServerId(),
    () => serverStore.getActiveServerId(),
  )
  const sid = serverId ?? activeServerId
  useEffect(() => {
    void loadCompactionConfig(sid)
  }, [sid])
  return useSyncExternalStore(
    subscribeCompactionConfig,
    () => states.get(sid) ?? DEFAULT_STATE,
    () => states.get(sid) ?? DEFAULT_STATE,
  )
}

export function resetCompactionConfigStoreForTests(): void {
  states.clear()
  inflight.clear()
  listeners.forEach(listener => listener())
}
