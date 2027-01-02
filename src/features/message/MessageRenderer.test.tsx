import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageRenderer } from './MessageRenderer'
import { messageHasFinalContent, messageHasProcessContent, splitProcessRenderItems } from './messageRenderLogic'
import type { Message, Content, TextPart, ToolPart } from '../../types/message'

let mockRenderUserMarkdown = false
let mockCollapseUserMessages = false
const remoteAttachment = vi.hoisted(() => ({ src: null as string | null }))

vi.mock('motion/mini', () => ({
  animate: () => Promise.resolve(),
}))

vi.mock('../../hooks', () => ({
  useDelayedRender: (show: boolean) => show,
  useDisclosureScrollLock: () => ({
    rootRef: () => undefined,
    headerRef: () => undefined,
    withScrollLock: (action: () => void) => action(),
  }),
}))

vi.mock('../../hooks/useRemoteAttachmentImage', () => ({
  useRemoteAttachmentImage: () => remoteAttachment.src,
}))

vi.mock('../../hooks/useInputCapabilities', () => ({
  useInputCapabilities: () => ({ preferTouchUi: false, canHover: true, hasCoarsePointer: false, hasTouch: false }),
}))

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    collapseUserMessages: mockCollapseUserMessages,
    renderUserMarkdown: mockRenderUserMarkdown,
    stepFinishDisplay: { latestOnly: true, turnDuration: false, tokens: true, cache: true, cost: true, duration: true, agent: false, model: false, completedAt: false },
    actionsOnLatestAssistantOnly: true,
    descriptiveToolSteps: false,
    inlineToolRequests: false,
    immersiveMode: false,
  }),
}))

vi.mock('../../components/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="user-markdown">{content}</div>,
}))

vi.mock('../../components/ui', async importOriginal => {
  const actual = await importOriginal<typeof import('../../components/ui')>()
  return {
    ...actual,
    CopyButton: ({ text }: { text: string }) => <button type="button">copy:{text}</button>,
    SmoothHeight: ({ children }: { children: ReactNode }) => <>{children}</>,
    NativeTooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  }
})

vi.mock('./parts', () => ({
  TextPartView: ({ part }: { part: { text: string } }) => <div>{part.text}</div>,
  ReasoningPartView: ({ part, isStreaming }: { part: { id: string }; isStreaming?: boolean }) => (
    <div data-testid={`reasoning-${part.id}`} data-streaming={isStreaming ? 'true' : 'false'} />
  ),
  ToolPartView: () => null,
  SyntheticTextPartView: () => null,
  MessageErrorView: () => null,
}))

