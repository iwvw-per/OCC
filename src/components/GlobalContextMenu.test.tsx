// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GlobalContextMenu } from './GlobalContextMenu'
import { getContextMenuAvailability } from '../utils/contextMenuAvailability'
import { OPEN_CHAT_SEARCH_EVENT } from '../features/chat/search/chatSearch'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

function selectElementText(element: HTMLElement): void {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function mockClipboard(initialText = '') {
  const writeText = vi.fn(async () => {})
  const readText = vi.fn(async () => initialText)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText, readText },
  })
  return { writeText, readText }
}

describe('GlobalContextMenu', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    Reflect.deleteProperty(document, 'caretRangeFromPoint')
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('replaces the native context menu for selected text in a chat pane', async () => {
    const { writeText } = mockClipboard()
    const pane = document.createElement('div')
    pane.setAttribute('data-chat-pane-root', 'true')
    const paragraph = document.createElement('p')
    paragraph.textContent = 'selected text'
    pane.appendChild(paragraph)
    document.body.appendChild(pane)
    selectElementText(paragraph)

    render(<GlobalContextMenu enabled />)

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })
    expect(paragraph.dispatchEvent(event)).toBe(false)

    const copyButton = await screen.findByRole('button', { name: 'contextMenu.copy' })
    expect(screen.getByRole('button', { name: 'contextMenu.searchInChat' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'contextMenu.cut' })).toBeNull()

    fireEvent.click(copyButton)

    expect(writeText).toHaveBeenCalledWith('selected text')
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'contextMenu.copy' })).toBeNull()
    })
  })

  it('shows editable actions and pastes clipboard text into a textarea', async () => {
    const { readText } = mockClipboard('OCC')
    render(<GlobalContextMenu enabled />)
    const textarea = document.createElement('textarea')
    textarea.value = 'hello world'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.setSelectionRange(6, 11)

    fireEvent.contextMenu(textarea, { clientX: 50, clientY: 50 })

    expect(await screen.findByRole('button', { name: 'contextMenu.cut' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'contextMenu.copy' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'contextMenu.paste' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'contextMenu.selectAll' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'contextMenu.paste' }))

    await waitFor(() => {
      expect(readText).toHaveBeenCalled()
      expect(textarea.value).toBe('hello OCC')
    })
  })

  it('opens chat search with the selected text', async () => {
    mockClipboard()
    const pane = document.createElement('div')
    pane.setAttribute('data-chat-pane-root', 'true')
    const paragraph = document.createElement('p')
    paragraph.textContent = 'needle\nin text'
    pane.appendChild(paragraph)
    document.body.appendChild(pane)
    selectElementText(paragraph)
    const onOpenSearch = vi.fn()
    window.addEventListener(OPEN_CHAT_SEARCH_EVENT, onOpenSearch)

    render(<GlobalContextMenu enabled />)
    fireEvent.contextMenu(paragraph, { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('button', { name: 'contextMenu.searchInChat' }))

    expect(onOpenSearch).toHaveBeenCalledTimes(1)
    const event = onOpenSearch.mock.calls[0]?.[0] as CustomEvent<{ query?: string }>
    expect(event.detail.query).toBe('needle in text')
    window.removeEventListener(OPEN_CHAT_SEARCH_EVENT, onOpenSearch)
  })

  it('copies link addresses and plain text URLs from the context menu', async () => {
    const { writeText } = mockClipboard()
    render(<GlobalContextMenu enabled />)

    const link = document.createElement('a')
    link.href = 'https://example.com/docs'
    link.textContent = 'docs'
    document.body.appendChild(link)

    fireEvent.contextMenu(link)
    fireEvent.click(await screen.findByRole('button', { name: 'contextMenu.copyLink' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('https://example.com/docs')
    })

    writeText.mockClear()
    const paragraph = document.createElement('p')
    const textNode = document.createTextNode('see https://occ.example.dev/guide here')
    paragraph.appendChild(textNode)
    document.body.appendChild(paragraph)
    const range = document.createRange()
    range.setStart(textNode, 12)
    range.collapse(true)
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: () => range,
    })

    fireEvent.contextMenu(paragraph, { clientX: 30, clientY: 20 })
    fireEvent.click(await screen.findByRole('button', { name: 'contextMenu.copyLink' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('https://occ.example.dev/guide')
    })
  })

  it('emits quote events with the source message id and role', async () => {
    mockClipboard()
    const pane = document.createElement('div')
    pane.setAttribute('data-chat-pane-root', 'true')
    pane.setAttribute('data-pane-id', 'pane-1')
    const message = document.createElement('div')
    message.setAttribute('data-message-id', 'msg-1')
    message.setAttribute('data-message-role', 'assistant')
    const paragraph = document.createElement('p')
    paragraph.textContent = 'quoted paragraph'
    message.appendChild(paragraph)
    pane.appendChild(message)
    document.body.appendChild(pane)
    selectElementText(paragraph)
    const onQuote = vi.fn()
    window.addEventListener('occ:quote-selection', onQuote)

    render(<GlobalContextMenu enabled />)
    fireEvent.contextMenu(paragraph, { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('button', { name: 'contextMenu.quoteInInput' }))

    expect(onQuote).toHaveBeenCalledTimes(1)
    const event = onQuote.mock.calls[0]?.[0] as CustomEvent<{
      text?: string
      paneId?: string | null
      messageId?: string | null
      role?: string | null
    }>
    expect(event.detail).toMatchObject({
      text: 'quoted paragraph',
      paneId: 'pane-1',
      messageId: 'msg-1',
      role: 'assistant',
    })
    window.removeEventListener('occ:quote-selection', onQuote)
  })

  it('suppresses the menu on blank areas without actions', () => {
    render(<GlobalContextMenu enabled />)
    const blank = document.createElement('div')
    document.body.appendChild(blank)

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    expect(blank.dispatchEvent(event)).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('leaves locally handled context menus untouched', () => {
    render(<GlobalContextMenu enabled />)
    const item = document.createElement('button')
    item.textContent = 'file'
    item.addEventListener('contextmenu', event => event.preventDefault())
    document.body.appendChild(item)
    selectElementText(item)

    fireEvent.contextMenu(item)

    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('computes availability for terminal and readonly targets', () => {
    const terminal = getContextMenuAvailability(
      {
        text: '',
        hasSelection: false,
        editable: false,
        editableElement: null,
        isTextField: false,
        isTerminal: true,
        readOnly: false,
        insideChatPane: false,
        range: null,
      },
      null,
    )
    expect(terminal).toMatchObject({ cut: false, copy: true, paste: true, selectAll: false, hasAny: true })

    const readonly = getContextMenuAvailability(
      {
        text: 'locked',
        hasSelection: true,
        editable: true,
        editableElement: null,
        isTextField: true,
        isTerminal: false,
        readOnly: true,
        insideChatPane: false,
        range: null,
      },
      null,
    )
    expect(readonly).toMatchObject({ cut: false, copy: true, paste: false, selectAll: true, hasAny: true })
  })
})
