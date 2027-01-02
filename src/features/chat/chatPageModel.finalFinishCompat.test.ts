import { describe, expect, it } from 'vitest'
import { buildProcessTimeline } from './chatPageModel'
import { messageHasFinalContent, messageHasProcessContent } from '../message/messageRenderLogic'
import type { Message, TextContent, ToolContent } from '../../types/message'

function userMsg(id: string, t: number): Message {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created: t } } as Message['info'],
    content: [],
    isStreaming: false,
  }
}

function text(id: string, body: string): TextContent {
  return { id, sessionID: 's', messageID: 'a', type: 'text', text: body, synthetic: false } as TextContent
}

function tool(id: string): ToolContent {
  return {
    id,
    sessionID: 's',
    messageID: 'a',
    type: 'tool',
    callID: id,
    tool: 'shell',
    state: { status: 'completed', input: {}, output: 'ok' },
  } as unknown as ToolContent
}

function assistant(id: string, finish: string | undefined, created: number, content: Message['content']): Message {
  return {
    info: { id, sessionID: 's', role: 'assistant', time: { created, completed: created + 1 }, ...(finish ? { finish } : {}) } as Message['info'],
    content: content.map(part => ({ ...part, messageID: id })),
    isStreaming: false,
  }
}

function timeline(messages: Message[]) {
  return buildProcessTimeline(messages, {
    turnDurationMap: new Map(),
    sessionIsStreaming: false,
    serverRunning: false,
    messageHasProcess: messageHasProcessContent,
    messageHasFinal: messageHasFinalContent,
  })
}

describe('已处理轮次最终回复的 finish 兼容', () => {
  it.each(['completed', 'complete', 'stop_sequence', 'endTurn', 'eos', 'END_TURN'])(
    '末条回答 finish=%s 时仍露在折叠块外',
    finish => {
      const messages = [
        userMsg('u1', 100),
        assistant('a1', 'tool-calls', 200, [tool('t1'), text('x1', '过程说明')]),
        assistant('a2', finish, 300, [text('x2', '这是最终回复')]),
      ]
      const items = timeline(messages)
      const shell = items.find(i => i.kind === 'process-shell')
      expect(shell && 'finalMessage' in shell ? shell.finalMessage?.info.id : undefined).toBe('a2')
      byId(shell, 'a2')
    },
  )

  it('轮内有 tool-calls 且末条回答缺 finish 时仍被兜底选为最终回复', () => {
    const messages = [
      userMsg('u1', 100),
      assistant('a1', 'tool-calls', 200, [tool('t1')]),
      assistant('a2', undefined, 300, [text('x2', '最终回复')]),
    ]
    const items = timeline(messages)
    const shell = items.find(i => i.kind === 'process-shell')
    expect(shell && 'finalMessage' in shell ? shell.finalMessage?.info.id : undefined).toBe('a2')
  })
})

function byId(shell: unknown, id: string) {
  const children = (shell as { children?: Array<{ message: Message }> })?.children ?? []
  expect(children.some(child => child.message.info.id === id)).toBe(false)
}
