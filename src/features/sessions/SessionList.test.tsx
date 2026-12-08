import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiSession } from '../../api'
import { pinnedSessionsStore } from '../../store/pinnedSessionsStore'
import { SessionListItem } from './SessionList'

const { useSessionActiveEntryMock, useHasUnreadCompletedNotificationMock, markSessionNotificationsReadMock } = vi.hoisted(() => ({
  useSessionActiveEntryMock: vi.fn(),
  useHasUnreadCompletedNotificationMock: vi.fn(),
  markSessionNotificationsReadMock: vi.fn(),
}))

vi.mock('../../store/activeSessionStore', () => ({
  useSessionActiveEntry: (...args: unknown[]) => useSessionActiveEntryMock(...args),
}))

vi.mock('../../store/notificationStore', () => ({
  notificationStore: {
    markSessionNotificationsRead: markSessionNotificationsReadMock,
  },
  useHasUnreadCompletedNotification: (...args: unknown[]) => useHasUnreadCompletedNotificationMock(...args),
}))

vi.mock('../../hooks/useInputCapabilities', () => ({
  useInputCapabilities: () => ({ preferTouchUi: false }),
}))

vi.mock('../../components/ui/ConfirmDialog', () => ({
  ConfirmDialog: () => null,
}))

vi.mock('../chat/sidebar/SessionChildrenSlot', () => ({
  SessionChildrenSlot: () => null,
}))

