import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ReasoningContent, ToolPart } from '../../../types/message'
import type { ContextGroupItem } from '../turnStepsProjection'
import { ContextStepGroupView } from './ContextStepGroupView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'reasoning.thinking') return '思考中...'
      if (key === 'reasoning.thinkingWithDuration') return `思考中 ${opts?.duration ?? ''}`
      if (key === 'contextGroup.thoughtPrefix') return `思考 ${opts?.count ?? 0} · `
      if (key === 'toolSteps.separator') return ' · '
      if (key === 'toolSteps.readDone') return `读取 ${opts?.count ?? 0}`
      if (key === 'toolSteps.executeDone') return `执行 ${opts?.count ?? 0}`
      if (key === 'readGroup.label') return '读取'
      if (key === 'readGroup.filesCount') return `${opts?.count ?? 0} 个文件`
      if (key === 'toolSteps.editDone') return `编辑 ${opts?.count ?? 0}`
      return key
    },
  }),
}))

vi.mock('../../../hooks', () => ({
  useDelayedRender: (show: boolean) => show,
  useIsMobile: () => false,
  useDisclosureScrollLock: () => ({
    rootRef: () => undefined,
    headerRef: () => undefined,
    withScrollLock: (action: () => void) => action(),
  }),
  useCompositorExpand: (open: boolean) => ({
    contentRef: { current: null },
    layoutOpen: open,
    keepMounted: open,
    panelClassName: '',
  }),
}))

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({
    reasoningDisplayMode: 'markdown',
    inlineToolRequests: false,
    immersiveMode: false,
    compactInlinePermission: false,
    descriptiveToolSteps: true,
    toolCardStyle: 'compact',
    codeWordWrap: false,
  }),
}))

vi.mock('../../chat/InlineToolRequestContext', () => ({
  useInlineToolRequests: () => ({
    pendingPermissions: [],
    pendingQuestions: [],
    onPermissionReply: undefined,
    onQuestionReply: undefined,
    onQuestionReject: undefined,
    replyingRequestIds: new Set(),
  }),
  findPermissionRequestForTool: () => undefined,
  findQuestionRequestForTool: () => undefined,
}))

function makeReadTool(id: string, path: string): ToolPart {
  return {
    type: 'tool',
    id,
    callID: `call-${id}`,
    sessionID: 'ses-1',
    messageID: 'msg-1',
    tool: 'read',
    state: { status: 'completed', input: { path }, output: 'ok' },
  }
}

function makeEditTool(id: string, path: string, additions = 0, deletions = 0): ToolPart {
  return {
    type: 'tool',
    id,
    callID: `call-${id}`,
    sessionID: 'ses-1',
    messageID: 'msg-1',
    tool: 'edit',
    state: {
      status: 'completed',
      input: { filePath: path },
      output: 'ok',
      ...(additions || deletions
        ? {
            metadata: {
              filepath: path,
              filediff: { before: 'a', after: 'b', additions, deletions },
            },
          }
        : {}),
    },
  }
}

describe('ContextStepGroupView', () => {
  it('shows live Thinking label with elapsed time when streaming reasoning-only group', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(15_000)
    const reasoning: ReasoningContent = {
      type: 'reasoning',
      id: 'r1',
      sessionID: 'ses-1',
      messageID: 'msg-1',
      text: 'analyzing...',
      time: { start: 10_000 },
    }
    const items: ContextGroupItem[] = [
      { kind: 'reasoning', part: reasoning, messageId: 'msg-1', isStreaming: true, defaultExpanded: false },
    ]

    render(<ContextStepGroupView items={items} stateKey="ctx:thinking" isTurnActive />)
    expect(screen.getByText('思考中 5s')).toBeInTheDocument()
    nowSpy.mockRestore()
  })

  it('summarizes mixed thought + tools and coalesces plain reads when expanded', () => {
    const reasoning: ReasoningContent = {
      type: 'reasoning',
      id: 'r1',
      sessionID: 'ses-1',
      messageID: 'msg-1',
      text: 'plan',
      time: { start: 1, end: 2 },
    }
    const items: ContextGroupItem[] = [
      { kind: 'reasoning', part: reasoning, messageId: 'msg-1', isStreaming: false, defaultExpanded: false },
      { kind: 'tool', part: makeReadTool('t1', '/repo/src/a.ts') },
      { kind: 'tool', part: makeReadTool('t2', '/repo/src/b.ts') },
    ]

    const { container } = render(<ContextStepGroupView items={items} stateKey="ctx:mixed" isTurnActive={false} />)
    const labels = [...container.querySelectorAll('[data-summary-label]')].map(node => (node.textContent || '').trim())
    const counts = [...container.querySelectorAll('[data-rolling-number]')].map(node => node.textContent)
    expect(labels).toEqual(expect.arrayContaining(['思考 1', '读取 2']))
    expect(counts).toEqual(expect.arrayContaining(['1', '2']))

    fireEvent.click(screen.getAllByRole('button')[0])
    expect(container.querySelector('[data-read-group]')).toBeInTheDocument()
    expect(screen.getByText('a.ts')).toBeInTheDocument()
    expect(screen.getByText('b.ts')).toBeInTheDocument()
  })

  it('merges consecutive edits to the same file into one edit row with summed stats when expanded', () => {
    const items: ContextGroupItem[] = [
      { kind: 'tool', part: makeEditTool('e1', 'src/a.ts', 5, 1) },
      { kind: 'tool', part: makeEditTool('e2', 'src\\a.ts', 8, 0) },
      { kind: 'tool', part: makeEditTool('e3', 'src/a.ts', 1, 4) },
      { kind: 'tool', part: makeEditTool('e4', 'src/a.ts', 0, 0) },
      { kind: 'tool', part: makeEditTool('e5', 'src/b.ts', 2, 0) },
    ]

    const { container } = render(
      <ContextStepGroupView items={items} stateKey="ctx:edit" isTurnActive={false} />,
    )
    fireEvent.click(screen.getAllByRole('button')[0])
    const fileGroup = container.querySelector('[data-file-step-group]')
    expect(fileGroup).toBeInTheDocument()
    expect(within(fileGroup as HTMLElement).getByText('+14')).toBeInTheDocument()
    expect(within(fileGroup as HTMLElement).getByText('-5')).toBeInTheDocument()
    expect(container.querySelectorAll('[data-file-step-group]')).toHaveLength(1)
  })
})
