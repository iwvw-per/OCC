import { describe, expect, it } from 'vitest'
import type {
  AssistantStep,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalTurn,
  ConversationSnapshot,
} from '../../../api/conversation/canonical'
import { DEFAULT_STEP_DETAIL, STEP_DETAIL_PRESETS } from '../../message/stepDetail'
import { assembleSnapshot, assembleTurn } from './turnAssembler'
import {
  flattenToolPartsForProjection,
  groupProjectedToolItems,
  projectSnapshotRows,
  projectTurnRows,
} from './stepProjector'

function textPart(id: string, text: string, kind: CanonicalTextPart['kind'] = 'commentary'): CanonicalTextPart {
  return { type: 'text', id, text, kind }
}

function reasoningPart(id: string, text: string) {
  return { type: 'reasoning' as const, id, text }
}

function toolPart(overrides: Partial<CanonicalToolCallPart> = {}): CanonicalToolCallPart {
  return {
    type: 'tool',
    id: 'tool-1',
    callId: 'call-1',
    nameRaw: 'bash',
    kind: 'shell',
    status: 'completed',
    input: {},
    result: {},
    ...overrides,
  }
}

function step(
  id: string,
  outcome: AssistantStep['outcome'],
  parts: AssistantStep['parts'],
  overrides: Partial<AssistantStep> = {},
): AssistantStep {
  return {
    id,
    turnId: 'turn-1',
    ordinal: 0,
    outcome,
    time: { created: 100, completed: 200 },
    parts,
    ...overrides,
  }
}

function turn(id: string, segments: CanonicalTurn['segments'], extra: Partial<CanonicalTurn> = {}): CanonicalTurn {
  return {
    id,
    ordinal: 0,
    segments,
    outcome: 'succeeded',
    ...extra,
  }
}

function segment(id: string, steps: AssistantStep[], overrides: Partial<CanonicalTurn['segments'][number]> = {}) {
  return {
    id,
    turnId: 'turn-1',
    ordinal: 0,
    trigger: { kind: 'user' as const },
    steps,
    outcome: 'succeeded' as const,
    range: { messageCount: steps.length + 1, firstMessageId: 'u1' },
    ...overrides,
  }
}

const stepDetail = DEFAULT_STEP_DETAIL

