import { describe, expect, it } from 'vitest'
import type { Content, Message, ToolContent } from '../../types/message'
import { cloneStepDetail, STEP_DETAIL_PRESETS, type StepDetail } from './stepDetail'
import { projectTurnSteps } from './turnStepsProjection'

function preset(id: (typeof STEP_DETAIL_PRESETS)[number]['id']): StepDetail {
  return STEP_DETAIL_PRESETS.find(p => p.id === id)!.value
}

function makeAssistant(
  id: string,
  content: Content[],
  opts: {
    finish?: string
    isStreaming?: boolean
    completed?: number
    error?: Message['info'] extends infer _ ? { name: 'UnknownError'; data: { message: string } } : never
    aborted?: boolean
  } = {},
): Message {
  return {
    info: {
      id,
      sessionID: 'ses-1',
      role: 'assistant',
      time: { created: 1000, ...(opts.completed ? { completed: opts.completed } : {}) },
      parentID: 'user-1',
      modelID: 'claude-3-7',
      providerID: 'anthropic',
      mode: 'build',
      agent: 'build',
      path: { cwd: '/repo', root: '/repo' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: opts.finish ?? 'tool-calls',
      ...(opts.aborted
        ? { error: { name: 'MessageAbortedError', data: { message: 'aborted' } } }
        : opts.error
          ? { error: opts.error }
          : {}),
    },
    content,
    isStreaming: opts.isStreaming,
  }
}

function makeTool(
  msgId: string,
  id: string,
  tool: string,
  status: ToolContent['state']['status'] = 'completed',
  input: Record<string, unknown> = {},
): ToolContent {
  return {
    type: 'tool',
    id,
    callID: `call-${id}`,
    sessionID: 'ses-1',
    messageID: msgId,
    tool,
    state: { status, input },
  }
}

describe('projectTurnSteps', () => {
  it('coalesces consecutive grouped steps across messages while keeping commentary visible', () => {
    const groupedDetail = cloneStepDetail(preset('compact'))
    groupedDetail.thinking.placement = 'grouped'
    groupedDetail.tools.placement = 'grouped'
    groupedDetail.shell.placement = 'grouped'
    groupedDetail.edit.placement = 'grouped'

    const a1 = makeAssistant('a1', [
      { type: 'reasoning', id: 'r1', sessionID: 'ses-1', messageID: 'a1', text: 'first thought', time: { start: 1, end: 2 } },
      { type: 'text', id: 'txt1', sessionID: 'ses-1', messageID: 'a1', text: 'Let me inspect the codebase first.' },
      makeTool('a1', 't1', 'read', 'completed', { path: 'src/a.ts' }),
    ], { completed: 1010 })
    const a2 = makeAssistant('a2', [
      makeTool('a2', 't2', 'grep', 'completed', { pattern: 'foo' }),
      { type: 'text', id: 'txt2', sessionID: 'ses-1', messageID: 'a2', text: 'Found it. Updating now.' },
      makeTool('a2', 't3', 'edit', 'completed', { path: 'src/a.ts' }),
    ], { completed: 1020 })
    const a3 = makeAssistant('a3', [
      { type: 'text', id: 'txt3', sessionID: 'ses-1', messageID: 'a3', text: 'All done and verified.' },
    ], { finish: 'stop', completed: 1030 })

    const { blocks, hasHiddenActivity } = projectTurnSteps({
      assistants: [a1, a2, a3],
      stepDetail: groupedDetail,
      finalMessageIds: new Set(['a3']),
      isTurnActive: false,
    })

    expect(hasHiddenActivity).toBe(false)
    expect(blocks.map(b => b.kind)).toEqual([
      'context-group',
      'commentary',
      'context-group',
      'commentary',
      'context-group',
      'final-text',
    ])

    // a1.t1 (read) + a2.t2 (grep) coalesced across message boundary!
    const middleContext = blocks[2]
    expect(middleContext.kind).toBe('context-group')
    if (middleContext.kind === 'context-group') {
      expect(middleContext.items.map(item => (item.kind === 'tool' ? item.part.id : item.kind))).toEqual(['t1', 't2'])
    }

    const finalBlock = blocks[5]
    expect(finalBlock.kind).toBe('final-text')
    if (finalBlock.kind === 'final-text') {
      expect(finalBlock.isLatestFinal).toBe(true)
      expect(finalBlock.part.text).toBe('All done and verified.')
    }
  })

  it('excludes final-text when excludeFinalText is true for ProcessShellNode inner steps', () => {
    const a1 = makeAssistant('a1', [
      makeTool('a1', 't1', 'read', 'completed', { path: 'src/a.ts' }),
      { type: 'text', id: 'txt1', sessionID: 'ses-1', messageID: 'a1', text: 'Checking files...' },
    ], { completed: 1010 })
    const a2 = makeAssistant('a2', [
      makeTool('a2', 't2', 'edit', 'completed', { path: 'src/a.ts' }),
      { type: 'text', id: 'txt2', sessionID: 'ses-1', messageID: 'a2', text: 'Final summary outside.' },
    ], { finish: 'stop', completed: 1030 })

    const { blocks, hasHiddenActivity } = projectTurnSteps({
      assistants: [a1, a2],
      stepDetail: preset('compact'),
      finalMessageIds: new Set(['a2']),
      isTurnActive: false,
      excludeFinalText: true,
    })

    expect(hasHiddenActivity).toBe(false)
    expect(blocks.map(b => b.kind)).toEqual(['read-group', 'commentary', 'file-group'])
  })

  it('keeps subagents standalone and coalesces plain read / file groups in everything preset', () => {
    const a1 = makeAssistant('a1', [
      makeTool('a1', 't1', 'read', 'completed', { path: 'src/a.ts' }),
      makeTool('a1', 't2', 'read', 'completed', { path: 'src/b.ts' }),
      makeTool('a1', 't3', 'task', 'completed', { description: 'audit module' }),
      makeTool('a1', 't4', 'edit', 'completed', { path: 'src/a.ts' }),
      makeTool('a1', 't5', 'write', 'completed', { path: 'src/c.ts' }),
    ], { completed: 1050 })

    const { blocks } = projectTurnSteps({
      assistants: [a1],
      stepDetail: preset('everything'),
      finalMessageIds: new Set(),
      isTurnActive: false,
    })

    expect(blocks.map(b => b.kind)).toEqual(['read-group', 'subagent', 'file-group', 'file-group'])
    if (blocks[0].kind === 'read-group') expect(blocks[0].parts.map(p => p.id)).toEqual(['t1', 't2'])
    if (blocks[2].kind === 'file-group') {
      expect(blocks[2].parts.map(p => p.id)).toEqual(['t4'])
      expect(blocks[2].defaultExpanded).toBe(true)
    }
    if (blocks[3].kind === 'file-group') {
      expect(blocks[3].parts.map(p => p.id)).toEqual(['t5'])
      expect(blocks[3].defaultExpanded).toBe(true)
    }
  })

  it('coalesces only consecutive edits to the same file', () => {
    const a1 = makeAssistant(
      'a1',
      [
        makeTool('a1', 't1', 'edit', 'completed', { filePath: 'src/a.ts' }),
        makeTool('a1', 't2', 'edit', 'completed', { filePath: 'src/a.ts' }),
        makeTool('a1', 't3', 'edit', 'completed', { filePath: 'src/b.ts' }),
        makeTool('a1', 't4', 'write', 'completed', { filePath: 'src/a.ts' }),
      ],
      { completed: 1050 },
    )

    const { blocks } = projectTurnSteps({
      assistants: [a1],
      stepDetail: preset('compact'),
      finalMessageIds: new Set(),
      isTurnActive: false,
    })

    expect(blocks.map(b => b.kind)).toEqual(['file-group', 'file-group', 'file-group'])
    if (blocks[0].kind === 'file-group') {
      expect(blocks[0].parts.map(p => p.id)).toEqual(['t1', 't2'])
    }
    if (blocks[1].kind === 'file-group') {
      expect(blocks[1].parts.map(p => p.id)).toEqual(['t3'])
    }
    if (blocks[2].kind === 'file-group') {
      expect(blocks[2].parts.map(p => p.id)).toEqual(['t4'])
    }
  })

  it('folds failed tools with normal placement rules in minimal and compact presets', () => {
    const a1 = makeAssistant('a1', [
      makeTool('a1', 't1', 'read', 'completed', { path: 'src/a.ts' }),
      makeTool('a1', 't2', 'bash', 'error', { command: 'npm test' }),
    ], { completed: 1050 })
    const a2 = makeAssistant('a2', [
      { type: 'text', id: 'txt1', sessionID: 'ses-1', messageID: 'a2', text: 'Tests failed.' },
    ], { finish: 'stop', completed: 1060 })

    const minimalResult = projectTurnSteps({
      assistants: [a1, a2],
      stepDetail: preset('minimal'),
      finalMessageIds: new Set(['a2']),
      isTurnActive: false,
    })

    expect(minimalResult.hasHiddenActivity).toBe(true)
    expect(minimalResult.blocks.map(b => b.kind)).toEqual(['final-text'])

    const compactResult = projectTurnSteps({
      assistants: [a1, a2],
      stepDetail: preset('compact'),
      finalMessageIds: new Set(['a2']),
      isTurnActive: false,
    })

    expect(compactResult.blocks.map(b => b.kind)).toEqual(['read-group', 'tool', 'final-text'])
    if (compactResult.blocks[1].kind === 'tool') {
      expect(compactResult.blocks[1].elevated).toBeUndefined()
      expect(compactResult.blocks[1].defaultExpanded).toBe(false)
    }

    const groupedDetail = {
      ...preset('compact'),
      tools: { placement: 'grouped' as const },
      shell: { placement: 'grouped' as const, details: 'collapsed' as const },
    }
    const groupedResult = projectTurnSteps({
      assistants: [a1, a2],
      stepDetail: groupedDetail,
      finalMessageIds: new Set(['a2']),
      isTurnActive: false,
    })

    expect(groupedResult.blocks.map(b => b.kind)).toEqual(['context-group', 'final-text'])
    if (groupedResult.blocks[0].kind === 'context-group') {
      expect(groupedResult.blocks[0].items.map(i => i.part.id)).toEqual(['t1', 't2'])
    }
  })

  it('marks only the last settled final-text as isLatestFinal in multi-stop turns', () => {
    const a1 = makeAssistant('a1', [
      { type: 'text', id: 'txt1', sessionID: 'ses-1', messageID: 'a1', text: 'First milestone ready.' },
    ], { finish: 'stop', completed: 1010 })
    const a2 = makeAssistant('a2', [
      { type: 'text', id: 'txt2', sessionID: 'ses-1', messageID: 'a2', text: 'Second milestone ready.' },
    ], { finish: 'stop', completed: 1020 })

    const { blocks } = projectTurnSteps({
      assistants: [a1, a2],
      stepDetail: preset('compact'),
      finalMessageIds: new Set(['a1', 'a2']),
      isTurnActive: false,
    })

    expect(blocks).toHaveLength(2)
    expect(blocks[0].kind === 'final-text' && blocks[0].isLatestFinal).toBe(false)
    expect(blocks[1].kind === 'final-text' && blocks[1].isLatestFinal).toBe(true)
  })
})
