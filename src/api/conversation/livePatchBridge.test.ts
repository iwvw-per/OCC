import { beforeEach, describe, expect, it } from 'vitest'
import { LivePatchBridge } from './livePatchBridge'
import { applyLivePatch, createLiveConversationState, type ConversationPatch, type LiveConversationState } from './livePatch'
import type { ConversationSnapshot } from './canonical'

function emptySnapshot(): ConversationSnapshot {
  return { sessionId: 's1', revision: 1, turns: [], compactions: [], notices: [] }
}

function applyAll(state: LiveConversationState, patches: ConversationPatch[]): LiveConversationState {
  return patches.reduce((acc, patch) => applyLivePatch(acc, patch), state)
}

describe('LivePatchBridge', () => {
  let bridge: LivePatchBridge
  beforeEach(() => {
    bridge = new LivePatchBridge()
  })

  it('user → assistant 消息/part/delta/finish → idle 归约出完整 Canonical Turn', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'u1',
        sessionID: 's1',
        role: 'user',
        text: '帮我改',
        time: { created: 100 },
      }),
    )
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', { id: 'a1', role: 'assistant', time: { created: 110 } }),
    )
    state = applyAll(
      state,
      bridge.handlePartUpdated('srv::s1', {
        id: 'p-text',
        messageID: 'a1',
        type: 'text',
        text: '先看',
      }),
    )
    state = applyAll(
      state,
      bridge.handlePartDelta('srv::s1', {
        messageID: 'a1',
        partID: 'p-text',
        field: 'text',
        delta: '一下',
        offset: 2,
      }),
    )
    state = applyAll(
      state,
      bridge.handlePartUpdated('srv::s1', {
        id: 'p-tool',
        messageID: 'a1',
        type: 'tool',
        callID: 'call_1',
        tool: 'read',
        state: { status: 'running', input: { filePath: 'a.ts' } },
      }),
    )
    state = applyAll(
      state,
      bridge.handlePartUpdated('srv::s1', {
        id: 'p-tool',
        messageID: 'a1',
        type: 'tool',
        callID: 'call_1',
        tool: 'read',
        state: { status: 'completed', input: { filePath: 'a.ts' }, output: 'ok' },
      }),
    )
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'a1',
        role: 'assistant',
        finish: 'stop',
        time: { created: 110, completed: 200 },
      }),
    )
    state = applyAll(state, bridge.handleSessionIdle('srv::s1', 'succeeded'))

    const snapshot = state.snapshot
    expect(snapshot.turns).toHaveLength(1)
    const turn = snapshot.turns[0]!
    expect(turn.user?.text).toBe('帮我改')
    expect(turn.outcome).toBe('succeeded')
    const step = turn.segments[0]!.steps[0]!
    expect(step.outcome).toBe('stop')
    expect(step.parts.find(p => p.id === 'p-text')).toMatchObject({ type: 'text', text: '先看一下' })
    const tool = step.parts.find(p => p.id === 'p-tool')
    expect(tool).toMatchObject({ type: 'tool', status: 'completed', kind: 'read', result: { text: 'ok' } })
    expect(state.needsResync).toBe(false)
  })

  it('触发型消息（goal / background-task）另开独立轮次并带 trigger/notice', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', { id: 'u1', role: 'user', text: '开始', turnId: 'turn_1', time: { created: 1 } }),
    )
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'a1',
        role: 'assistant',
        turnId: 'turn_1',
        finish: 'stop',
      }),
    )
    state = applyAll(state, bridge.handleSessionIdle('srv::s1', 'succeeded'))

    // goal 触发新轮
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'g1',
        role: 'user',
        triggerKind: 'goal',
        triggerLabel: '目标模式',
        triggerTitle: '继续执行目标：完成',
        triggerPlacement: 'user',
        turnId: 'turn_goal',
        text: '继续执行目标：完成',
        time: { created: 10 },
      }),
    )
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'a2',
        role: 'assistant',
        turnId: 'turn_goal',
        finish: 'stop',
      }),
    )
    // background-task 只记 Notice，不打断当前处理轮
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'bg1',
        role: 'user',
        triggerKind: 'background-task',
        triggerLabel: '后台任务',
        triggerPlacement: 'notice',
        text: 'Background task done',
        time: { created: 20 },
      }),
    )

    expect(state.snapshot.turns).toHaveLength(2)
    const goalTurn = state.snapshot.turns[1]!
    expect(goalTurn.user).toBeUndefined()
    expect(goalTurn.segments[0]!.trigger).toMatchObject({
      kind: 'goal',
      messageId: 'g1',
      label: '目标模式',
      placement: 'user',
    })
    expect(state.snapshot.notices.some(notice => notice.kind === 'background-task' && notice.id === 'bg1')).toBe(true)

    // 后台任务唤醒的新 turnId 续跑仍归入当前轮
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'a3',
        role: 'assistant',
        turnId: 'turn_after_bg',
        finish: 'stop',
      }),
    )
    expect(state.snapshot.turns).toHaveLength(2)
  })

  it('assistant turnId 变化时切出隐藏续跑轮；同一 turnId 复用', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'a1',
        role: 'assistant',
        turnId: 'turn_1',
        finish: 'stop',
        time: { created: 1, completed: 2 },
      }),
    )
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', {
        id: 'a2',
        role: 'assistant',
        turnId: 'turn_2',
        finish: 'stop',
        time: { created: 3, completed: 4 },
      }),
    )
    expect(state.snapshot.turns.map(turn => turn.id)).toEqual(['turn_1', 'turn_2'])
    expect(state.snapshot.turns[1]!.user).toBeUndefined()
  })

  it('delta 先于 part.updated 到达时自动补 part.appended；重复 part 更新走 part.replaced', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = applyAll(
      state,
      bridge.handleMessageUpdated('srv::s1', { id: 'u1', role: 'user', text: 'hi', time: { created: 1 } }),
    )
    state = applyAll(
      state,
      bridge.handlePartDelta('srv::s1', {
        messageID: 'a1',
        partID: 'tx',
        field: 'text',
        delta: 'hello',
      }),
    )
    state = applyAll(
      state,
      bridge.handlePartUpdated('srv::s1', {
        id: 'tx',
        messageID: 'a1',
        type: 'text',
        text: 'hello world',
      }),
    )
    const part = state.snapshot.turns[0]!.segments[0]!.steps[0]!.parts[0]
    expect(part).toMatchObject({ type: 'text', text: 'hello world' })
  })

  it('session idle 幂等；connection 状态映射为 patch', () => {
    const patches: ConversationPatch[] = []
    patches.push(...bridge.handleMessageUpdated('srv::s1', { id: 'u1', role: 'user', text: 'hi', time: { created: 1 } }))
    const settled = bridge.handleSessionIdle('srv::s1', 'interrupted')
    expect(settled).toHaveLength(1)
    expect(settled[0]).toMatchObject({ type: 'turn.settled', outcome: 'interrupted' })
    expect(bridge.handleSessionIdle('srv::s1', 'succeeded')).toEqual([])
    expect(bridge.handleConnection('srv::s1', 'disconnected')[0]).toMatchObject({
      type: 'connection.state',
      state: 'disconnected',
    })
  })
})
