import { useSyncExternalStore } from 'react'

export type PlanInteractionMode = 'default' | 'plan'

class PlanModeStore {
  private modes = new Map<string, PlanInteractionMode>()
  private listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  get(sessionKey: string | null | undefined): PlanInteractionMode {
    if (!sessionKey) return 'default'
    return this.modes.get(sessionKey) ?? 'default'
  }

  set(sessionKey: string, mode: PlanInteractionMode): void {
    if (!sessionKey) return
    if (this.modes.get(sessionKey) === mode) return
    this.modes.set(sessionKey, mode)
    this.emit()
  }

  clear(sessionKey: string): void {
    if (!this.modes.has(sessionKey)) return
    this.modes.delete(sessionKey)
    this.emit()
  }

  reset(): void {
    if (this.modes.size === 0) return
    this.modes.clear()
    this.emit()
  }
}

export const planModeStore = new PlanModeStore()

export function useSessionPlanMode(sessionKey: string | null | undefined): PlanInteractionMode {
  return useSyncExternalStore(
    planModeStore.subscribe,
    () => planModeStore.get(sessionKey),
    () => planModeStore.get(sessionKey),
  )
}
