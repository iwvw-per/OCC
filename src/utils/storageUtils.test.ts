// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadNumericRecord, shallowEqualRecord, writeStorageJson } from './storageUtils'

describe('storageUtils', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('writeStorageJson writes serialized JSON and swallows storage errors', () => {
    writeStorageJson('k1', { enabled: true })
    expect(localStorage.getItem('k1')).toBe('{"enabled":true}')

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => writeStorageJson('k2', { a: 1 })).not.toThrow()
  })

  it('loadNumericRecord keeps only finite numeric entries and falls back cleanly', () => {
    localStorage.setItem('nums', JSON.stringify({ a: 1, b: '2', c: null, d: 3.5 }))
    expect(loadNumericRecord('nums')).toEqual({ a: 1, d: 3.5 })

    localStorage.setItem('nums', JSON.stringify([1, 2]))
    expect(loadNumericRecord('nums')).toEqual({})

    localStorage.setItem('nums', '{bad json')
    expect(loadNumericRecord('nums')).toEqual({})
  })

  it('shallowEqualRecord compares key counts and strict values', () => {
    expect(shallowEqualRecord({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(shallowEqualRecord({ a: 1 }, { a: 2 })).toBe(false)
    expect(shallowEqualRecord({ a: 1 }, { a: 1, b: 2 })).toBe(false)
  })
})
