import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ForkMessageDialog } from './ForkMessageDialog'
import { ForkActionButton } from './MessageActionBar'
import type { Message } from '../../types/message'

const getSessionForkOptionsMock = vi.fn()
const forkSessionMock = vi.fn()
const navigateToSessionMock = vi.fn()
const getSessionStateMock = vi.fn()
const extractUserMessageContentMock = vi.fn()
const editStartMock = vi.fn()
const editMarkSyncedMock = vi.fn()
let harnessId = 'mcode'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('../../api/session', () => ({
  getSessionForkOptions: (...args: unknown[]) => getSessionForkOptionsMock(...args),
  forkSession: (...args: unknown[]) => forkSessionMock(...args),
}))

vi.mock('../../contexts/SessionNavigationContext', () => ({
  useSessionNavigation: () => ({ navigateToSession: navigateToSessionMock }),
}))

vi.mock('../../store/messageStore', () => ({
  messageStore: { getSessionState: (...args: unknown[]) => getSessionStateMock(...args) },
}))

vi.mock('../../api/message', () => ({
  extractUserMessageContent: (...args: unknown[]) => extractUserMessageContentMock(...args),
}))

vi.mock('../../store/editTransactionStore', () => ({
  editTransactionStore: {
    start: (...args: unknown[]) => editStartMock(...args),
    markSynced: (...args: unknown[]) => editMarkSyncedMock(...args),
  },
}))

vi.mock('../../api/harness/registry', () => ({
  getHarnessId: () => harnessId,
}))

vi.mock('../../components/ui', () => ({
  Dialog: ({ isOpen, children, title }: { isOpen: boolean; children: ReactNode; title?: ReactNode }) =>
    isOpen ? (
      <div role="dialog">
        <h2>{title}</h2>
        {children}
      </div>
    ) : null,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  NativeTooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  Spinner: () => <span data-testid="spinner" />,
}))

vi.mock('../../hooks/useInputCapabilities', () => ({
  useInputCapabilities: () => ({ preferTouchUi: false, canHover: true, hasCoarsePointer: false, hasTouch: false }),
}))

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ stepFinishDisplay: { latestOnly: true } }),
}))

function assistantMessage(id = 'assistant-1', sessionID = 'srv::ses_1'): Message {
  return {
    info: {
      id,
      sessionID,
      role: 'assistant',
      parentID: 'user-0',
      modelID: 'model-1',
      providerID: 'provider-1',
      mode: 'chat',
      agent: 'mavis',
      path: { cwd: '/repo', root: '/repo' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1 },
    },
    content: [{ id: 'text-1', sessionID, messageID: id, type: 'text', text: 'reply' }],
    isStreaming: false,
  }
}

function userMessage(id = 'user-1', sessionID = 'srv::ses_1'): Message {
  return {
    info: {
      id,
      sessionID,
      role: 'user',
      time: { created: 10 },
      agent: 'mavis',
      model: { modelID: 'model-1', providerID: 'provider-1' },
    },
    content: [{ id: 'utext-1', sessionID, messageID: id, type: 'text', text: 'question' }],
    isStreaming: false,
  }
}

