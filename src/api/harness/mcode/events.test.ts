import { describe, expect, it } from 'vitest'
import {
  isMcodeStreamTerminalFrame,
  mcodeGlobalEventToGlobalEvent,
  mcodeStreamFrameToGlobalEvents,
  parseMcodeGlobalEventSse,
  resetMcodeStreamStateForTest,
} from './events'
import { EventTypes } from '../../../types/api/event'

describe('parseMcodeGlobalEventSse', () => {
  it('parses mcode event envelopes and ignores heartbeat', () => {
    expect(parseMcodeGlobalEventSse('{"kind":"heartbeat","timestamp":1}')).toEqual({ kind: 'heartbeat', timestamp: 1 })
    expect(parseMcodeGlobalEventSse('[DONE]')).toBeNull()
    expect(parseMcodeGlobalEventSse('not-json')).toBeNull()
  })
})

describe('mcodeGlobalEventToGlobalEvent', () => {
  it('maps session.start to busy status and session.finish to idle', () => {
    const start = mcodeGlobalEventToGlobalEvent({
      kind: 'event',
      type: 'session.start',
      payload_json: JSON.stringify({ sessionId: 'mvs_1', agentName: 'mavis' }),
    })
    expect(start?.payload.type).toBe(EventTypes.SESSION_STATUS)
    expect((start?.payload as unknown as { properties: { sessionID: string } }).properties.sessionID).toBe('mvs_1')

    const finish = mcodeGlobalEventToGlobalEvent({
      kind: 'event',
      type: 'session.finish',
      payload_json: JSON.stringify({ sessionId: 'mvs_1' }),
    })
    expect(finish?.payload.type).toBe(EventTypes.SESSION_IDLE)
  })

  it('maps session.created to SESSION_CREATED with adapted session info', () => {
    const evt = mcodeGlobalEventToGlobalEvent({
      kind: 'event',
      type: 'session.created',
      payload_json: JSON.stringify({
        sessionId: 'mvs_new',
        agentName: 'mavis',
        title: 'probe session',
        workspaceDir: '/tmp/repo',
      }),
      timestamp: 5000,
    })
    expect(evt?.payload.type).toBe(EventTypes.SESSION_CREATED)
    const info = (evt?.payload as unknown as { properties: { info: { id: string; title: string; directory: string } } }).properties.info
    expect(info.id).toBe('mvs_new')
    expect(info.title).toBe('probe session')
    expect(info.directory).toBe('/tmp/repo')
  })

  it('maps permission.ask to permission.asked', () => {
    const evt = mcodeGlobalEventToGlobalEvent({
      kind: 'event',
      type: 'permission.ask',
      payload_json: JSON.stringify({ requestId: 'req_1', sessionId: 'mvs_1', toolName: 'bash' }),
    })
    expect(evt?.payload.type).toBe(EventTypes.PERMISSION_ASKED)
    expect((evt?.payload as unknown as { properties: { id: string } }).properties.id).toBe('req_1')
  })

  it('maps prompt suggestion events', () => {
    const evt = mcodeGlobalEventToGlobalEvent({
      kind: 'event',
      type: 'turn.prompt_suggestion.generated',
      payload_json: JSON.stringify({
        sessionId: 'mvs_1',
        turnId: 'turn_1',
        msgId: 'msg_1',
        suggestion: '继续检查测试',
        promptVersion: 'v2',
        model: 'm',
        elapsedMs: 120,
      }),
    })
    expect(evt?.payload.type).toBe(EventTypes.SESSION_PROMPT_SUGGESTION)
    expect((evt?.payload as unknown as { properties: Record<string, unknown> }).properties).toMatchObject({
      sessionID: 'mvs_1',
      turnID: 'turn_1',
      messageID: 'msg_1',
      suggestion: '继续检查测试',
      elapsedMs: 120,
    })
  })

  it('drops unknown events', () => {
    expect(mcodeGlobalEventToGlobalEvent({ kind: 'event', type: 'unknown.event' })).toBeNull()
    expect(mcodeGlobalEventToGlobalEvent({ kind: 'heartbeat', timestamp: 1 })).toBeNull()
  })
})

