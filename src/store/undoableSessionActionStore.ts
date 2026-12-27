import { useSyncExternalStore } from 'react'

export type UndoableSessionActionKind = 'delete' | 'archive'

export interface UndoableSessionAction {
  id: string
  sessionId: string
  kind: UndoableSessionActionKind
  title: string
  body: string
  expiresAt: number
}

interface InternalAction extends UndoableSessionAction {
  timer: ReturnType<typeof setTimeout>
  execute: () => Promise<void> | void
  onExpire?: () => void
}

type Listener = () => void

class UndoableSessionActionStore {
  private actions: InternalAction[] = []
  private snapshot: UndoableSessionAction[] = []
  private executingSessions = new Map<string, number>()
  private pendingSnapshot: string[] = []
  private listeners = new Set<Listener>()

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): UndoableSessionAction[] => this.snapshot

  getPendingSessionIds = (): string[] => this.pendingSnapshot

  private publish() {
    this.snapshot = this.actions.map(({ timer: _timer, execute: _execute, onExpire: _onExpire, ...action }) => action)
    const ids = new Set<string>()
    for (const action of this.actions) ids.add(action.sessionId)
    for (const sessionId of this.executingSessions.keys()) ids.add(sessionId)
    const nextPending = [...ids]
    const prevPending = this.pendingSnapshot
    if (nextPending.length !== prevPending.length || nextPending.some((id, i) => id !== prevPending[i])) {
      this.pendingSnapshot = nextPending
    }
    this.listeners.forEach(listener => listener())
  }

  schedule(input: {
    sessionId: string
    kind: UndoableSessionActionKind
    title: string
    body: string
    execute: () => Promise<void> | void
    onExpire?: () => void
    durationMs?: number
  }): string {
    const existing = this.actions.find(action => action.sessionId === input.sessionId)
    if (existing) this.commit(existing)
    const now = Date.now()
    const duration = input.durationMs ?? 5000
    const id = `undo_${now}_${Math.random().toString(36).slice(2, 8)}`
    const timer = setTimeout(() => {
      const target = this.actions.find(action => action.id === id)
      if (target) this.commit(target)
    }, duration)
    const action: InternalAction = {
      id,
      sessionId: input.sessionId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      expiresAt: now + duration,
      timer,
      execute: input.execute,
      onExpire: input.onExpire,
    }
    this.actions = [...this.actions, action]
    this.publish()
    return id
  }

  undo(id: string): boolean {
    const target = this.actions.find(action => action.id === id)
    if (!target) return false
    clearTimeout(target.timer)
    this.actions = this.actions.filter(action => action.id !== id)
    this.publish()
    return true
  }

  private commit(target: InternalAction) {
    clearTimeout(target.timer)
    this.actions = this.actions.filter(action => action.id !== target.id)
    this.executingSessions.set(target.sessionId, (this.executingSessions.get(target.sessionId) ?? 0) + 1)
    this.publish()
    try {
      target.onExpire?.()
    } catch {
      /* ignore */
    }
    let result: Promise<void> | void
    try {
      result = target.execute()
    } catch {
      result = undefined
    }
    void Promise.resolve(result)
      .catch(() => {})
      .finally(() => {
        const count = (this.executingSessions.get(target.sessionId) ?? 1) - 1
        if (count <= 0) this.executingSessions.delete(target.sessionId)
        else this.executingSessions.set(target.sessionId, count)
        this.publish()
      })
  }

  isSessionPending(sessionId: string): boolean {
    return this.pendingSnapshot.includes(sessionId)
  }
}

export const undoableSessionActionStore = new UndoableSessionActionStore()

export function useUndoableSessionActions(): UndoableSessionAction[] {
  return useSyncExternalStore(
    undoableSessionActionStore.subscribe,
    undoableSessionActionStore.getSnapshot,
    undoableSessionActionStore.getSnapshot,
  )
}

export function usePendingSessionIds(): string[] {
  return useSyncExternalStore(
    undoableSessionActionStore.subscribe,
    undoableSessionActionStore.getPendingSessionIds,
    undoableSessionActionStore.getPendingSessionIds,
  )
}
