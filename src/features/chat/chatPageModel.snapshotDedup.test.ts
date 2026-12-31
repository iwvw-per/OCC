import { describe, expect, it } from 'vitest'
import { buildProcessTimeline } from './chatPageModel'
import { messageHasFinalContent, messageHasProcessContent } from '../message/messageRenderLogic'
import type { Content, Message, TextContent, ToolContent } from '../../types/message'

/**
 * 回归（2026-12-31 用户截图）：运行中的一轮「处理中 Ns」展开后一直是加载占位。
 *
 * 成因：骨架投影在步骤间隙把运行中的末轮当成已定稿，骨架自带一份压缩快照
 * （user + 合成回复 `<uid>-reply`，带 lightweight 统计）；随后尾轮补拉 / 实时流
 * 又送来同一轮的完整消息。两份并存时：
 *   - header 步数/思考数 = 快照 stats + 完整消息 parts（实测 8+10=18、9+11=20）；
 *   - 快照带 isCompressed → 折叠块 needsHydrate 为真 → 自动再回拉一次，
 *     占位骨架条覆盖已经到手的实时内容。
 *
 * 期望：同轮一旦有非快照的助手消息（完整消息），骨架快照必须被丢弃。
 * 只有快照的历史轮次（没有完整消息）保持原样，展开时仍走按轮回拉。
 */

function text(messageID: string, id: string, value: string): TextContent {
  return { id, sessionID: 's', messageID, type: 'text', text: value, synthetic: false } as TextContent
}

function tool(messageID: string, id: string): ToolContent {
  return {
    id,
    sessionID: 's',
    messageID,
    type: 'tool',
    callID: id,
    tool: 'shell',
    state: { status: 'completed', input: {}, output: 'ok' },
  } as unknown as ToolContent
}

function reasoning(messageID: string, id: string): Content {
  return { id, sessionID: 's', messageID, type: 'reasoning', text: '想一想' } as Content
}

function userMessage(id: string): Message {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created: 1 } },
    content: [text(id, `${id}:t`, '清理一下这个项目的对话')],
    isStreaming: false,
  } as unknown as Message
}

function assistant(id: string, content: Content[], finish?: string): Message {
  return {
    info: { id, sessionID: 's', role: 'assistant', time: { created: 1, completed: 2 }, finish },
    content,
    isStreaming: false,
  } as unknown as Message
}

/** 骨架投影的快照消息：带 lightweight 统计，过程正文已被剥掉（content 为空） */
function snapshotAssistant(id: string): Message {
  return {
    info: { id, sessionID: 's', role: 'assistant', time: { created: 1, completed: 2 } },
    content: [],
    isStreaming: false,
    isCompressed: true,
    skeletonSnapshot: true,
    compressedStats: { reasoningCount: 8, stepCount: 9 },
  } as unknown as Message
}

const base = {
  turnDurationMap: new Map(),
  sessionIsStreaming: true,
  serverRunning: false,
  messageHasProcess: messageHasProcessContent,
  messageHasFinal: messageHasFinalContent,
}

function shellChildren(timeline: ReturnType<typeof buildProcessTimeline>): string[] {
  const shell = timeline.find(item => item.kind === 'process-shell')
  if (!shell || shell.kind !== 'process-shell') return []
  return shell.children.map(child => child.message.info.id)
}

describe('同轮“骨架快照 + 完整消息”并存时丢弃快照', () => {
  it('运行中的末轮有完整消息时，快照不再进入过程壳（避免双倍统计与重复回拉）', () => {
    const messages: Message[] = [
      userMessage('u1'),
      snapshotAssistant('u1-reply'),
      assistant('live-1', [reasoning('live-1', 'live-1-r'), tool('live-1', 'live-1-c')], 'tool-calls'),
      assistant('live-2', [reasoning('live-2', 'live-2-r'), tool('live-2', 'live-2-c')], 'tool-calls'),
    ]

    const timeline = buildProcessTimeline(messages, base)
    const ids = shellChildren(timeline)

    expect(ids).toContain('live-1')
    expect(ids).toContain('live-2')
    expect(ids).not.toContain('u1-reply')
  })

  it('只有骨架快照的历史轮次保持不变（展开时仍需要按轮回拉）', () => {
    const messages: Message[] = [userMessage('u1'), snapshotAssistant('u1-reply')]

    const timeline = buildProcessTimeline(messages, { ...base, sessionIsStreaming: false })
    const shell = timeline.find(item => item.kind === 'process-shell')

    expect(shell).toBeTruthy()
    if (shell?.kind !== 'process-shell') return
    const all = [...shell.children.map(child => child.message), ...(shell.finalMessages ?? [])]
    expect(all.some(m => m.info.id === 'u1-reply')).toBe(true)
  })
})
