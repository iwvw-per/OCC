// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hostAvailable = vi.fn(() => true)
const handOff = vi.fn(async () => true)
const forget = vi.fn(async () => undefined)
const loadAll = vi.fn(async () => ({}) as Record<string, string>)

vi.mock('../api/hostCredential', () => ({
  hostCredentialsAvailable: () => hostAvailable(),
  handOffCredential: (...args: unknown[]) => handOff(...(args as [])),
  forgetHostCredential: (...args: unknown[]) => forget(...(args as [])),
  loadHostCredentials: () => loadAll(),
}))

describe('serverStore host credential hosting', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    vi.resetModules()
    hostAvailable.mockReturnValue(true)
    handOff.mockResolvedValue(true)
    forget.mockResolvedValue(undefined)
    loadAll.mockResolvedValue({})
    localStorage.setItem(
      'opencode-servers',
      JSON.stringify([
        { id: 'local', name: 'Local', url: 'http://localhost:4096', isDefault: true },
        { id: 'remote', name: 'Remote', url: 'http://remote:4096', auth: { username: 'u', password: 'secret' } },
      ]),
    )
    localStorage.setItem('opencode-active-server', 'remote')
  })

  it('hydrates hosted headers into memory and strips persisted passwords', async () => {
    loadAll.mockResolvedValue({ remote: 'Basic dTpzZWNyZXQ=' })
    const { serverStore } = await import('./serverStore')

    await serverStore.hydrateHostCredentials()

    const persisted = JSON.parse(localStorage.getItem('opencode-servers') ?? '[]') as Array<{ auth?: unknown }>
    expect(persisted[1].auth).toBeUndefined()
    expect(serverStore.getAuthorizationHeader('remote')).toBe('Basic dTpzZWNyZXQ=')
    expect(handOff).not.toHaveBeenCalled()
  })

  it('migrates existing persisted credentials to the host once hand-off succeeds', async () => {
    const { serverStore } = await import('./serverStore')

    await serverStore.hydrateHostCredentials()

    expect(handOff).toHaveBeenCalledWith('remote', { username: 'u', password: 'secret' })
    const persisted = JSON.parse(localStorage.getItem('opencode-servers') ?? '[]') as Array<{ auth?: unknown }>
    expect(persisted[1].auth).toBeUndefined()
    expect(serverStore.getAuthorizationHeader('remote')).toBe('Basic dTpzZWNyZXQ=')
  })

  it('keeps persisted credentials when host hand-off fails', async () => {
    handOff.mockResolvedValue(false)
    const { serverStore } = await import('./serverStore')

    await serverStore.hydrateHostCredentials()

    const persisted = JSON.parse(localStorage.getItem('opencode-servers') ?? '[]') as Array<{ auth?: unknown }>
    expect(persisted[1].auth).toEqual({ username: 'u', password: 'secret' })
  })

  it('keeps host credentials when editing server metadata and forgets on delete', async () => {
    loadAll.mockResolvedValue({ remote: 'Basic dTpzZWNyZXQ=' })
    const { serverStore } = await import('./serverStore')
    await serverStore.hydrateHostCredentials()

    expect(serverStore.updateServer('remote', { name: 'Renamed' })).toBe(true)
    expect(forget).not.toHaveBeenCalled()
    expect(serverStore.getAuthorizationHeader('remote')).toBe('Basic dTpzZWNyZXQ=')

    expect(serverStore.removeServer('remote')).toBe(true)
    expect(forget).toHaveBeenCalledWith('remote')
    expect(serverStore.getAuthorizationHeader('remote')).toBeNull()
  })
})
