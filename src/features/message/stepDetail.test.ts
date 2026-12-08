import { describe, expect, it } from 'vitest'
import type { Content, ReasoningContent, TextContent, ToolContent } from '../../types/message'
import {
  cloneStepDetail,
  DEFAULT_STEP_DETAIL,
  matchStepDetailPreset,
  normalizeStepDetail,
  placeContentPart,
  STEP_DETAIL_PRESETS,
  type StepDetail,
} from './stepDetail'

function presetById(id: (typeof STEP_DETAIL_PRESETS)[number]['id']): StepDetail {
  return STEP_DETAIL_PRESETS.find(p => p.id === id)!.value
}

function makeTool(
  tool: string,
  status: ToolContent['state']['status'] = 'completed',
  input: Record<string, unknown> = {},
): ToolContent {
  return {
    type: 'tool',
    id: `t-${tool}`,
    callID: `call-${tool}`,
    sessionID: 'ses-1',
    messageID: 'msg-1',
    tool,
    state: { status, input },
  }
}

function makeText(text: string): TextContent {
  return {
    type: 'text',
    id: 'txt-1',
    sessionID: 'ses-1',
    messageID: 'msg-1',
    text,
  }
}

function makeReasoning(text = 'thinking...'): ReasoningContent {
  return {
    type: 'reasoning',
    id: 'r-1',
    sessionID: 'ses-1',
    messageID: 'msg-1',
    text,
    time: { start: 1 },
  }
}

describe('stepDetail presets and normalization', () => {
  it('matches every built-in preset and returns null for custom changes', () => {
    for (const preset of STEP_DETAIL_PRESETS) {
      expect(matchStepDetailPreset(preset.value)).toBe(preset.id)
    }
    const custom = cloneStepDetail(DEFAULT_STEP_DETAIL)
    custom.shell = { placement: 'grouped', details: 'collapsed' }
    expect(matchStepDetailPreset(custom)).toBeNull()
  })

  it('ignores details field when placement is hidden', () => {
    const minimal = cloneStepDetail(presetById('minimal'))
    minimal.thinking.details = 'expanded'
    expect(matchStepDetailPreset(minimal)).toBe('minimal')
  })

  it('normalizes malformed and partial values safely', () => {
    expect(normalizeStepDetail(null)).toEqual(DEFAULT_STEP_DETAIL)
    expect(normalizeStepDetail('invalid')).toEqual(DEFAULT_STEP_DETAIL)
    const normalized = normalizeStepDetail({
      shell: { placement: 'separate', details: 'bogus' },
      tools: { placement: 'invalid' },
      subagents: { placement: 'grouped' },
    })
    expect(normalized.shell).toEqual({ placement: 'separate', details: 'collapsed' })
    expect(normalized.tools).toEqual({ placement: 'separate' })
    expect(normalized.subagents).toEqual({ placement: 'grouped' })
  })
})

describe('placeContentPart', () => {
  it('places compact defaults into single-layer separate/read/file/subagent/commentary buckets', () => {
    const compact = presetById('compact')

    expect(placeContentPart(makeReasoning(), compact, { isCommentary: false })).toEqual({
      category: 'thinking',
      bucket: 'part',
      defaultExpanded: false,
    })
    expect(placeContentPart(makeTool('read', 'completed', { path: 'src/a.ts' }), compact, { isCommentary: false })).toEqual({
      category: 'tools',
      bucket: 'read',
      defaultExpanded: false,
    })
    expect(placeContentPart(makeTool('bash', 'completed', { command: 'ls' }), compact, { isCommentary: false })).toEqual({
      category: 'shell',
      bucket: 'part',
      defaultExpanded: false,
    })
    expect(placeContentPart(makeTool('edit', 'completed', { path: 'src/a.ts' }), compact, { isCommentary: false })).toEqual({
      category: 'edit',
      bucket: 'file',
      defaultExpanded: false,
    })
    expect(placeContentPart(makeTool('task', 'completed'), compact, { isCommentary: false })).toEqual({
      category: 'subagents',
      bucket: 'subagent',
      defaultExpanded: false,
    })
    expect(placeContentPart(makeText('intermediate note'), compact, { isCommentary: true })).toEqual({
      category: 'commentary',
      bucket: 'part',
    })
    expect(placeContentPart(makeText('final reply'), compact, { isCommentary: false })).toEqual({
      bucket: 'part',
    })
  })

  it('places separate tools into read/file/part buckets under everything preset', () => {
    const everything = presetById('everything')

    expect(
      placeContentPart(makeTool('read', 'completed', { path: 'src/a.ts' }), everything, { isCommentary: false }).bucket,
    ).toBe('read')
    expect(
      placeContentPart(makeTool('read', 'completed', { path: 'screenshot.png' }), everything, { isCommentary: false })
        .bucket,
    ).toBe('part')
    expect(
      placeContentPart(makeTool('edit', 'completed', { path: 'src/a.ts' }), everything, { isCommentary: false }),
    ).toEqual({
      category: 'edit',
      bucket: 'file',
      defaultExpanded: true,
    })
    expect(placeContentPart(makeTool('grep'), everything, { isCommentary: false })).toEqual({
      category: 'tools',
      bucket: 'part',
      defaultExpanded: false,
    })
    expect(placeContentPart(makeReasoning(), everything, { isCommentary: false })).toEqual({
      category: 'thinking',
      bucket: 'part',
      defaultExpanded: true,
    })
  })

  it('always hides todowrite regardless of preset', () => {
    const everything = presetById('everything')
    expect(placeContentPart(makeTool('todowrite'), everything, { isCommentary: false }).bucket).toBe('hidden')
  })

  it('breaks out failed tools and pending interactions even in minimal/grouped presets', () => {
    const minimal = presetById('minimal')
    const compact = presetById('compact')

    const failedShell = makeTool('bash', 'error', { command: 'npm test' })
    expect(placeContentPart(failedShell as Content, minimal, { isCommentary: false })).toEqual({
      category: 'shell',
      bucket: 'part',
      defaultExpanded: true,
      elevated: true,
    })

    const groupedShell = cloneStepDetail(compact)
    groupedShell.shell.placement = 'grouped'
    const failedGrouped = placeContentPart(failedShell as Content, groupedShell, { isCommentary: false })
    expect(failedGrouped.bucket).toBe('part')
    expect(failedGrouped.elevated).toBe(true)

    const pendingEdit = makeTool('edit', 'pending', { path: 'src/a.ts' })
    expect(
      placeContentPart(pendingEdit as Content, minimal, { isCommentary: false, hasPendingInteraction: true }),
    ).toEqual({
      category: 'edit',
      bucket: 'part',
      defaultExpanded: true,
      elevated: true,
    })
  })
})
