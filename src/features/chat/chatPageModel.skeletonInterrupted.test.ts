import { describe, expect, it } from 'vitest'
import { buildProcessTimeline } from './chatPageModel'
import { processStepCount } from './chatAreaTimeline'
import { messageHasFinalContent, messageHasProcessContent } from '../message/messageRenderLogic'
import type { Message, MessageError, TextContent } from '../../types/message'

/**
 * 骨架中断轮的呈现。
 *
 * 现场（handoff：会话 ses_d2f1ca667ffeDAqfPDTt1U00sw）：中断且无最终回复的轮次，
 * 主机骨架返回 reply: null + stats.stepCount > 0，`adaptTurnSkeleton` 合成一条
 * 空 content 的助手占位（finish=error / error.type=aborted / lightweight 统计）。
 * 前端把它过滤掉后，过程壳 children 为空、needsHydrate=false，展开时永远不会
 * 触发 hydrateTurn，界面显示「这一轮没有可展开的过程内容」。
 */

function text(messageID: string, id: string, value: string): TextContent {
  return { id, sessionID: 's', messageID, type: 'text', text: value, synthetic: false } as TextContent
}

function abortedError(): MessageError {
  return { name: 'MessageAbortedError', data: { message: 'Step interrupted' } } as unknown as MessageError
}

function userMessage(id: string): Message {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created: 1 } },
    content: [text(id, `${id}:t`, '执行任务')],
    isStreaming: false,
  } as unknown as Message
}

function skeletonAbortedPlaceholder(id: string, stepCount: number, reasoningCount: number): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: { created: 2, completed: 2 },
      finish: 'error',
      error: abortedError(),
    },
    content: [],
    isStreaming: false,
    isCompressed: true,
    skeletonSnapshot: true,
    compressedStats: { stepCount, reasoningCount },
  } as unknown as Message
}

function nonSkeletonAbortedPlaceholder(id: string): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: { created: 2, completed: 2 },
      finish: 'error',
      error: abortedError(),
    },
    content: [],
    isStreaming: false,
  } as unknown as Message
}

const base = {
  turnDurationMap: new Map(),
  sessionIsStreaming: false,
  serverRunning: false,
  messageHasProcess: messageHasProcessContent,
  messageHasFinal: messageHasFinalContent,
}

describe('骨架中断占位轮次', () => {
  it('保留骨架占位作为过程壳唯一 child，header 步数不丢且标记为压缩态', () => {
    const messages: Message[] = [userMessage('u1'), skeletonAbortedPlaceholder('u1-reply', 9, 3)]
    const timeline = buildProcessTimeline(messages, base)
    const shell = timeline.find(item => item.kind === 'process-shell')
    expect(shell).toBeDefined()
    if (shell?.kind !== 'process-shell') return

    expect(shell.interrupted).toBe(true)
    expect(shell.finalMessage).toBeUndefined()
    expect(shell.children.map(c => `${c.message.info.id}:${c.processContentScope}`)).toEqual(['u1-reply:inline'])
    expect(shell.children[0].message.skeletonSnapshot).toBe(true)
    expect(shell.children[0].message.isCompressed).toBe(true)
    expect(processStepCount(shell.children)).toBe(9)
  })

  it('非骨架的空中断标记消息仍不进壳，避免错误视图在折叠区内重复', () => {
    const messages: Message[] = [userMessage('u1'), nonSkeletonAbortedPlaceholder('a2')]
    const timeline = buildProcessTimeline(messages, base)
    const shell = timeline.find(item => item.kind === 'process-shell')
    expect(shell).toBeDefined()
    if (shell?.kind !== 'process-shell') return

    expect(shell.interrupted).toBe(true)
    expect(shell.children).toEqual([])
    expect(shell.finalMessage).toBeUndefined()
  })
})