describe('mcodeStreamFrameToGlobalEvents', () => {
  it('maps assistant message chunk to skeleton + deltas + completion', () => {
    const frame = {
      dataJson: JSON.stringify({
        type: 6,
        agent_message_chunk: {
          msg_id: 'a1',
          role: 'assistant',
          timestamp: 100,
          thinking_content: 'think',
          msg_content: 'Hello',
        },
      }),
    }
    resetMcodeStreamStateForTest()
    const events = mcodeStreamFrameToGlobalEvents(frame, 'mvs_1')
    expect(events.map(e => e.payload.type)).toEqual([
      EventTypes.MESSAGE_UPDATED,
      EventTypes.MESSAGE_PART_UPDATED,
      EventTypes.MESSAGE_PART_DELTA,
      EventTypes.MESSAGE_PART_UPDATED,
      EventTypes.MESSAGE_PART_DELTA,
    ])
    const deltas = events
      .filter(e => e.payload.type === EventTypes.MESSAGE_PART_DELTA)
      .map(e => (e.payload as unknown as { properties: { delta: string } }).properties.delta)
    expect(deltas).toEqual(['think', 'Hello'])
  })

  it('normalizes finish_reason on streaming completion frames so final replies are not folded', () => {
    const frame = {
      dataJson: JSON.stringify({
        type: 6,
        agent_message_chunk: {
          msg_id: 'a-finish',
          role: 'assistant',
          timestamp: 200,
          msg_content: '最终回复',
          finish: true,
          finish_reason: 'end_turn',
        },
      }),
    }
    resetMcodeStreamStateForTest()
    const events = mcodeStreamFrameToGlobalEvents(frame, 'mvs_1')
    const finishEvent = events.find(
      e =>
        e.payload.type === EventTypes.MESSAGE_UPDATED &&
        (e.payload as { properties?: { info?: { finish?: string } } }).properties?.info?.finish !== undefined,
    )
    expect(finishEvent).toBeDefined()
    expect(
      (finishEvent!.payload as { properties: { info: { finish?: string } } }).properties.info.finish,
    ).toBe('stop')
  })

  it('reconciles canonical user message with optimistic row', () => {
    const frame = {
      dataJson: JSON.stringify({
        type: 2,
        agent_message: { msg_id: 'u1', role: 'user', msg_content: 'hi', timestamp: 10 },
      }),
    }
    const events = mcodeStreamFrameToGlobalEvents(frame, 'mvs_1')
    expect(events.map(e => e.payload.type)).toEqual([
      EventTypes.MESSAGE_UPDATED,
      EventTypes.MESSAGE_PART_UPDATED,
    ])
    const info = (events[0].payload as unknown as { properties: { info: { id: string; parts: unknown[] } } }).properties.info
    expect(info.id).toBe('u1')
    expect(info.parts).toEqual([{ type: 'text', text: 'hi' }])
  })

  it('maps numeric SESSION_STATUS frames using payload.status', () => {
    resetMcodeStreamStateForTest()
    const busy = mcodeStreamFrameToGlobalEvents(
      { dataJson: JSON.stringify({ type: 3, payload: { status: 1 } }) },
      'mvs_1',
    )
    expect(busy.map(e => e.payload.type)).toEqual([EventTypes.SESSION_STATUS])
    const idle = mcodeStreamFrameToGlobalEvents(
      { dataJson: JSON.stringify({ type: 3, payload: { status: 3 } }) },
      'mvs_1',
    )
    expect(idle.map(e => e.payload.type)).toEqual([EventTypes.SESSION_IDLE])
  })

  it('maps finalized assistant message with parts', () => {
    const frame = {
      dataJson: JSON.stringify({
        type: 2,
        agent_message: {
          msg_id: 'a2',
          role: 'assistant',
          timestamp: 100,
          msg_content: 'Done',
          finish_reason: 'stop',
        },
      }),
    }
    const events = mcodeStreamFrameToGlobalEvents(frame, 'mvs_1')
    expect(events.length).toBeGreaterThanOrEqual(2)
    expect(events[0].payload.type).toBe(EventTypes.MESSAGE_UPDATED)
    expect(events.some(e => e.payload.type === EventTypes.MESSAGE_PART_UPDATED)).toBe(true)
  })

  it('deduplicates repeated identical tool-call frames and re-emits on status change', () => {
    resetMcodeStreamStateForTest()
    const frame = (status: number) => ({
      dataJson: JSON.stringify({
        type: 6,
        agent_message_chunk: {
          msg_id: 'a-tool',
          role: 'assistant',
          timestamp: 100,
          tool_calls: [
            {
              tool_name: 'task_output',
              tool_call_id: 'call_1',
              tool_call_status: status,
              tool_call_args: JSON.stringify({ task_id: 'bg_1' }),
            },
          ],
        },
      }),
    })
    const first = mcodeStreamFrameToGlobalEvents(frame(4), 'mvs_1')
    expect(first.some(e => e.payload.type === EventTypes.MESSAGE_PART_UPDATED)).toBe(true)
    const duplicate = mcodeStreamFrameToGlobalEvents(frame(4), 'mvs_1')
    expect(duplicate.some(e => e.payload.type === EventTypes.MESSAGE_PART_UPDATED)).toBe(false)
    const running = mcodeStreamFrameToGlobalEvents(frame(1), 'mvs_1')
    const part = running.find(e => e.payload.type === EventTypes.MESSAGE_PART_UPDATED)
    expect((part?.payload as unknown as { properties: { part: { state: { status: string } } } }).properties.part.state.status).toBe('running')
  })

  it('detects terminal stream frames for resume decisions', () => {
    expect(
      isMcodeStreamTerminalFrame({ dataJson: JSON.stringify({ type: 'session_status', session_status: { type: 'finished' } }) }),
    ).toBe(true)
    expect(
      isMcodeStreamTerminalFrame({ dataJson: JSON.stringify({ type: 3, payload: { status: 3 } }) }),
    ).toBe(true)
    expect(
      isMcodeStreamTerminalFrame({ dataJson: JSON.stringify({ type: 3, payload: { status: 1 } }) }),
    ).toBe(false)
    expect(
      isMcodeStreamTerminalFrame({ dataJson: JSON.stringify({ type: 4, turn_terminal: { reason: 'completed' } }) }),
    ).toBe(true)
    expect(isMcodeStreamTerminalFrame({ dataJson: JSON.stringify({ type: 6, agent_message_chunk: { msg_id: 'a1' } }) })).toBe(false)
  })
})

