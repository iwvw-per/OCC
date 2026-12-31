import { describe, expect, it } from 'vitest'
import { mcodeApi } from './mcodeClient'

describe('mcodeApi', () => {
  it('builds minimax-desktop paths', () => {
    expect(mcodeApi('/models/list')).toBe('/minimax-desktop/api/v1/models/list')
    expect(mcodeApi('session/search?limit=5')).toBe('/minimax-desktop/api/v1/session/search?limit=5')
  })
})
