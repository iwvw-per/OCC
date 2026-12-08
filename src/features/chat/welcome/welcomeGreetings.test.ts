import { describe, expect, it } from 'vitest'
import { pickGreeting } from './welcomeGreetings'

describe('pickGreeting', () => {
  it('returns empty string for missing or empty pool', () => {
    expect(pickGreeting(undefined)).toBe('')
    expect(pickGreeting([])).toBe('')
  })

  it('picks deterministically from the injected random source', () => {
    const pool = ['a', 'b', 'c']
    expect(pickGreeting(pool, () => 0)).toBe('a')
    expect(pickGreeting(pool, () => 0.5)).toBe('b')
    expect(pickGreeting(pool, () => 0.999)).toBe('c')
  })

  it('never falls out of bounds when random returns 1', () => {
    expect(pickGreeting(['only'], () => 1)).toBe('only')
  })
})