describe('SessionListItem', () => {
  const session: ApiSession = {
    id: 'session-1',
    title: 'Session One',
    directory: '/workspace/demo',
    time: { updated: 1 },
  } as ApiSession

  beforeEach(() => {
    useSessionActiveEntryMock.mockReturnValue(null)
    useHasUnreadCompletedNotificationMock.mockReturnValue(false)
    markSessionNotificationsReadMock.mockReset()
    pinnedSessionsStore.unpin('session-1')
  })

  it('renders the session row as a semantic button and selects it', () => {
    const onSelect = vi.fn()

    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={onSelect}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Session One/i }))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(markSessionNotificationsReadMock).toHaveBeenCalledWith('local::session-1', 'completed')
  })

  it('keeps the full session row clickable outside the inner content button', () => {
    const onSelect = vi.fn()

    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={onSelect}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
      />,
    )

    const sessionButton = screen.getByRole('button', { name: /Session One/i })
    const sessionRow = sessionButton.parentElement

    expect(sessionRow).not.toBeNull()

    fireEvent.click(sessionRow!)

    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('keeps the full minimal row clickable outside the inner content button', () => {
    const onSelect = vi.fn()

    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={onSelect}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
        density="minimal"
      />,
    )

    const sessionButton = screen.getByRole('button', { name: /Session One/i })
    const sessionRow = sessionButton.parentElement

    expect(sessionRow).not.toBeNull()

    fireEvent.click(sessionRow!)

    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('pins and unpins a session from the row action', () => {
    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /pin/i }))

    expect(pinnedSessionsStore.isPinned('session-1')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /unpin/i }))

    expect(pinnedSessionsStore.isPinned('session-1')).toBe(false)
  })

  it('toggles selection when the row is clicked in edit mode', () => {
    const onToggleCheck = vi.fn()

    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
        isEditMode
        isChecked={false}
        onToggleCheck={onToggleCheck}
      />,
    )

    fireEvent.click(screen.getByText('Session One'))

    expect(onToggleCheck).toHaveBeenCalledTimes(1)
  })

  it('keeps the pin button outside the conversation card in minimal density', () => {
    const onSelect = vi.fn()

    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={onSelect}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
        density="minimal"
      />,
    )

    const sessionButton = screen.getByRole('button', { name: /Session One/i })
    const sessionCard = sessionButton.parentElement
    const pinButton = screen.getByRole('button', { name: /pin/i })

    expect(sessionCard).not.toBeNull()
    expect(sessionCard?.contains(pinButton)).toBe(false)

    fireEvent.click(pinButton)

    expect(pinnedSessionsStore.isPinned('session-1')).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('shows and toggles the pin button on touch minimal rows when selected and idle', () => {
    const onSelect = vi.fn()

    render(
      <SessionListItem
        session={session}
        isSelected
        onSelect={onSelect}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi
        density="minimal"
      />,
    )

    const pinButton = screen.getByRole('button', { name: /pin/i })
    expect(pinButton).toHaveClass('opacity-65', 'pointer-events-auto')
    expect(pinButton).not.toHaveClass('pointer-events-none')

    fireEvent.click(pinButton)

    expect(pinnedSessionsStore.isPinned('session-1')).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()

    const unpinButton = screen.getByRole('button', { name: /unpin/i })
    expect(unpinButton).toHaveClass('opacity-100', 'pointer-events-auto', 'text-accent-main-100')
  })

  it('shows the pin button on touch minimal rows when pinned even if not selected', () => {
    pinnedSessionsStore.pin({
      sessionId: session.id,
      directory: session.directory || '',
      title: session.title || '',
    })

    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi
        density="minimal"
      />,
    )

    const unpinButton = screen.getByRole('button', { name: /unpin/i })
    expect(unpinButton).toHaveClass('opacity-100', 'pointer-events-auto', 'text-accent-main-100')

    fireEvent.click(unpinButton)

    expect(pinnedSessionsStore.isPinned('session-1')).toBe(false)
  })

  it('keeps the pin button hidden and non-interactive on unselected unpinned touch minimal rows', () => {
    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi
        density="minimal"
      />,
    )

    const pinButton = screen.getByRole('button', { name: /pin/i })
    expect(pinButton).toHaveClass('opacity-0', 'pointer-events-none')
  })

  it('keeps status indicator priority over pin button on touch minimal rows', () => {
    useSessionActiveEntryMock.mockReturnValue({ status: { type: 'busy' } })

    const { rerender } = render(
      <SessionListItem
        session={session}
        isSelected
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi
        density="minimal"
      />,
    )

    expect(screen.getByRole('button', { name: /pin/i })).toHaveClass('opacity-0', 'pointer-events-none')

    useSessionActiveEntryMock.mockReturnValue(null)
    useHasUnreadCompletedNotificationMock.mockReturnValue(true)

    rerender(
      <SessionListItem
        session={session}
        isSelected
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi
        density="minimal"
      />,
    )

    expect(screen.getByRole('button', { name: /pin/i })).toHaveClass('opacity-0', 'pointer-events-none')
  })

  it('opens context menu on long press in touch minimal rows and suppresses follow-up click', () => {
    vi.useFakeTimers()
    try {
      const onSelect = vi.fn()

      render(
        <SessionListItem
          session={session}
          isSelected={false}
          onSelect={onSelect}
          onDelete={vi.fn()}
          onRename={vi.fn()}
          preferTouchUi
          density="minimal"
        />,
      )

      const sessionButton = screen.getByRole('button', { name: /Session One/i })

      fireEvent.touchStart(sessionButton, {
        touches: [{ clientX: 40, clientY: 60 }],
      })

      act(() => {
        vi.advanceTimersByTime(500)
      })

      expect(screen.getByRole('menu')).toBeInTheDocument()

      fireEvent.touchEnd(sessionButton)
      fireEvent.click(sessionButton)

      expect(onSelect).not.toHaveBeenCalled()

      fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: /pin/i }))

      expect(pinnedSessionsStore.isPinned('session-1')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reveals desktop minimal pin button only on hover or focus', () => {
    render(
      <SessionListItem
        session={session}
        isSelected={false}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        preferTouchUi={false}
        density="minimal"
      />,
    )

    const pinButton = screen.getByRole('button', { name: /pin/i })
    expect(pinButton).toHaveClass(
      'opacity-0',
      'pointer-events-none',
      'group-hover:opacity-100',
      'group-hover:pointer-events-auto',
    )
  })
})
