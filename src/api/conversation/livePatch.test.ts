import { describe, expect, it } from 'vitest'
import {
  applyLivePatch,
  batchApplyLivePatches,
  createLiveConversationState,
  findCanonicalToolPart,
  replaceLiveSnapshot,
  type ConversationPatch,
} from './livePatch'
import type { ConversationSnapshot, CanonicalToolCallPart, AssistantStep, ExecutionSegment } from './canonical'

function emptySnapshot(): ConversationSnapshot {
  return { sessionId: 's1', revision: 1, turns: [], compactions: [], notices: [] }
}

function baseStep(id = 'a1'): AssistantStep {
  return { id, turnId: 't1', ordinal: 0, outcome: 'tool-calls', time: { created: 100 }, parts: [] }
}

function baseSegment(): ExecutionSegment {
  return {
    id: 'seg-1',
    turnId: 't1',
    ordinal: 0,
    trigger: { kind: 'user' },
    steps: [],
    outcome: 'running',
    range: { messageCount: 0 },
  }
}

function tool(overrides: Partial<CanonicalToolCallPart> = {}): CanonicalToolCallPart {
  return {
    type: 'tool',
    id: 'p-tool',
    callId: 'call-1',
    nameRaw: 'run_code',
    kind: 'code',
    status: 'running',
    input: {},
    result: {},
    ...overrides,
  }
}

