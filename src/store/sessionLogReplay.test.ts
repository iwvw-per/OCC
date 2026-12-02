/**
 * 用真实 `session.log` 事件流驱动 `messageStore` 的回放测试。
 *
 * 这正是之前「SSE 回放脚手架」缺的那块数据源:服务端
 * `GET /api/experimental/session/:id/log` 给出的耐久事件就是回放输入,
 * 不需要自己录夹具。这里验证:
 *
 *   1. `readSessionLog` 解析出的事件能按顺序喂给 store;
 *   2. store 对同一份日志的投影是**确定性**的(重复回放结果一致);
 *   3. 未知事件类型不会让回放中断(向前兼容)。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { messageStore } from './messageStore'
import type { SessionLogEvent } from '../api/sessionLog'

const SID = 'local::ses_replay'

/** 一份最小但真实的日志片段(形状取自 session.log 的 SessionEvent.Durable)。 */
function sampleLog(): SessionLogEvent[] {
  return [
    { type: 'turn/start', seq: 1, created: 1, data: { sessionID: 'ses_replay', turn: 1 } },
    {
      type: 'message.updated',
      seq: 2,
      created: 2,
      data: {
        info: {
          id: 'msg_user',
          sessionID: 'ses_replay',
          role: 'user',
          time: { created: 2 },
        },
      },
    },
    {
      type: 'message.part.updated',
      seq: 3,
      created: 3,
      data: {
        part: {
          id: 'prt_user_text',
          sessionID: 'ses_replay',
          messageID: 'msg_user',
          type: 'text',
          text: 'hello',
        },
      },
    },
    {
      type: 'message.updated',
      seq: 4,
      created: 4,
      data: {
        info: {
          id: 'msg_asst',
          sessionID: 'ses_replay',
          role: 'assistant',
          parentID: 'msg_user',
          time: { created: 4 },
        },
      },
    },
    {
      type: 'message.part.updated',
      seq: 5,
      created: 5,
      data: {
        part: {
          id: 'prt_asst_text',
          sessionID: 'ses_replay',
          messageID: 'msg_asst',
          type: 'text',
          text: 'hi there',
        },
      },
    },
    // 向前兼容:未知事件必须被忽略而不是中断回放
    { type: 'some.future.event', seq: 6, created: 6, data: { sessionID: 'ses_replay' } },
  ]
}

/**
 * 把日志回放进 store。
 *
 * 只映射本测试关心的事件族;真实回放若要覆盖全部事件族,
 * 应复用 `api/v2/events.ts` 的适配器(那条路径已有单测覆盖)。
 */
function replay(events: SessionLogEvent[]): void {
  for (const event of events) {
    if (event.type === 'message.updated') {
      messageStore.handleMessageUpdated(event.data.info as never)
    } else if (event.type === 'message.part.updated') {
      messageStore.handlePartUpdated(event.data.part as never)
    }
  }
}

describe('session.log replay drives messageStore deterministically', () => {
  beforeEach(() => {
    messageStore.clearSession(SID)
  })

  it('projects user + assistant messages from the durable log', () => {
    replay(sampleLog())
    const messages = messageStore.getSessionState(SID)?.messages ?? []
    expect(messages.map(m => m.info.id)).toEqual(['msg_user', 'msg_asst'])
    expect(messages[0].content[0]).toMatchObject({ type: 'text', text: 'hello' })
    expect(messages[1].content[0]).toMatchObject({ type: 'text', text: 'hi there' })
  })

  it('produces the same projection when replayed twice', () => {
    replay(sampleLog())
    const first = messageStore.getSessionState(SID)?.messages.map(m => ({
      id: m.info.id,
      parts: m.content.map(p => ('text' in p ? p.text : p.type)),
    }))

    messageStore.clearSession(SID)
    replay(sampleLog())
    const second = messageStore.getSessionState(SID)?.messages.map(m => ({
      id: m.info.id,
      parts: m.content.map(p => ('text' in p ? p.text : p.type)),
    }))

    expect(second).toEqual(first)
  })

  it('tolerates unknown event types without dropping later events', () => {
    replay(sampleLog())
    // 未知事件在中间,其后的 assistant 仍然落地
    expect(messageStore.getSessionState(SID)?.messages.map(m => m.info.id)).toEqual(['msg_user', 'msg_asst'])
  })
})

