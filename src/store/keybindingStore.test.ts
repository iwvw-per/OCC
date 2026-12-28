// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { keybindingStore } from './keybindingStore'

function keyboardEvent(key: string, init: KeyboardEventInit = {}) {
  return new KeyboardEvent('keydown', { key, ...init })
}

describe('keybindingStore scoped keybindings', () => {
  it('keeps terminal shortcuts in the terminal scope', () => {
    expect(keybindingStore.findMatchingAction(keyboardEvent('c', { ctrlKey: true }), 'terminal')).toBe(
      'terminal.copySelection',
    )
    expect(keybindingStore.findMatchingAction(keyboardEvent('v', { ctrlKey: true }), 'terminal')).toBe('terminal.paste')
    expect(keybindingStore.findMatchingAction(keyboardEvent('c', { ctrlKey: true }), 'global')).toBeNull()
  })

  it('checks conflicts only within the requested scope', () => {
    expect(keybindingStore.isKeyUsed('Ctrl+C', undefined, 'terminal')).toBe(true)
    expect(keybindingStore.isKeyUsed('Ctrl+C', undefined, 'global')).toBe(false)
  })

  it('exposes globalSummon with Alt+Shift+C default', () => {
    expect(keybindingStore.getKey('globalSummon')).toBe('Alt+Shift+C')
  })

  it('treats empty shortcut as disabled without matching or conflicting', () => {
    expect(keybindingStore.getConflicts('', 'globalSummon', 'global')).toEqual([])
    expect(keybindingStore.findActionByKey('', 'global')).toBeNull()
    expect(keybindingStore.findMatchingAction(keyboardEvent('c', { altKey: true, shiftKey: true }), 'global')).toBe(
      'globalSummon',
    )
  })
})
