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
