import { beforeEach, describe, expect, it } from 'vitest'

import {
  closeSurface,
  getActiveSurface,
  openSurface,
  resetSurface,
  toggleSurface,
} from './surfaceStore'

describe('surfaceStore', () => {
  beforeEach(() => {
    resetSurface()
  })

  it('starts closed', () => {
    expect(getActiveSurface()).toBeNull()
  })

  it('opens, switches and closes', () => {
    openSurface('automations')
    expect(getActiveSurface()).toBe('automations')
    openSurface('backgroundJobs')
    expect(getActiveSurface()).toBe('backgroundJobs')
    closeSurface()
    expect(getActiveSurface()).toBeNull()
  })

  it('toggle flips between open and closed', () => {
    toggleSurface('automations')
    expect(getActiveSurface()).toBe('automations')
    toggleSurface('automations')
    expect(getActiveSurface()).toBeNull()
  })

  it('toggle to a different id switches instead of closing', () => {
    openSurface('automations')
    toggleSurface('backgroundJobs')
    expect(getActiveSurface()).toBe('backgroundJobs')
  })
})