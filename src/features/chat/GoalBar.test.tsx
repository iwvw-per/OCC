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
  it('renders the objective, status and rounds', () => {
    const { container } = render(<GoalBar goal={goal()} onCommand={() => {}} />)
    const bar = container.querySelector('[data-goal-bar]')
    expect(bar).toBeTruthy()
    expect(bar?.getAttribute('data-goal-status')).toBe('active')
    expect(screen.getByText('把文档补齐')).toBeTruthy()
    expect(bar?.textContent).toContain('3/50')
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

  it('shows the reason when present', () => {
    const { container } = render(<GoalBar goal={goal({ status: 'paused', reason: '等待外部依赖' })} onCommand={() => {}} />)
    expect(container.textContent).toContain('等待外部依赖')
  })
})