describe('TurnAssembler', () => {
  it('最终回复取末尾连续 text 块，过程说明不算 final', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment('seg-1', [
          step('a1', 'tool-calls', [
            textPart('p1', '先检查一下'),
            toolPart({ id: 't1', kind: 'shell', nameRaw: 'bash', result: { text: 'x', files: [{ path: 'a.ts', additions: 2, deletions: 1 }] } }),
          ]),
          step('a2', 'stop', [textPart('p2', '第一段'), textPart('p3', '最终结论', 'final')], {
            time: { created: 300, completed: 400 },
          }),
        ]),
      ]),
    )
    expect(resolved.finalAnswers.map(a => a.text)).toEqual(['第一段最终结论'])
    expect(resolved.outcome).toBe('succeeded')
    expect(resolved.steps.map(s => s.id)).toEqual(['a1', 'a2'])
    expect(resolved.changedFiles).toEqual([{ path: 'a.ts', additions: 2, deletions: 1 }])
    expect(resolved.time).toEqual({ startedAt: 100, finishedAt: 400, durationMs: 300 })
    expect(resolved.processStats).toMatchObject({ stepCount: 2, toolCount: 1, messageCount: 3 })
  })

  it('length 截断标记 truncated=true', () => {
    const resolved = assembleTurn(
      turn('turn-1', [segment('seg-1', [step('a1', 'length', [textPart('p1', '被截断的回复', 'final')])])]),
    )
    expect(resolved.finalAnswers[0]).toMatchObject({ text: '被截断的回复', truncated: true })
  })

  it('中断轮：只带 tool-calls 的说明文本进 partialText，不归 final；outcome=interrupted', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment(
          'seg-1',
          [
            step('a1', 'tool-calls', [textPart('p1', '我先查一下日志……'), toolPart({ id: 't1' })]),
            step('a2', 'aborted', [], { error: { name: 'MessageAbortedError', message: 'aborted' } }),
          ],
          { outcome: 'interrupted' },
        ),
      ]),
    )
    expect(resolved.finalAnswers).toEqual([])
    expect(resolved.segments[0]!.partialText).toBe('我先查一下日志……')
    expect(resolved.outcome).toBe('interrupted')
    expect(resolved.noFinalReason).toBe('aborted')
  })

  it('中断轮先保留所有 stop 结论', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment(
          'seg-1',
          [
            step('a1', 'stop', [textPart('p1', '已完成的结论', 'final')]),
            step('a2', 'aborted', [], { error: { name: 'MessageAbortedError' } }),
          ],
          { outcome: 'interrupted' },
        ),
      ]),
    )
    expect(resolved.finalAnswers.map(a => a.text)).toEqual(['已完成的结论'])
    expect(resolved.outcome).toBe('interrupted')
  })

  it('多段执行：所有 stop 结论都保留，统计/耗时/改动文件按段汇总', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment(
          'seg-1',
          [
            step('a1', 'stop', [textPart('p1', '第一段结论', 'final')], { time: { created: 100, completed: 200 } }),
          ],
          { range: { messageCount: 2 }, outcome: 'succeeded' },
        ),
        segment(
          'seg-2',
          [
            step(
              'a2',
              'tool-calls',
              [toolPart({ id: 't2', kind: 'edit', nameRaw: 'edit', input: { filePath: 'b.ts' }, result: { files: [{ path: 'b.ts', additions: 5, deletions: 0 }] } })],
              { time: { created: 300, completed: 350 } },
            ),
            step('a3', 'stop', [textPart('p2', '第二段结论', 'final')], { time: { created: 360, completed: 500 } }),
          ],
          {
            ordinal: 1,
            trigger: { kind: 'background-task', noticeId: 'n1', taskIds: ['bg_1'], tasks: [] },
            outcome: 'succeeded',
            range: { messageCount: 3 },
          },
        ),
      ]),
    )
    expect(resolved.finalAnswers.map(a => a.text)).toEqual(['第一段结论', '第二段结论'])
    expect(resolved.segments).toHaveLength(2)
    expect(resolved.processStats).toMatchObject({ stepCount: 3, toolCount: 1, messageCount: 5 })
    expect(resolved.changedFiles).toEqual([{ path: 'b.ts', additions: 5, deletions: 0 }])
    expect(resolved.time.durationMs).toBe(400)
  })

  it('无 stop 且仅有工具：no-final / tool-loop', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment('seg-1', [step('a1', 'tool-calls', [toolPart({ id: 't1' })])], { outcome: 'no-final' }),
      ]),
    )
    expect(resolved.outcome).toBe('no-final')
    expect(resolved.noFinalReason).toBe('tool-loop')
    expect(resolved.finalAnswers).toEqual([])
  })
})

