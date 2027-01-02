import { describe, expect, it } from 'vitest'
import {
  buildTurnSummary,
  normalizeMessagesToSnapshot,
  normalizeMcodeConversation,
  normalizeOpencodeConversation,
  segmentProcessStats,
} from './normalize'
import { computeProcessStats, countToolCalls, sumProcessStats } from './stats'
import { classifyToolKind } from './toolAdapter'
import type { AssistantStep, CanonicalToolCallPart } from './canonical'
import type { Content, Message, TextContent, ToolContent } from '../../types/message'

function text(id: string, value: string, synthetic = false): TextContent {
  return { id, sessionID: 's', messageID: id, type: 'text', text: value, synthetic } as TextContent
}

function reasoning(id: string, value: string): Content {
  return { id, sessionID: 's', messageID: id, type: 'reasoning', text: value } as Content
}

function tool(messageID: string, id: string, name: string, state: Record<string, unknown>): ToolContent {
  return {
    id,
    sessionID: 's',
    messageID,
    type: 'tool',
    callID: id,
    tool: name,
    state: { status: 'completed', input: {}, output: 'ok', ...state },
  } as unknown as ToolContent
}

function assistant(
  id: string,
  content: Content[],
  finish: string,
  extra: { turnId?: string; mcodeSource?: string; syntheticSource?: string; time?: { created?: number; completed?: number } } = {},
): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'assistant',
      time: extra.time ?? { created: 1, completed: 2 },
      finish,
      ...(extra.turnId ? { turnId: extra.turnId } : {}),
      ...(extra.mcodeSource ? { mcodeSource: extra.mcodeSource } : {}),
      ...(extra.syntheticSource ? { syntheticSource: extra.syntheticSource } : {}),
    },
    content,
    isStreaming: false,
  } as unknown as Message
}

function user(id: string, value: string, extra: Record<string, unknown> = {}): Message {
  return {
    info: { id, sessionID: 's', role: 'user', time: { created: 1 }, ...extra },
    content: [text(id, value)],
    isStreaming: false,
  } as unknown as Message
}

function trigger(
  id: string,
  value: string,
  extra: Record<string, unknown>,
): Message {
  return {
    info: {
      id,
      sessionID: 's',
      role: 'user',
      time: { created: 3 },
      triggerKind: 'goal',
      triggerLabel: '目标模式',
      triggerPlacement: 'user',
      triggerTitle: value,
      ...extra,
    },
    content: [text(id, value)],
    isStreaming: false,
  } as unknown as Message
}

describe('Canonical 工具统计口径', () => {
  const toolPart = (overrides: Partial<CanonicalToolCallPart>): CanonicalToolCallPart => ({
    type: 'tool',
    id: 't',
    callId: 't',
    nameRaw: 'read',
    kind: 'read',
    status: 'completed',
    input: {},
    result: {},
    ...overrides,
  })

  it('PTC：成功的 code 包装只计 children 叶子，失败/无子调用按 1 次', () => {
    const parts: CanonicalToolCallPart[] = [
      toolPart({
        id: 'parent',
        kind: 'code',
        nameRaw: 'run_code',
        children: [
          toolPart({ id: 'child-read', kind: 'read', nameRaw: 'read' }),
          toolPart({ id: 'child-edit', kind: 'edit', nameRaw: 'edit' }),
        ],
      }),
      toolPart({ id: 'failed-code', kind: 'code', nameRaw: 'run_code', status: 'error', children: [] }),
      toolPart({ id: 'shell', kind: 'shell', nameRaw: 'bash' }),
    ]
    const result = countToolCalls(parts)
    expect(result.toolCount).toBe(4)
    expect(result.breakdown).toEqual({ read: 1, edit: 1, code: 1, shell: 1 })
  })

  it('子代理调用计入 subagentCount', () => {
    const result = countToolCalls([toolPart({ id: 'task', kind: 'subagent', nameRaw: 'task' })])
    expect(result.toolCount).toBe(1)
    expect(result.subagentCount).toBe(1)
  })

  it('classifyToolKind 按名称与输入归类', () => {
    expect(classifyToolKind('mcp__foo__bar')).toBe('mcp')
    expect(classifyToolKind('run_code')).toBe('code')
    expect(classifyToolKind('task')).toBe('subagent')
    expect(classifyToolKind('bash')).toBe('shell')
    expect(classifyToolKind('read')).toBe('read')
    expect(classifyToolKind('edit')).toBe('edit')
    expect(classifyToolKind('grep')).toBe('search')
    expect(classifyToolKind('weird', { command: 'ls' })).toBe('shell')
  })

  it('computeProcessStats 统计 stepCount/reasoningCount/toolCount 并可跨段求和', () => {
    const steps: AssistantStep[] = [
      {
        id: 'a1',
        turnId: 't1',
        ordinal: 0,
        outcome: 'tool-calls',
        time: { created: 1, completed: 2 },
        parts: [
          { type: 'reasoning', id: 'r1', text: '思考' },
          { type: 'tool', id: 'c1', callId: 'c1', nameRaw: 'bash', kind: 'shell', status: 'completed', input: {}, result: {} },
        ],
      },
      {
        id: 'a2',
        turnId: 't1',
        ordinal: 1,
        outcome: 'stop',
        time: { created: 3, completed: 4 },
        parts: [{ type: 'text', id: 'tx', text: '完成', kind: 'final' }],
      },
    ]
    const stats = computeProcessStats(steps, 5)
    expect(stats).toMatchObject({ stepCount: 2, reasoningCount: 1, toolCount: 1, messageCount: 5 })
    expect(sumProcessStats([stats, { ...stats, messageCount: 2 }])).toMatchObject({
      stepCount: 4,
      reasoningCount: 2,
      toolCount: 2,
      messageCount: 7,
    })
  })
})

