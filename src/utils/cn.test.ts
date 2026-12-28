import { describe, expect, it } from 'vitest'
import { cn } from './cn'

describe('cn', () => {
  it('merges conflicting tailwind classes with the later one winning', () => {
    expect(cn('px-3 py-1', 'px-5')).toBe('py-1 px-5')
  })

  it('keeps data-variant classes separate from base color classes', () => {
    const result = cn('text-text-500 hover:text-text-300', 'data-[state=active]:text-text-100')
    expect(result).toContain('text-text-500')
    expect(result).toContain('data-[state=active]:text-text-100')
  })

  it('keeps text-ui-* font size tokens when a text color follows', () => {
    const result = cn('px-2.5 text-ui-sm text-text-400')
    expect(result).toContain('text-ui-sm')
    expect(result).toContain('text-text-400')
  })

  it('lets a later text-ui-* token override the earlier one', () => {
    expect(cn('text-ui-sm', 'text-ui-base')).toBe('text-ui-base')
  })

  it('handles conditional values', () => {
    const active = true
    expect(cn('base', active && 'bg-accent-main-100/15', !active && 'bg-bg-200')).toBe('base bg-accent-main-100/15')
  })

  it('ignores falsy inputs', () => {
    expect(cn('a', undefined, null, false, '', 'b')).toBe('a b')
  })

  it('treats derived radius tokens as the same group as built-in radii', () => {
    expect(cn('rounded-tabs-sm', 'rounded-lg')).toBe('rounded-lg')
    expect(cn('rounded-composer-tray', 'rounded-xl')).toBe('rounded-xl')
    expect(cn('rounded-composer-control', 'rounded-md')).toBe('rounded-md')
    expect(cn('rounded-composer-dock', 'rounded-lg')).toBe('rounded-lg')
    expect(cn('rounded-composer-control-touch', 'rounded-full')).toBe('rounded-full')
  })

  it('treats inset shadows as the same group as elevation shadows', () => {
    expect(cn('shadow-floating', 'shadow-selected-inset')).toBe('shadow-selected-inset')
    expect(cn('shadow-inset-highlight shadow-inset-edge', 'shadow-raised')).toBe('shadow-raised')
  })

  it('treats elevation tokens as the same group as built-in shadows', () => {
    expect(cn('shadow-floating', 'shadow-lg')).toBe('shadow-lg')
    expect(cn('shadow-raised', 'shadow-floating')).toBe('shadow-floating')
  })
})
