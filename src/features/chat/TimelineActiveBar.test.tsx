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
    expect(screen.getAllByText('收敛缓存层').length).toBeGreaterThan(0)
    expect(bar?.textContent).not.toContain('当前任务')
    expect(bar?.textContent).toContain('1/2')
    expect(container.querySelector('[data-dock-collapsible]')?.getAttribute('data-state')).toBe('closed')
    expect(container.querySelector('[data-timeline-active-bar]')?.className).toContain('rounded-composer-dock')
  })

  it('renders the active task priority before its title', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([task('a', { status: 'active', title: '修优先级', priority: 'P1' })])}
        onToggle={() => {}}
      />,
    )
    const bar = container.querySelector('[data-timeline-active-bar]') as HTMLElement
    expect(screen.getAllByText('P1').length).toBeGreaterThan(0)
    expect(screen.getAllByText('修优先级').length).toBeGreaterThan(0)
    expect(bar.textContent!.indexOf('P1')).toBeLessThan(bar.textContent!.indexOf('修优先级'))
  })

  it('shows the progress bar when collapsed and the full task tree when expanded', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([
          task('a', { status: 'done', done: [1, 1], title: '父任务' }),
          task('b', { parent: 'a', status: 'active', title: '子任务', done: [1, 2] }),
        ])}
        onToggle={() => {}}
      />,
    )
    expect(container.querySelector('[data-dock-collapsible]')?.getAttribute('data-state')).toBe('closed')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')

    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(container.querySelector('[data-dock-collapsible]')?.getAttribute('data-state')).toBe('open')

    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('50')
    expect(container.querySelector('[data-timeline-active-progress] [data-part="done"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-active-progress] [data-part="active"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-active-progress] [data-part="done"]')?.className).toContain(
      'timeline-progress-fill',
    )

    const tree = container.querySelector('[data-timeline-task-tree]') as HTMLElement
    expect(tree.className).toContain('max-h-')
    expect(tree.className).toContain('overflow-y-auto')
    expect(tree.textContent).toContain('父任务')
    expect(tree.textContent).toContain('子任务')
    expect(container.querySelector('[data-timeline-task-id="a"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-task-id="b"]')).toBeTruthy()
  })

  it('renders task priority before the title and draws aligned guides for nested tasks', () => {
    const { container } = render(
      <TimelineActiveBar
        state={state([
          task('root', { status: 'active', title: '根任务' }),
          task('child', { parent: 'root', status: 'active', title: '子任务', priority: 'P1' }),
          task('grandchild', { parent: 'child', status: 'active', title: '孙任务' }),
        ])}
        onToggle={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const root = container.querySelector('[data-timeline-task-id="root"]') as HTMLElement
    const child = container.querySelector('[data-timeline-task-id="child"]') as HTMLElement
    const grandchild = container.querySelector('[data-timeline-task-id="grandchild"]') as HTMLElement
    expect(root.querySelectorAll('[data-timeline-guide]')).toHaveLength(0)
    expect(child.querySelectorAll('[data-timeline-guide]')).toHaveLength(1)
    expect(grandchild.querySelectorAll('[data-timeline-guide]')).toHaveLength(2)
    expect(child.querySelectorAll('[data-timeline-guide="connector"]')).toHaveLength(1)
    expect(grandchild.querySelectorAll('[data-timeline-guide="branch"]')).toHaveLength(1)
    expect(child.textContent!.indexOf('P1')).toBeLessThan(child.textContent!.indexOf('子任务'))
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
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const donePart = container.querySelector('[data-timeline-active-progress] [data-part="done"]') as HTMLElement
    fireEvent.click(donePart)
    expect(screen.getAllByText('a').length).toBeGreaterThan(0)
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
    expect(screen.getAllByText('跑测试').length).toBeGreaterThan(0)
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
