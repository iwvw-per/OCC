// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  platform: 'windows' as 'windows' | 'macos' | 'linux' | null,
  invoke: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => state.invoke(...args),
}))

vi.mock('./tauri', () => ({
  getDesktopPlatform: () => state.platform,
}))

import { keybindingStore } from '../store/keybindingStore'
import {
  getGlobalHotkeyErrorSnapshot,
  initGlobalHotkeySync,
  syncGlobalHotkey,
} from './globalHotkey'

describe('globalHotkey', () => {
  beforeEach(() => {
    state.platform = 'windows'
    state.invoke.mockReset()
    state.invoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    state.platform = null
  })

  it('skips syncing on non-windows platforms', async () => {
    state.platform = 'linux'
    await syncGlobalHotkey('Alt+Shift+C')
    expect(state.invoke).not.toHaveBeenCalled()
  })

  it('forwards shortcut to rust command', async () => {
    await syncGlobalHotkey('Alt+Shift+C')
    expect(state.invoke).toHaveBeenCalledWith('windows_configure_global_hotkey', { shortcut: 'Alt+Shift+C' })
    expect(getGlobalHotkeyErrorSnapshot()).toBeNull()
  })

  it('records occupied error when registration fails', async () => {
    state.invoke.mockRejectedValueOnce(new Error('global_hotkey_register_failed:Alt+Shift+C'))
    await syncGlobalHotkey('Alt+Shift+C')
    expect(getGlobalHotkeyErrorSnapshot()).toEqual({ code: 'occupied', shortcut: 'Alt+Shift+C' })

    await syncGlobalHotkey('Alt+Shift+C')
    expect(getGlobalHotkeyErrorSnapshot()).toBeNull()
  })

  it('syncs stored shortcut on init', () => {
    initGlobalHotkeySync()
    expect(state.invoke).toHaveBeenCalledWith('windows_configure_global_hotkey', {
      shortcut: keybindingStore.getKey('globalSummon'),
    })
  })
})
