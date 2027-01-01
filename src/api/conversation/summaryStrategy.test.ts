import { describe, expect, it } from 'vitest'
import {
  parseLightweightCapabilities,
  resolveSummaryStrategy,
  resolveSummaryStrategyForHarness,
  shouldInvalidateSummaryCache,
} from './summaryStrategy'

describe('summaryStrategy 能力协商', () => {
  it('BFF 优先：全量大纲就绪、附件拆离、无需渐进索引', () => {
    const strategy = resolveSummaryStrategy({
      bffSummary: true,
      opencodeSkeleton: true,
      mcodeBridgeSummary: true,
    })
    expect(strategy).toMatchObject({
      source: 'bff-router',
      outlineReady: true,
      progressiveIndex: false,
      attachmentsDetached: true,
      preferWorker: false,
    })
  })

  it('OpenCode skeleton + outline：全量大纲就绪；只有 skeleton 时渐进补齐', () => {
    expect(resolveSummaryStrategy({ opencodeSkeleton: true, opencodeOutline: true })).toMatchObject({
      source: 'opencode-skeleton+outline',
      outlineReady: true,
      progressiveIndex: false,
    })
    expect(resolveSummaryStrategy({ opencodeSkeleton: true, opencodeOutline: false })).toMatchObject({
      source: 'opencode-skeleton',
      outlineReady: false,
      progressiveIndex: true,
    })
  })

  it('mcode bridge 摘要可用时使用 occ_summary；bridge 不可达回退客户端兜底', () => {
    expect(resolveSummaryStrategy({ mcodeBridgeSummary: true, bridgeAvailable: true })).toMatchObject({
      source: 'mcode-bridge-summary',
      progressiveIndex: true,
      attachmentsDetached: false,
    })
    expect(resolveSummaryStrategy({ mcodeBridgeSummary: true, bridgeAvailable: false })).toMatchObject({
      source: 'client-fallback',
      firstScreenTurnLimit: 5,
      preferWorker: true,
    })
  })

  it('无任何服务端摘要能力时客户端渐进兜底：首屏限最近 5 轮 + 建议 Worker', () => {
    const strategy = resolveSummaryStrategy({})
    expect(strategy).toMatchObject({
      source: 'client-fallback',
      outlineReady: false,
      progressiveIndex: true,
      firstScreenTurnLimit: 5,
      preferWorker: true,
    })
  })

  it('parseLightweightCapabilities 解析响应头', () => {
    expect(
      parseLightweightCapabilities(new Headers({
        'X-Lightweight': 'skeleton',
        'X-Lightweight-Capabilities': 'outline, turn',
      })),
    ).toEqual({ lightweight: true, outline: true, capabilities: ['outline', 'turn'] })
    expect(parseLightweightCapabilities({ 'x-lightweight': 'turn' })).toEqual({
      lightweight: true,
      outline: false,
      capabilities: [],
    })
    expect(parseLightweightCapabilities({})).toEqual({ lightweight: false, outline: false, capabilities: [] })
  })

  it('按 harness 解析：OpenCode 读响应头，mcode 走 bridge 能力', () => {
    expect(
      resolveSummaryStrategyForHarness({
        harness: 'opencode',
        headers: { 'X-Lightweight': 'skeleton', 'X-Lightweight-Capabilities': 'outline' },
      }),
    ).toMatchObject({ source: 'opencode-skeleton+outline' })
    expect(
      resolveSummaryStrategyForHarness({ harness: 'mcode', mcodeBridgeSummary: true, bridgeAvailable: true }),
    ).toMatchObject({ source: 'mcode-bridge-summary' })
  })

  it('缓存失效判断：revision 变化或 updatedAt 前进时失效', () => {
    expect(shouldInvalidateSummaryCache({ cachedRevision: 1, currentRevision: 2 })).toBe(true)
    expect(shouldInvalidateSummaryCache({ cachedRevision: 1, currentRevision: 1 })).toBe(false)
    expect(shouldInvalidateSummaryCache({ cachedUpdatedAt: 100, currentUpdatedAt: 200 })).toBe(true)
    expect(shouldInvalidateSummaryCache({ cachedUpdatedAt: 200, currentUpdatedAt: 100 })).toBe(false)
  })
})
