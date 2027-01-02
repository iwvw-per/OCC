import { describe, expect, it } from 'vitest'
import {
  autoCompactCeiling,
  compactRatio,
  compactionBufferForFill,
  compactionBufferForThreshold,
  compactionThresholdPercent,
  COMPACTION_RESERVE_MIN,
  COMPACTION_RESERVE_SHARE,
  COMPACTION_THRESHOLD_PRESETS,
  effectiveContextWindow,
  isValidCompactionBuffer,
  resolveCompactionThreshold,
  mcodeBuiltInAutoCompactCeiling,
  resolveMcodeCompactionThreshold,
} from './contextWindow'

describe('effectiveContextWindow', () => {
  it('优先用 limit.input（与服务端 window 取值一致）', () => {
    expect(effectiveContextWindow({ contextLimit: 400_000, inputLimit: 128_000 })).toBe(128_000)
  })

  it('input 缺失时退回 context', () => {
    expect(effectiveContextWindow({ contextLimit: 200_000, inputLimit: 0 })).toBe(200_000)
    expect(effectiveContextWindow({ contextLimit: 200_000 })).toBe(200_000)
  })

  it('两者都未知时返回 0（未知，不是猜一个默认值）', () => {
    expect(effectiveContextWindow(null)).toBe(0)
    expect(effectiveContextWindow(undefined)).toBe(0)
    expect(effectiveContextWindow({})).toBe(0)
    expect(effectiveContextWindow({ contextLimit: 0, inputLimit: 0 })).toBe(0)
    expect(effectiveContextWindow({ contextLimit: -1 })).toBe(0)
    expect(effectiveContextWindow({ contextLimit: Number.NaN })).toBe(0)
  })

  it('input 大于 context 时取较小值（2.6.1 inputWindow）', () => {
    expect(effectiveContextWindow({ contextLimit: 100_000, inputLimit: 200_000 })).toBe(100_000)
  })
})

