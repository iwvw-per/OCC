import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { LiveTurnView } from './LiveTurnView'
import { liveTurnStore } from './liveTurnStore'
import type { ConversationSnapshot } from '../../../api/conversation/canonical'

function runningSnapshot(): ConversationSnapshot {
  return {
    sessionId: 's1',
    revision: 1,
    turns: [
      {
        id: 'turn_1',
        ordinal: 0,
        outcome: 'running',
        anchor: { orderKey: 0 },
        segments: [
          {
            id: 'seg-1',
            turnId: 'turn_1',
            ordinal: 0,
            trigger: { kind: 'user' },
            outcome: 'running',
            range: { messageCount: 1 },
            steps: [
              {
                id: 'a1',
                turnId: 'turn_1',
                ordinal: 0,
                outcome: 'tool-calls',
                time: { created: 100 },
                isStreaming: true,
                parts: [{ type: 'text', id: 'p1', text: '正在分析问题…', kind: 'commentary', isStreaming: true }],
              },
            ],
          },
        ],
      },
    ],
    compactions: [],
    notices: [],
  }
}

describe('LiveTurnView', () => {
  beforeEach(() => {
    liveTurnStore.reset()
  })

  it('渲染活动轮 Canonical 的当前文本，不产出 final-answer，footer 显示运行中', () => {
    liveTurnStore.init('srv::s1', runningSnapshot())
    const { container } = render(<LiveTurnView sessionKey="srv::s1" />)
    expect(container.querySelector('[data-testid="live-turn-view"]')).toBeTruthy()
    expect(screen.getByText('正在分析问题…')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="final-answer"]')).toBeNull()
    expect(container.querySelector('[data-row-kind="footer"]')?.textContent).toContain('处理中')
  })

  it('liveTurnStore 合批 patch 后视图随之更新；断线显示重连提示', () => {
    liveTurnStore.init('srv::s1', runningSnapshot())
    render(<LiveTurnView sessionKey="srv::s1" />)
    act(() => {
      liveTurnStore.enqueue('srv::s1', {
        type: 'part.delta',
        seq: 1,
        turnId: 'turn_1',
        segmentId: 'seg-1',
        stepId: 'a1',
        partId: 'p1',
        field: 'text',
        delta: '继续输出',
        offset: '正在分析问题…'.length,
      })
      liveTurnStore.flush('srv::s1')
    })
    expect(screen.getByText('正在分析问题…继续输出')).toBeTruthy()

    act(() => {
      liveTurnStore.enqueue('srv::s1', { type: 'connection.state', seq: 2, sessionId: 's1', state: 'disconnected' })
      liveTurnStore.flush('srv::s1')
    })
    expect(screen.getByText('连接中断，重连中…')).toBeTruthy()
  })

  it('没有实时状态时渲染空视图', () => {
    const { container } = render(<LiveTurnView sessionKey="missing" />)
    expect(container.querySelectorAll('[data-testid="projected-row"]')).toHaveLength(0)
  })
})
