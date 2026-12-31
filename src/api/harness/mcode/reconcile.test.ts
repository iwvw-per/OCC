import { beforeEach, describe, expect, it } from 'vitest'
import { messageStore } from '../../../store/messageStore'
import { mcodeStreamFrameToGlobalEvents } from './events'

describe('mcode user stream reconciliation', () => {
  beforeEach(() => {
    messageStore.clearAll()
  })

  it('replaces optimistic user row with canonical user event carrying parts', () => {
    const KEY = 'local::ses_1'
    const optimisticId = 'msg_local'
    messageStore.upsertLocalMessage({
      info: {
        id: optimisticId,
        sessionID: 'ses_1',
        role: 'user',
        time: { created: Date.now() },
        agent: '',
        model: { providerID: '', modelID: '' },
      },
      content: [
        { id: `${optimisticId}:text`, sessionID: 'ses_1', messageID: optimisticId, type: 'text', text: '你好' },
      ],
      isStreaming: false,
    } as never)

    const events = mcodeStreamFrameToGlobalEvents(
      {
        dataJson: JSON.stringify({
          type: 2,
          agent_message: { msg_id: 'msg-server', role: 'user', msg_content: '你好', timestamp: 100 },
        }),
      },
      'ses_1',
    )
    const updated = events.find(e => e.payload.type === 'message.updated')
    const info = (updated?.payload as unknown as { properties: { info: Record<string, unknown> } }).properties.info
    messageStore.handleMessageUpdated({ ...info, sessionID: 'ses_1' } as never)
    for (const e of events.filter(e => e.payload.type === 'message.part.updated')) {
      const part = (e.payload as unknown as { properties: { part: Record<string, unknown> } }).properties.part
      messageStore.handlePartUpdated({ ...part, sessionID: 'ses_1' } as never)
    }
    const rows = messageStore.getSessionState(KEY)!.messages.filter(m => m.info.role === 'user')
    expect(rows).toHaveLength(1)
    expect(rows[0].info.id).toBe('msg-server')
    expect((rows[0].content[0] as { text: string }).text).toBe('你好')
  })
})

  it('replaces optimistic user row even when canonical info only carries text', () => {
    const KEY = 'local::ses_2'
    const optimisticId = 'msg_local_2'
    messageStore.upsertLocalMessage({
      info: { id: optimisticId, sessionID: 'ses_2', role: 'user', time: { created: Date.now() }, agent: '', model: { providerID: '', modelID: '' } },
      content: [{ id: `${optimisticId}:text`, sessionID: 'ses_2', messageID: optimisticId, type: 'text', text: 'hello duplicate' }],
      isStreaming: false,
    } as never)
    messageStore.handleMessageUpdated({
      id: 'msg-server-2',
      sessionID: 'ses_2',
      role: 'user',
      text: 'hello duplicate',
      time: { created: 200 },
      agent: '',
      model: { providerID: '', modelID: '' },
    } as never)
    const rows = messageStore.getSessionState(KEY)!.messages.filter(m => m.info.role === 'user')
    expect(rows).toHaveLength(1)
    expect(rows[0].info.id).toBe('msg-server-2')
  })

describe('mcode assistant streaming events', () => {
  beforeEach(() => {
    messageStore.clearAll()
  })

  it('creates assistant part and applies incremental deltas before final message', async () => {
    const { resetMcodeStreamStateForTest } = await import('./events')
    resetMcodeStreamStateForTest()
    const KEY = 'local::ses_stream'
    const apply = (events: ReturnType<typeof mcodeStreamFrameToGlobalEvents>) => {
      for (const evt of events) {
        const payload = evt.payload as unknown as { type: string; properties: Record<string, unknown> }
        if (payload.type === 'message.updated') {
          messageStore.handleMessageUpdated({ ...(payload.properties.info as object), sessionID: 'ses_stream' } as never)
        } else if (payload.type === 'message.part.updated') {
          messageStore.handlePartUpdated({ ...(payload.properties.part as object), sessionID: 'ses_stream' } as never)
        } else if (payload.type === 'message.part.delta') {
          messageStore.handlePartDelta({ ...(payload.properties as object), sessionID: 'ses_stream' } as never)
        }
      }
    }
    apply(
      mcodeStreamFrameToGlobalEvents(
        { dataJson: JSON.stringify({ type: 6, agent_message_chunk: { msg_id: 'a1', role: 'assistant', timestamp: 100, thinking_content: 'think' } }) },
        'ses_stream',
      ),
    )
    apply(
      mcodeStreamFrameToGlobalEvents(
        { dataJson: JSON.stringify({ type: 6, agent_message_chunk: { msg_id: 'a1', role: 'assistant', timestamp: 101, msg_content: '流' } }) },
        'ses_stream',
      ),
    )
    apply(
      mcodeStreamFrameToGlobalEvents(
        { dataJson: JSON.stringify({ type: 6, agent_message_chunk: { msg_id: 'a1', role: 'assistant', timestamp: 102, msg_content: '式' } }) },
        'ses_stream',
      ),
    )
    const state = messageStore.getSessionState(KEY)!
    const msg = state.messages.find(m => m.info.id === 'a1')!
    expect(msg.content.map(p => ({ type: p.type, text: (p as { text?: string }).text }))).toEqual([
      { type: 'reasoning', text: 'think' },
      { type: 'text', text: '流式' },
    ])
  })
})

describe('mcode raw SSE envelope parsing', () => {
  it('normalizes snake_case data_json envelopes into stream frames', async () => {
    const { parseMcodeSessionStreamChunk } = await import('./events')
    const line = JSON.stringify({
      cursor: 'c1',
      data_json: JSON.stringify({
        type: 6,
        agent_message_chunk: { msg_id: 'a_raw', role: 'assistant', timestamp: 1, msg_content: 'hi' },
      }),
    })
    const frames = parseMcodeSessionStreamChunk(line)
    expect(frames).toHaveLength(1)
    expect(frames[0].cursor).toBe('c1')
    expect(typeof frames[0].dataJson).toBe('string')
    const events = mcodeStreamFrameToGlobalEvents(frames[0], 'ses_raw')
    expect(events.some(e => e.payload.type === 'message.part.delta')).toBe(true)
  })
})
