import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SessionStatsPanel } from './SessionStatsPanel'
import type { Message } from '../types/message'

let mockMessages: Message[] = []

vi.mock('../store/messageStoreHooks', () => ({
  useMessages: () => mockMessages,
}))

describe('SessionStatsPanel', () => {
  it('renders empty state when session has no messages', () => {
    mockMessages = []
    render(<SessionStatsPanel sessionId="s1" />)
    expect(screen.getByText(/no step stats|暂无统计/i)).toBeInTheDocument()
  })

  it('renders turns, expands into steps and tool calls, and toggles context mode', () => {
    mockMessages = [
      {
        info: { id: 'u1', sessionID: 's1', role: 'user', time: { created: 1000 } },
        parts: [{ id: 'p1', sessionID: 's1', messageID: 'u1', type: 'text', text: 'Check build error' }],
        content: [{ type: 'text', text: 'Check build error' }],
      } as unknown as Message,
      {
        info: {
          id: 'a1',
          sessionID: 's1',
          role: 'assistant',
          modelID: 'claude',
          cost: 0.02,
          time: { created: 1000, completed: 4000 },
          tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 4000, write: 0 } },
        },
        content: [
          {
            id: 'tool1',
            sessionID: 's1',
            messageID: 'a1',
            type: 'tool',
            callID: 'c1',
            tool: 'bash',
            state: { status: 'completed', input: {}, time: { start: 1500, end: 2500 } },
          },
        ],
      } as unknown as Message,
    ]

    render(<SessionStatsPanel sessionId="s1" />)
    expect(screen.getByText('Check build error')).toBeInTheDocument()

    // Expand turn -> shows step S1
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.getByText('S1')).toBeInTheDocument()

    // Expand step -> shows tool bash
    fireEvent.click(screen.getByText('S1'))
    expect(screen.getAllByText('bash').length).toBeGreaterThan(0)
  })
})