describe('ForkMessageDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    harnessId = 'mcode'
    getSessionForkOptionsMock.mockResolvedValue({
      canFork: true,
      suggestedTitle: 'Fork of original',
      worktreeEligible: true,
    })
    forkSessionMock.mockResolvedValue({ id: 'srv::ses_fork', directory: '/repo' })
    editStartMock.mockReturnValue({ transaction: { revertTxId: 'tx-1' } })
    extractUserMessageContentMock.mockReturnValue({ text: 'question', attachments: [] })
    getSessionStateMock.mockReturnValue({ messages: [] })
  })

  it('forks an assistant message with custom title and isolated worktree', async () => {
    const onClose = vi.fn()
    render(
      <ForkMessageDialog
        isOpen
        onClose={onClose}
        sessionId="srv::ses_1"
        message={assistantMessage()}
        messageId="assistant-1"
        serverId="srv"
      />,
    )

    await waitFor(() => expect(getSessionForkOptionsMock).toHaveBeenCalledWith('srv::ses_1', 'assistant-1', 'srv'))
    const titleInput = screen.getByTestId('fork-message-title') as HTMLInputElement
    await waitFor(() => expect(titleInput.value).toBe('Fork of original'))
    fireEvent.change(titleInput, { target: { value: 'My fork' } })
    const worktree = screen.getByTestId('fork-message-worktree') as HTMLInputElement
    expect(worktree.disabled).toBe(false)
    fireEvent.click(worktree)
    fireEvent.click(screen.getByTestId('fork-message-submit'))

    await waitFor(() =>
      expect(forkSessionMock).toHaveBeenCalledWith('srv::ses_1', 'assistant-1', undefined, 'srv', {
        title: 'My fork',
        useSuggestedTitle: false,
        createIsolatedWorktree: true,
      }),
    )
    expect(onClose).toHaveBeenCalled()
    expect(navigateToSessionMock).toHaveBeenCalledWith('srv::ses_fork', '/repo')
  })

  it('forks a user message at its previous assistant boundary and restores the draft', async () => {
    getSessionStateMock.mockReturnValue({
      messages: [userMessage('user-0'), assistantMessage('assistant-prev'), userMessage('user-1')],
    })
    getSessionForkOptionsMock.mockResolvedValue({ canFork: false, unavailableReason: 'message-boundary-invalid' })
    render(
      <ForkMessageDialog
        isOpen
        onClose={vi.fn()}
        sessionId="srv::ses_1"
        message={userMessage()}
        messageId="user-1"
        serverId="srv"
      />,
    )

    await waitFor(() => expect(getSessionForkOptionsMock).toHaveBeenCalledWith('srv::ses_1', 'assistant-prev', 'srv'))
    const submit = screen.getByTestId('fork-message-submit') as HTMLButtonElement
    await waitFor(() => expect(submit.disabled).toBe(false))
    fireEvent.click(submit)

    await waitFor(() =>
      expect(forkSessionMock).toHaveBeenCalledWith('srv::ses_1', 'user-1', undefined, 'srv', {
        useSuggestedTitle: false,
        createIsolatedWorktree: false,
      }),
    )
    expect(editStartMock).toHaveBeenCalledWith(
      'srv::ses_fork',
      expect.objectContaining({
        target: expect.objectContaining({
          messageId: 'user-1',
          hiddenMessageIds: [],
          history: [expect.objectContaining({ text: 'question' })],
        }),
      }),
    )
    expect(editMarkSyncedMock).toHaveBeenCalledWith('srv::ses_fork', 'tx-1')
  })

  it('disables submission when the assistant boundary is unavailable', async () => {
    getSessionForkOptionsMock.mockResolvedValue({
      canFork: false,
      unavailableReason: 'message-boundary-invalid',
    })
    render(
      <ForkMessageDialog
        isOpen
        onClose={vi.fn()}
        sessionId="srv::ses_1"
        message={assistantMessage()}
        messageId="assistant-1"
        serverId="srv"
      />,
    )

    await waitFor(() => expect(screen.getByText('forkDialog.reasonBoundaryInvalid')).toBeInTheDocument())
    expect((screen.getByTestId('fork-message-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('opens the dialog from ForkActionButton for mcode instead of calling onFork', async () => {
    const onFork = vi.fn()
    render(<ForkActionButton message={assistantMessage()} onFork={onFork} forkMessageId="assistant-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'forkFromHere' }))

    await waitFor(() => expect(screen.getByTestId('fork-message-dialog')).toBeInTheDocument())
    expect(onFork).not.toHaveBeenCalled()
    expect(getSessionForkOptionsMock).toHaveBeenCalledWith('srv::ses_1', 'assistant-1', 'srv')
  })
})
