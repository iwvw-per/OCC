import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { todoStore } from '../../store/todoStore'
import { workStatusStore } from '../../store/workStatusStore'
import { WorkStatusTasksSection } from './WorkStatusSections'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}|${JSON.stringify(opts)}` : key),
  }),
}))

const KEY = 'server-a::ses_progress'

function seed(todos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }>) {
  todoStore.setTodos(
    KEY,
    todos.map((todo, index) => ({
      id: `todo-${index}`,
      content: todo.content,
      status: todo.status,
      priority: 'medium' as const,
    })),
  )
}

function renderSection() {
  return render(
    <WorkStatusTasksSection sessionId={KEY} contextLimit={0} onScrollToMessage={() => {}} onCompact={() => {}} />,
  )
}

beforeEach(() => {
  todoStore.clearAll()
  localStorage.clear()
  workStatusStore.setSectionExpanded('tasks', true)
})

describe('WorkStatusTasksSection 进度头部', () => {
  it('显示百分比', () => {
    seed([
      { content: '已完成一', status: 'completed' },
      { content: '进行中一', status: 'in_progress' },
      { content: '待办一', status: 'pending' },
    ])

    const { container } = renderSection()

    expect(container.textContent).toContain('33%')
  })

  it('显示已完成数与总数', () => {
    seed([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'completed' },
      { content: 'c', status: 'completed' },
      { content: 'd', status: 'pending' },
    ])

    const { container } = renderSection()

    expect(container.textContent).toContain('75%')
    expect(container.textContent).toContain('3/4')
  })

  it('全部完成时显示 100%', () => {
    seed([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'completed' },
    ])

    const { container } = renderSection()

    expect(container.textContent).toContain('100%')
  })

  it('cancelled 不计入总数', () => {
    seed([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'cancelled' },
    ])

    const { container } = renderSection()

    expect(container.textContent).toContain('100%')
    expect(container.textContent).not.toContain('b')
  })

  it('当前进行中的任务名出现在头部', () => {
    seed([
      { content: '收尾混用阴影', status: 'in_progress' },
      { content: '导出文档', status: 'pending' },
    ])

    renderSection()

    // 头部与列表各渲染一次，两次都出现即说明头部确实带上了当前任务
    expect(screen.getAllByText('收尾混用阴影')).toHaveLength(2)
  })

  it('没有进行中任务时不显示当前任务区', () => {
    seed([{ content: 'a', status: 'pending' }])

    const { container } = renderSection()

    expect(container.textContent).not.toContain('workStatus.todo.current')
  })

  it('进度条随百分比变化', () => {
    seed([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'pending' },
    ])

    const { container } = renderSection()

    const bar = container.querySelector('[data-task-progress-meter]')
    expect(bar).not.toBeNull()
    expect((bar as HTMLElement).style.width).toBe('50%')
  })
})
