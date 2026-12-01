import { describe, expect, it } from 'vitest'
import { isResumeDataStale } from './resumeStaleness'

describe('isResumeDataStale', () => {
  it('本地仍在流式时永远判定过期', () => {
    expect(
      isResumeDataStale({ isStreaming: true, lastTurnAt: 10_000 }, { idle: 0, updated: 0 }),
    ).toBe(true)
  })

  it('服务端 idle 晚于本地轮次结束时间时判定过期', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { idle: 20_000 }),
    ).toBe(true)
  })

  it('服务端只有 updated 时也能识别出新内容', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { updated: 20_000 }),
    ).toBe(true)
  })

  it('服务端与本地一致时不判定过期', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { idle: 10_000, updated: 10_000 }),
    ).toBe(false)
  })

  it('容差范围内的轻微领先不判定过期(避免刚拉完又立刻补拉)', () => {
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { updated: 11_500 }, 2_000),
    ).toBe(false)
    expect(
      isResumeDataStale({ lastTurnAt: 10_000, newestMessageAt: 10_000 }, { updated: 12_001 }, 2_000),
    ).toBe(true)
  })

  it('本地无任何锚点(骨架/空会话)时,服务端有明显更晚的时间即视为过期', () => {
    expect(isResumeDataStale({}, { updated: 1_000_000 })).toBe(true)
    // 仍在容差内则不触发
    expect(isResumeDataStale({}, { updated: 1_000 })).toBe(false)
    expect(isResumeDataStale({}, {})).toBe(false)
  })
})