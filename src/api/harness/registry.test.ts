import { describe, expect, it, vi } from 'vitest'

vi.mock('../../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'active',
    getServerBackend: (id?: string) => (id === 'mc' ? 'mcode' : 'opencode'),
  },
}))

import { getHarness, getHarnessCapabilities, getHarnessId, listHarnesses } from './registry'

describe('harness registry', () => {
  it('resolves adapters by server backend', () => {
    expect(getHarnessId('oc')).toBe('opencode')
    expect(getHarnessId('mc')).toBe('mcode')
    expect(getHarness('oc').id).toBe('opencode')
    expect(getHarness('mc').id).toBe('mcode')
    expect(listHarnesses().map(adapter => adapter.id)).toEqual(expect.arrayContaining(['opencode', 'mcode']))
  })

  it('exposes capability differences between backends', () => {
    expect(getHarnessCapabilities('oc').pty).toBe(true)
    expect(getHarnessCapabilities('oc').timeline).toBe(true)
    expect(getHarnessCapabilities('mc').pty).toBe(false)
    expect(getHarnessCapabilities('mc').timeline).toBe(true)
    expect(getHarnessCapabilities('mc').automations).toBe(true)
    expect(getHarnessCapabilities('mc').editMessage).toBe(true)
  })

  it('rejects unsupported mcode PTY operations with a capability error', async () => {
    await expect(getHarness('mc').pty.create('mc', { ptyID: 'p' } as never)).rejects.toMatchObject({
      name: 'HarnessCapabilityError',
      capability: 'pty',
    })
  })
})
