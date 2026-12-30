import { beforeEach, describe, expect, it } from 'vitest'
import { heavyContextDismissedStore } from './heavyContextDismissedStore'

const STORAGE_KEY = 'opencode-dismissed-heavy-context-sessions'

describe('heavyContextDismissedStore', () => {
  beforeEach(() => {
    localStorage.clear()
    heavyContextDismissedStore.reset()
  })

  it('persists dismissed session keys', () => {
    heavyContextDismissedStore.dismiss('srv:local::ses_1')

    expect(heavyContextDismissedStore.isDismissed('srv:local::ses_1')).toBe(true)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual(['srv:local::ses_1'])
  })

  it('keeps other sessions unaffected', () => {
    heavyContextDismissedStore.dismiss('srv:local::ses_1')

    expect(heavyContextDismissedStore.isDismissed('srv:local::ses_2')).toBe(false)
  })

  it('is idempotent and ignores empty session keys', () => {
    heavyContextDismissedStore.dismiss('srv:local::ses_1')
    heavyContextDismissedStore.dismiss('srv:local::ses_1')
    heavyContextDismissedStore.dismiss('')

    expect(heavyContextDismissedStore.getSnapshot()).toEqual(['srv:local::ses_1'])
    expect(heavyContextDismissedStore.isDismissed('')).toBe(false)
  })
})
