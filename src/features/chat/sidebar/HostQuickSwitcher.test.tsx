import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  setActiveServer: vi.fn(),
  servers: [
    { id: 'srv-arm', name: 'ARM', enabled: true },
    { id: 'srv-work', name: '工作', enabled: true },
    { id: 'srv-laptop', name: '笔电', enabled: true },
    { id: 'srv-muse', name: 'MUSE', enabled: true },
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
