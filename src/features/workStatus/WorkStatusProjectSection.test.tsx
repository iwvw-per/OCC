import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUseVcsInfo = vi.fn()
const mockAddWorktreeTab = vi.fn()

vi.mock('../../hooks/useVcsInfo', () => ({
  useVcsInfo: (...args: unknown[]) => mockUseVcsInfo(...args),
}))

vi.mock('../../store/layoutStore', () => ({
  layoutStore: {
    addWorktreeTab: (...args: unknown[]) => mockAddWorktreeTab(...args),
  },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { WorkStatusProjectSection } from './WorkStatusSections'

function renderSection() {
  return render(
    <WorkStatusProjectSection
      sessionId="s1"
      directory="/repo/occ"
      serverId="srv-1"
      contextLimit={0}
      onScrollToMessage={() => {}}
      onCompact={() => {}}
    />,
  )
}

describe('WorkStatusProjectSection', () => {
  beforeEach(() => {
    mockUseVcsInfo.mockReset()
    mockAddWorktreeTab.mockReset()
  })

  it('opens the right-side worktree panel when clicking the branch row', () => {
    mockUseVcsInfo.mockReturnValue({ vcsInfo: { branch: 'main' }, isLoading: false })

    renderSection()

    const branchButton = screen.getByRole('button', { name: 'workStatus.project.openWorktrees' })
    expect(branchButton).toHaveTextContent('main')

    fireEvent.click(branchButton)
    expect(mockAddWorktreeTab).toHaveBeenCalledTimes(1)
    expect(mockAddWorktreeTab).toHaveBeenCalledWith('right')
  })

  it('renders a non-clickable loading row while branch info is still loading', () => {
    mockUseVcsInfo.mockReturnValue({ vcsInfo: null, isLoading: true })

    renderSection()

    expect(screen.queryByRole('button', { name: 'workStatus.project.openWorktrees' })).toBeNull()
  })
})