describe('subagent.execution mapping', () => {
  it('maps snake_case execution facts into SUBAGENT_EXECUTION payload', () => {
    const evt = mcodeGlobalEventToGlobalEvent(
      {
        kind: 'event',
        type: 'subagent.execution',
        payload_json: JSON.stringify({
          parent_session_id: 'mvs_parent',
          child_session_id: 'mvs_child',
          turn_id: 'turn_1',
          agent_name: 'explore',
          agent_display_name: '代码侦察',
          plugin_name: 'review-kit',
          plugin_icon_url: 'https://example.test/icon.png',
          status: 'started',
          sub_model: 'openai/gpt-5',
          parent_model: 'anthropic/claude',
          sub_model_source: 'subagent_model_rule',
          msgId: 'msg_1',
          timestamp: 1234,
        }),
      },
      'srv',
    )
    expect(evt?.payload.type).toBe(EventTypes.SUBAGENT_EXECUTION)
    const props = (evt?.payload as unknown as { properties: Record<string, unknown> }).properties
    expect(props).toMatchObject({
      parentSessionID: 'mvs_parent',
      childSessionID: 'mvs_child',
      turnID: 'turn_1',
      agent: 'explore',
      agentDisplayName: '代码侦察',
      pluginName: 'review-kit',
      pluginIconUrl: 'https://example.test/icon.png',
      status: 'started',
      subModel: 'openai/gpt-5',
      parentModel: 'anthropic/claude',
      subModelSource: 'subagent_model_rule',
      msgID: 'msg_1',
      timestamp: 1234,
    })
  })

  it('drops malformed execution facts', () => {
    const evt = mcodeGlobalEventToGlobalEvent({
      kind: 'event',
      type: 'subagent.execution',
      payload_json: JSON.stringify({ parent_session_id: 'p', child_session_id: 'c', status: 'weird' }),
    })
    expect(evt).toBeNull()
  })
})

