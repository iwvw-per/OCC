import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  patchMcodeRuntimeConfigYaml,
  readMcodeRuntimeConfigYaml,
  resolveEffectiveSubagentLimit,
  resolveMcodeConfigPath,
} from './lib/mcode-runtime-config.mjs'

describe('mcode runtime config yaml', () => {
  it('reads defaults when keys are absent', () => {
    expect(readMcodeRuntimeConfigYaml('model: x\n')).toEqual({
      subagentMaxConcurrentPerSession: null,
      compactionTriggerAt: null,
    })
    expect(resolveEffectiveSubagentLimit({ subagentMaxConcurrentPerSession: null })).toBe(4)
  })

  it('reads existing values and tolerates comments', () => {
    const text = [
      'subagent:',
      '  # keep me',
      '  maxConcurrentPerSession: 6 # custom',
      'contextManagement:',
      '  compactionTriggerAt: 0.8',
      '',
    ].join('\n')
    expect(readMcodeRuntimeConfigYaml(text)).toEqual({
      subagentMaxConcurrentPerSession: 6,
      compactionTriggerAt: 0.8,
    })
  })

  it('updates existing values in place, preserving comments and other fields', () => {
    const text = [
      '# top comment',
      'provider:',
      '  minimax:',
      '    apiKey: secret',
      'subagent:',
      '  maxConcurrentPerSession: 4 # old',
      'other: true',
      '',
    ].join('\n')
    const result = patchMcodeRuntimeConfigYaml(text, { subagentMaxConcurrentPerSession: 8 })
    expect(result.changed).toBe(true)
    expect(result.text).toContain('# top comment')
    expect(result.text).toContain('apiKey: secret')
    expect(result.text).toContain('maxConcurrentPerSession: 8')
    expect(result.text).not.toContain('maxConcurrentPerSession: 4')
    expect(result.text).toContain('other: true')
    expect(readMcodeRuntimeConfigYaml(result.text).subagentMaxConcurrentPerSession).toBe(8)
  })

  it('creates sections and removes keys when set to null', () => {
    const base = 'provider:\n  minimax: {}\n'
    const added = patchMcodeRuntimeConfigYaml(base, {
      subagentMaxConcurrentPerSession: 2,
      compactionTriggerAt: 0.75,
    })
    expect(added.text).toContain('subagent:\n  maxConcurrentPerSession: 2')
    expect(added.text).toContain('contextManagement:\n  compactionTriggerAt: 0.75')
    expect(readMcodeRuntimeConfigYaml(added.text)).toEqual({
      subagentMaxConcurrentPerSession: 2,
      compactionTriggerAt: 0.75,
    })

    const removed = patchMcodeRuntimeConfigYaml(added.text, { subagentMaxConcurrentPerSession: null })
    expect(removed.text).not.toContain('maxConcurrentPerSession')
    expect(readMcodeRuntimeConfigYaml(removed.text).subagentMaxConcurrentPerSession).toBeNull()
  })

  it('validates values', () => {
    expect(() => patchMcodeRuntimeConfigYaml('', { subagentMaxConcurrentPerSession: 0 })).toThrow(
      'positive integer',
    )
    expect(() => patchMcodeRuntimeConfigYaml('', { subagentMaxConcurrentPerSession: 1.5 })).toThrow(
      'positive integer',
    )
    expect(() => patchMcodeRuntimeConfigYaml('', { compactionTriggerAt: 1.5 })).toThrow(
      'ratio in (0, 1]',
    )
    expect(patchMcodeRuntimeConfigYaml('', { compactionTriggerAt: 120000 }).changed).toBe(true)
  })

  it('resolves config path using data dir or profile default', () => {
    expect(resolveMcodeConfigPath({ env: { MINIMAX_DATA_DIR: '/data/mc' }, homeDir: '/home/u' })).toBe(
      path.join('/data/mc', 'config.yaml'),
    )
    expect(resolveMcodeConfigPath({ env: { MINIMAX_PROFILE: 'work' }, homeDir: '/home/u' })).toBe(
      path.join('/home/u', '.minimax-work', 'config.yaml'),
    )
    expect(resolveMcodeConfigPath({ env: {}, homeDir: '/home/u' })).toBe(
      path.join('/home/u', '.minimax', 'config.yaml'),
    )
  })
})