describe('normalizeMessagesToSnapshot', () => {
  it('普通轮：人类 user 为 CanonicalUserMessage，最终回复/统计/区间正确', () => {
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '看看构建'),
        assistant('a1', [reasoning('a1', '先检查'), tool('a1', 'c1', 'bash', { metadata: { exit: 0 } })], 'tool-calls', {
          time: { created: 10, completed: 20 },
        }),
        assistant('a2', [text('a2', '构建通过')], 'stop', { time: { created: 21, completed: 30 } }),
      ],
      's',
    )
    expect(snapshot.turns).toHaveLength(1)
    const turn = snapshot.turns[0]!
    expect(turn.user).toMatchObject({ id: 'u1', text: '看看构建', authoredBy: 'user' })
    expect(turn.outcome).toBe('succeeded')
    expect(turn.segments).toHaveLength(1)
    const segment = turn.segments[0]!
    expect(segment.trigger).toEqual({ kind: 'user' })
    expect(segment.steps.map(s => s.id)).toEqual(['a1', 'a2'])
    expect(segment.range).toMatchObject({ messageCount: 3, firstMessageId: 'u1' })
    const summary = buildTurnSummary(turn)
    expect(summary.finalAnswers.map(a => a.text)).toEqual(['构建通过'])
    expect(summary.processStats).toMatchObject({ stepCount: 2, reasoningCount: 1, toolCount: 1, messageCount: 3 })
    // 摘要不携带 reasoning / tool output
    expect(JSON.stringify(summary)).not.toContain('先检查')
    expect(JSON.stringify(summary)).not.toContain('"output"')
  })

  it('目标模式触发独立成轮：没有 user，segment.trigger=goal，回复仍能收敛', () => {
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '开始'),
        assistant('a1', [text('a1', '第一轮回答')], 'stop'),
        trigger('g1', '继续执行目标：完成所有任务', { turnId: 'turn_2' }),
        assistant('a2', [text('a2', '目标续跑的结果')], 'stop', { turnId: 'turn_2' }),
      ],
      's',
    )
    expect(snapshot.turns).toHaveLength(2)
    const goalTurn = snapshot.turns[1]!
    expect(goalTurn.user).toBeUndefined()
    expect(goalTurn.segments[0]!.trigger).toMatchObject({
      kind: 'goal',
      messageId: 'g1',
      label: '目标模式',
      placement: 'user',
    })
    expect(goalTurn.outcome).toBe('succeeded')
    expect(buildTurnSummary(goalTurn).finalAnswers.map(a => a.text)).toEqual(['目标续跑的结果'])
    // 锚点单调
    expect(snapshot.turns.map(t => t.anchor?.orderKey)).toEqual([0, 2])
  })

  it('mcode 后台任务回执只保留 Notice，不打断当前轮', () => {
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '跑构建'),
        assistant('a1', [text('a1', '已在后台运行')], 'stop'),
        trigger('bg1', 'Background task “x”: succeeded.', {
          triggerKind: 'background-task',
          triggerLabel: '后台任务',
          triggerPlacement: 'notice',
          triggerTitle: 'x · succeeded',
          mcodeOrigin: {
            kind: 'background-task-terminal',
            tasks: [{ taskId: 'bg_1', name: 'x', status: 'succeeded' }],
            continuedFromTurnId: 'turn_1',
            observedTerminalCount: 1,
          },
        }),
        assistant('a2', [text('a2', '收尾完成')], 'stop', { mcodeSource: 'background-task' }),
      ],
      's',
    )
    expect(snapshot.turns).toHaveLength(1)
    expect(snapshot.turns[0]!.user?.text).toBe('跑构建')
    expect(snapshot.turns[0]!.segments[0]!.steps.map(step => step.id)).toEqual(['a1', 'a2'])
    expect(snapshot.notices).toHaveLength(1)
    expect(snapshot.notices[0]).toMatchObject({
      kind: 'background-task',
      id: 'bg1',
      continuedFromTurnId: 'turn_1',
      observedTerminalCount: 1,
      anchor: { orderKey: 2 },
    })
  })

  it('mcode synthetic 事件载体归一为 runtime-warning / subagent-lifecycle Notice 且不进入步骤', () => {
    const runtime = assistant('evt_1', [text('evt_1', '上下文接近上限', true)], 'stop', {
      syntheticSource: 'mcode.runtime-warning',
    })
    ;(runtime.info as unknown as { syntheticMeta?: Record<string, unknown> }).syntheticMeta = {
      eventType: 'runtime.warning',
      message: '上下文接近上限',
    }
    const subagent = assistant('evt_2', [text('evt_2', '子代理已完成', true)], 'stop', {
      syntheticSource: 'mcode.subagent-lifecycle',
    })
    ;(subagent.info as unknown as { syntheticMeta?: Record<string, unknown> }).syntheticMeta = {
      eventType: 'subagent.lifecycle',
      taskId: 'bg_1',
    }
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '开始'),
        runtime,
        subagent,
        assistant('a1', [text('a1', '最终回复')], 'stop'),
      ],
      's',
    )
    expect(snapshot.turns[0]!.segments[0]!.steps.map(step => step.id)).toEqual(['a1'])
    expect(snapshot.notices).toHaveLength(2)
    expect(snapshot.notices[0]).toMatchObject({
      kind: 'runtime-warning',
      id: 'evt_1',
      text: '上下文接近上限',
      anchor: { orderKey: 1 },
      payload: { eventType: 'runtime.warning' },
    })
    expect(snapshot.notices[1]).toMatchObject({
      kind: 'subagent-lifecycle',
      id: 'evt_2',
      anchor: { orderKey: 2 },
      payload: { taskId: 'bg_1' },
    })
  })

  it('opencode.timeline synthetic 提醒转 Notice 且不进入步骤', () => {
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '开始'),
        assistant('a1', [text('a1', '第一段')], 'stop'),
        assistant('r1', [text('r1', 'reminder', true)], 'stop', { syntheticSource: 'opencode.timeline' }),
        assistant('a2', [text('a2', '续跑')], 'stop'),
      ],
      's',
    )
    expect(snapshot.turns).toHaveLength(1)
    expect(snapshot.turns[0]!.segments[0]!.steps.map(s => s.id)).toEqual(['a1', 'a2'])
    expect(snapshot.notices).toHaveLength(1)
    expect(snapshot.notices[0]).toMatchObject({ kind: 'reminder', id: 'r1', anchor: { orderKey: 2 } })
  })

  it('mcode 隐藏续跑（turnId 变化、无可见 user）独立成轮且带续跑 trigger', () => {
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '开始'),
        assistant('a1', [text('a1', '第一轮')], 'stop', { turnId: 'turn_1' }),
        assistant('a2', [text('a2', '续跑结果')], 'stop', { turnId: 'turn_2', mcodeSource: 'thread-goal' }),
      ],
      's',
    )
    expect(snapshot.turns).toHaveLength(2)
    const second = snapshot.turns[1]!
    expect(second.user).toBeUndefined()
    expect(second.segments[0]!.trigger).toMatchObject({ kind: 'goal', label: '目标模式' })
    expect(buildTurnSummary(second).finalAnswers.map(a => a.text)).toEqual(['续跑结果'])
  })

  it('大附件 base64 只保留引用，不写入 CanonicalUserMessage', () => {
    const msg = user('u1', '看图', {
      attachments: [
        {
          id: 'att1',
          type: 'file',
          displayName: 'a.png',
          mime: 'image/png',
          url: 'data:image/png;base64,AAAAA',
        },
      ],
    })
    const snapshot = normalizeMessagesToSnapshot([msg], 's')
    const attachments = snapshot.turns[0]!.user!.attachments
    expect(attachments).toHaveLength(1)
    expect(attachments[0]!.source).toEqual({ kind: 'inline', registryId: 'att1' })
    expect(JSON.stringify(snapshot)).not.toContain('AAAAA')
  })

  it('段统计与 buildTurnSummary 共用唯一口径', () => {
    const snapshot = normalizeMessagesToSnapshot(
      [
        user('u1', '做'),
        assistant('a1', [tool('a1', 'c1', 'bash', {}), tool('a1', 'c2', 'edit', {})], 'tool-calls'),
        assistant('a2', [text('a2', '好了')], 'stop'),
      ],
      's',
    )
    const segment = snapshot.turns[0]!.segments[0]!
    expect(segmentProcessStats(segment)).toEqual(buildTurnSummary(snapshot.turns[0]!).processStats)
  })
})

