import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TriggerMessageView } from './TriggerMessageView'
import type { Message } from '../../types/message'

function triggerMessage(overrides: {
  id: string
  role: 'user' | 'assistant'
  placement: 'user' | 'notice'
  kind?: string
  label?: string
  title?: string
  body?: string
}): Message {
  return {
    info: {
      id: overrides.id,
      sessionID: 's',
      role: overrides.role,
      time: { created: 1 },
      triggerKind: overrides.kind ?? 'goal',
      triggerLabel: overrides.label ?? '目标模式',
      triggerPlacement: overrides.placement,
      triggerTitle: overrides.title ?? '继续执行目标：完成所有任务',
    },
    content: overrides.body
      ? [
          {
            id: `${overrides.id}-t`,
            sessionID: 's',
            messageID: overrides.id,
            type: 'text',
            text: overrides.body,
            synthetic: overrides.role === 'assistant',
          } as never,
        ]
      : [],
    isStreaming: false,
  } as unknown as Message
}

describe('TriggerMessageView', () => {
  it('renders goal command on the user side with source badge', () => {
    const { container } = render(
      <TriggerMessageView
        message={triggerMessage({
          id: 'g1',
          role: 'user',
          placement: 'user',
          title: '继续执行目标：完成所有任务',
          body: '完整指令正文',
        })}
      />,
    )
    expect(screen.getByText('目标模式')).toBeTruthy()
    expect(screen.getByText('继续执行目标：完成所有任务')).toBeTruthy()
    expect(screen.getByText('完整指令正文')).toBeTruthy()
    expect(container.querySelector('[data-trigger-placement="user"]')).toBeTruthy()
  })

  it('renders background-task receipt as a system notice (with synthetic body detail)', () => {
    const { container } = render(
      <TriggerMessageView
        message={triggerMessage({
          id: 'n1',
          role: 'assistant',
          placement: 'notice',
          kind: 'background-task',
          label: '后台任务',
          title: '构建完成',
          body: '<shell id="sh_1">ok</shell>',
        })}
      />,
    )
    expect(screen.getByText('后台任务')).toBeTruthy()
    expect(screen.getByText('构建完成')).toBeTruthy()
    expect(screen.getByText('<shell id="sh_1">ok</shell>')).toBeTruthy()
    expect(container.querySelector('[data-trigger-placement="notice"]')).toBeTruthy()
  })
})
