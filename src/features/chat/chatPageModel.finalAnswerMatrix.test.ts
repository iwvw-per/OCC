import { describe, expect, it } from 'vitest'
import { buildProcessTimeline } from './chatPageModel'
import { messageHasFinalContent, messageHasProcessContent } from '../message/messageRenderLogic'
import type { Content, Message, MessageError, TextContent, ToolContent } from '../../types/message'

/**
 * 「最终回答要不要露到折叠块外」的完整判据矩阵。
 *
 * 依据三台主机 30 个会话 / 308 轮 / 5861 条带 finish 消息的全量实测：
 *
 *   finish       末 part    条数   该不该露在壳外
 *   stop         text        211    ✅ 露
 *   length       text          0    ✅ 露（截断的回答）
 *   tool-calls   tool        多      ❌ 折叠（过程说明）
 *   tool-calls   text          0    （服务端不存在这种形态）
 *   error        tool         65    ❌ 折叠（被打断的过程）
 *   error        text          3    ✅ 露（被打断前已写出的实质回答）
 *   无 finish    text          1    ✅ 露（骨架轮，按位置兜底）
 *   无 finish    tool         多      ❌ 折叠（纯工具轮）
 */

function text(messageID: string, id: string, value: string, synthetic = false): TextContent {
  return { id, sessionID: 's', messageID, type: 'text', text: value, synthetic } as TextContent
}
function reasoning(messageID: string, id: string, value: string): Content {
  return { id, sessionID: 's', messageID, type: 'reasoning', text: value } as Content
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
function aborted(): MessageError {
  return { name: 'MessageAbortedError', data: { message: 'Step interrupted' } } as unknown as MessageError
}
function assistant(id: string, content: Content[], finish?: string, error?: MessageError): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: { created: 1, completed: 2 },
      finish,
      ...(error ? { error } : {}),
    },
    content,
    isStreaming: false,
  } as unknown as Message
}
function user(id: string): Message {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created: 1 } },
    content: [text(id, `${id}:t`, '问题')],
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

/** 壳外可见正文（全部最终回答拼接） */
function outside(timeline: ReturnType<typeof buildProcessTimeline>): string[] {
  const out: string[] = []
  const tx = (m: Message) =>
    m.content
      .filter((c): c is TextContent => c.type === 'text')
      .map(c => c.text)
      .join('')
  for (const item of timeline) {
    if (item.kind === 'message' && item.message.info.role === 'assistant') out.push(tx(item.message))
    if (item.kind === 'process-shell') {
      for (const f of item.finalMessages ?? (item.finalMessage ? [item.finalMessage] : [])) out.push(tx(f))
    }
  }
  return out.filter(t => t.trim())
}

const build = (messages: Message[]) => buildProcessTimeline(messages, base)

