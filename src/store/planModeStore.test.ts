import { beforeEach, describe, expect, it } from 'vitest'
import { planModeStore } from './planModeStore'

describe('planModeStore', () => {
  beforeEach(() => planModeStore.reset())

  it('stores and clears per-session interaction mode', () => {
    expect(planModeStore.get('s1::a')).toBe('default')
    planModeStore.set('s1::a', 'plan')
    expect(planModeStore.get('s1::a')).toBe('plan')
    expect(planModeStore.get('s1::b')).toBe('default')
    planModeStore.set('s1::a', 'default')
    expect(planModeStore.get('s1::a')).toBe('default')
  })
})
