import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ProjectedRowsView } from './RowViews'
import { projectSnapshotRows } from './stepProjector'
import { DEFAULT_STEP_DETAIL } from '../../message/stepDetail'
import type {
  AssistantStep,
  CanonicalToolCallPart,
  CanonicalTurn,
  ConversationSnapshot,
} from '../../../api/conversation/canonical'

function text(id: string, value: string, kind: 'commentary' | 'final' = 'commentary') {
  return { type: 'text' as const, id, text: value, kind }
}

function reasoning(id: string, value: string) {
  return { type: 'reasoning' as const, id, text: value }
}

function tool(overrides: Partial<CanonicalToolCallPart> = {}): CanonicalToolCallPart {
  return {
    type: 'tool',
    id: 't1',
    callId: 'c1',
    nameRaw: 'read',
    kind: 'read',
    status: 'completed',
    input: { filePath: 'src/a.ts' },
    result: { text: 'ok' },
    ...overrides,
  }
}

function step(id: string, outcome: AssistantStep['outcome'], parts: AssistantStep['parts']): AssistantStep {
  return { id, turnId: 'turn-1', ordinal: 0, outcome, time: { created: 1, completed: 2 }, parts }
}

describe('RowViews', () => {
  it('按 RowModel 行分派渲染：user / commentary / read-group / file-group / final / changed-files / footer', () => {
    const turn: CanonicalTurn = {
      id: 'turn-1',
      ordinal: 0,
      user: { id: 'u1', time: { created: 1 }, text: '帮我改一下', attachments: [], authoredBy: 'user' },
      outcome: 'succeeded',
      anchor: { orderKey: 0 },
      segments: [
        {
          id: 'seg-1',
          turnId: 'turn-1',
          ordinal: 0,
          trigger: { kind: 'user' },
          outcome: 'succeeded',
          range: { messageCount: 4, firstMessageId: 'u1' },
          steps: [
            step('a1', 'tool-calls', [
              reasoning('r1', '先思考一下'),
              text('c1', '过程说明'),
              tool({ id: 'read-1', callId: 'read-1', kind: 'read', nameRaw: 'read', input: { filePath: 'src/a.ts' } }),
              tool({ id: 'read-2', callId: 'read-2', kind: 'read', nameRaw: 'read', input: { filePath: 'src/b.ts' } }),
              tool({
                id: 'edit-1',
                callId: 'edit-1',
                kind: 'edit',
                nameRaw: 'edit',
                input: { filePath: 'src/a.ts' },
                result: { files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }] },
              }),
            ]),
            step('a2', 'stop', [text('f1', '改好了', 'final')]),
          ],
        },
      ],
    }
    const snapshot: ConversationSnapshot = { sessionId: 's1', revision: 1, turns: [turn], compactions: [], notices: [] }
    const rows = projectSnapshotRows(snapshot, { stepDetail: DEFAULT_STEP_DETAIL })
    const { container } = render(<ProjectedRowsView rows={rows} />)

    expect(container.querySelector('[data-row-kind="user"]')).toBeTruthy()
    expect(screen.getByText('帮我改一下')).toBeTruthy()
    expect(screen.getByText('先思考一下')).toBeTruthy()
    expect(screen.getByText('过程说明')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="read-group"]')).toBeTruthy()
    expect(screen.getByText('读取 2 项')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="file-group"]')).toBeTruthy()
    expect(screen.getByText('编辑 1 次')).toBeTruthy()
    expect(screen.getByText('改好了')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="changed-files"]')).toBeTruthy()
    expect(screen.getAllByText('src/a.ts').length).toBeGreaterThan(0)
    expect(container.querySelector('[data-row-kind="footer"]')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="footer"]')?.textContent).toContain('已完成')
    // 每行都有稳定 key 属性
    const rowNodes = container.querySelectorAll('[data-testid="projected-row"]')
    expect(rowNodes.length).toBeGreaterThan(5)
    rowNodes.forEach(node => expect(node.getAttribute('data-row-key')).toBeTruthy())
  })

  it('触发块、后台任务通知不进入前台与 length 截断标记', () => {
    const goalTurn: CanonicalTurn = {
      id: 'turn-2',
      ordinal: 0,
      outcome: 'succeeded',
      anchor: { orderKey: 5 },
      segments: [
        {
          id: 'seg-2',
          turnId: 'turn-2',
          ordinal: 0,
          trigger: { kind: 'goal', messageId: 'g1', label: '目标模式', title: '继续执行目标', placement: 'user' },
          outcome: 'succeeded',
          range: { messageCount: 2, firstMessageId: 'g1' },
          steps: [step('a3', 'length', [text('f3', '被截断的回复', 'final')])],
        },
      ],
    }
    const snapshot: ConversationSnapshot = {
      sessionId: 's1',
      revision: 1,
      turns: [goalTurn],
      compactions: [],
      notices: [
        {
          kind: 'background-task',
          id: 'bg1',
          time: 2,
          text: '构建完成',
          taskIds: ['bg_1'],
          tasks: [{ taskId: 'bg_1', name: '构建', status: 'succeeded' }],
          anchor: { orderKey: 2 },
        },
      ],
    }
    const rows = projectSnapshotRows(snapshot, { stepDetail: DEFAULT_STEP_DETAIL })
    const { container } = render(<ProjectedRowsView rows={rows} />)

    expect(container.querySelector('[data-row-kind="trigger"]')).toBeTruthy()
    expect(screen.getByText('目标模式')).toBeTruthy()
    expect(screen.getByText('继续执行目标')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="notice"]')).toBeNull()
    expect(screen.queryByText('构建完成')).toBeNull()
    expect(container.querySelector('[data-truncated="true"]')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="footer"]')?.textContent).toContain('1 步')
  })

  it('tool 行展示错误与 via 徽章', () => {
    const snapshot: ConversationSnapshot = {
      sessionId: 's1',
      revision: 1,
      turns: [
        {
          id: 'turn-3',
          ordinal: 0,
          outcome: 'failed',
          anchor: { orderKey: 0 },
          segments: [
            {
              id: 'seg-3',
              turnId: 'turn-3',
              ordinal: 0,
              trigger: { kind: 'user' },
              outcome: 'failed',
              noFinalReason: 'provider-error',
              range: { messageCount: 1 },
              steps: [
                {
                  ...step('a4', 'error', [
                    tool({
                      id: 'code',
                      callId: 'code',
                      kind: 'code',
                      nameRaw: 'run_code',
                      status: 'error',
                      error: 'syntax error',
                      result: {},
                    }),
                  ]),
                  error: { name: 'ProviderError', message: 'boom' },
                },
              ],
            },
          ],
        },
      ],
      compactions: [],
      notices: [],
    }
    const rows = projectSnapshotRows(snapshot, { stepDetail: DEFAULT_STEP_DETAIL })
    const { container } = render(<ProjectedRowsView rows={rows} />)
    expect(container.querySelector('[data-row-kind="tool"]')).toBeTruthy()
    expect(screen.getByText('run_code')).toBeTruthy()
    expect(screen.getByText('error')).toBeTruthy()
    expect(screen.getByText('syntax error')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="error"]')).toBeTruthy()
  })
})
