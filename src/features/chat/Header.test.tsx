import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Header } from './Header'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('../../store', () => ({
  messageStore: { updateSessionMetadata: vi.fn() },
  useHeaderSessionMeta: () => ({
    sessionId: 'srv-1::sess-1',
    sessionDirectory: '/repo/OCC',
    sessionTitle: '同步最新代码',
  }),
}))

vi.mock('../../store/layoutStore', () => ({
  useLayoutSelector: () => false,
  layoutStore: {
    closeRightPanel: vi.fn(),
    toggleBottomPanel: vi.fn(),
    toggleRightPanel: vi.fn(),
    openRightPanel: vi.fn(),
  },
}))

vi.mock('../../store/workStatusStore', () => ({
  useWorkStatus: () => ({ enabled: false }),
  workStatusStore: { toggleEnabled: vi.fn() },
}))

vi.mock('../../contexts/useSessionContext', () => ({
  useSessionContext: () => ({ refresh: vi.fn() }),
}))

vi.mock('../../contexts/useDirectory', () => ({
  useDirectory: () => ({ currentDirectory: '/repo/OCC' }),
}))

vi.mock('./chatViewport', () => ({
  useChatViewport: () => ({
    presentation: { isCompact: false },
    interaction: { sidebarBehavior: 'docked', bottomPanelBehavior: 'docked' },
  }),
}))

vi.mock('../../utils/tauri', () => ({
  isTauri: () => false,
  isTauriMobile: () => false,
}))

describe('Header', () => {
  it('starts a new session in the current project when clicking the top project breadcrumb', () => {
    const onNewSession = vi.fn()

    render(<Header embedded onNewSession={onNewSession} />)

    const breadcrumbButton = screen.getByRole('button', { name: /OCC · sidebar\.newTaskInDirectory/i })
    expect(breadcrumbButton).toHaveTextContent('OCC')

    fireEvent.click(breadcrumbButton)

    expect(onNewSession).toHaveBeenCalledTimes(1)
    expect(onNewSession).toHaveBeenCalledWith({
      serverId: 'srv-1',
      directory: '/repo/OCC',
    })
  })
})
