import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GoalBar } from './GoalBar'
import type { GoalState } from '../../api/pluginRpc'

function goal(overrides: Partial<GoalState> = {}): GoalState {
  return {
    id: 'g1',
    objective: '把文档补齐',
    status: 'active',
    rounds: 3,
    maxRounds: 50,
    boot: 'b',
    updatedAt: 1,
    ...overrides,
  }
}

describe('GoalBar', () => {
  it('renders the objective, status and rounds when continuing', () => {
    const { container } = render(<GoalBar goal={goal()} onCommand={() => {}} />)
    const bar = container.querySelector('[data-goal-bar]')
    expect(bar).toBeTruthy()
    expect(bar?.getAttribute('data-goal-status')).toBe('active')
    expect(screen.getAllByText('把文档补齐').length).toBeGreaterThan(0)
    expect(bar?.textContent).toContain('3/50')
  })

  it('toggles the goal body from the header button', () => {
    const { container } = render(<GoalBar goal={goal()} onCommand={() => {}} />)
    const body = container.querySelector('[data-dock-collapsible]') as HTMLElement
    expect(body.getAttribute('data-state')).toBe('closed')
    expect(screen.getByRole('button', { name: /^(目标|Goal)/ }).getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: /^(目标|Goal)/ }))
    expect(body.getAttribute('data-state')).toBe('open')
    expect(screen.getByRole('button', { name: /^(目标|Goal)/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('hides rounds before any continuation (rounds === 0)', () => {
    const { container } = render(<GoalBar goal={goal({ rounds: 0 })} onCommand={() => {}} />)
    const bar = container.querySelector('[data-goal-bar]')
    expect(bar?.textContent).not.toContain('0/50')
  })

  it('sends /goal pause while active and /goal resume when paused', () => {
    const onCommand = vi.fn()
    const { rerender } = render(<GoalBar goal={goal({ status: 'active' })} onCommand={onCommand} />)
    fireEvent.click(screen.getByRole('button', { name: /pause|暂停/i }))
    expect(onCommand).toHaveBeenCalledWith('/goal pause')

    onCommand.mockClear()
    rerender(<GoalBar goal={goal({ status: 'paused' })} onCommand={onCommand} />)
    fireEvent.click(screen.getByRole('button', { name: /resume|继续/i }))
    expect(onCommand).toHaveBeenCalledWith('/goal resume')
  })

  it('sends /goal clear from the clear button', () => {
    const onCommand = vi.fn()
    render(<GoalBar goal={goal()} onCommand={onCommand} />)
    fireEvent.click(screen.getByRole('button', { name: /clear|清除/i }))
    expect(onCommand).toHaveBeenCalledWith('/goal clear')
  })

  it('shows the reason on a separate footer line when present', () => {
    const { container } = render(
      <GoalBar goal={goal({ status: 'paused', reason: '等待外部依赖' })} onCommand={() => {}} />,
    )
    const reasonEl = container.querySelector('[data-goal-reason]')
    expect(reasonEl?.textContent).toBe('等待外部依赖')
  })

  it('opens a details dialog showing full objective and result', () => {
    render(
      <GoalBar
        goal={goal({
          status: 'complete',
          objective: '分析程序所有代码并精简冗余实现',
          reason: 'Verified work across all parts of the objective.',
        })}
        onCommand={() => {}}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /details|详情/i }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('分析程序所有代码并精简冗余实现')
    expect(dialog.textContent).toContain('Verified work across all parts of the objective.')
  })

  it('shows empty result placeholder in details dialog when reason is absent', () => {
    render(<GoalBar goal={goal({ status: 'active', reason: undefined })} onCommand={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /details|详情/i }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toMatch(/暂无结果说明|No result note yet/)
  })
})
