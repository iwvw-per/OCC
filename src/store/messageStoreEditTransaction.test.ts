import { beforeEach, describe, expect, it } from 'vitest'
import { messageStore } from './messageStore'
import { editTransactionStore } from './editTransactionStore'
import type { ApiMessage, ApiMessageWithParts } from '../api/types'

function message(id: string, role: 'user' | 'assistant', text: string, turnId?: string): ApiMessageWithParts {
  return {
    info: {
      id,
      sessionID: 'session-1',
      role,
      ...(role === 'user'
        ? { agent: '', model: { providerID: '', modelID: '' } }
        : {
            parentID: '',
            modelID: 'm',
            providerID: 'p',
            mode: '',
            agent: '',
            path: { cwd: '', root: '' },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: 'stop',
          }),
      time: { created: 1000, completed: 1100 },
      ...(turnId ? { turnId } : {}),
    } as unknown as ApiMessage,
    parts: [{ id: `${id}-t`, sessionID: 'session-1', messageID: id, type: 'text', text, synthetic: false } as never],
  }
}

describe('messageStore + editTransactionStore 可见性集成', () => {
  beforeEach(() => {
    messageStore.clearAll()
    editTransactionStore.reset()
  })

  it('活动事务按 hiddenMessageIds 隐藏消息，取消后恢复；无关通知不被误伤', () => {
    messageStore.setMessages('session-1', [
      message('u1', 'user', '第一问', 'turn_1'),
      message('a1', 'assistant', '第一答', 'turn_1'),
      message('u2', 'user', '第二问', 'turn_2'),
      message('a2', 'assistant', '第二答', 'turn_2'),
      message('notice', 'assistant', '背景通知', 'turn_old'),
    ])
    expect(messageStore.getVisibleMessages('session-1')).toHaveLength(5)

    editTransactionStore.start('session-1', {
      revertTxId: 'rtx_1',
      target: {
        messageId: 'u2',
        turnId: 'turn_2',
        createdAt: 1000,
        boundaryIndex: 2,
        hiddenMessageIds: ['u2', 'a2'],
        history: [{ messageId: 'u2', text: '第二问', attachments: [] }],
      },
    })
    expect(messageStore.getVisibleMessages('session-1').map(m => m.info.id)).toEqual(['u1', 'a1', 'notice'])

    // 同 turnId 且越过边界的迟到消息一并被屏蔽
    messageStore.handleMessageUpdated({
      ...message('late', 'assistant', '迟到消息', 'turn_2').info,
    })
    expect(messageStore.getVisibleMessages('session-1').map(m => m.info.id)).toEqual(['u1', 'a1', 'notice'])

    editTransactionStore.cancel('session-1', 'rtx_1')
    expect(messageStore.getVisibleMessages('session-1').map(m => m.info.id)).toEqual(['u1', 'a1', 'u2', 'a2', 'notice', 'late'])
  })
})