describe('livePatch reducer', () => {
  it('turn.started → segment → step → part → delta → finish → settled 收敛出最终状态', () => {
    let state = createLiveConversationState(emptySnapshot())
    const patches: ConversationPatch[] = [
      {
        type: 'turn.started',
        seq: 1,
        nativeSeq: 1,
        sessionId: 's1',
        turnId: 't1',
        user: { id: 'u1', time: { created: 90 }, text: '你好', attachments: [], authoredBy: 'user' },
      },
      { type: 'segment.started', seq: 2, nativeSeq: 2, turnId: 't1', segment: baseSegment(), startedBy: 'user' },
      { type: 'step.started', seq: 3, nativeSeq: 3, turnId: 't1', segmentId: 'seg-1', step: baseStep() },
      {
        type: 'part.appended',
        seq: 4,
        nativeSeq: 4,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        part: { type: 'text', id: 'p1', text: '', kind: 'commentary' },
      },
      {
        type: 'part.delta',
        seq: 5,
        nativeSeq: 5,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        partId: 'p1',
        field: 'text',
        delta: '你好世界',
        offset: 0,
      },
      { type: 'part.completed', seq: 6, nativeSeq: 6, turnId: 't1', segmentId: 'seg-1', stepId: 'a1', partId: 'p1' },
      {
        type: 'step.finished',
        seq: 7,
        nativeSeq: 7,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        outcome: 'stop',
        time: { completed: 200 },
      },
      {
        type: 'turn.settled',
        seq: 8,
        nativeSeq: 8,
        turnId: 't1',
        outcome: 'succeeded',
        time: { startedAt: 100, finishedAt: 200, durationMs: 100 },
      },
    ]
    state = batchApplyLivePatches(state, patches)
    expect(state.lastSeq).toBe(8)
    expect(state.needsResync).toBe(false)
    const turn = state.snapshot.turns[0]!
    expect(turn.user?.text).toBe('你好')
    expect(turn.outcome).toBe('succeeded')
    expect(turn.segments[0]!.outcome).toBe('succeeded')
    const step = turn.segments[0]!.steps[0]!
    expect(step.outcome).toBe('stop')
    expect(step.isFinal).toBe(true)
    expect(step.isStreaming).toBe(false)
    expect(step.parts[0]).toMatchObject({ type: 'text', text: '你好世界', kind: 'final', isStreaming: false })
  })

  it('重复 seq 幂等忽略；nativeSeq 跳号置 needsResync 且不应用该 patch', () => {
    let state = createLiveConversationState(emptySnapshot())
    const start: ConversationPatch = {
      type: 'turn.started',
      seq: 1,
      nativeSeq: 1,
      sessionId: 's1',
      turnId: 't1',
    }
    state = applyLivePatch(state, start)
    expect(state.snapshot.turns).toHaveLength(1)
    const duplicate = applyLivePatch(state, { ...start, seq: 1 })
    expect(duplicate).toBe(state)

    const gap: ConversationPatch = { type: 'turn.started', seq: 2, nativeSeq: 5, sessionId: 's1', turnId: 't2' }
    const afterGap = applyLivePatch(state, gap)
    expect(afterGap.needsResync).toBe(true)
    expect(afterGap.snapshot.turns).toHaveLength(1)
    expect(afterGap.lastSeq).toBe(1)
  })

  it('part.delta offset 不连续时不拼接并置 needsResync', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = batchApplyLivePatches(state, [
      { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't1' },
      { type: 'segment.started', seq: 2, turnId: 't1', segment: baseSegment(), startedBy: 'user' },
      { type: 'step.started', seq: 3, turnId: 't1', segmentId: 'seg-1', step: baseStep() },
      {
        type: 'part.appended',
        seq: 4,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        part: { type: 'text', id: 'p1', text: 'abc', kind: 'commentary' },
      },
    ])
    const after = applyLivePatch(state, {
      type: 'part.delta',
      seq: 5,
      turnId: 't1',
      segmentId: 'seg-1',
      stepId: 'a1',
      partId: 'p1',
      field: 'text',
      delta: 'X',
      offset: 2,
    })
    expect(after.needsResync).toBe(true)
    expect((after.snapshot.turns[0]!.segments[0]!.steps[0]!.parts[0] as { text: string }).text).toBe('abc')

    // 用权威快照覆盖后恢复
    const replaced = replaceLiveSnapshot(after, emptySnapshot(), { lastSeq: 10, lastNativeSeq: 10 })
    expect(replaced.needsResync).toBe(false)
    expect(replaced.lastSeq).toBe(10)
    expect(replaced.snapshot.turns).toEqual([])
  })

  it('tool.updated 只浅合并父字段保留 children；tool.child.added/updated 操作 PTC 子树', () => {
    let state = createLiveConversationState(emptySnapshot())
    const parent = tool({ children: [tool({ id: 'c1', callId: 'c1', kind: 'read', nameRaw: 'read' })] })
    state = batchApplyLivePatches(state, [
      { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't1' },
      { type: 'segment.started', seq: 2, turnId: 't1', segment: baseSegment(), startedBy: 'user' },
      { type: 'step.started', seq: 3, turnId: 't1', segmentId: 'seg-1', step: baseStep() },
      {
        type: 'part.appended',
        seq: 4,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        part: parent,
      },
      {
        type: 'tool.updated',
        seq: 5,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        partId: 'p-tool',
        patch: { status: 'completed', result: { text: 'ok' } },
      },
      {
        type: 'tool.child.added',
        seq: 6,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        parentPartId: 'p-tool',
        child: tool({ id: 'c0', callId: 'c0', kind: 'read', nameRaw: 'read' }),
        index: 0,
      },
      {
        type: 'tool.child.updated',
        seq: 7,
        turnId: 't1',
        segmentId: 'seg-1',
        stepId: 'a1',
        parentPartId: 'p-tool',
        childPartId: 'c1',
        patch: { status: 'completed', result: { text: 'file' } },
      },
    ])
    const updated = findCanonicalToolPart(state.snapshot, 't1', 'seg-1', 'a1', 'p-tool')!
    expect(updated.status).toBe('completed')
    expect(updated.result.text).toBe('ok')
    expect(updated.children?.map(child => child.id)).toEqual(['c0', 'c1'])
    expect(updated.children![1]).toMatchObject({ status: 'completed', result: { text: 'file' } })
  })

  it('notice/compaction 按 orderKey 归位且按 id 幂等 upsert', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = batchApplyLivePatches(state, [
      {
        type: 'notice.added',
        seq: 1,
        sessionId: 's1',
        notice: { kind: 'reminder', id: 'n2', time: 1, anchor: { orderKey: 5 }, text: 'later' },
      },
      {
        type: 'notice.added',
        seq: 2,
        sessionId: 's1',
        notice: { kind: 'reminder', id: 'n1', time: 9, anchor: { orderKey: 2 }, text: 'earlier' },
      },
      {
        type: 'notice.added',
        seq: 3,
        sessionId: 's1',
        notice: { kind: 'reminder', id: 'n1', time: 9, anchor: { orderKey: 2 }, text: 'updated' },
      },
      {
        type: 'compaction.updated',
        seq: 4,
        sessionId: 's1',
        compaction: { id: 'c1', at: 5, anchor: { orderKey: 3 }, status: 'completed' },
      },
    ])
    expect(state.snapshot.notices.map(n => n.id)).toEqual(['n1', 'n2'])
    expect(state.snapshot.notices[0]).toMatchObject({ text: 'updated' })
    expect(state.snapshot.compactions.map(c => c.id)).toEqual(['c1'])
  })

  it('turn.truncated 按 removedMessageIds / boundaryMessageId 截断步骤', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = batchApplyLivePatches(state, [
      { type: 'turn.started', seq: 1, sessionId: 's1', turnId: 't1' },
      { type: 'segment.started', seq: 2, turnId: 't1', segment: baseSegment(), startedBy: 'user' },
      { type: 'step.started', seq: 3, turnId: 't1', segmentId: 'seg-1', step: baseStep('a1') },
      { type: 'step.started', seq: 4, turnId: 't1', segmentId: 'seg-1', step: baseStep('a2') },
      { type: 'step.started', seq: 5, turnId: 't1', segmentId: 'seg-1', step: baseStep('a3') },
      { type: 'turn.truncated', seq: 6, turnId: 't1', boundaryMessageId: 'a1' },
    ])
    expect(state.snapshot.turns[0]!.segments[0]!.steps.map(s => s.id)).toEqual(['a1'])
  })

  it('connection.state 记录断线/重连并标记 resyncing 需重拉', () => {
    let state = createLiveConversationState(emptySnapshot())
    state = applyLivePatch(state, { type: 'connection.state', seq: 1, sessionId: 's1', state: 'disconnected' })
    expect(state.connection).toBe('disconnected')
    expect(state.needsResync).toBe(false)
    state = applyLivePatch(state, { type: 'connection.state', seq: 2, sessionId: 's1', state: 'resyncing' })
    expect(state.needsResync).toBe(true)
  })
})
