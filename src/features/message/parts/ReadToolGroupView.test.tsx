import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionNavigationContext } from '../../../contexts/SessionNavigationContext'
import type { ToolPart } from '../../../types/message'
import { ReadToolGroupView } from './ReadToolGroupView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'readGroup.label') return '读取'
      if (key === 'readGroup.filesCount') return `${opts?.count ?? 0} 个文件`
      return key
    },
  }),
}))

vi.mock('../../../hooks', () => ({
  useIsMobile: () => false,
  useDelayedRender: (show: boolean) => show,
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

function makeReadPart(id: string, path: string, status: ToolPart['state']['status'] = 'completed'): ToolPart {
  return {
    type: 'tool',
    id,
    callID: `call-${id}`,
    sessionID: 'ses-1',
    messageID: 'msg-1',
    tool: 'read',
    state: { status, input: { path }, output: `content of ${path}` },
  }
}

describe('ReadToolGroupView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('deduplicates repeated reads of the same file into file chips with material file icons', () => {
    const { container } = render(
      <SessionNavigationContext.Provider
        value={{ currentSessionId: 'ses-1', currentDirectory: '/repo', navigateToSession: vi.fn() }}
      >
        <ReadToolGroupView
          parts={[
            makeReadPart('r1', '/repo/src/App.tsx'),
            makeReadPart('r2', '/repo/src/App.tsx'),
            makeReadPart('r3', '/repo/src/utils/format.ts'),
          ]}
        />
      </SessionNavigationContext.Provider>,
    )

    expect(screen.getAllByText('App.tsx')).toHaveLength(1)
    expect(screen.getAllByText('format.ts')).toHaveLength(1)
    expect(container.querySelectorAll('img')).toHaveLength(2)
  })

  it('shows file count summary when more than 4 unique files are read and expands on click', () => {
    const parts = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((name, i) =>
      makeReadPart(`p-${i}`, `/repo/src/${name}`),
    )

    render(
      <SessionNavigationContext.Provider
        value={{ currentSessionId: 'ses-1', currentDirectory: '/repo', navigateToSession: vi.fn() }}
      >
        <ReadToolGroupView parts={parts} />
      </SessionNavigationContext.Provider>,
    )

    expect(screen.getByText('5 个文件')).toBeInTheDocument()
    const trigger = screen.getByRole('button')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('src/a.ts')).toBeInTheDocument()
  })
})
