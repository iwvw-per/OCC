import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TimelineActiveBar } from './TimelineActiveBar'
import type { TimelineState, TimelineTask } from '../../api/timeline'

function task(id: string, extra: Partial<TimelineTask> = {}): TimelineTask {
  return {
    id,
    parent: null,
    title: id,
    description: '',
    status: 'pending',
    done: [0, 1],
    timeShare: 1,
    remaining: null,
    mode: 'serial',
    note: '',
    details: '',
    priority: null,
    createdAt: 1,
    updatedAt: 1,
    history: [],
    ...extra,
  }
}

function state(tasks: TimelineTask[]): TimelineState {
  return {
    trees: [
      {
        id: 't1',
        sessionID: 's',
        title: 'Plan',
        description: '',
        tasks,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    selected: 't1',
    annotations: [],
    reports: [],
  }
}

describe('TimelineActiveBar', () => {
  it('renders the current active task with progress and count', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([
          task('a', { status: 'done', done: [1, 1] }),
          task('b', { status: 'active', title: '收敛缓存层', done: [1, 2] }),
        ])}
        onToggle={() => {}}
      />,
    )
    const bar = container.querySelector('[data-timeline-active-bar]')
    expect(bar).toBeTruthy()
    expect(bar?.getAttribute('data-timeline-active-task')).toBe('b')
    expect(screen.getByText('收敛缓存层')).toBeTruthy()
    expect(bar?.textContent).toContain('1/2')
  })

  it('renders the active task priority before its title', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([task('a', { status: 'active', title: '修优先级', priority: 'P1' })])}
        onToggle={() => {}}
      />,
    )
    const bar = container.querySelector('[data-timeline-active-bar]') as HTMLElement
    expect(screen.getByText('P1')).toBeTruthy()
    expect(bar.textContent!.indexOf('P1')).toBeLessThan(bar.textContent!.indexOf('修优先级'))
  })

  it('renders the overall progress bar with its segment parts', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([
          task('a', { status: 'done', done: [1, 1] }),
          task('b', { status: 'active', title: '收敛缓存层', done: [1, 2] }),
        ])}
        onToggle={() => {}}
      />,
    )
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('75')
    expect(bar.className).toContain('border-edge')
    expect(container.querySelector('[data-timeline-active-progress] [data-part="done"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-active-progress] [data-part="active"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-active-progress] [data-part="done"]')?.className).toContain('timeline-progress-fill')
    expect(container.querySelector('[data-timeline-active-progress] [data-part="active"]')?.className).toContain('timeline-progress-fill')
  })

  it('点击进度段显示该段任务明细', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([
          task('a', { status: 'done', done: [1, 1] }),
          task('b', { status: 'active', title: '收敛缓存层', done: [1, 2] }),
        ])}
        onToggle={() => {}}
      />,
    )
    const donePart = container.querySelector('[data-timeline-active-progress] [data-part="done"]') as HTMLElement
    fireEvent.click(donePart)
    expect(screen.getByText('a')).toBeTruthy()
  })

  it('shows the primary task and a count when several tasks are active', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([
          task('a', { status: 'active', title: '跑测试' }),
          task('b', { status: 'active', title: '写文档' }),
        ])}
        onToggle={() => {}}
      />,
    )
    expect(screen.getByText('跑测试')).toBeTruthy()
    expect(container.querySelector('[data-timeline-active-bar]')?.textContent).toContain('+1')
  })

  it('shows the task description as a footer when present', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([task('a', { status: 'active', description: '先补回归测试' })])}
        onToggle={() => {}}
      />,
    )
    expect(container.querySelector('[data-timeline-task-description]')?.textContent).toBe('先补回归测试')
  })

  it('toggles the timeline panel from the action button', () => {
    const onToggle = vi.fn()
    const { container } = render(
      <TimelineActiveBar state={state([task('a', { status: 'active' })])} onToggle={onToggle} />,
    )
    const button = container.querySelector('[data-timeline-action]') as HTMLButtonElement
    expect(button.getAttribute('data-timeline-action')).toBe('open')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('switches to a collapse button with its icon when the timeline panel is open', () => {
    const { container } = render(
      <TimelineActiveBar state={state([task('a', { status: 'active' })])} open onToggle={() => {}} />,
    )
    const button = container.querySelector('[data-timeline-action]') as HTMLButtonElement
    expect(button.getAttribute('data-timeline-action')).toBe('collapse')
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.className).toContain('bg-selected')
    expect(button.querySelector('.lucide-panel-right-close')).toBeTruthy()
    expect(button.querySelector('.lucide-eye')).toBeNull()
  })

  it('renders nothing without an active task', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([task('a', { status: 'done' }), task('b', { status: 'pending' })])}
        onToggle={() => {}}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing without a tree', () => {
    const { container } = render(
      <TimelineActiveBar state={{ trees: [], selected: null, annotations: [], reports: [] }} onToggle={() => {}} />,
    )
    expect(container.firstChild).toBeNull()
  })
})
