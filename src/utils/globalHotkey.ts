import { invoke } from '@tauri-apps/api/core'
import { keybindingStore } from '../store/keybindingStore'
import { getDesktopPlatform } from './tauri'

export type GlobalHotkeyErrorCode = 'occupied' | 'requires_modifier' | 'unsupported_key' | 'unknown'

export interface GlobalHotkeyErrorSnapshot {
  code: GlobalHotkeyErrorCode
  shortcut: string
}

let snapshot: GlobalHotkeyErrorSnapshot | null = null
let lastSyncedShortcut: string | null = null
let syncToken = 0
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) {
    listener()
  }
}

function setSnapshot(next: GlobalHotkeyErrorSnapshot | null) {
  if (snapshot?.code === next?.code && snapshot?.shortcut === next?.shortcut) return
  snapshot = next
  emit()
}

function classifyError(error: unknown): GlobalHotkeyErrorCode {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('global_hotkey_requires_modifier')) return 'requires_modifier'
  if (message.includes('global_hotkey_unsupported_key') || message.includes('global_hotkey_missing_key')) {
    return 'unsupported_key'
  }
  if (message.includes('global_hotkey_register_failed')) return 'occupied'
  return 'unknown'
}

export function getGlobalHotkeyErrorSnapshot(): GlobalHotkeyErrorSnapshot | null {
  return snapshot
}

export function subscribeGlobalHotkeyError(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export async function syncGlobalHotkey(shortcut: string): Promise<void> {
  if (getDesktopPlatform() !== 'windows') return
  lastSyncedShortcut = shortcut
  const token = ++syncToken
  try {
    await invoke('windows_configure_global_hotkey', { shortcut })
    if (token === syncToken) setSnapshot(null)
  } catch (error) {
    if (token === syncToken) {
      setSnapshot({ code: classifyError(error), shortcut })
    }
  }
}

export function retryGlobalHotkeySync(): void {
  if (getDesktopPlatform() !== 'windows' || !snapshot) return
  void syncGlobalHotkey(keybindingStore.getKey('globalSummon'))
}

export function initGlobalHotkeySync(): () => void {
  if (getDesktopPlatform() !== 'windows') return () => {}
  const syncCurrent = () => {
    const shortcut = keybindingStore.getKey('globalSummon')
    if (shortcut !== lastSyncedShortcut || snapshot) {
      void syncGlobalHotkey(shortcut)
    }
  }
  const handleFocus = () => {
    if (snapshot) void syncGlobalHotkey(keybindingStore.getKey('globalSummon'))
  }
  void syncGlobalHotkey(keybindingStore.getKey('globalSummon'))
  const unsubscribe = keybindingStore.subscribe(syncCurrent)
  window.addEventListener('focus', handleFocus)
  return () => {
    unsubscribe()
    window.removeEventListener('focus', handleFocus)
  }
}
