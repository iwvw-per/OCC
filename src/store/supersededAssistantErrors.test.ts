// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { Message, MessageError, MessageInfo } from '../types/message'
import { dropSupersededFailedAssistants } from './supersededAssistantErrors'

function userMessage(id: string): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'user',
      time: { created: 1 },
      agent: 'build',
      model: { providerID: 'p', modelID: 'm' },
    } as MessageInfo,
    content: [],
    isStreaming: false,
  }
}

function assistantMessage(id: string, error?: MessageError, synthetic = false): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: { created: 1, completed: 2 },
      parentID: 'u',
      modelID: 'm',
      providerID: 'p',
      mode: 'chat',
      agent: 'build',
      path: { cwd: '', root: '' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      ...(error ? { error } : {}),
    } as MessageInfo,
    content: synthetic
      ? [
          {
            id: `${id}-synthetic`,
            sessionID: 's',
            messageID: id,
            type: 'text',
            text: 'reminder',
            synthetic: true,
          },
        ]
      : [],
    isStreaming: false,
  }
}

const transportError: MessageError = {
  name: 'APIError',
  data: { message: 'ECONNRESET', isRetryable: true },
}

const abortedError: MessageError = {
  name: 'MessageAbortedError',
  data: { message: 'Step interrupted' },
}

describe('dropSupersededFailedAssistants', () => {
  it('drops an errored assistant message once a later assistant response exists in the same turn', () => {
    const messages = [
      userMessage('u1'),
      assistantMessage('a1', transportError),
      assistantMessage('a2'),
      userMessage('u2'),
      assistantMessage('a3'),
    ]
    expect(dropSupersededFailedAssistants(messages).map(m => m.info.id)).toEqual(['u1', 'a2', 'u2', 'a3'])
  })

  it('keeps the final failed assistant message when retry did not succeed', () => {
    const messages = [userMessage('u1'), assistantMessage('a1', transportError)]
    expect(dropSupersededFailedAssistants(messages).map(m => m.info.id)).toEqual(['u1', 'a1'])
  })

  it('keeps a failure when the next turn starts with a new user message', () => {
    const messages = [userMessage('u1'), assistantMessage('a1', transportError), userMessage('u2'), assistantMessage('a2')]
    expect(dropSupersededFailedAssistants(messages).map(m => m.info.id)).toEqual(['u1', 'a1', 'u2', 'a2'])
  })

  it('keeps only the last failure when every retry also failed', () => {
    const messages = [userMessage('u1'), assistantMessage('a1', transportError), assistantMessage('a2', transportError)]
    expect(dropSupersededFailedAssistants(messages).map(m => m.info.id)).toEqual(['u1', 'a2'])
  })

  it('does not treat a synthetic-only reminder as a successful retry', () => {
    const messages = [
      userMessage('u1'),
      assistantMessage('a1', transportError),
      assistantMessage('reminder', undefined, true),
    ]
    expect(dropSupersededFailedAssistants(messages).map(m => m.info.id)).toEqual(['u1', 'a1', 'reminder'])
  })

  it('preserves aborted assistant messages used for interrupted state', () => {
    const messages = [
      userMessage('u1'),
      assistantMessage('a1', abortedError),
      assistantMessage('a2'),
    ]
    expect(dropSupersededFailedAssistants(messages).map(m => m.info.id)).toEqual(['u1', 'a1', 'a2'])
  })
})