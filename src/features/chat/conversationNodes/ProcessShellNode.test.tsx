import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Message } from '../../../types/message'
import type { ProcessTimelineItem } from '../chatPageModel'
import { ProcessShellNode } from './ProcessShellNode'

vi.mock('../../message', () => ({
  ProcessCollapseBlock: ({ children, needsHydrate }: { children?: ReactNode; needsHydrate?: boolean }) => (
    <div data-testid="process-collapse" data-needs-hydrate={needsHydrate ? 'true' : 'false'}>
      {children ?? <span data-testid="empty-body" />}
    </div>
  ),
}))

vi.mock('./TurnStepsNode', () => ({
  TurnStepsBody: ({ assistants }: { assistants: Message[] }) => (
    <div data-testid="turn-steps-body">steps:{assistants.length}</div>
  ),
}))

vi.mock('./MessageBody', () => ({
  MessageBody: ({ message }: { message: Message }) => <div data-testid={`final-${message.info.id}`} />,
}))

function makeAssistant(id: string, opts: { isCompressed?: boolean; hasTool?: boolean } = {}): Message {
  return {
    info: {
      id,
      sessionID: 'local::ses_1',
      role: 'assistant',
      parentID: 'u1',
      modelID: 'm',
      providerID: 'p',
      mode: 'chat',
      agent: 'build',
      path: { cwd: '/w', root: '/w' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1 },
    },
    content: opts.hasTool
      ? [
          {
            id: `${id}-tool`,
            sessionID: 'local::ses_1',
            messageID: id,
            type: 'tool',
            callID: `${id}-call`,
            tool: 'shell',
            state: { status: 'running', input: { command: 'npx vitest run' }, time: { start: 1 } },
          },
        ]
      : [],
    isStreaming: !opts.isCompressed,
    ...(opts.isCompressed ? { isCompressed: true } : {}),
  }
}

describe('ProcessShellNode', () => {
  it('still renders TurnStepsBody when some children are compressed but live local steps exist', () => {
    const item: Extract<ProcessTimelineItem, { kind: 'process-shell' }> = {
      kind: 'process-shell',
      key: 'process-shell:u1',
      userMessageId: 'u1',
      startedAt: 1,
      isActive: true,
      children: [
        { message: makeAssistant('a1', { isCompressed: true, hasTool: false }), processContentScope: 'all' },
        { message: makeAssistant('a2', { isCompressed: false, hasTool: true }), processContentScope: 'all' },
      ],
    }

    render(
      <ProcessShellNode
        item={item}
        forkMap={new Map()}
        turnDurationMap={new Map()}
        turnLatestAssistantIds={new Set(['a2'])}
        allowStreamingLayoutAnimation={false}
        sessionId="local::ses_1"
      />,
    )

    expect(screen.getByTestId('process-collapse')).toHaveAttribute('data-needs-hydrate', 'true')
    expect(screen.getByTestId('turn-steps-body')).toHaveTextContent('steps:2')
  })

  it('passes empty body for a pure compressed skeleton with no local content yet', () => {
    const item: Extract<ProcessTimelineItem, { kind: 'process-shell' }> = {
      kind: 'process-shell',
      key: 'process-shell:u1',
      userMessageId: 'u1',
      startedAt: 1,
      isActive: false,
      children: [{ message: makeAssistant('a1', { isCompressed: true, hasTool: false }), processContentScope: 'inline' }],
    }

    render(
      <ProcessShellNode
        item={item}
        forkMap={new Map()}
        turnDurationMap={new Map()}
        turnLatestAssistantIds={new Set(['a1'])}
        allowStreamingLayoutAnimation={false}
        sessionId="local::ses_1"
      />,
    )

    expect(screen.getByTestId('process-collapse')).toHaveAttribute('data-needs-hydrate', 'true')
    expect(screen.getByTestId('empty-body')).toBeInTheDocument()
  })

  it('treats a skeleton aborted placeholder as hydrate-needed, not local content', () => {
    const placeholder = makeAssistant('u1-reply', { isCompressed: true, hasTool: false })
    placeholder.skeletonSnapshot = true
    placeholder.compressedStats = { stepCount: 9, reasoningCount: 3 }
    ;(placeholder.info as { error?: unknown }).error = { type: 'aborted', message: 'Step interrupted' }
    const item: Extract<ProcessTimelineItem, { kind: 'process-shell' }> = {
      kind: 'process-shell',
      key: 'process-shell:u1',
      userMessageId: 'u1',
      startedAt: 1,
      isActive: false,
      interrupted: true,
      children: [{ message: placeholder, processContentScope: 'inline' }],
    }

    render(
      <ProcessShellNode
        item={item}
        forkMap={new Map()}
        turnDurationMap={new Map()}
        turnLatestAssistantIds={new Set(['u1-reply'])}
        allowStreamingLayoutAnimation={false}
        sessionId="local::ses_1"
      />,
    )

    expect(screen.getByTestId('process-collapse')).toHaveAttribute('data-needs-hydrate', 'true')
    expect(screen.getByTestId('empty-body')).toBeInTheDocument()
    expect(screen.queryByTestId('turn-steps-body')).not.toBeInTheDocument()
  })
})
