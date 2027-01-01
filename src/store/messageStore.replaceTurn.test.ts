import { beforeEach, describe, expect, it } from 'vitest'
import type { ApiMessageWithParts } from '../api/types'
import { messageStore } from './messageStore'

function msg(id: string, role: 'user' | 'assistant', text = ''): ApiMessageWithParts {
  return {
    info: {
      id,
      sessionID: 'session-1',
      role,
      time: { created: 1 },
    },
    parts: text
      ? [{ id: `${id}-text`, sessionID: 'session-1', messageID: id, type: 'text', text }]
      : [],
  } as unknown as ApiMessageWithParts
}

describe('messageStore.replaceTurnMessages', () => {
  beforeEach(() => {
    messageStore.clearAll()
  })

  it('keeps the synthetic continuation user message when replacing assistant process messages', () => {
    messageStore.setMessages('session-1', [
      msg('a1-continuation', 'user'),
      msg('a1-stop', 'assistant', 'reply'),
      msg('u2', 'user'),
    ])

    messageStore.replaceTurnMessages(
      'session-1',
      'a1-continuation',
      [msg('a1-tool-1', 'assistant', ''), msg('a1-tool-2', 'assistant', ''), msg('a1-stop', 'assistant', 'reply')],
      { keepLeadingMessage: true },
    )

    const ids = messageStore.getSessionState('session-1')?.messages.map(m => m.info.id)
    expect(ids).toEqual(['a1-continuation', 'a1-tool-1', 'a1-tool-2', 'a1-stop', 'u2'])
  })
})
