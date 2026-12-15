import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { INSERT_DRAFT_EVENT, SidechatPanel } from './SidechatPanel'
import { inputDraftStore } from '../store/inputDraftStore'
import type { Message } from '../types/message'

let mockMessages: Message[] = []

vi.mock('../store/messageStoreHooks', () => ({
  useMessages: () => mockMessages,
}))

vi.mock('../store/activeSessionStore', () => ({
  useSessionStatus: () => undefined,
}))

vi.mock('../components/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="sidechat-md">{content}</div>,
}))

vi.mock('../api/message', () => ({
  getSessionMessages: vi.fn(async () => []),
  sendMessageAsync: vi.fn(async () => {}),
}))

describe('SidechatPanel', () => {
  beforeEach(() => {
    mockMessages = []
    inputDraftStore.clear('parent-1')
  })

  it('shows inherited divider, renders branch reply, and inserts quoted reply into parent draft', async () => {
    mockMessages = [
      {
        info: { id: 'm1', sessionID: 'side-1', role: 'user', time: { created: 1000 } },
        parts: [{ id: 'p1', sessionID: 'side-1', messageID: 'm1', type: 'text', text: 'Original prompt' }],
        content: [{ type: 'text', text: 'Original prompt' }],
      } as unknown as Message,
      {
        info: { id: 'm2', sessionID: 'side-1', role: 'assistant', time: { created: 2000, completed: 3000 } },
        parts: [{ id: 'p2', sessionID: 'side-1', messageID: 'm2', type: 'text', text: 'Side answer line 1\nline 2' }],
        content: [{ type: 'text', text: 'Side answer line 1\nline 2' }],
      } as unknown as Message,
    ]

    const dispatched: CustomEvent[] = []
    const listener = (e: Event) => dispatched.push(e as CustomEvent)
    window.addEventListener(INSERT_DRAFT_EVENT, listener)

    render(
      <SidechatPanel
        sessionId="side-1"
        parentSessionId="parent-1"
        title="Side branch"
        anchorMessageCount={1}
      />,
    )

    expect(screen.getByTestId('sidechat-md')).toHaveTextContent('Side answer line 1 line 2')

    fireEvent.click(screen.getByRole('button', { name: /insert to main|插入到主对话/i }))

    await waitFor(() => {
      expect(inputDraftStore.load('parent-1')?.text).toContain('> Side answer line 1\n> line 2')
    })
    expect(dispatched).toHaveLength(1)
    window.removeEventListener(INSERT_DRAFT_EVENT, listener)
  })
})
