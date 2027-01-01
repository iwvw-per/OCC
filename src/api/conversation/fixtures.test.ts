import { describe, expect, it } from 'vitest'
import { MCODE_REAL_SHAPES, OPENCODE_REAL_SHAPES } from './fixtures'
import { buildTurnSummaries, normalizeMcodeConversation, normalizeOpencodeConversation } from './normalize'
import { sumProcessStats } from './stats'

describe('真实样例形状夹具对拍', () => {
  it('mcode 样例：PTC 去重、后台回执 Notice、目标续跑独立块、首屏摘要精简', () => {
    const snapshot = normalizeMcodeConversation(MCODE_REAL_SHAPES, 'mvs_fixture')
    expect(snapshot.turns).toHaveLength(3)

    // 第 1 轮：人类提问 + 工具步骤 + 最终回复；run_code 包装不重复计数 → 工具数 2（bash + read）
    const first = snapshot.turns[0]!
    expect(first.user?.text).toBe('帮我检查构建')
    expect(first.outcome).toBe('succeeded')
    expect(first.segments[0]!.steps.map(step => step.id)).toEqual(['mc_a1', 'mc_a2'])
    const statsFirst = first.segments[0]!.steps.length
      ? sumProcessStats([buildTurnSummaries(snapshot)[0]!.processStats])
      : null
    expect(statsFirst).toMatchObject({ stepCount: 2, reasoningCount: 1, toolCount: 2, messageCount: 3 })

    // 第 2 轮：后台任务回执不进入 user，转为 Notice + background-task 段
    const second = snapshot.turns[1]!
    expect(second.user).toBeUndefined()
    expect(second.segments[0]!.trigger).toEqual({
      kind: 'background-task',
      noticeId: 'mc_bg1',
      taskIds: ['bg_1'],
      tasks: [{ taskId: 'bg_1', name: 'build', status: 'succeeded' }],
    })
    expect(snapshot.notices).toHaveLength(1)
    expect(snapshot.notices[0]).toMatchObject({ kind: 'background-task', id: 'mc_bg1', anchor: { orderKey: 3 } })

    // 第 3 轮：thread-goal 触发独立成块，显示在用户侧
    const third = snapshot.turns[2]!
    expect(third.user).toBeUndefined()
    expect(third.segments[0]!.trigger).toMatchObject({
      kind: 'goal',
      messageId: 'mc_g1',
      label: '目标模式',
      placement: 'user',
    })

    // TurnSummary：每轮都有最终回复；不含工具输出正文
    const summaries = buildTurnSummaries(snapshot)
    expect(summaries.map(item => item.finalAnswers.map(a => a.text))).toEqual([
      ['构建通过，问题已确认。'],
      ['后台任务收尾完成。'],
      ['目标续跑完成。'],
    ])
    expect(JSON.stringify(summaries)).not.toContain('export const x = 1')
  })

  it('OpenCode 样例：timeline reminder 转 Notice 不计步骤、synthetic goal 成独立轮、摘要无 reasoning/工具输出', () => {
    const snapshot = normalizeOpencodeConversation(OPENCODE_REAL_SHAPES)
    expect(snapshot.turns).toHaveLength(2)
    expect(snapshot.notices).toHaveLength(1)
    expect(snapshot.notices[0]).toMatchObject({
      kind: 'reminder',
      id: 'oc_r1',
      anchor: { orderKey: 3 },
    })

    const first = snapshot.turns[0]!
    expect(first.user?.text).toBe('开始')
    expect(first.segments[0]!.steps.map(step => step.id)).toEqual(['oc_a1', 'oc_a2'])
    expect(first.segments[0]!.steps[0]!.parts.map(part => part.type)).toEqual(['reasoning', 'tool', 'text'])

    const goalTurn = snapshot.turns[1]!
    expect(goalTurn.user).toBeUndefined()
    expect(goalTurn.segments[0]!.trigger).toMatchObject({
      kind: 'goal',
      messageId: 'oc_g1',
      label: '目标模式',
      title: 'Goal: 完成所有任务',
      placement: 'user',
    })

    const summaries = buildTurnSummaries(snapshot)
    expect(summaries[0]!.processStats).toMatchObject({ stepCount: 2, reasoningCount: 1, toolCount: 1 })
    expect(summaries[1]!.finalAnswers.map(a => a.text)).toEqual(['目标续跑完成'])
    const serialized = JSON.stringify(summaries)
    expect(serialized).not.toContain('先读文件')
    expect(serialized).not.toContain('export const x = 1')
  })
})