describe('最终回答判据矩阵', () => {
  it('stop + text 收尾 → 露在壳外', () => {
    const t = build([
      user('u1'),
      assistant('m1', [reasoning('m1', 'r1', 'think'), text('m1', 't1', '过程'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [reasoning('m2', 'r2', 'think'), text('m2', 't2', '这是回答。')], 'stop'),
    ])
    expect(outside(t)).toEqual(['这是回答。'])
  })

  it('tool-calls + tool 收尾 → 折叠（过程说明不外露）', () => {
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '收到，我逐条执行。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [tool('m2', 'c2')], 'tool-calls'),
    ])
    expect(outside(t)).toEqual([])
  })

  it('error(aborted) + tool 收尾 → 折叠（被打断的过程）', () => {
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '我来跑一下。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [tool('m2', 'c2')], 'error', aborted()),
    ])
    expect(outside(t)).toEqual([])
  })

  it('error(aborted) + text 收尾 → 露在壳外（打断前已写完的回答）', () => {
    /**
     * 实测 ARM 主机 ses_eaa3442ccffeFLuqH2Vt3aN9TA 第 4 轮：
     * 用户点停止时模型已写完 2480 字分析。
     */
    const answer = '## 二、次要热点\n\n'.repeat(10) + '这份证据已经足够，可以下结论了。'
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '先取证。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', answer)], 'error', aborted()),
    ])
    expect(outside(t)).toEqual([answer])
  })

  it('单步中断（无 finish）+ text 收尾 → 按位置兜底露在壳外', () => {
    const t = build([
      user('u1'),
      assistant('m1', [reasoning('m1', 'r1', 'think'), text('m1', 't1', '被中断前写完的回答。')]),
    ])
    // 纯正文、无过程 → 直接平铺；有壳则回答在壳外
    expect(outside(t)).toEqual(['被中断前写完的回答。'])
  })

  it('单步中断（finish=error）+ tool 收尾 → 折叠（不把过程当回答）', () => {
    /**
     * 实测 8 例（笔电主机 ses_e6c879329ffexw42oeNQJzCRvr 等）：
     * 用户刚发出 `sleep 90` 就点停止，那一轮只有一条 assistant：
     *   [text(「这条命令会先暂停 90 秒…」), tool]  finish=error(aborted)
     *
     * 这段正文是过程说明（末 part 是 tool → 被工具调用打断），不能露到壳外。
     */
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '这条命令会先静默等待 90 秒…'), tool('m1', 'c1')], 'error', aborted()),
    ])
    expect(outside(t)).toEqual([])
  })

  it('无 finish 且没有任何以正文收尾的消息 → 退回「带正文」兜底（兼容老数据）', () => {
    /**
     * 无 finish 的真实消息在全量数据里只有 8 条（0.14%），且都还在流式。
     * 这种数据没有服务端结论可依：若一条「以正文收尾」的都没有，仍按旧行为
     * 取最后一条带正文的，避免老会话的回复整轮消失。
     */
    const t = build([user('u1'), assistant('m1', [text('m1', 't1', '这条命令会先静默等待 90 秒…'), tool('m1', 'c1')])])
    expect(outside(t)).toEqual(['这条命令会先静默等待 90 秒…'])
  })

  it('无 finish 的纯工具轮 → 折叠', () => {
    const t = build([user('u1'), assistant('m1', [tool('m1', 'c1')]), assistant('m2', [tool('m2', 'c2')])])
    expect(outside(t)).toEqual([])
  })

  it('length（被截断的回答）→ 露在壳外', () => {
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '被截断的回答…'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', '这是一段被长度截断的回答')], 'length'),
    ])
    expect(outside(t)).toEqual(['这是一段被长度截断的回答'])
  })

  it('轮内有 tool-calls 但末条回答缺少 finish 时，仍露出最后一条正文', () => {
    // 弱网/移动端漏掉末帧后本地先定稿：前一步有 finish=tool-calls，最后一条
    // 正文没有 finish。不能让整轮回答被折叠回过程块里消失。
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '先删除旧文件。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', '已经删除旧补丁文件。')]),
    ])
    expect(outside(t)).toEqual(['已经删除旧补丁文件。'])
  })
})

describe('多段执行（后台任务唤醒）', () => {
  it('所有 stop 的正文露在壳外，前段进度播报与过程说明收进折叠块', () => {
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '先确认版本号。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', 'CI 还在运行。')], 'stop'),
      // synthetic 之后继续跑
      assistant('m3', [tool('m3', 'c3')], 'tool-calls'),
      assistant('m4', [text('m4', 't4', 'Release 已成功完成。'), tool('m4', 'c4')], 'tool-calls'),
      assistant('m5', [text('m5', 't5', '全部完成，且都已核实。')], 'stop'),
    ])
    expect(outside(t)).toEqual(['CI 还在运行。', '全部完成，且都已核实。'])
  })

  it('展开/收起的语义等价：每条结论都留在壳外，过程说明收进壳内', () => {
    const messages = [
      user('u1'),
      assistant('m1', [text('m1', 't1', '过程一'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', '回答一')], 'stop'),
      assistant('m3', [text('m3', 't3', '过程二'), tool('m3', 'c3')], 'tool-calls'),
      assistant('m4', [text('m4', 't4', '回答二'), tool('m4', 'c4')], 'stop'),
    ]
    const t = build(messages)
    const shell = t.find(i => i.kind === 'process-shell')
    if (shell?.kind !== 'process-shell') throw new Error('expected shell')
    // 所有结论都留在壳外
    expect(shell.finalMessages?.map(m => m.info.id)).toEqual(['m2', 'm4'])
    expect(shell.finalMessage?.info.id).toBe('m4')
    // 同一消息绝不既以 process 又以 final 出现
    for (const c of shell.children) {
      const dup = shell.children.filter(x => x.message.info.id === c.message.info.id)
      expect(dup).toHaveLength(1)
    }
  })
})

describe('中断轮里已写出的回答', () => {
  it('先正常结束若干段、最后才被打断：每一段 stop 结论都留在壳外', () => {
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', 'audit:fast 已在后台运行。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', 'audit:fast 已在后台运行，等待其完成。')], 'stop'),
      assistant('m3', [text('m3', 't3', '现在监听 CI。'), tool('m3', 'c3')], 'tool-calls'),
      assistant('m4', [text('m4', 't4', 'gh run watch 已在后台监听 CI。')], 'stop'),
      assistant('m5', [reasoning('m5', 'r5', '被中断')], 'error', aborted()),
    ])
    expect(outside(t)).toEqual(['audit:fast 已在后台运行，等待其完成。', 'gh run watch 已在后台监听 CI。'])
  })

  it('整轮没有正常结论、但已写出正文：露出来', () => {
    const answer = '## 二、次要热点\n\n'.repeat(6) + '这份证据已经足够。'
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '先取证。'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', answer)], 'error', aborted()),
    ])
    expect(outside(t)).toEqual([answer])
  })
})

