import { fireEvent, render, screen } from '@testing-library/react'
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
    expect(screen.getByText('思考 1')).toBeInTheDocument()
    expect(screen.getByText('读取 2')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button')[0])
    expect(container.querySelector('[data-read-group]')).toBeInTheDocument()
    expect(screen.getByText('a.ts')).toBeInTheDocument()
    expect(screen.getByText('b.ts')).toBeInTheDocument()
  })
})
