import { describe, expect, it } from 'vitest'
import { buildProcessTimeline } from './chatPageModel'
import { buildVisibleMessageEntries } from './chatAreaVisibility'
import { messageHasFinalContent, messageHasProcessContent } from '../message/messageRenderLogic'
import type { Content, Message, TextContent, ToolContent } from '../../types/message'

function text(id: string, value: string, synthetic = false): TextContent {
  return { id, sessionID: 's', messageID: id, type: 'text', text: value, synthetic } as TextContent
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

function assistant(
  id: string,
  content: Content[],
  finish: string,
  extra: { turnId?: string; triggerKind?: 'goal' | 'background-task' | 'automation'; placement?: 'user' | 'notice' } = {},
): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: { created: 1, completed: 2 },
      finish,
      ...(extra.turnId ? { turnId: extra.turnId } : {}),
      ...(extra.triggerKind
        ? {
            triggerKind: extra.triggerKind,
            triggerLabel: extra.triggerKind === 'goal' ? '目标模式' : '后台任务',
            triggerPlacement: extra.placement ?? 'notice',
            triggerTitle: extra.triggerKind === 'goal' ? '继续执行目标：测试' : '构建完成',
          }
        : {}),
    },
    content,
    isStreaming: false,
  } as unknown as Message
}

function humanUser(id: string, value: string): Message {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created: 1 } },
    content: [text(id, value)],
    isStreaming: false,
  } as unknown as Message
}

function triggerUser(
  id: string,
  value: string,
  triggerKind: 'goal' | 'automation' | 'background-task',
  placement: 'user' | 'notice',
): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'user',
      time: { created: 3 },
      triggerKind,
      triggerLabel: triggerKind === 'goal' ? '目标模式' : triggerKind === 'automation' ? '自动化任务' : '后台任务',
      triggerPlacement: placement,
      triggerTitle: value,
    },
    content: [text(id, value)],
    isStreaming: false,
  } as unknown as Message
}

const base = {
  turnDurationMap: new Map<string, number>(),
  sessionIsStreaming: false,
  serverRunning: false,
  messageHasProcess: messageHasProcessContent,
  messageHasFinal: messageHasFinalContent,
}