describe('StepProjector', () => {
  it('PTC 透明穿透：成功 code 包装扁平输出 children；失败 code 保留独立卡', () => {
    const wrapper = toolPart({
      id: 'code-ok',
      callId: 'code-ok',
      kind: 'code',
      nameRaw: 'run_code',
      status: 'completed',
      children: [
        toolPart({ id: 'r1', callId: 'r1', kind: 'read', nameRaw: 'read', input: { filePath: 'a.ts' } }),
        toolPart({ id: 'r2', callId: 'r2', kind: 'read', nameRaw: 'read', input: { filePath: 'b.ts' } }),
      ],
    })
    const failed = toolPart({
      id: 'code-fail',
      callId: 'code-fail',
      kind: 'code',
      nameRaw: 'run_code',
      status: 'error',
      error: 'syntax error',
      children: [toolPart({ id: 'inner', callId: 'inner', kind: 'read', nameRaw: 'read' })],
    })
    const flattened = flattenToolPartsForProjection([wrapper, failed])
    expect(flattened.map(item => item.part.id)).toEqual(['r1', 'r2', 'code-fail'])
    expect(flattened[0]!.via).toEqual({ callId: 'code-ok', nameRaw: 'run_code' })
    expect(flattened[2]!.via).toBeUndefined()

    // 穿透后 read 能合并进同一个 read-group（不会被父 code 阻断）
    const blocks = groupProjectedToolItems(flattened, stepDetail, 'turn-1', 'a1')
    const readGroup = blocks.find(block => block.kind === 'read-group')
    expect(readGroup && readGroup.kind === 'read-group' ? readGroup.parts.map(p => p.id) : []).toEqual(['r1', 'r2'])
    expect(readGroup?.key).toContain(':read:r1')
  })

  it('相邻同文件 edit 合并 file-group；不同文件拆开；key 用首 partId', () => {
    const items = flattenToolPartsForProjection([
      toolPart({ id: 'e1', kind: 'edit', nameRaw: 'edit', input: { filePath: './src/a.ts' } }),
      toolPart({ id: 'e2', kind: 'edit', nameRaw: 'edit', input: { filePath: 'src/a.ts' } }),
      toolPart({ id: 'e3', kind: 'edit', nameRaw: 'edit', input: { filePath: 'src/b.ts' } }),
    ])
    const blocks = groupProjectedToolItems(items, stepDetail, 'turn-1', 'a1')
    expect(blocks.filter(b => b.kind === 'file-group').map(b => (b.kind === 'file-group' ? [b.key, b.parts.map(p => p.id)] : []))).toEqual([
      ['turn:turn-1:step:a1:file-group:e1', ['e1', 'e2']],
      ['turn:turn-1:step:a1:file-group:e3', ['e3']],
    ])
  })

  it('跨 step 合并相邻 read-group/file-group，key 保留首个 partId', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment('seg-1', [
          step('a1', 'tool-calls', [toolPart({ id: 'r1', kind: 'read', nameRaw: 'read' })]),
          step('a2', 'tool-calls', [toolPart({ id: 'r2', kind: 'read', nameRaw: 'read' })]),
          step('a3', 'stop', [textPart('p1', '完成', 'final')]),
        ]),
      ]),
    )
    const rows = projectTurnRows(resolved, { stepDetail })
    const readGroups = rows.filter(row => row.kind === 'read-group')
    expect(readGroups).toHaveLength(1)
    expect(readGroups[0]!.kind === 'read-group' ? readGroups[0]!.parts.map(p => p.id) : []).toEqual(['r1', 'r2'])
    expect(readGroups[0]!.key).toContain(':read:r1')
    const finalRow = rows.find(row => row.kind === 'final-answer')
    expect(finalRow?.kind === 'final-answer' && finalRow.text).toBe('完成')
  })

  it('StepDetail=minimal 隐藏 thinking/tools，commentary 保留，final 仍输出', () => {
    const minimal = STEP_DETAIL_PRESETS.find(preset => preset.id === 'minimal')!.value
    const resolved = assembleTurn(
      turn('turn-1', [
        segment('seg-1', [
          step('a1', 'stop', [
            reasoningPart('reason-1', '思考内容'),
            textPart('c1', '过程说明'),
            toolPart({ id: 'r1', kind: 'read', nameRaw: 'read' }),
            textPart('f1', '最终回复', 'final'),
          ]),
        ]),
      ]),
    )
    const rows = projectTurnRows(resolved, { stepDetail: minimal })
    expect(rows.some(row => row.kind === 'commentary' && row.isReasoning)).toBe(false)
    expect(rows.some(row => row.kind === 'tool' || row.kind === 'read-group')).toBe(false)
    expect(rows.some(row => row.kind === 'commentary' && row.text === '过程说明')).toBe(true)
    expect(rows.some(row => row.kind === 'final-answer' && row.text === '最终回复')).toBe(true)

    const excluded = projectTurnRows(resolved, { stepDetail: minimal, excludeFinalText: true })
    expect(excluded.some(row => row.kind === 'final-answer')).toBe(false)
  })

  it('projectSnapshotRows 按 anchor.orderKey 归并 user/trigger/notice，而不是墙钟时间', () => {
    const snapshot: ConversationSnapshot = {
      sessionId: 's1',
      revision: 1,
      turns: [
        turn('turn-1', [segment('seg-1', [step('a1', 'stop', [textPart('p1', '回答一', 'final')])])], {
          ordinal: 0,
          anchor: { orderKey: 0 },
        }),
        turn(
          'turn-2',
          [segment('seg-2', [step('a2', 'stop', [textPart('p2', '回答二', 'final')])], { ordinal: 1 })],
          {
            ordinal: 1,
            anchor: { orderKey: 4 },
            segments: [
              segment(
                'seg-2',
                [step('a2', 'stop', [textPart('p2', '回答二', 'final')])],
                {
                  id: 'seg-2',
                  turnId: 'turn-2',
                  ordinal: 1,
                  trigger: { kind: 'goal', messageId: 'g1', label: '目标模式', title: '继续执行目标', placement: 'user' },
                  range: { messageCount: 2, firstMessageId: 'g1' },
                },
              ),
            ],
          },
        ),
      ],
      compactions: [],
      notices: [
        {
          kind: 'reminder',
          id: 'n1',
          time: 1,
          anchor: { orderKey: 2 },
          text: '提醒',
        },
      ],
    }
    const rows = projectSnapshotRows(snapshot, { stepDetail })
    const order = rows.map(row => `${row.kind}:${row.turnId}`)
    expect(order.indexOf('notice:notice:n1')).toBeGreaterThan(order.indexOf('footer:turn-1'))
    expect(order.indexOf('notice:notice:n1')).toBeLessThan(order.indexOf('trigger:turn-2'))
    expect(rows.some(row => row.kind === 'trigger' && row.trigger.kind === 'goal')).toBe(true)
    expect(assembleSnapshot(snapshot)).toHaveLength(2)
  })
  it('大轮次自动启用步骤壳：工具输出/大 input 被裁剪，状态与文件元信息保留', () => {
    const resolved = assembleTurn(
      turn('turn-1', [
        segment('seg-1', [
          step('a1', 'stop', [
            toolPart({
              id: 'huge',
              kind: 'shell',
              nameRaw: 'bash',
              input: { command: 'x'.repeat(10_000) },
              result: {
                text: 'y'.repeat(1_100_000),
                diff: 'd'.repeat(10_000),
                exitCode: 0,
                files: [{ path: 'a.ts', additions: 1, deletions: 0 }],
              },
            }),
            textPart('f1', '最终回复', 'final'),
          ]),
        ]),
      ]),
    )
    const rows = projectTurnRows(resolved, { stepDetail })
    const toolRow = rows.find(row => row.kind === 'tool')
    expect(toolRow).toBeTruthy()
    if (toolRow?.kind === 'tool') {
      expect(toolRow.part.result.text).toBeUndefined()
      expect(toolRow.part.result.diff).toBeUndefined()
      expect(toolRow.part.result.exitCode).toBe(0)
      expect(toolRow.part.result.files).toEqual([{ path: 'a.ts', additions: 1, deletions: 0 }])
      expect(toolRow.part.input).toMatchObject({ __shellTruncated: true })
    }
    expect(rows.some(row => row.kind === 'final-answer' && row.text === '最终回复')).toBe(true)

    // 可显式关闭步骤壳（小轮次/对比测试）
    const untrimmed = projectTurnRows(resolved, { stepDetail, enableStepShell: false })
    const fullTool = untrimmed.find(row => row.kind === 'tool')
    expect(fullTool?.kind === 'tool' && fullTool.part.result.text?.length).toBe(1_100_000)
  })

})
