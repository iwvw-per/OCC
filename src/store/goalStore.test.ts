import { beforeEach, describe, expect, it, vi } from 'vitest'
import { goalStore } from './goalStore'

const GOAL = {
  id: 'g1',
  objective: 'ship',
  status: 'active' as const,
  rounds: 0,
  maxRounds: 50,
  boot: 'b',
  updatedAt: 1,
}

describe('goalStore', () => {
  beforeEach(() => goalStore.reset())

  it('stores and reads a goal per session key', () => {
    goalStore.set('local::ses_1', { goal: GOAL, available: true })
    expect(goalStore.get('local::ses_1')?.goal?.objective).toBe('ship')
    expect(goalStore.get('local::ses_2')).toBeUndefined()
  })

  it('does not notify when the same goal is written again', () => {
    goalStore.set('local::ses_1', { goal: GOAL, available: true })
    const listener = vi.fn()
    goalStore.subscribe(listener)
    goalStore.set('local::ses_1', { goal: { ...GOAL }, available: true })
    expect(listener).not.toHaveBeenCalled()
  })

  it('notifies on a real change', () => {
    const listener = vi.fn()
    goalStore.subscribe(listener)
    goalStore.set('local::ses_1', { goal: GOAL, available: true })
    goalStore.set('local::ses_1', { goal: { ...GOAL, status: 'paused', updatedAt: 2 }, available: true })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('notifies when only maxRounds changes (same updatedAt)', () => {
    goalStore.set('local::ses_1', { goal: GOAL, available: true })
    const listener = vi.fn()
    goalStore.subscribe(listener)
    // 服务端没推进 updatedAt、只调整上限:不能当成没变而丢掉
    goalStore.set('local::ses_1', { goal: { ...GOAL, maxRounds: 80 }, available: true })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(goalStore.get('local::ses_1')?.goal?.maxRounds).toBe(80)
  })

  it('clear removes the entry entirely', () => {
    goalStore.set('local::ses_1', { goal: GOAL, available: true })
    goalStore.clear('local::ses_1')
    expect(goalStore.get('local::ses_1')).toBeUndefined()
  })

  it('supports clearing a goal', () => {
    goalStore.set('local::ses_1', { goal: GOAL, available: true })
    goalStore.set('local::ses_1', { goal: null, available: true })
    expect(goalStore.get('local::ses_1')?.goal).toBeNull()
  })
})
