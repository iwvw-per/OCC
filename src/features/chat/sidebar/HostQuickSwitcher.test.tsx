import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  setActiveServer: vi.fn(),
  servers: [
    { id: 'srv-arm', name: 'ARM', url: 'http://arm.test', enabled: true },
    { id: 'srv-work', name: '工作', url: 'http://work.test', enabled: true },
    { id: 'srv-laptop', name: '笔电', url: 'http://laptop.test', enabled: true },
    { id: 'srv-muse', name: 'MUSE', url: 'http://muse.test', enabled: true },
  ],
}))

vi.mock('../../../hooks/useServerStore', () => ({
  useServerStore: () => ({
    servers: mocks.servers,
    activeServer: mocks.servers[0],
    setActiveServer: mocks.setActiveServer,
    getHealth: () => null,
  }),
}))

vi.mock('../../../store/serverStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../store/serverStore')>()
  const store = Object.create(actual.serverStore) as typeof actual.serverStore
  store.getHostKey = (id?: string) => `server:${id ?? 'local'}`
  store.getPreferredServerForHost = (id?: string) => id ?? 'local'
  store.getHostDisplayName = (id?: string) =>
    mocks.servers.find(server => server.id === id)?.name ?? id ?? 'local'
  store.getHostServers = (id?: string) => mocks.servers.filter(server => server.id === id)
  return { ...actual, serverStore: store }
})

vi.mock('./hostStatus', () => ({
  useServerConnectionState: () => 'connected',
  statusDotClass: () => 'bg-success-100',
}))

import { HostQuickSwitcher } from './HostQuickSwitcher'

describe('HostQuickSwitcher', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('keeps host buttons on a single non-wrapping row', () => {
    render(<HostQuickSwitcher />)
    const group = screen.getByRole('group', { name: '主机切换' })
    expect(group.className).toContain('flex-nowrap')
    expect(group.className).not.toContain('flex-wrap')
    expect(group.className).toContain('overflow-x-auto')
    expect(group.className).toContain('no-scrollbar')

    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(4)
    for (const button of buttons) {
      expect(button.className).toContain('basis-0')
      expect(button.className).not.toContain('min-w-[56px]')
    }
  })

  it('switches to another host on click', () => {
    render(<HostQuickSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: '工作' }))
    expect(mocks.setActiveServer).toHaveBeenCalledWith('srv-work')
  })
})