describe('多轮触发另开处理块', () => {
  it('目标模式触发消息作为边界，续跑回复进入自己的处理块', () => {
    const messages: Message[] = [
      humanUser('u1', '第一问'),
      assistant('a1', [text('a1', '过程'), tool('a1', 'c1')], 'tool-calls'),
      assistant('a1f', [text('a1f', '第一轮回答')], 'stop'),
      triggerUser('g1', '继续执行目标：完成所有任务', 'goal', 'user'),
      assistant('a2', [text('a2', '续跑过程'), tool('a2', 'c2')], 'tool-calls'),
      assistant('a2f', [text('a2f', '目标续跑的结果')], 'stop'),
    ]

    const timeline = buildProcessTimeline(messages, base)
    const shells = timeline.filter(item => item.kind === 'process-shell')

    expect(shells.map(s => s.key)).toEqual(['process-shell:u1', 'process-shell:g1'])
    expect(shells[1].userMessageId).toBe('g1')
    // 触发消息本身以用户侧消息项显示在时间线上
    const triggerItem = timeline.find(item => item.kind === 'message' && item.message.info.id === 'g1')
    expect(triggerItem?.kind).toBe('message')
    expect(triggerItem?.kind === 'message' && triggerItem.message.info.triggerPlacement).toBe('user')
    const secondFinals = shells[1].finalMessages ?? []
    expect(secondFinals.map(m => m.info.id)).toEqual(['a2f'])
    // 上一块只保留第一轮结论，不会混入续跑结论
    expect((shells[0].finalMessages ?? []).map(m => m.info.id)).toEqual(['a1f'])
  })

  it('后台任务回执不打断处理过程，也不在前台时间线显示', () => {
    const messages: Message[] = [
      humanUser('u1', '跑构建'),
      assistant('a1', [text('a1', '已启动'), tool('a1', 'c1')], 'tool-calls'),
      assistant('a1f', [text('a1f', '构建已在后台运行')], 'stop'),
      triggerUser('n1', '构建完成', 'background-task', 'notice'),
      assistant('a2', [text('a2', '继续后处理'), tool('a2', 'c2')], 'tool-calls'),
      assistant('a2f', [text('a2f', '构建完成后全部收尾')], 'stop'),
    ]

    const timeline = buildProcessTimeline(messages, base)
    const shells = timeline.filter(item => item.kind === 'process-shell')
    expect(shells.map(s => s.key)).toEqual(['process-shell:u1'])
    expect(timeline.some(item => item.kind === 'message' && item.message.info.id === 'n1')).toBe(false)
    expect((shells[0].finalMessages ?? []).map(m => m.info.id)).toContain('a2f')
  })

  it('mcode 后台任务唤醒的新 turnId 续跑并入当前处理块', () => {
    const messages: Message[] = [
      humanUser('u1', '跑构建'),
      assistant('a1', [text('a1', '已启动'), tool('a1', 'c1')], 'tool-calls', { turnId: 'turn_1' }),
      triggerUser('n1', '构建完成', 'background-task', 'notice'),
      assistant('a2', [text('a2', '收尾完成')], 'stop', { turnId: 'turn_task_delivery_1' }),
    ]
    // 后台任务续跑 assistant 带 mcodeSource
    ;(messages[3]!.info as { mcodeSource?: string }).mcodeSource = 'background-task'

    const timeline = buildProcessTimeline(messages, base)
    const shells = timeline.filter(item => item.kind === 'process-shell')
    expect(shells.map(s => s.key)).toEqual(['process-shell:u1'])
    expect((shells[0].finalMessages ?? []).map(m => m.info.id)).toEqual(['a2'])
  })

  it('mcode 隐藏续跑（没有可见 user 消息，但 turnId 变化）也另开处理块', () => {
    const messages: Message[] = [
      humanUser('u1', '完成所有的任务'),
      assistant('a1', [text('a1', '第一轮过程'), tool('a1', 'c1')], 'tool-calls', { turnId: 'turn_1' }),
      assistant('a1f', [text('a1f', '第一轮结论')], 'stop', { turnId: 'turn_1' }),
      assistant('a2', [text('a2', '续跑过程'), tool('a2', 'c2')], 'tool-calls', { turnId: 'turn_2' }),
      assistant('a2f', [text('a2f', '续跑结论')], 'stop', { turnId: 'turn_2' }),
    ]

    const timeline = buildProcessTimeline(messages, base)
    const shells = timeline.filter(item => item.kind === 'process-shell')
    expect(shells.map(s => s.key)).toEqual(['process-shell:u1', 'process-shell:a2'])
    expect(shells[0].userMessageId).toBe('u1')
    expect(shells[1].userMessageId).toBeNull()
    expect((shells[0].finalMessages ?? []).map(m => m.info.id)).toEqual(['a1f'])
    expect((shells[1].finalMessages ?? []).map(m => m.info.id)).toEqual(['a2f'])
  })

  it('OpenCode synthetic 目标触发（assistant role 但带 trigger）也会切块，且保留 synthetic 正文', () => {
    const messages: Message[] = [
      humanUser('u1', '开始'),
      assistant('a1', [text('a1', '第一段'), tool('a1', 'c1')], 'tool-calls'),
      assistant('a1f', [text('a1f', '第一段回答')], 'stop'),
      // synthetic 文本 part（synthetic: true）仍是隐藏正文，但消息作为触发边界显示
      assistant('g1', [text('g1', 'Goal: 完成所有任务', true)], 'stop', {
        triggerKind: 'goal',
        placement: 'user',
      }),
      assistant('a2', [text('a2', '续跑过程'), tool('a2', 'c2')], 'tool-calls'),
      assistant('a2f', [text('a2f', '续跑结果')], 'stop'),
    ]

    const timeline = buildProcessTimeline(messages, base)
    const shells = timeline.filter(item => item.kind === 'process-shell')
    expect(shells.map(s => s.key)).toEqual(['process-shell:u1', 'process-shell:g1'])
    const triggerItem = timeline.find(item => item.kind === 'message' && item.message.info.id === 'g1')
    expect(triggerItem?.kind).toBe('message')
  })
})

describe('触发消息可见性与工具链合并', () => {
  it('触发消息即使正文为 synthetic 也进入可见列表', () => {
    const trigger = assistant('g1', [text('g1', 'Goal: 完成所有任务', true)], 'stop', {
      triggerKind: 'goal',
      placement: 'user',
    })
    const entries = buildVisibleMessageEntries([humanUser('u1', '开始'), trigger])
    expect(entries.map(e => e.message.info.id)).toEqual(['u1', 'g1'])
  })

  it('后台任务回执不进入前台可见消息列表', () => {
    const notice = triggerUser('n1', '构建完成', 'background-task', 'notice')
    const entries = buildVisibleMessageEntries([humanUser('u1', '开始'), notice])
    expect(entries.map(e => e.message.info.id)).toEqual(['u1'])
  })

  it('不同 turnId 的助手消息不会被并入上一轮工具链', () => {
    const messages: Message[] = [
      humanUser('u1', '开始'),
      assistant('a1', [tool('a1', 'c1')], 'tool-calls', { turnId: 'turn_1' }),
      assistant('a2', [text('a2', '续跑'), tool('a2', 'c2')], 'tool-calls', { turnId: 'turn_2' }),
    ]
    const entries = buildVisibleMessageEntries(messages)
    expect(entries.map(e => e.sourceIds)).toEqual([['u1'], ['a1'], ['a2']])
  })
})
