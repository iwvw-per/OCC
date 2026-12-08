import { describe, expect, it } from 'vitest'
import { messageHasFinalContent, messageHasProcessContent } from '../message'
import type { Content, Message } from '../../types/message'
import { buildProcessTimeline, reuseProcessTimelineItems } from './chatPageModel'

function userMsg(id: string, created = 1000): Message {
  return {
    info: {
      id,
      sessionID: 'ses-1',
      role: 'user',
      time: { created },
      agent: 'build',
      model: { providerID: 'anthropic', modelID: 'claude-3-7' },
      text: 'do task',
    },
    content: [{ type: 'text', id: `${id}-t`, sessionID: 'ses-1', messageID: id, text: 'do task' }],
  }
}

function assistantMsg(
  id: string,
  parentID: string,
  content: Content[],
  opts: { finish?: string; completed?: number; isCompressed?: boolean; stepCount?: number; isStreaming?: boolean } = {},
): Message {
  return {
    info: {
      id,
      sessionID: 'ses-1',
      role: 'assistant',
      time: { created: 1100, ...(opts.completed ? { completed: opts.completed } : {}) },
      parentID,
      modelID: 'claude-3-7',
      providerID: 'anthropic',
      mode: 'build',
      agent: 'build',
      path: { cwd: '/repo', root: '/repo' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: opts.finish ?? 'stop',
    },
    content,
    isStreaming: opts.isStreaming,
    isCompressed: opts.isCompressed,
    compressedStats: opts.isCompressed ? { reasoningCount: 0, stepCount: opts.stepCount ?? 2 } : undefined,
  }
}

describe('buildProcessTimeline (layered mode)', () => {
  it('emits turn-steps for multi-step settled turns and preserves structural equality', () => {
    const u1 = userMsg('u1', 1000)
    const a1 = assistantMsg(
      'a1',
      'u1',
      [
        {
          type: 'tool',
          id: 't1',
          callID: 'c1',
          sessionID: 'ses-1',
          messageID: 'a1',
          tool: 'read',
          state: { status: 'completed', input: { path: 'a.ts' } },
        },
        { type: 'text', id: 'txt1', sessionID: 'ses-1', messageID: 'a1', text: 'Working through it' },
      ],
      { finish: 'tool-calls', completed: 1200 },
    )
    const a2 = assistantMsg(
      'a2',
      'u1',
      [{ type: 'text', id: 'txt2', sessionID: 'ses-1', messageID: 'a2', text: 'Finished!' }],
      { finish: 'stop', completed: 1400 },
    )

    const opts = {
      turnDurationMap: new Map([['a2', 400]]),
      sessionIsStreaming: false,
      messageHasProcess: messageHasProcessContent,
      messageHasFinal: messageHasFinalContent,
      mode: 'layered' as const,
    }
    const first = buildProcessTimeline([u1, a1, a2], opts)
    expect(first.map(i => i.kind)).toEqual(['message', 'turn-steps'])
    if (first[1].kind === 'turn-steps') {
      expect(first[1].assistants.map(m => m.info.id)).toEqual(['a1', 'a2'])
      expect(first[1].finalMessageIds).toEqual(['a2'])
      expect(first[1].isActive).toBe(false)
    }

    const second = buildProcessTimeline([u1, a1, a2], opts)
    expect(reuseProcessTimelineItems(first, second)).toBe(first)
  })

  it('keeps pure text turns flat as message and keeps unhydrated skeleton turns as process-shell', () => {
    const u1 = userMsg('u1', 1000)
    const plainReply = assistantMsg(
      'a1',
      'u1',
      [{ type: 'text', id: 'txt1', sessionID: 'ses-1', messageID: 'a1', text: 'Hello!' }],
      { finish: 'stop', completed: 1100 },
    )
    const u2 = userMsg('u2', 2000)
    const skeletonReply = assistantMsg(
      'a2',
      'u2',
      [{ type: 'text', id: 'txt2', sessionID: 'ses-1', messageID: 'a2', text: 'Hydratable final reply' }],
      { finish: 'stop', completed: 2500, isCompressed: true, stepCount: 4 },
    )

    const timeline = buildProcessTimeline([u1, plainReply, u2, skeletonReply], {
      turnDurationMap: new Map(),
      sessionIsStreaming: false,
      messageHasProcess: messageHasProcessContent,
      messageHasFinal: messageHasFinalContent,
      mode: 'layered',
    })

    expect(timeline.map(i => i.kind)).toEqual(['message', 'message', 'message', 'process-shell'])
  })

  it('keeps empty active turn as empty Working process-shell until assistant arrives', () => {
    const u1 = userMsg('u1', 1000)
    const timeline = buildProcessTimeline([u1], {
      turnDurationMap: new Map(),
      sessionIsStreaming: true,
      serverRunning: true,
      messageHasProcess: messageHasProcessContent,
      messageHasFinal: messageHasFinalContent,
      mode: 'layered',
    })

    expect(timeline.map(i => i.kind)).toEqual(['message', 'process-shell'])
  })
})
