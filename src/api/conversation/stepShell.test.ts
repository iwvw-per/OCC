import { describe, expect, it } from 'vitest'
import { estimateStepBytes, shouldUseStepShell, trimStepToShell, trimStepsToShell } from './stepShell'
import type { AssistantStep, CanonicalToolCallPart } from './canonical'

function tool(overrides: Partial<CanonicalToolCallPart> = {}): CanonicalToolCallPart {
  return {
    type: 'tool',
    id: 't1',
    callId: 'c1',
    nameRaw: 'edit',
    kind: 'edit',
    status: 'completed',
    input: { filePath: 'a.ts', content: 'x'.repeat(5000) },
    result: {
      text: 'y'.repeat(10_000),
      diff: 'd'.repeat(4000),
      exitCode: 0,
      files: [{ path: 'a.ts', additions: 10, deletions: 2 }],
      timing: { durationMs: 123 },
      rawDetails: { huge: 'z'.repeat(5000) },
    },
    ...overrides,
  }
}

function step(parts: AssistantStep['parts']): AssistantStep {
  return { id: 'a1', turnId: 't1', ordinal: 0, outcome: 'tool-calls', time: { created: 1, completed: 2 }, parts }
}

describe('stepShell 两级裁剪', () => {
  it('shouldUseStepShell 按 processBytes/stepCount 阈值判定', () => {
    expect(shouldUseStepShell({ processBytes: 1_000_001, stepCount: 1, toolCount: 0 })).toBe(true)
    expect(shouldUseStepShell({ processBytes: 100, stepCount: 151, toolCount: 0 })).toBe(true)
    expect(shouldUseStepShell({ processBytes: 100, stepCount: 10, toolCount: 0 })).toBe(false)
    expect(shouldUseStepShell(undefined)).toBe(false)
  })

  it('裁剪后移除工具输出/diff/rawDetails，截断大 input 与超长 reasoning，保留元信息', () => {
    const original = step([
      { type: 'reasoning', id: 'r1', text: 'r'.repeat(1200) },
      tool(),
    ])
    const result = trimStepToShell(original)
    const reasoning = result.step.parts[0]!
    expect(reasoning.type === 'reasoning' && reasoning.text.length).toBe(401)
    expect(result.trimmed.reasoningTrimmedChars).toBe(800)
    const trimmedTool = result.step.parts[1]!
    expect(trimmedTool.type).toBe('tool')
    if (trimmedTool.type === 'tool') {
      expect(trimmedTool.result.text).toBeUndefined()
      expect(trimmedTool.result.diff).toBeUndefined()
      expect(trimmedTool.result.rawDetails).toBeUndefined()
      expect(trimmedTool.result.exitCode).toBe(0)
      expect(trimmedTool.result.files).toEqual([{ path: 'a.ts', additions: 10, deletions: 2 }])
      expect(trimmedTool.result.timing).toEqual({ durationMs: 123 })
      expect(trimmedTool.input).toMatchObject({ __shellTruncated: true, originalBytes: expect.any(Number) })
      expect(Array.isArray((trimmedTool.input as { keys?: unknown }).keys)).toBe(true)
    }
    expect(result.trimmed.outputRemovedChars).toBe(10_000)
    expect(result.trimmed.diffRemovedChars).toBe(4000)
    expect(result.trimmed.inputTruncatedParts).toBe(1)
    expect(result.trimmed.rawDetailsRemoved).toBe(1)
    expect(result.estimatedBytesAfter).toBeLessThan(result.estimatedBytesBefore)
    expect(estimateStepBytes(result.step)).toBe(result.estimatedBytesAfter)
  })

  it('小 input 保持原样；递归裁剪 PTC children', () => {
    const small = tool({ id: 's1', input: { filePath: 'b.ts' }, result: {} })
    const parent = tool({
      id: 'parent',
      kind: 'code',
      nameRaw: 'run_code',
      children: [tool({ id: 'child', result: { text: 'z'.repeat(5000), rawDetails: { x: 1 } }, input: { filePath: 'c.ts' } })],
      result: { text: '', exitCode: 0 },
    })
    const result = trimStepsToShell([step([small, parent])])
    const [smallOut, parentOut] = result.steps[0]!.parts
    expect(smallOut?.type === 'tool' && smallOut.input).toEqual({ filePath: 'b.ts' })
    const child = parentOut?.type === 'tool' ? parentOut.children?.[0] : undefined
    expect(child?.result.text).toBeUndefined()
    expect(child?.result.rawDetails).toBeUndefined()
    expect(child?.input).toEqual({ filePath: 'c.ts' })
    expect(result.trimmed.outputRemovedChars).toBe(5000)
    expect(result.estimatedBytesAfter).toBeLessThan(result.estimatedBytesBefore)
  })

  it('保留 commentary/final 文本不被裁剪', () => {
    const result = trimStepToShell(
      step([
        { type: 'text', id: 'c1', text: '过程说明', kind: 'commentary' },
        { type: 'text', id: 'f1', text: '最终回答', kind: 'final' },
      ]),
    )
    expect(result.step.parts.map(p => (p.type === 'text' ? p.text : ''))).toEqual(['过程说明', '最终回答'])
    expect(result.trimmed.reasoningTrimmedChars).toBe(0)
  })
})
