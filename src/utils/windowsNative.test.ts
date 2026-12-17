import { describe, expect, it } from 'vitest'
import type { ActiveSessionEntry } from '../store/activeSessionStore'
import {
  computeTaskbarState,
  DEFAULT_WINDOWS_NATIVE_SETTINGS,
  normalizeWindowsNativeSettings,
} from './windowsNative'

function makeEntry(overrides: Partial<ActiveSessionEntry> = {}): ActiveSessionEntry {
  return {
    sessionId: 'local::s1',
    title: 'Test Session',
    status: { type: 'busy' },
    source: 'local',
    ...overrides,
  }
}

describe('normalizeWindowsNativeSettings', () => {
  it('returns defaults for null or invalid inputs', () => {
    expect(normalizeWindowsNativeSettings(null)).toEqual(DEFAULT_WINDOWS_NATIVE_SETTINGS)
    expect(normalizeWindowsNativeSettings('invalid')).toEqual(DEFAULT_WINDOWS_NATIVE_SETTINGS)
  })

  it('normalizes valid fields and falls back on unknown backdrop', () => {
    expect(
      normalizeWindowsNativeSettings({
        backdrop: 'acrylic',
        followAccentColor: true,
        closeToTray: true,
        globalHotkey: true,
        taskbarProgress: false,
      }),
    ).toEqual({
      backdrop: 'acrylic',
      followAccentColor: true,
      closeToTray: true,
      globalHotkey: true,
      taskbarProgress: false,
    })

    expect(normalizeWindowsNativeSettings({ backdrop: 'unknown-material' }).backdrop).toBe(
      DEFAULT_WINDOWS_NATIVE_SETTINGS.backdrop,
    )
  })
})

describe('computeTaskbarState', () => {
  it('returns none when there are no active sessions', () => {
    expect(computeTaskbarState([])).toEqual({ status: 'none' })
  })

  it('returns indeterminate when sessions are busy', () => {
    expect(computeTaskbarState([makeEntry()])).toEqual({ status: 'indeterminate' })
  })

  it('returns error when any session is retrying', () => {
    expect(
      computeTaskbarState([
        makeEntry({ sessionId: 'local::s1', status: { type: 'busy' } }),
        makeEntry({
          sessionId: 'local::s2',
          status: { type: 'retry', attempt: 1, message: 'rate limit', next: Date.now() + 1000 },
        }),
      ]),
    ).toEqual({ status: 'error', progress: 100 })
  })

  it('prioritizes paused highlight when any session awaits permission or answer', () => {
    expect(
      computeTaskbarState([
        makeEntry({
          sessionId: 'local::s1',
          status: { type: 'retry', attempt: 1, message: 'err', next: Date.now() + 1000 },
        }),
        makeEntry({
          sessionId: 'local::s2',
          status: { type: 'busy' },
          pendingAction: { type: 'permission', description: 'Run command' },
        }),
      ]),
    ).toEqual({ status: 'paused', progress: 100 })
  })
})
