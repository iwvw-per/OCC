import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKGROUND_JOB_RECONCILE_INTERVAL_MS,
  useReconcileBackgroundJobs,
} from './useReconcileBackgroundJobs'
import { backgroundJobStore } from '../store/backgroundJobStore'
import { listBackgroundJobs } from '../api/opencodeFeatures'

vi.mock('../api/opencodeFeatures', () => ({
  listBackgroundJobs: vi.fn(),
}))

function Harness({ sessionId }: { sessionId: string | null }) {
  useReconcileBackgroundJobs(sessionId, 'srv')
  return null
}

describe('useReconcileBackgroundJobs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    backgroundJobStore.clearAll()
  })

  it('settles running jobs missing from the authoritative registry', async () => {
    vi.mocked(listBackgroundJobs).mockResolvedValue([])
    backgroundJobStore.set('srv::s1', {
      id: 'stale-shell',
      status: 'running',
      at: 100,
      title: 'grep old command',
      authoritative: true,
    })

    render(<Harness sessionId="srv::s1" />)

    await waitFor(() => {
      expect(backgroundJobStore.getSnapshot('srv::s1').get('stale-shell')?.status).toBe('completed')
    })
    expect(listBackgroundJobs).toHaveBeenCalledTimes(1)
  })

  it('polls while a job is running so a missed completion event still settles it', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(listBackgroundJobs)
        .mockResolvedValueOnce([
          { id: 'job-poll', sessionID: 's1', status: 'running', title: 'long task', time: { started: 100 } },
        ] as never)
        .mockResolvedValueOnce([])

      backgroundJobStore.set('srv::s1', {
        id: 'job-poll',
        status: 'running',
        at: 100,
        title: 'long task',
        authoritative: true,
      })

      render(<Harness sessionId="srv::s1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(backgroundJobStore.getSnapshot('srv::s1').get('job-poll')?.status).toBe('running')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(BACKGROUND_JOB_RECONCILE_INTERVAL_MS)
      })
      expect(backgroundJobStore.getSnapshot('srv::s1').get('job-poll')?.status).toBe('completed')
      expect(listBackgroundJobs).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not trigger a duplicate fetch after applying authoritative jobs', async () => {
    vi.mocked(listBackgroundJobs).mockResolvedValue([
      { id: 'job-1', sessionID: 's1', status: 'running', title: 'npm test', time: { started: 100 } },
    ] as never)

    render(<Harness sessionId="srv::s1" />)

    await waitFor(() => {
      expect(backgroundJobStore.getSnapshot('srv::s1').get('job-1')?.status).toBe('running')
    })

    // 写入权威结果后不应反过来再触发第二次 listBackgroundJobs
    expect(listBackgroundJobs).toHaveBeenCalledTimes(1)
  })
})
