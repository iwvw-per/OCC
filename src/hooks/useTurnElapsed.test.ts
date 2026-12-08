import { describe, it, expect } from 'vitest'
import { computeTurnElapsedMs } from './useTurnElapsed'

describe('computeTurnElapsedMs', () => {
  it('returns null when the turn is not active', () => {
    expect(computeTurnElapsedMs(1000, false, 5000, undefined)).toBeNull()
  })

  it('returns null when there is no start reference', () => {
    expect(computeTurnElapsedMs(undefined, true, 5000, undefined)).toBeNull()
  })

  it('falls back to the local clock when calibration is unavailable', () => {
    expect(computeTurnElapsedMs(1000, true, 5000, undefined)).toBe(4000)
  })

  it('uses the calibrated server clock when available', () => {
    expect(computeTurnElapsedMs(1000, true, 5000, 9_000)).toBe(8_000)
  })

  it('does not read 0ms when the local clock lags the server (clock skew)', () => {
    // startedAt 是服务端时间，比本机now 靠前；校准钟给出真实的服务端now。
    const startedAt = 1_700_000_000_000
    const localNow = startedAt - 30_000
    const calibratedNow = startedAt + 12_000
    expect(computeTurnElapsedMs(startedAt, true, localNow, calibratedNow)).toBe(12_000)
  })

  it('clamps negative deltas to zero', () => {
    expect(computeTurnElapsedMs(10_000, true, 5_000, undefined)).toBe(0)
  })
})
