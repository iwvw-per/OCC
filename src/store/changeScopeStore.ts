import { useCallback, useSyncExternalStore } from 'react'

export type ChangeScopeMode = 'git' | 'branch' | 'session' | 'turn'

/**
 * 未显式选择时的默认范围：Git 变更。
 *
 * 与 SessionChangesPanel 的 getDefaultChangeMode 保持一致 —— 两处都兜底到同一个
 * 值，否则首次打开（store 里还没记录）会落到 turn，与面板的选择器不一致。
 */
export const DEFAULT_CHANGE_SCOPE_MODE: ChangeScopeMode = 'git'

const STORAGE_KEY_CHANGE_SCOPE = 'occ:changes-scope-mode'
const VALID_CHANGE_SCOPE_MODES: readonly ChangeScopeMode[] = ['git', 'branch', 'session', 'turn']

function readStoredChangeScope(): ChangeScopeMode {
  if (typeof localStorage === 'undefined') return DEFAULT_CHANGE_SCOPE_MODE
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CHANGE_SCOPE)
    if (raw && (VALID_CHANGE_SCOPE_MODES as readonly string[]).includes(raw)) {
      return raw as ChangeScopeMode
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CHANGE_SCOPE_MODE
}

type Subscriber = () => void

class ChangeScopeStore {
  private modes = new Map<string, ChangeScopeMode>()
  private defaultMode: ChangeScopeMode = readStoredChangeScope()
  private subscribers = new Set<Subscriber>()

  subscribe = (fn: Subscriber): (() => void) => {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }

  getMode(sessionId: string | null): ChangeScopeMode {
    if (!sessionId) return this.defaultMode
    return this.modes.get(sessionId) ?? this.defaultMode
  }

  setMode(sessionId: string | null, mode: ChangeScopeMode, options?: { persist?: boolean }) {
    if (!sessionId) return
    const shouldPersist = options?.persist !== false
    const changed = this.modes.get(sessionId) !== mode || (shouldPersist && this.defaultMode !== mode)
    if (!changed) return
    this.modes.set(sessionId, mode)
    if (shouldPersist) {
      this.defaultMode = mode
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(STORAGE_KEY_CHANGE_SCOPE, mode)
        }
      } catch {
        // ignore storage errors
      }
    }
    this.subscribers.forEach(fn => fn())
  }

  clearSession(sessionId: string | null) {
    if (!sessionId) return
    if (!this.modes.delete(sessionId)) return
    this.subscribers.forEach(fn => fn())
  }

  clearAll() {
    const hadState = this.modes.size > 0 || this.defaultMode !== DEFAULT_CHANGE_SCOPE_MODE
    this.modes.clear()
    this.defaultMode = DEFAULT_CHANGE_SCOPE_MODE
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(STORAGE_KEY_CHANGE_SCOPE)
      }
    } catch {
      // ignore storage errors
    }
    if (!hadState) return
    this.subscribers.forEach(fn => fn())
  }
}

export const changeScopeStore = new ChangeScopeStore()

export function useSessionChangeScope(sessionId: string | null): ChangeScopeMode {
  const getSnapshot = useCallback(() => changeScopeStore.getMode(sessionId), [sessionId])
  return useSyncExternalStore(changeScopeStore.subscribe, getSnapshot, getSnapshot)
}