describe('autoCompactCeiling', () => {
  it('默认保留 max(15%, 16000) 的空闲', () => {
    expect(COMPACTION_RESERVE_SHARE).toBe(0.15)
    expect(autoCompactCeiling(1_000_000)).toBe(850_000)
    expect(autoCompactCeiling(200_000)).toBe(170_000)
  })

  it('恰好 32000 时按 16000 预留（>= 2 * RESERVE_MIN）', () => {
    expect(autoCompactCeiling(2 * COMPACTION_RESERVE_MIN)).toBe(16_000)
    expect(autoCompactCeiling(32_000)).toBe(32_000 - COMPACTION_RESERVE_MIN)
  })

  it('小窗口：只留 15%，不套用 16000 下限', () => {
    expect(autoCompactCeiling(20_000)).toBe(17_000)
    expect(autoCompactCeiling(10_000)).toBe(8_500)
  })

  it('窗口未知返回 0（服务端此时永不自动压缩）', () => {
    expect(autoCompactCeiling(0)).toBe(0)
    expect(autoCompactCeiling(-1)).toBe(0)
    expect(autoCompactCeiling(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('支持百分比 buffer', () => {
    expect(autoCompactCeiling(1_000_000, '20%')).toBe(800_000)
    expect(autoCompactCeiling(128_000, '12.5%')).toBe(112_000)
    expect(autoCompactCeiling(1_000_000, '99%')).toBe(10_000)
  })

  it('支持 token 数 buffer', () => {
    expect(autoCompactCeiling(1_000_000, 256_000)).toBe(744_000)
    expect(autoCompactCeiling(1_000_000, 0)).toBe(1_000_000)
  })

  it('超过窗口的 buffer 被忽略，回落到默认', () => {
    expect(autoCompactCeiling(1_000_000, 1_000_000)).toBe(850_000)
    expect(autoCompactCeiling(1_000_000, 2_000_000)).toBe(850_000)
  })

  it('校验合法 buffer', () => {
    expect(isValidCompactionBuffer('20%')).toBe(true)
    expect(isValidCompactionBuffer('12.5%')).toBe(true)
    expect(isValidCompactionBuffer('99%')).toBe(true)
    expect(isValidCompactionBuffer('99.9%')).toBe(true)
    expect(isValidCompactionBuffer('100%')).toBe(false)
    expect(isValidCompactionBuffer('0%')).toBe(false)
    expect(isValidCompactionBuffer('01%')).toBe(false)
    expect(isValidCompactionBuffer('20')).toBe(false)
    expect(isValidCompactionBuffer(' 20%')).toBe(false)
    expect(isValidCompactionBuffer(256_000)).toBe(true)
    expect(isValidCompactionBuffer(0)).toBe(true)
    expect(isValidCompactionBuffer(-1)).toBe(false)
    expect(isValidCompactionBuffer(1.5)).toBe(false)
    expect(isValidCompactionBuffer(Number.NaN)).toBe(false)
    expect(isValidCompactionBuffer(Number.POSITIVE_INFINITY)).toBe(false)
    expect(isValidCompactionBuffer(undefined)).toBe(false)
  })

  it('非法字符串或小数 buffer 按默认 15% 处理', () => {
    expect(autoCompactCeiling(1_000_000, '20')).toBe(850_000)
    expect(autoCompactCeiling(1_000_000, '20 %')).toBe(850_000)
    expect(autoCompactCeiling(1_000_000, 1.5)).toBe(850_000)
    expect(autoCompactCeiling(1_000_000, Number.NaN)).toBe(850_000)
    expect(autoCompactCeiling(31_999, 0)).toBe(31_999)
    expect(autoCompactCeiling(32_000)).toBe(16_000)
  })
})

describe('compactRatio', () => {
  it('给出相对触发线的比例', () => {
    expect(compactRatio(425_000, 1_000_000)).toBeCloseTo(0.5, 5)
    expect(compactRatio(850_000, 1_000_000)).toBeCloseTo(1, 5)
    expect(compactRatio(990_000, 1_000_000)).toBeCloseTo(990_000 / 850_000, 5)
  })

  it('buffer 参与触发线计算', () => {
    expect(compactRatio(800_000, 1_000_000, '20%')).toBeCloseTo(1, 5)
  })

  it('无效百分比字符串不会被当作合法 buffer', () => {
    expect(compactRatio(850_000, 1_000_000, '20')).toBeCloseTo(1, 5)
    expect(compactRatio(850_000, 1_000_000, 'abc')).toBeCloseTo(1, 5)
  })

  it('窗口未知时返回 null（不能当成 0 上色）', () => {
    expect(compactRatio(1000, 0)).toBeNull()
    expect(compactRatio(1000, -1)).toBeNull()
    expect(compactRatio(1000, Number.NaN, '20%')).toBeNull()
  })

  it('复现「显示 60% 其实已到触发线」的口径错位场景', () => {
    const wrongWindow = 1_000_000
    const realWindow = effectiveContextWindow({ contextLimit: 1_000_000, inputLimit: 262_144 })
    expect(realWindow).toBe(262_144)
    expect((262_144 / wrongWindow) * 100).toBeLessThan(30)
    expect(compactRatio(262_144, realWindow)).toBeGreaterThan(1)
  })
})

describe('compactionBufferForThreshold', () => {
  it('把触发线换算成 buffer token 数', () => {
    expect(compactionBufferForThreshold(1_000_000, 512_000)).toBe(488_000)
    expect(compactionBufferForThreshold(1_000_000, 256_000)).toBe(744_000)
    expect(compactionBufferForThreshold(1_000_000, 1_000_000)).toBe(0)
  })

  it('非法触发线返回 null', () => {
    expect(compactionBufferForThreshold(0, 256_000)).toBeNull()
    expect(compactionBufferForThreshold(1_000_000, 0)).toBeNull()
    expect(compactionBufferForThreshold(1_000_000, 1_000_001)).toBeNull()
    expect(compactionBufferForThreshold(1_000_000, Number.NaN)).toBeNull()
  })

  it('预设值包含 256K 与 512K', () => {
    expect(COMPACTION_THRESHOLD_PRESETS).toContain(256_000)
    expect(COMPACTION_THRESHOLD_PRESETS).toContain(512_000)
  })
})

describe('compactionBufferForFill', () => {
  it('触发线占窗口比例换算成预留百分比 buffer', () => {
    expect(compactionBufferForFill(1_000_000, 75)).toBe('25%')
    expect(compactionBufferForFill(1_000_000, 80)).toBe('20%')
    expect(compactionBufferForFill(1_000_000, 74.96)).toBe('25%')
    expect(compactionBufferForFill(1_000_000, 12.34)).toBe('87.7%')
  })

  it('写入后 ceiling 落在触发线上', () => {
    const buffer = compactionBufferForFill(1_000_000, 80)
    expect(buffer).toBe('20%')
    expect(autoCompactCeiling(1_000_000, buffer)).toBe(800_000)
  })

  it('越界或非法返回 null', () => {
    expect(compactionBufferForFill(1_000_000, 0)).toBeNull()
    expect(compactionBufferForFill(1_000_000, 100)).toBeNull()
    expect(compactionBufferForFill(1_000_000, 120)).toBeNull()
    expect(compactionBufferForFill(1_000_000, Number.NaN)).toBeNull()
    expect(compactionBufferForFill(0, 50)).toBeNull()
  })
})

describe('resolveCompactionThreshold', () => {
  it('未设置时按默认预留给出 85% 触发线', () => {
    expect(resolveCompactionThreshold(1_000_000)).toEqual({
      window: 1_000_000,
      ceiling: 850_000,
      reserve: 150_000,
      custom: false,
    })
  })

  it('token buffer 让触发线前移（数值越大触发越早）', () => {
    expect(resolveCompactionThreshold(1_000_000, 256_000)).toEqual({
      window: 1_000_000,
      ceiling: 744_000,
      reserve: 256_000,
      custom: true,
    })
    expect(compactionThresholdPercent(resolveCompactionThreshold(1_000_000, 256_000))).toBe(74.4)
    expect(compactionThresholdPercent(resolveCompactionThreshold(1_000_000, 744_000))).toBe(25.6)
  })

  it('百分比 buffer 表示预留，触发线是补集', () => {
    expect(compactionThresholdPercent(resolveCompactionThreshold(1_000_000, '20%'))).toBe(80)
    expect(compactionThresholdPercent(resolveCompactionThreshold(1_000_000, '12.5%'))).toBe(87.5)
  })

  it('超窗口的 buffer 被忽略，回落到默认', () => {
    expect(resolveCompactionThreshold(1_000_000, 1_000_000)?.ceiling).toBe(850_000)
  })

  it('窗口未知返回 null', () => {
    expect(resolveCompactionThreshold(0, 256_000)).toBeNull()
    expect(compactionThresholdPercent(null)).toBe(0)
  })
})

describe('mcode compaction threshold', () => {
  it('matches mcode built-in trigger formula and caps by output budget', () => {
    // 200k window / 32k output: outputReserve 32k -> 95% of 168k = 159.6k
    expect(mcodeBuiltInAutoCompactCeiling(200_000, 32_000)).toBe(159_600)
    // output > window/4 is capped at 25%
    expect(mcodeBuiltInAutoCompactCeiling(200_000, 128_000)).toBe(142_500)
    // missing output: providerInputLimit caps at window - reserveTokens (16k)
    expect(mcodeBuiltInAutoCompactCeiling(200_000, 0)).toBe(183_616)
  })

  it('lets configured trigger only move compaction earlier', () => {
    const earlier = resolveMcodeCompactionThreshold(200_000, 32_000, 0.7)
    expect(earlier).toMatchObject({ ceiling: 140_000, reserve: 60_000, custom: true })
    const later = resolveMcodeCompactionThreshold(200_000, 32_000, 0.95)
    expect(later).toMatchObject({ ceiling: 159_600, custom: true })
    expect(resolveMcodeCompactionThreshold(200_000, 32_000, 300_000)?.ceiling).toBe(159_600)
  })
})

