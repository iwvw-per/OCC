import { fireEvent, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const cancelBackgroundJobMock = vi.fn()
const tryGetShellOutputMock = vi.fn()

vi.mock('../../api/opencodeFeatures', () => ({
  cancelBackgroundJob: (...args: unknown[]) => cancelBackgroundJobMock(...args),
}))

vi.mock('../../api/shell', () => ({
  tryGetShellOutput: (...args: unknown[]) => tryGetShellOutputMock(...args),
}))

// Dialog 用 useDelayedRender 延迟挂载,测试里直接渲染 children
vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ children }: { children?: unknown }) => <div>{children as never}</div>,
}))

const { BackgroundJobDialog } = await import('./BackgroundJobDialog')
import type { BackgroundJob } from './backgroundJobs'

function job(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id: 'job_1',
    kind: 'shell',
    title: 'sleep 999',
    status: 'running',
    messageId: '',
    startedAt: 1,
    ...overrides,
  }
}

function renderDialog(j: BackgroundJob, props: { onScrollToMessage?: (id: string) => void } = {}) {
  return render(<BackgroundJobDialog job={j} onClose={() => {}} {...props} />)
}

describe('BackgroundJobDialog cancel', () => {
  beforeEach(() => {
    cancelBackgroundJobMock.mockReset()
    tryGetShellOutputMock.mockReset()
    tryGetShellOutputMock.mockResolvedValue(null)
  })

  it('shows Stop for a running job and calls job.cancel', async () => {
    cancelBackgroundJobMock.mockResolvedValue(undefined)
    const { container } = renderDialog(job())

    const button = [...container.querySelectorAll('button')].find(b => /Stop|停止/.test(b.textContent || ''))
    expect(button).toBeTruthy()
    fireEvent.click(button!)

    await waitFor(() => expect(cancelBackgroundJobMock).toHaveBeenCalledWith('job_1', undefined))
  })

  it('does not show Stop for a finished job', () => {
    const { container } = renderDialog(job({ status: 'completed' }))
    const button = [...container.querySelectorAll('button')].find(b => /Stop|停止/.test(b.textContent || ''))
    expect(button).toBeUndefined()
  })

  it('surfaces the failure when cancel is rejected', async () => {
    cancelBackgroundJobMock.mockRejectedValue(new Error('not running'))
    const { container } = renderDialog(job())

    const button = [...container.querySelectorAll('button')].find(b => /Stop|停止/.test(b.textContent || ''))
    fireEvent.click(button!)

    await waitFor(() => expect(container.textContent).toContain('not running'))
  })
})
