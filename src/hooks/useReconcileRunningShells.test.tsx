import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useReconcileRunningShells } from './useReconcileRunningShells'
import { backgroundJobStore } from '../store/backgroundJobStore'
import { listRunningShells } from '../api/shell'

vi.mock('../api/shell', () => ({
  listRunningShells: vi.fn(),
}))

function Harness({ sessionId }: { sessionId: string }) {
  useReconcileRunningShells(sessionId, '/dir', 'srv')
  return null
}

describe('useReconcileRunningShells', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    backgroundJobStore.clearAll()
  })

  it('keeps running jobs when the shell snapshot is unavailable (null)', async () => {
    // 旧服务端无该端点 / 网络失败：拿不到权威快照
    vi.mocked(listRunningShells).mockResolvedValue(null)
    backgroundJobStore.set('srv::s1', { id: 'job-1', status: 'running', at: 100, title: 'npm test' } as never)

    render(<Harness sessionId="srv::s1" />)
    await waitFor(() => expect(listRunningShells).toHaveBeenCalled())

    // 「查不到」不等于「没有在跑」：运行中的任务必须保持不变
    expect(backgroundJobStore.getSnapshot('srv::s1').get('job-1')?.status).toBe('running')
  })

  it('marks jobs completed when the shell snapshot is an authoritative empty list', async () => {
    vi.mocked(listRunningShells).mockResolvedValue([])
    backgroundJobStore.set('srv::s1', { id: 'job-1', status: 'running', at: 100, title: 'npm test' } as never)

    render(<Harness sessionId="srv::s1" />)
    await waitFor(() => {
      expect(backgroundJobStore.getSnapshot('srv::s1').get('job-1')?.status).toBe('completed')
    })
  })
})
