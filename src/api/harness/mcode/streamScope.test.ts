import { describe, expect, it } from 'vitest'
import { newMcodeStreamScope, withMcodeStreamScope } from './streamScope'

describe('mcode stream scope', () => {
  it('creates a transport-safe scope token', () => {
    const scope = newMcodeStreamScope()
    expect(scope).toMatch(/^occ-[a-z0-9]{1,32}$/)
    expect(newMcodeStreamScope()).not.toBe(scope)
  })

  it('appends the scope query parameter with the right separator', () => {
    const scoped = withMcodeStreamScope('/minimax-desktop/api/v1/events', 'occ-abc')
    expect(scoped).toBe('/minimax-desktop/api/v1/events?_mavis_stream_scope=occ-abc')
    const withQuery = withMcodeStreamScope('/minimax-desktop/api/v1/session/x/message?limit=1', 'occ-abc')
    expect(withQuery).toBe('/minimax-desktop/api/v1/session/x/message?limit=1&_mavis_stream_scope=occ-abc')
  })
})
