import { describe, expect, it } from 'vitest'
import { buildOutlineEntriesFromSummaries, summarizeOutlineTitle, toOutlineSourceEntries } from './outlineFromSummaries'
import type { TurnSummary } from '../../../api/conversation/canonical'

function humanSummary(index: number, extra: Partial<TurnSummary> = {}): TurnSummary {
  return {
    turnId: `turn_${index}`,
    user: {
      id: `u${index}`,
      text: `问题 ${index}`,
      time: 1000 + index,
      attachments: [],
    },
    outcome: 'succeeded',
    finalAnswers: [],
    processStats: { stepCount: 1, reasoningCount: 0, toolCount: 0, messageCount: 2 },
    time: { startedAt: 1000 + index, finishedAt: 2000 + index, durationMs: 1000 },
    ...extra,
  }
}

function triggerSummary(index: number): TurnSummary {
  return {
    turnId: `goal_${index}`,
    outcome: 'succeeded',
    finalAnswers: [{ stepId: `a${index}`, partIds: ['p'], text: '续跑' }],
    processStats: { stepCount: 1, reasoningCount: 0, toolCount: 0, messageCount: 2 },
    time: { startedAt: 1, finishedAt: 2, durationMs: 1 },
  }
}

describe('buildOutlineEntriesFromSummaries', () => {
  it('只保留人类用户轮次，触发型轮次不进入定位条', () => {
    const summaries = [humanSummary(1), triggerSummary(1), humanSummary(2)]
    const entries = buildOutlineEntriesFromSummaries(summaries)
    expect(entries.map(entry => entry.turnIds)).toEqual([['turn_1'], ['turn_2']])
  })

  it('近期 1:1、早期按窗口聚合，标签与序号正确', () => {
    const summaries = Array.from({ length: 25 }, (_, index) => humanSummary(index + 1))
    const entries = buildOutlineEntriesFromSummaries(summaries, {
      recentIndividual: 5,
      earlyGroupSize: 10,
    })
    expect(entries).toHaveLength(7)
    expect(entries.slice(0, 2).map(entry => entry.kind)).toEqual(['group', 'group'])
    expect(entries[0]).toMatchObject({
      key: 'group:1-10',
      label: '第 1–10 轮（10 轮）',
      count: 10,
      ordinal: 1,
      endOrdinal: 10,
      title: '问题 1',
    })
    expect(entries[1]).toMatchObject({ key: 'group:11-20', label: '第 11–20 轮（10 轮）' })
    expect(entries.slice(2).map(entry => entry.kind)).toEqual(['turn', 'turn', 'turn', 'turn', 'turn'])
    expect(entries[2]).toMatchObject({ key: 'turn:turn_21', label: '第 21 轮', ordinal: 21, outcome: 'succeeded' })
    expect(entries[6]).toMatchObject({ key: 'turn:turn_25', label: '第 25 轮', ordinal: 25 })
  })

  it('loadedTurnIds 标记已加载/未加载轮次（分组需全部已加载）', () => {
    const summaries = Array.from({ length: 16 }, (_, index) => humanSummary(index + 1))
    const loaded = new Set(['turn_1', 'turn_2', 'turn_3', 'turn_4', 'turn_5', 'turn_6', 'turn_7', 'turn_8', 'turn_9', 'turn_10', 'turn_16'])
    const entries = buildOutlineEntriesFromSummaries(summaries, {
      recentIndividual: 4,
      earlyGroupSize: 10,
      loadedTurnIds: loaded,
    })
    expect(entries[0]).toMatchObject({ kind: 'group', loaded: true })
    expect(entries[1]).toMatchObject({ kind: 'group', loaded: false })
    expect(entries[entries.length - 1]).toMatchObject({ kind: 'turn', turnIds: ['turn_16'], loaded: true })
  })

  it('标题规范化与截断：空白折叠、空文本占位、超长加省略号', () => {
    expect(summarizeOutlineTitle('  你好\n  世界  ', 80)).toBe('你好 世界')
    expect(summarizeOutlineTitle('', 80)).toBe('（无文字消息）')
    expect(summarizeOutlineTitle('字'.repeat(100), 10)).toBe(`${'字'.repeat(10)}…`)
  })
})

describe('toOutlineSourceEntries', () => {
  it('转为 OutlineIndex sourceEntries：分组跳首轮并带标签，保留 loaded', () => {
    const summaries = Array.from({ length: 4 }, (_, index) => humanSummary(index + 1))
    const entries = buildOutlineEntriesFromSummaries(summaries, {
      recentIndividual: 2,
      earlyGroupSize: 2,
      loadedTurnIds: new Set(['turn_1', 'turn_2', 'turn_4']),
    })
    const source = toOutlineSourceEntries(entries)
    expect(source).toHaveLength(3)
    expect(source[0]).toMatchObject({
      messageId: 'turn_1',
      title: '第 1–2 轮（2 轮） · 问题 1',
      role: 'user',
      loaded: true,
    })
    expect(source[1]).toMatchObject({ messageId: 'turn_3', title: '问题 3', loaded: false })
    expect(source[2]).toMatchObject({ messageId: 'turn_4', title: '问题 4', loaded: true })
  })
})