function createAssistantMessage(): Message {
  return {
    info: {
      id: 'assistant-1',
      sessionID: 'session-1',
      role: 'assistant',
      parentID: 'user-1',
      modelID: 'model-1',
      providerID: 'provider-1',
      mode: 'chat',
      agent: 'build',
      path: { cwd: '/workspace', root: '/workspace' },
      cost: 0,
      tokens: {
        input: 0,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
      time: { created: 1 },
    },
    content: [
      {
        id: 'text-1',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'text',
        text: 'assistant reply',
      },
    ],
    isStreaming: false,
  }
}

function createUserMessage(): Message {
  return {
    info: {
      id: 'user-1',
      sessionID: 'session-1',
      role: 'user',
      time: { created: 1 },
      agent: 'build',
      model: { modelID: 'model-1', providerID: 'provider-1' },
    },
    content: [],
    isStreaming: false,
  }
}

function createUserTextMessage(text: string): Message {
  const message = createUserMessage()
  message.content = [
    {
      id: 'text-user-1',
      sessionID: 'session-1',
      messageID: 'user-1',
      type: 'text',
      text,
    },
  ]
  return message
}

describe('MessageRenderer reasoning streaming gate', () => {
  it('keeps reasoning streaming when only an empty placeholder text part follows', () => {
    const message = createAssistantMessage()
    message.isStreaming = true
    message.content = [
      {
        id: 'reason-1',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'reasoning',
        text: 'thinking about it',
        time: { start: 1 },
      },
      {
        id: 'text-empty',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'text',
        text: '',
      },
    ] as Content[]

    render(<MessageRenderer message={message} />)

    // 空 text 只是 session.text.started 的占位,不应把仍在流式的思考判为结束
    expect(screen.getByTestId('reasoning-reason-1')).toHaveAttribute('data-streaming', 'true')
  })

  it('marks reasoning as finished once real content follows', () => {
    const message = createAssistantMessage()
    message.isStreaming = true
    message.content = [
      {
        id: 'reason-2',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'reasoning',
        text: 'thinking about it',
        time: { start: 1 },
      },
      {
        id: 'text-real',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'text',
        text: 'final answer',
      },
    ] as Content[]

    render(<MessageRenderer message={message} />)

    expect(screen.getByTestId('reasoning-reason-2')).toHaveAttribute('data-streaming', 'false')
  })
})

describe('MessageRenderer user image attachment', () => {
  beforeEach(() => {
    remoteAttachment.src = null
  })

  it('waits for remoteSrc for host-path images and recovers when src changes', () => {
    const makeMessage = () => {
      const message = createUserTextMessage('看图')
      ;(message.info as { attachments?: unknown[] }).attachments = [
        {
          id: 'att1',
          type: 'file',
          displayName: 'shot.png',
          mime: 'image/png',
          url: 'C:\\tmp\\shot.png',
          relativePath: 'C:\\tmp\\shot.png',
        },
      ]
      return message
    }

    const { rerender } = render(<MessageRenderer message={makeMessage()} />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('shot.png')).toBeInTheDocument()

    remoteAttachment.src = 'data:image/png;base64,OLD'
    rerender(<MessageRenderer message={makeMessage()} />)
    const image = screen.getByRole('img')
    expect(image).toHaveAttribute('src', 'data:image/png;base64,OLD')

    fireEvent.error(image)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('shot.png')).toBeInTheDocument()

    remoteAttachment.src = 'data:image/png;base64,NEW'
    rerender(<MessageRenderer message={makeMessage()} />)
    expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,NEW')
  })
})

