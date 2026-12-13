import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DesktopNavControls } from './DesktopNavControls'

describe('DesktopNavControls', () => {
  it('renders only the settings control when extra actions are shown', () => {
    render(<DesktopNavControls />)

    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open Project' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New Window' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New Tab' })).toBeNull()
  })
})
