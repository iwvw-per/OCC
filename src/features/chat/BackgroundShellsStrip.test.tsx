import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BackgroundShellsStrip } from './BackgroundShellsStrip'

const liveJobs = vi.hoisted(
  () => new Map<string, { id: string; status: 'running' | 'completed'; at: number; title: string }>(),
)

vi.mock('../../store/backgroundJobStore', () => ({
  useLiveBackgroundJobs: () => liveJobs,
}))

vi.mock('../../store/childSessionStore', () => ({
  useChildSessions: () => [],
}))

vi.mock('../../api/opencodeFeatures', () => ({
  cancelBackgroundJob: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../workStatus/BackgroundJobDialog', () => ({
  BackgroundJobDialog: () => null,
}))

describe('BackgroundShellsStrip', () => {
  it('默认折叠为一行，展开后才显示任务列表', () => {
    liveJobs.clear()
    liveJobs.set('job-1', { id: 'job-1', status: 'running', at: 2, title: 'npm run dev' })
    liveJobs.set('job-2', { id: 'job-2', status: 'running', at: 1, title: 'vitest --watch' })

    const { container } = render(<BackgroundShellsStrip sessionId="s1" />)

    expect(screen.getByText(/后台命令 2 条运行中|2 background shell running/)).toBeInTheDocument()
    const body = container.querySelector('[data-dock-collapsible]') as HTMLElement
    expect(body.getAttribute('data-state')).toBe('closed')
    expect(body.className).toContain('grid-rows-[0fr]')
    expect(body.hasAttribute('inert')).toBe(true)
    expect(screen.getByRole('button', { name: /全部停止|Stop all/i })).toBeInTheDocument()

    const toggle = screen.getByRole('button', { name: /后台命令 2 条运行中|2 background shell running/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(body.getAttribute('data-state')).toBe('open')
    expect(body.className).toContain('grid-rows-[1fr]')
    expect(body.hasAttribute('inert')).toBe(false)
    expect(screen.getByText('npm run dev')).toBeInTheDocument()
    expect(screen.getByText('vitest --watch')).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(body.getAttribute('data-state')).toBe('closed')
    expect(body.className).toContain('grid-rows-[0fr]')
  })

  it('单条任务时折叠行不显示全部停止按钮', () => {
    liveJobs.clear()
    liveJobs.set('job-1', { id: 'job-1', status: 'running', at: 1, title: 'npm run dev' })

    render(<BackgroundShellsStrip sessionId="s1" />)

    expect(screen.getByText(/后台命令 1 条运行中|1 background shell running/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /全部停止|Stop all/i })).not.toBeInTheDocument()
  })
})
