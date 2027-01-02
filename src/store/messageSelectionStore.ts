import { useEffect, useSyncExternalStore } from 'react'

export interface MessageSelectionState {
  sessionId: string | null
  active: boolean
  selectedIds: string[]
}

const EMPTY_STATE: MessageSelectionState = {
  sessionId: null,
  active: false,
  selectedIds: [],
}

type Listener = () => void

class MessageSelectionStore {
  private state: MessageSelectionState = EMPTY_STATE
  private selected = new Set<string>()
  private listeners = new Set<Listener>()

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): MessageSelectionState => this.state

  private publish() {
    this.state = {
      sessionId: this.state.sessionId,
      active: this.state.active,
      selectedIds: Array.from(this.selected),
    }
    this.listeners.forEach(listener => listener())
  }

  ensureSession(sessionId: string | null) {
    if (this.state.sessionId === sessionId) return
    this.selected.clear()
    this.state = { sessionId, active: false, selectedIds: [] }
    this.listeners.forEach(listener => listener())
  }

  toggle(messageId: string) {
    if (this.selected.has(messageId)) this.selected.delete(messageId)
    else this.selected.add(messageId)
    this.state = { ...this.state, active: true }
    this.publish()
  }

  remove(messageId: string) {
    if (!this.selected.has(messageId)) return
    this.selected.delete(messageId)
    this.publish()
  }

  clear() {
    if (this.selected.size === 0 && !this.state.active) return
    this.selected.clear()
    this.state = { ...this.state, active: false }
    this.publish()
  }

  isSelected(messageId: string): boolean {
    return this.selected.has(messageId)
  }
}

export const messageSelectionStore = new MessageSelectionStore()

export function useMessageSelection(sessionId?: string | null): MessageSelectionState {
  const state = useSyncExternalStore(
    messageSelectionStore.subscribe,
    messageSelectionStore.getSnapshot,
    messageSelectionStore.getSnapshot,
  )
  const sessionChanged = sessionId !== undefined && state.sessionId !== sessionId
  useEffect(() => {
    if (!sessionChanged) return
    messageSelectionStore.ensureSession(sessionId ?? null)
  }, [sessionChanged, sessionId])
  return sessionChanged ? EMPTY_STATE : state
}
