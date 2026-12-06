import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '../i18n'
import { MobileTabBar } from './MobileTabBar'

describe('MobileTabBar', () => {
  it('renders the four primary tabs and marks the active one', () => {
    render(<MobileTabBar active="chat" onSelect={() => {}} />)

    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Chats' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('button', { name: 'Workspace' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })

  it('reports the tapped tab', () => {
    const onSelect = vi.fn()
    render(<MobileTabBar active={null} onSelect={onSelect} />)

    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(onSelect).toHaveBeenCalledWith('workspace')
  })
})
