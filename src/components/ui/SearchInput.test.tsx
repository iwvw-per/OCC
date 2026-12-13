import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SearchInput } from './SearchInput'

describe('SearchInput', () => {
  it('renders an input and hides clear button when value is empty', () => {
    const onClear = vi.fn()
    render(<SearchInput value="" onChange={() => {}} onClear={onClear} clearLabel="Clear search" placeholder="Search..." />)

    expect(screen.getByPlaceholderText('Search...')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument()
  })

  it('shows clear button when value is non-empty and triggers onClear', () => {
    const onClear = vi.fn()
    render(<SearchInput value="hello" onChange={() => {}} onClear={onClear} clearLabel="Clear search" />)

    const clearBtn = screen.getByRole('button', { name: 'Clear search' })
    expect(clearBtn).toHaveAttribute('type', 'button')
    fireEvent.click(clearBtn)
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('hides clear button when disabled', () => {
    render(<SearchInput value="hello" disabled onChange={() => {}} onClear={() => {}} clearLabel="Clear search" />)
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument()
  })
})
