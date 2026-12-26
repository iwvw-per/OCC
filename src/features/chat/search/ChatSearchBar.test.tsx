// @vitest-environment jsdom
import { act, createRef } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Message } from '../../../types/message'
import type { ChatAreaHandle } from '../ChatArea'
import { ChatSearchBar } from './ChatSearchBar'
import { OPEN_CHAT_SEARCH_EVENT } from './chatSearch'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

function makeMessage(id: string, text: string): Message {
  return {
    info: { id, role: 'assistant' },
    content: [{ type: 'text', id: `${id}-text`, text }],
  } as unknown as Message
}

function makeChatAreaRef() {
  const scrollToSearchMatch = vi.fn()
  const ref = createRef<ChatAreaHandle>()
  ref.current = {
    scrollToBottom: vi.fn(),
    scrollToBottomIfAtBottom: vi.fn(),
    scrollToLastMessage: vi.fn(),
    scrollToMessageIndex: vi.fn(),
    scrollToMessageId: vi.fn(),
    scrollToSearchMatch,
  } as ChatAreaHandle
  return { ref, scrollToSearchMatch }
}

function renderBar(overrides: Partial<React.ComponentProps<typeof ChatSearchBar>> = {}) {
  const onOpenChange = vi.fn()
  const chatArea = makeChatAreaRef()
  const messages = [makeMessage('m1', 'Hello hello'), makeMessage('m2', 'HELLO')]
  const view = render(
    <div data-chat-pane-root="true">
      <ChatSearchBar
        open
        onOpenChange={onOpenChange}
        messages={messages}
        chatAreaRef={chatArea.ref}
        isActivePane
        sessionId="srv::sess"
        {...overrides}
      />
    </div>,
  )
  return { ...view, onOpenChange, scrollToSearchMatch: chatArea.scrollToSearchMatch }
}

describe('ChatSearchBar', () => {
  it('shows match counter and navigates through matches with buttons', async () => {
    const { scrollToSearchMatch } = renderBar()

    const input = screen.getByPlaceholderText('search.placeholder')
    fireEvent.change(input, { target: { value: 'hello' } })

    expect(await screen.findByText('1/3')).toBeTruthy()
    await waitFor(() => {
      expect(scrollToSearchMatch).toHaveBeenLastCalledWith('m1', 'hello', 0)
    })

    fireEvent.click(screen.getByRole('button', { name: 'search.next' }))
    expect(await screen.findByText('2/3')).toBeTruthy()
    await waitFor(() => {
      expect(scrollToSearchMatch).toHaveBeenLastCalledWith('m1', 'hello', 1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'search.next' }))
    expect(await screen.findByText('3/3')).toBeTruthy()
    await waitFor(() => {
      expect(scrollToSearchMatch).toHaveBeenLastCalledWith('m2', 'hello', 0)
    })

    fireEvent.click(screen.getByRole('button', { name: 'search.next' }))
    expect(await screen.findByText('1/3')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'search.previous' }))
    expect(await screen.findByText('3/3')).toBeTruthy()
  })

  it('supports Enter, Shift+Enter and Escape in the input', async () => {
    const { onOpenChange } = renderBar()

    const input = screen.getByPlaceholderText('search.placeholder')
    fireEvent.change(input, { target: { value: 'hello' } })
    expect(await screen.findByText('1/3')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('2/3')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(await screen.findByText('1/3')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows no matches state and disables navigation', async () => {
    renderBar()

    fireEvent.change(screen.getByPlaceholderText('search.placeholder'), { target: { value: 'missing' } })

    expect(await screen.findByText('search.noMatches')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'search.next' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'search.previous' }).hasAttribute('disabled')).toBe(true)
  })

  it('opens on Ctrl+F for the active pane and closes from the close button', () => {
    const onOpenChange = vi.fn()
    const { ref } = makeChatAreaRef()
    render(
      <ChatSearchBar
        open={false}
        onOpenChange={onOpenChange}
        messages={[makeMessage('m1', 'hello')]}
        chatAreaRef={ref}
        isActivePane
        sessionId="srv::sess"
      />,
    )

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(onOpenChange).toHaveBeenCalledWith(true)
  })

  it('closes on Ctrl+F when already open', () => {
    const { onOpenChange } = renderBar()

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('closes on Escape even when focus is outside the input', () => {
    const { onOpenChange } = renderBar()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('accepts a query from the open search event', async () => {
    renderBar()

    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_CHAT_SEARCH_EVENT, { detail: { query: 'hello' } }))
    })

    const input = screen.getByPlaceholderText('search.placeholder') as HTMLInputElement
    expect(input.value).toBe('hello')
    expect(await screen.findByText('1/3')).toBeTruthy()
  })

  it('ignores Ctrl+F when the pane is inactive or there is no session', () => {
    const onOpenChange = vi.fn()
    const { ref } = makeChatAreaRef()
    const { rerender } = render(
      <ChatSearchBar
        open={false}
        onOpenChange={onOpenChange}
        messages={[]}
        chatAreaRef={ref}
        isActivePane={false}
        sessionId="srv::sess"
      />,
    )

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(onOpenChange).not.toHaveBeenCalled()

    rerender(
      <ChatSearchBar
        open={false}
        onOpenChange={onOpenChange}
        messages={[]}
        chatAreaRef={ref}
        isActivePane
        sessionId={null}
      />,
    )
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
