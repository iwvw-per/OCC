import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { CanonicalProjectionView } from './CanonicalProjectionView'
import {
  isCanonicalProjectionEnabled,
  parseCanonicalProjectionFlag,
  setCanonicalProjectionEnabled,
} from './projectionFlag'
import { messageStore } from '../../../store/messageStore'
import type { ApiMessage, ApiMessageWithParts } from '../../../api/types'

function userMessage(id: string, text: string): ApiMessageWithParts {
  return {
    info: {
      id,
      sessionID: 'session-1',
      role: 'user',
      time: { created: 1000 },
      agent: '',
      model: { providerID: '', modelID: '' },
    } as unknown as ApiMessage,
    parts: [
      { id: `${id}-t`, sessionID: 'session-1', messageID: id, type: 'text', text, synthetic: false } as never,
    ],
  }
}

function assistantMessage(id: string, text: string, turnId?: string): ApiMessageWithParts {
  return {
    info: {
      id,
      sessionID: 'session-1',
      role: 'assistant',
      parentID: '',
      modelID: 'm',
      providerID: 'p',
      mode: '',
      agent: '',
      path: { cwd: '', root: '' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 2000, completed: 2100 },
      finish: 'stop',
      ...(turnId ? { turnId } : {}),
    } as unknown as ApiMessage,
    parts: [
      { id: `${id}-t`, sessionID: 'session-1', messageID: id, type: 'text', text, synthetic: false } as never,
    ],
  }
}

describe('CanonicalProjectionView', () => {
  beforeEach(() => {
    messageStore.clearAll()
  })

  it('从 messageStore 的 Canonical 快照投影并渲染 RowModel 行（user/final/footer）', () => {
    messageStore.setMessages('session-1', [userMessage('u1', '你好'), assistantMessage('a1', '这是回答')])
    const { container } = render(<CanonicalProjectionView sessionKey="session-1" />)
    expect(container.querySelector('[data-testid="canonical-projection-view"]')).toBeTruthy()
    expect(screen.getByText('你好')).toBeTruthy()
    expect(screen.getByText('这是回答')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="user"]')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="final-answer"]')).toBeTruthy()
    expect(container.querySelector('[data-row-kind="footer"]')).toBeTruthy()
  })

  it('mcode 隐藏续跑（turnId 变化）在投影视图中体现为独立轮次', () => {
    const continuation: ApiMessageWithParts = {
      ...assistantMessage('a2', '续跑结果', 'turn_2'),
      info: {
        ...assistantMessage('a2', '续跑结果', 'turn_2').info,
        mcodeSource: 'thread-goal',
      } as never,
    }
    messageStore.setMessages('session-1', [
      userMessage('u1', '开始'),
      assistantMessage('a1', '第一轮结论', 'turn_1'),
      continuation,
    ])
    const { container } = render(<CanonicalProjectionView sessionKey="session-1" />)
    expect(container.querySelectorAll('[data-row-kind="trigger"]')).toHaveLength(1)
    expect(screen.getByText('续跑结果')).toBeTruthy()
    // 两轮各自有 footer
    expect(container.querySelectorAll('[data-row-kind="footer"]')).toHaveLength(2)
  })

  it('sessionKey 为空或会话不存在时渲染空行列表', () => {
    const { container } = render(<CanonicalProjectionView sessionKey="missing" />)
    expect(container.querySelectorAll('[data-testid="projected-row"]')).toHaveLength(0)
  })

  it('feature flag 纯解析与 localStorage 读写', () => {
    expect(parseCanonicalProjectionFlag('1')).toBe(true)
    expect(parseCanonicalProjectionFlag('true')).toBe(true)
    expect(parseCanonicalProjectionFlag('ON')).toBe(true)
    expect(parseCanonicalProjectionFlag('0')).toBe(false)
    expect(parseCanonicalProjectionFlag(null)).toBe(false)
    setCanonicalProjectionEnabled(true)
    expect(isCanonicalProjectionEnabled()).toBe(true)
    setCanonicalProjectionEnabled(false)
    expect(isCanonicalProjectionEnabled()).toBe(false)
  })
})
