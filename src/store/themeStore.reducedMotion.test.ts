// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { exportThemeBackup, importThemeBackup, themeStore } from './themeStore'

describe('themeStore reduced motion', () => {
  beforeEach(() => {
    localStorage.clear()
    themeStore.setReducedMotion(false)
  })

  it('defaults to false and removes the root attribute', () => {
    expect(themeStore.reducedMotion).toBe(false)
    expect(document.documentElement.hasAttribute('data-reduced-motion')).toBe(false)
  })

  it('persists the setting and toggles the root attribute', () => {
    themeStore.setReducedMotion(true)

    expect(themeStore.reducedMotion).toBe(true)
    expect(localStorage.getItem('reduced-motion')).toBe('true')
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true')

    themeStore.setReducedMotion(false)

    expect(themeStore.reducedMotion).toBe(false)
    expect(localStorage.getItem('reduced-motion')).toBe('false')
    expect(document.documentElement.hasAttribute('data-reduced-motion')).toBe(false)
  })

  it('round-trips through theme backup', () => {
    themeStore.setReducedMotion(true)
    const backup = exportThemeBackup()

    themeStore.setReducedMotion(false)
    importThemeBackup(backup)
    themeStore.reloadFromStorage()

    expect(themeStore.reducedMotion).toBe(true)
  })
})