describe('MessageRenderer assistant fork', () => {
  beforeEach(() => {
    mockRenderUserMarkdown = false
    mockCollapseUserMessages = false
  })

  it('passes the explicit fork target id when forking an assistant message', async () => {
    const onFork = vi.fn()
    const message = createAssistantMessage()

    render(<MessageRenderer message={message} onFork={onFork} forkMessageId="assistant-2" />)

    fireEvent.click(screen.getByRole('button', { name: /fork|分叉/i }))

    await waitFor(() => {
      expect(onFork).toHaveBeenCalledWith(message, 'assistant-2')
    })
  })

  it('respects mcode actions.fork=false and actions.rewind=false', () => {
    const onFork = vi.fn()
    const assistant = createAssistantMessage()
    assistant.info.mcodeActions = { fork: false, rewind: true }
    const { rerender } = render(
      <MessageRenderer message={assistant} onFork={onFork} forkMessageId="assistant-2" />,
    )
    expect(screen.queryByRole('button', { name: /fork|分叉/i })).toBeNull()

    const user = createUserTextMessage('hello')
    user.info.mcodeActions = { fork: true, rewind: false }
    rerender(<MessageRenderer message={user} onUndo={() => {}} canUndo />)
    expect(screen.queryByRole('button', { name: /undo|撤销/i })).toBeNull()
  })

  it('hides fork when the assistant message has no copyable text', () => {
    const onFork = vi.fn()
    const message = createAssistantMessage()
    message.content = [
      {
        id: 'text-blank',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'text',
        text: '   ',
      },
    ]

    render(<MessageRenderer message={message} onFork={onFork} forkMessageId="assistant-2" />)

    expect(screen.queryByRole('button', { name: /fork|分叉/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull()
  })

  it('hides action bar on non-latest final segments in multi-stop turns', () => {
    const onFork = vi.fn()
    const message = createAssistantMessage()
    message.info.time = { created: 1, completed: 2 }

    const { container, rerender } = render(
      <MessageRenderer
        message={message}
        onFork={onFork}
        processContentScope="final"
        isTurnLatestAssistant={false}
      />,
    )
    expect(container.querySelector('[data-message-actions]')).toBeNull()

    rerender(
      <MessageRenderer
        message={message}
        onFork={onFork}
        processContentScope="final"
        isTurnLatestAssistant={true}
      />,
    )
    expect(container.querySelector('[data-message-actions]')).not.toBeNull()
  })

  it('keeps user text plain by default', () => {
    render(<MessageRenderer message={createUserTextMessage('Use **bold** text')} />)

    expect(screen.queryByTestId('user-markdown')).toBeNull()
    expect(screen.getByText('Use **bold** text')).toBeInTheDocument()
  })

  it('renders user text through markdown when enabled', () => {
    mockRenderUserMarkdown = true

    render(<MessageRenderer message={createUserTextMessage('Use **bold** text')} />)

    expect(screen.getByTestId('user-markdown')).toHaveTextContent('Use **bold** text')
  })

  it('does not crop an interactive user HTML artifact to the collapsed preview height', () => {
    mockRenderUserMarkdown = true
    mockCollapseUserMessages = true
    const message = createUserTextMessage(
      '<section><style>section{height:380px}</style><canvas></canvas><script>requestAnimationFrame(()=>{})</script></section>',
    )

    render(<MessageRenderer message={message} />)

    const container = screen.getByTestId('user-markdown').parentElement!
    expect(container.style.maxHeight).toBe('')
    expect(container.style.contain).toBe('')
    expect(screen.getByTestId('user-markdown').closest('.bg-card')).toHaveClass('w-full', 'max-w-2xl')
    expect(screen.getByTestId('user-markdown').closest('.group')).toHaveClass('w-full')
    expect(screen.getByTestId('user-markdown').closest('[data-user-html-artifact]')).toBeInTheDocument()
  })

  it('clamps a collapsible non-artifact user message with layout isolation', () => {
    mockRenderUserMarkdown = true
    mockCollapseUserMessages = true
    render(<MessageRenderer message={createUserTextMessage('just some plain text')} />)

    const container = screen.getByTestId('user-markdown').parentElement!
    expect(container.style.maxHeight).not.toBe('')
    expect(container.style.contain).toBe('layout paint')
  })
})

describe('process content split', () => {
  function createCompletedAssistant(content: Content[]): Message {
    return {
      info: {
        id: 'assistant-1',
        sessionID: 'session-1',
        role: 'assistant',
        parentID: 'user-1',
        modelID: 'model-1',
        providerID: 'provider-1',
        mode: 'chat',
        agent: 'build',
        path: { cwd: '/workspace', root: '/workspace' },
        cost: 0,
        tokens: {
          input: 0,
          output: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        time: { created: 1, completed: 2 },
      },
      content,
      isStreaming: false,
    }
  }

  it('keeps streaming assistant as process-only until completed', () => {
    const streaming: Message = {
      ...createCompletedAssistant([
        {
          id: 'text-1',
          sessionID: 'session-1',
          messageID: 'assistant-1',
          type: 'text',
          text: 'partial',
        } satisfies TextPart,
      ]),
      isStreaming: true,
      info: {
        ...createCompletedAssistant([]).info,
        time: { created: 1 },
      },
    }

    expect(messageHasProcessContent(streaming)).toBe(true)
    expect(messageHasFinalContent(streaming)).toBe(false)
  })

  it('splits completed tool+text into process and final', () => {
    const message = createCompletedAssistant([
      {
        id: 'tool-1',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'tool',
        callID: 'call-1',
        tool: 'bash',
        state: {
          status: 'completed',
          input: { command: 'pwd' },
          output: '/workspace',
          title: 'pwd',
          metadata: {},
          time: { start: 1, end: 2 },
        },
      } satisfies ToolPart,
      {
        id: 'text-1',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'text',
        text: 'done',
      } satisfies TextPart,
    ])

    expect(messageHasProcessContent(message)).toBe(true)
    expect(messageHasFinalContent(message)).toBe(true)

    // splitProcessRenderItems is covered via scope rendering; pure text has final only
    const plain = createCompletedAssistant([
      {
        id: 'text-2',
        sessionID: 'session-1',
        messageID: 'assistant-1',
        type: 'text',
        text: 'hello',
      } satisfies TextPart,
    ])
    expect(messageHasProcessContent(plain)).toBe(false)
    expect(messageHasFinalContent(plain)).toBe(true)
    void splitProcessRenderItems
  })
})