describe('中断提示', () => {
  it('中断轮带 interrupted 标记，且有回答时回答也在壳外', () => {
    const t = build([
      user('u1'),
      assistant('m1', [text('m1', 't1', '过程'), tool('m1', 'c1')], 'tool-calls'),
      assistant('m2', [text('m2', 't2', '被打断前写完的回答')], 'error', aborted()),
    ])
    const shell = t.find(i => i.kind === 'process-shell')
    if (shell?.kind !== 'process-shell') throw new Error('expected shell')
    expect(shell.interrupted).toBe(true)
    expect(outside(t)).toEqual(['被打断前写完的回答'])
  })
})

describe('无前置用户消息的回合（如新对话直接运行 /goal）', () => {
  it('流式进行中进入 process-shell 并标记 isActive=true，显示正在处理', () => {
    const running = assistant('g1', [reasoning('g1', 'r1', '分析中'), tool('g1', 'c1')], 'tool-calls')
    running.isStreaming = true
    const t = buildProcessTimeline([running], {
      turnDurationMap: new Map(),
      sessionIsStreaming: true,
      serverRunning: true,
      messageHasProcess: messageHasProcessContent,
      messageHasFinal: messageHasFinalContent,
    })
    expect(t).toHaveLength(1)
    expect(t[0].kind).toBe('process-shell')
    if (t[0].kind !== 'process-shell') throw new Error('expected process-shell')
    expect(t[0].userMessageId).toBeNull()
    expect(t[0].isActive).toBe(true)
    expect(t[0].startedAt).toBe(running.info.time?.created)
    expect(t[0].children).toHaveLength(1)
  })

  it('结束后照常折叠中间过程，最终结论露在壳外', () => {
    const t = build([
      assistant('g1', [text('g1', 't1', '先查源码'), tool('g1', 'c1')], 'tool-calls'),
      assistant('g2', [text('g2', 't2', '目标已达成')], 'stop'),
    ])
    const shell = t.find(i => i.kind === 'process-shell')
    expect(shell).toBeDefined()
    if (shell?.kind !== 'process-shell') throw new Error('expected process-shell')
    expect(shell.isActive).toBe(false)
    expect(shell.children.map(c => c.message.info.id)).toEqual(['g1'])
    expect(outside(t)).toEqual(['目标已达成'])
  })

  it('layered 模式下同样进入 turn-steps', () => {
    const t = buildProcessTimeline(
      [
        assistant('g1', [text('g1', 't1', '先查源码'), tool('g1', 'c1')], 'tool-calls'),
        assistant('g2', [text('g2', 't2', '目标已达成')], 'stop'),
      ],
      {
        turnDurationMap: new Map(),
        sessionIsStreaming: false,
        messageHasProcess: messageHasProcessContent,
        messageHasFinal: messageHasFinalContent,
        mode: 'layered',
      },
    )
    expect(t).toHaveLength(1)
    expect(t[0].kind).toBe('turn-steps')
    if (t[0].kind !== 'turn-steps') throw new Error('expected turn-steps')
    expect(t[0].userMessageId).toBeNull()
    expect(t[0].finalMessageIds).toEqual(['g2'])
  })
})
