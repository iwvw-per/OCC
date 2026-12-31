import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useReconcileBackgroundJobs } from './useReconcileBackgroundJobs'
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
