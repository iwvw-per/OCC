import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../../types/message'
import type { ProcessTimelineItem } from '../chatPageModel'

const onionMock = vi.hoisted(() => ({
  ensureTurn: vi.fn(),
  entry: undefined as unknown,
}))

vi.mock('../../../api/harness/registry', () => ({
  getHarnessId: () => 'mcode',
}))

vi.mock('../../../store/onionProjectionStore', () => ({
  onionProjectionStore: {
    ensureTurn: (...args: unknown[]) => onionMock.ensureTurn(...args),
  },
  useOnionTurn: () => onionMock.entry,
}))

vi.mock('../../../api/onionProjection', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../api/onionProjection')>()
  return {
    ...actual,
    isOnionProjectionEnabled: () => true,
    peekOnionProjectionSupport: () => undefined,
    setOnionProjectionSupport: vi.fn(),
  }
})

vi.mock('../../message', () => ({
  ProcessCollapseBlock: ({
    children,
    needsHydrate,
    onExpand,
  }: {
    children?: ReactNode
    needsHydrate?: boolean
    onExpand?: () => void | Promise<void>
  }) => (
    <div data-testid="process-collapse" data-needs-hydrate={needsHydrate ? 'true' : 'false'}>
      <button type="button" data-testid="expand" onClick={() => void onExpand?.()}>
        expand
      </button>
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
  MessageBody: () => <div data-testid="final-message" />,
}))

vi.mock('../OnionTurnProcess', () => ({
  OnionTurnProcess: ({ turnKey }: { turnKey: string }) => <div data-testid="onion-turn-process">{turnKey}</div>,
}))

import { ProcessShellNode } from './ProcessShellNode'
import { OnionProjectionUnsupportedError } from '../../../api/onionProjection'

function makeSkeletonAssistant(): Message {
  return {
    info: {
      id: 'u1-reply',
      sessionID: 'srv::ses_1',
      role: 'assistant',
      parentID: 'u1',
      modelID: 'm',
      providerID: 'p',
      mode: 'chat',
      agent: 'mavis',
      path: { cwd: '/w', root: '/w' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1 },
      finish: 'stop',
    },
    content: [],
    isStreaming: false,
    isCompressed: true,
    skeletonSnapshot: true,
    compressedStats: { stepCount: 12, reasoningCount: 4 },
  }
}

function makeItem(): Extract<ProcessTimelineItem, { kind: 'process-shell' }> {
  return {
    kind: 'process-shell',
    key: 'process-shell:u1',
    userMessageId: 'u1',
    startedAt: 1,
    isActive: false,
    children: [{ message: makeSkeletonAssistant(), processContentScope: 'inline' }],
  }
}

describe('ProcessShellNode onion integration', () => {
  beforeEach(() => {
    onionMock.ensureTurn.mockReset()
    onionMock.entry = undefined
    localStorage.clear()
  })

  it('renders the onion view and clears needsHydrate once turn projection is loaded', () => {
    onionMock.entry = {
      status: 'loaded',
      data: {
        projectionVersion: 1,
        revision: '2:a1',
        turn: { id: 'u1' },
        node: { id: 'turn:u1', depth: 0, kind: 'turn', summary: { title: 'q' }, childCount: 1 },
        children: [],
        page: { total: 0, hasMore: false },
      },
    }
    render(
      <ProcessShellNode
        item={makeItem()}
        forkMap={new Map()}
        turnDurationMap={new Map()}
        turnLatestAssistantIds={new Set()}
        allowStreamingLayoutAnimation={false}
        sessionId="srv::ses_1"
      />,
    )
    expect(screen.getByTestId('onion-turn-process')).toHaveTextContent('u1')
    expect(screen.getByTestId('process-collapse')).toHaveAttribute('data-needs-hydrate', 'false')
    expect(screen.queryByTestId('turn-steps-body')).toBeNull()
  })

  it('falls back to legacy hydrate when onion projection is unsupported', async () => {
    onionMock.ensureTurn.mockRejectedValueOnce(new OnionProjectionUnsupportedError('route not found'))
    const onHydrateTurn = vi.fn()
    render(
      <ProcessShellNode
        item={makeItem()}
        forkMap={new Map()}
        turnDurationMap={new Map()}
        turnLatestAssistantIds={new Set()}
        allowStreamingLayoutAnimation={false}
        sessionId="srv::ses_1"
        onHydrateTurn={onHydrateTurn}
      />,
    )
    fireEvent.click(screen.getByTestId('expand'))
    await waitFor(() => expect(onHydrateTurn).toHaveBeenCalledWith('u1'))
    expect(onionMock.ensureTurn).toHaveBeenCalledWith('srv::ses_1', 'srv', 'u1')
  })
})
