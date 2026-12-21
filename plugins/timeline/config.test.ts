import { describe, expect, it } from 'vitest'
import { CONFIG_LIMITS, DEFAULT_CONFIG, normalizeConfig, validateConfig } from './config.ts'
import { CONFIG_STORAGE_KEY, readConfig, writeConfig } from './storage.ts'

function memoryStorage(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial))
  return {
    store,
    async get(key: string) {
      return store.get(key)
    },
    async set(key: string, value: unknown) {
      store.set(key, value)
    },
    async remove(key: string) {
      store.delete(key)
    },
  }
}

describe('normalizeConfig', () => {
  it('空值回落到默认配置', () => {
    expect(normalizeConfig(undefined)).toEqual(DEFAULT_CONFIG)
    expect(normalizeConfig('nope')).toEqual(DEFAULT_CONFIG)
  })

  // 逐字段回落而不是整份丢弃:旧版本配置缺新字段时,用户已改过的项不该被一并重置。
  it('只回落非法字段,保留合法字段', () => {
    const result = normalizeConfig({
      language: 'zh',
      progressDecimals: 9,
      segmentedProgress: false,
      reminderIterations: -1,
      taskPrompt: '自定义提示',
    })
    expect(result.language).toBe('zh')
    expect(result.progressDecimals).toBe(DEFAULT_CONFIG.progressDecimals)
    expect(result.segmentedProgress).toBe(false)
    expect(result.reminderIterations).toBe(DEFAULT_CONFIG.reminderIterations)
    expect(result.taskPrompt).toBe('自定义提示')
  })

  it('超长提示词回落', () => {
    const result = normalizeConfig({ taskPrompt: 'x'.repeat(CONFIG_LIMITS.promptLength + 1) })
    expect(result.taskPrompt).toBe(DEFAULT_CONFIG.taskPrompt)
  })

  it('提醒间隔 0 是合法值(表示关闭)', () => {
    expect(normalizeConfig({ reminderIterations: 0 }).reminderIterations).toBe(0)
  })

  // 层级是「覆盖范围逐级变大」的语义,乱序或重复会让上层报告先于下层失效。
  it('层级时长只保留合法且严格递增的前 5 项', () => {
    const result = normalizeConfig({
      reportPeriods: [60 * 60_000, 15 * 60_000, 4 * 60 * 60_000, 8 * 60 * 60_000, 12 * 60 * 60_000, 24 * 60 * 60_000],
    })
    expect(result.reportPeriods).toEqual([60 * 60_000, 4 * 60 * 60_000, 8 * 60 * 60_000, 12 * 60 * 60_000, 24 * 60 * 60_000])
  })

  it('层级全非法时回落到默认层级', () => {
    const result = normalizeConfig({ reportPeriods: [0, -1, 'x'] })
    expect(result.reportPeriods).toEqual(DEFAULT_CONFIG.reportPeriods)
  })

  it('层级提示词按层数截断', () => {
    const result = normalizeConfig({ levelPrompts: ['a', 'b', 'c', 'd', 'e', 'f'] })
    expect(result.levelPrompts).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('validateConfig', () => {
  it('默认配置合法', () => {
    expect(validateConfig(DEFAULT_CONFIG)).toBeNull()
  })

  it('提醒间隔越界被拒', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, reminderIterations: -1 })).toMatch(/reminderIterations/)
    expect(validateConfig({ ...DEFAULT_CONFIG, reminderIterations: CONFIG_LIMITS.reminderMax + 1 })).toMatch(
      /reminderIterations/,
    )
    expect(validateConfig({ ...DEFAULT_CONFIG, reminderIterations: 1.5 })).toMatch(/reminderIterations/)
  })

  it('超长提示词被拒', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, taskPrompt: 'x'.repeat(CONFIG_LIMITS.promptLength + 1) })).toMatch(
      /taskPrompt/,
    )
  })

  it('层级时长必须严格递增', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, reportPeriods: [60 * 60_000, 15 * 60_000] })).toMatch(/increase/)
    expect(validateConfig({ ...DEFAULT_CONFIG, reportPeriods: [60 * 60_000, 60 * 60_000] })).toMatch(/increase/)
  })

  it('层级数量与范围受限', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, reportPeriods: [] })).toMatch(/at least one/)
    expect(
      validateConfig({ ...DEFAULT_CONFIG, reportPeriods: [1, 2, 3, 4, 5, 6].map(minute => minute * 60_000) }),
    ).toMatch(/at most/)
    expect(validateConfig({ ...DEFAULT_CONFIG, reportPeriods: [1000] })).toMatch(/between 1 minute/)
  })
})

describe('配置读写在 storage 里往返', () => {
  it('未写入时返回默认配置', async () => {
    const storage = memoryStorage()
    expect(await readConfig(storage)).toEqual(DEFAULT_CONFIG)
  })

  it('写入后能读回', async () => {
    const storage = memoryStorage()
    const next = { ...DEFAULT_CONFIG, language: 'zh' as const, reminderIterations: 3 }
    await writeConfig(storage, next)
    expect(storage.store.get(CONFIG_STORAGE_KEY)).toEqual(next)
    expect(await readConfig(storage)).toEqual(next)
  })

  it('非法配置拒绝写入', async () => {
    const storage = memoryStorage()
    await expect(writeConfig(storage, { ...DEFAULT_CONFIG, reminderIterations: -5 })).rejects.toThrow(
      /reminderIterations/,
    )
    expect(storage.store.has(CONFIG_STORAGE_KEY)).toBe(false)
  })

  it('存储损坏时回落到默认值而不是抛错', async () => {
    const storage = {
      async get() {
        throw new Error('boom')
      },
      async set() {},
      async remove() {},
    }
    expect(await readConfig(storage)).toEqual(DEFAULT_CONFIG)
  })
})