describe('raw → Canonical 包装入口', () => {
  it('mcode raw → snapshot 复用 adaptMcodeMessage', () => {
    const snapshot = normalizeMcodeConversation(
      [
        { msg_id: 'u1', role: 'user', msg_type: 1, timestamp: 1000, msg_content: '你好', source: 'api' },
        { msg_id: 'a1', role: 'assistant', msg_type: 2, timestamp: 2000, msg_content: '完成', finish_reason: 'stop', turn_id: 'turn_1' },
      ],
      'mvs_1',
    )
    expect(snapshot.sessionId).toBe('mvs_1')
    expect(snapshot.turns).toHaveLength(1)
    expect(snapshot.turns[0]!.user?.text).toBe('你好')
    expect(buildTurnSummary(snapshot.turns[0]!).finalAnswers.map(a => a.text)).toEqual(['完成'])
  })

  it('mcode raw 附件归一为 local 引用且不把路径塞进内联注册表', () => {
    const snapshot = normalizeMcodeConversation(
      [
        {
          msg_id: 'u_att',
          role: 'user',
          msg_type: 1,
          timestamp: 1000,
          msg_content: '看这张图',
          source: 'api',
          attachments: [
            {
              meta: { attachment_type: 1, file_name: 'shot.png', mime_type: 'image/png', size_bytes: 42 },
              local: { asset_id: 'asset_42', file_path: 'C:\\tmp\\shot.png' },
              cloud: {},
            },
          ],
        },
      ],
      'mvs_1',
    )
    const attachments = snapshot.turns[0]!.user!.attachments
    expect(attachments).toEqual([
      {
        id: 'asset_42',
        name: 'shot.png',
        mime: 'image/png',
        source: { kind: 'local', uri: 'C:\\tmp\\shot.png' },
      },
    ])
  })

  it('mcode raw：msg_type=3 事件转 Notice，compaction 占位与原始 orderKey/messageCount 对齐', () => {
    const snapshot = normalizeMcodeConversation(
      [
        { msg_id: 'u1', role: 'user', msg_type: 1, timestamp: 1000, msg_content: '开始', source: 'api', turn_id: 'turn_1' },
        { msg_id: 'a1', role: 'assistant', msg_type: 2, timestamp: 1100, msg_content: '执行工具', finish_reason: 'toolUse', turn_id: 'turn_1' },
        {
          msg_id: 'evt_turn_1_runtime_warning_1',
          msg_type: 3,
          timestamp: 1150,
          msg_content: JSON.stringify({ eventType: 'runtime.warning', message: '上下文接近上限' }),
        },
        {
          msg_id: 'evt_turn_1_subagent_lifecycle_1',
          msg_type: 3,
          timestamp: 1180,
          msg_content: JSON.stringify({
            eventType: 'subagent.lifecycle',
            message: '子代理已启动',
            task_id: 'bg_1',
            child_session_id: 'sub_1',
            turn_id: 'turn_1',
            status: 'running',
          }),
        },
        { msg_id: 'compaction-1', kind: 'compaction', timestamp: 1200 },
        { msg_id: 'a2', role: 'assistant', msg_type: 1, timestamp: 1300, msg_content: '完成', finish_reason: 'stop', turn_id: 'turn_1' },
      ],
      'mvs_1',
    )
    expect(snapshot.turns).toHaveLength(1)
    expect(snapshot.turns[0]!.segments[0]!.steps.map(step => step.id)).toEqual(['a1', 'a2'])
    expect(snapshot.turns[0]!.anchor?.orderKey).toBe(0)
    expect(snapshot.turns[0]!.segments[0]!.range.messageCount).toBe(6)
    expect(snapshot.notices).toHaveLength(2)
    expect(snapshot.notices[0]).toMatchObject({
      kind: 'runtime-warning',
      id: 'evt_turn_1_runtime_warning_1',
      text: '上下文接近上限',
      anchor: { orderKey: 2 },
    })
    expect(snapshot.notices[1]).toMatchObject({
      kind: 'subagent-lifecycle',
      id: 'evt_turn_1_subagent_lifecycle_1',
      text: '子代理已启动',
      anchor: { orderKey: 3 },
      payload: {
        eventType: 'subagent.lifecycle',
        taskId: 'bg_1',
        childSessionId: 'sub_1',
        turnId: 'turn_1',
        status: 'running',
      },
    })
    expect(snapshot.compactions).toHaveLength(1)
    expect(snapshot.compactions[0]).toMatchObject({
      id: 'compaction-1',
      at: 1200,
      status: 'completed',
      anchor: { orderKey: 4 },
    })
    expect(buildTurnSummary(snapshot.turns[0]!).finalAnswers.map(a => a.text)).toEqual(['完成'])
  })

  it('OpenCode raw → snapshot 复用 adaptMessage，识别 synthetic goal 为目标触发', () => {
    const snapshot = normalizeOpencodeConversation([
      { id: 'u1', sessionID: 'ses_1', type: 'user', time: { created: 1000 }, text: '开始' },
      {
        id: 'a1',
        sessionID: 'ses_1',
        type: 'assistant',
        time: { created: 1100, completed: 1200 },
        finish: 'stop',
        model: { id: 'm', providerID: 'p' },
        tokens: {},
        content: [{ type: 'text', text: '第一段' }],
      },
      {
        id: 'g1',
        sessionID: 'ses_1',
        type: 'synthetic',
        time: { created: 1300 },
        text: '<untrusted_objective>完成所有任务</untrusted_objective>',
        description: 'Goal: 完成所有任务',
        metadata: { source: 'goal' },
      },
      {
        id: 'a2',
        sessionID: 'ses_1',
        type: 'assistant',
        time: { created: 1400, completed: 1500 },
        finish: 'stop',
        model: { id: 'm', providerID: 'p' },
        tokens: {},
        content: [{ type: 'text', text: '续跑结果' }],
      },
    ])
    expect(snapshot.turns).toHaveLength(2)
    expect(snapshot.turns[1]!.user).toBeUndefined()
    expect(snapshot.turns[1]!.segments[0]!.trigger).toMatchObject({
      kind: 'goal',
      messageId: 'g1',
      label: '目标模式',
      title: 'Goal: 完成所有任务',
      placement: 'user',
    })
    expect(buildTurnSummary(snapshot.turns[1]!).finalAnswers.map(a => a.text)).toEqual(['续跑结果'])
  })
})
