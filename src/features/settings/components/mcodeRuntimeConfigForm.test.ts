import { describe, expect, it } from 'vitest'
import {
  formatCompactionTriggerInput,
  parseCompactionTriggerInput,
  parseSubagentLimitInput,
} from './mcodeRuntimeConfigForm'

describe('mcodeRuntimeConfigForm', () => {
  it('parses subagent concurrency limit', () => {
    expect(parseSubagentLimitInput('')).toBeNull()
    expect(parseSubagentLimitInput(' 6 ')).toBe(6)
    expect(() => parseSubagentLimitInput('0')).toThrow('subagentLimitInvalid')
    expect(() => parseSubagentLimitInput('1.5')).toThrow('subagentLimitInvalid')
    expect(() => parseSubagentLimitInput('abc')).toThrow('subagentLimitInvalid')
  })

  it('parses and formats compaction trigger', () => {
    expect(parseCompactionTriggerInput('')).toBeNull()
    expect(parseCompactionTriggerInput('80%')).toBe(0.8)
    expect(parseCompactionTriggerInput('0.75')).toBe(0.75)
    expect(parseCompactionTriggerInput('300000')).toBe(300000)
    expect(() => parseCompactionTriggerInput('0%')).toThrow('compactionTriggerInvalid')
    expect(() => parseCompactionTriggerInput('101%')).toThrow('compactionTriggerInvalid')
    expect(() => parseCompactionTriggerInput('1.5')).toThrow('compactionTriggerInvalid')
    expect(formatCompactionTriggerInput(0.8)).toBe('80%')
    expect(formatCompactionTriggerInput(0.755)).toBe('75.5%')
    expect(formatCompactionTriggerInput(300000)).toBe('300000')
    expect(formatCompactionTriggerInput(null)).toBe('')
  })
})
