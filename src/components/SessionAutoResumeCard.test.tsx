import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionAutoResumeCard } from './SessionAutoResumeCard'
import {
  AUTO_RESUME_RUNNING_STORAGE_KEY,
  sessionAutoResumeStore,
} from '../store/sessionAutoResumeStore'

describe('SessionAutoResumeCard', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionAutoResumeStore.resetForTest()
  })

  it('renders interrupted sessions and resumes selected ones', async () => {
    const now = Date.now()
    localStorage.setItem(
      AUTO_RESUME_RUNNING_STORAGE_KEY,
      JSON.stringify([{ sessionId: 's-1', title: 'Refactor auth', directory: '/repo', serverId: 'local', updatedAt: now }]),
    )
    sessionAutoResumeStore.resetForTest()
    sessionAutoResumeStore.reconcileOnStartup(new Set(), 'local', now)

    const onOpenSession = vi.fn()
    const onResumeSession = vi.fn(async () => {})

    render(<SessionAutoResumeCard onOpenSession={onOpenSession} onResumeSession={onResumeSession} />)

    expect(screen.getByText('Refactor auth')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Refactor auth'))
    expect(onOpenSession).toHaveBeenCalledWith('s-1', '/repo', 'local')

    fireEvent.click(screen.getByRole('button', { name: /resume|继续/i }))
    await waitFor(() => {
      expect(onResumeSession).toHaveBeenCalledTimes(1)
    })
  })
})
