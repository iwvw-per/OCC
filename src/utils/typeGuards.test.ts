import { describe, expect, it } from 'vitest'
import { finiteNum, finiteNumOrZero, isRecord, list, rec, str } from './typeGuards'

describe('typeGuards', () => {
  it('isRecord and rec accept plain objects and reject null/arrays/primitives', () => {
    expect(isRecord({ a: 1 })).toBe(true)
    expect(isRecord(null)).toBe(false)
    expect(isRecord([1, 2])).toBe(false)
    expect(isRecord('x')).toBe(false)

    expect(rec({ a: 1 })).toEqual({ a: 1 })
    expect(rec(null)).toEqual({})
    expect(rec([1, 2])).toEqual({})
  })

  it('str and list narrow string and array values', () => {
    expect(str('ok')).toBe('ok')
    expect(str(123)).toBeUndefined()

    expect(list([1, 2])).toEqual([1, 2])
    expect(list({ length: 1 })).toEqual([])
  })

  it('finiteNum and finiteNumOrZero reject NaN and Infinity', () => {
    expect(finiteNum(42)).toBe(42)
    expect(finiteNum(0)).toBe(0)
    expect(finiteNum(NaN)).toBeUndefined()
    expect(finiteNum(Infinity)).toBeUndefined()
    expect(finiteNum('42')).toBeUndefined()

    expect(finiteNumOrZero(42)).toBe(42)
    expect(finiteNumOrZero(NaN)).toBe(0)
    expect(finiteNumOrZero(-Infinity)).toBe(0)
    expect(finiteNumOrZero(undefined)).toBe(0)
  })
})
