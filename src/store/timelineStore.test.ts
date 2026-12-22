import { describe, expect, it, vi } from 'vitest'
import { timelineStore } from './timelineStore'
import type { TimelineState } from '../api/timeline'

function state(id = 't1', updatedAt = 1): TimelineState {
  return {
    trees: [{ id, sessionID: 's', title: id, description: '', tasks: [], createdAt: 1, updatedAt }],
    selected: id,
    annotations: [],
    reports: [],
  }
}

describe('timelineStore', () => {
  it('未写入时返回 undefined', () => {
    timelineStore.reset()
    expect(timelineStore.get('s::a')).toBeUndefined()
  })

  it('写入后可读', () => {
    timelineStore.reset()
    timelineStore.set('s::a', { state: state(), available: true })
    expect(timelineStore.get('s::a')?.state.trees[0]?.id).toBe('t1')
  })

  it('不同会话互不影响', () => {
    timelineStore.reset()
    timelineStore.set('s::a', { state: state('t1'), available: true })
    timelineStore.set('s::b', { state: state('t2'), available: true })
    expect(timelineStore.get('s::a')?.state.trees[0]?.id).toBe('t1')
    expect(timelineStore.get('s::b')?.state.trees[0]?.id).toBe('t2')
  })

  it('内容未变时不通知订阅者', () => {
    timelineStore.reset()
    const listener = vi.fn()
    const unsubscribe = timelineStore.subscribe(listener)
    timelineStore.set('s::a', { state: state(), available: true })
    expect(listener).toHaveBeenCalledTimes(1)
    timelineStore.set('s::a', { state: state(), available: true })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('树内容变化时通知', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    timelineStore.set('s::a', { state: state('t1', 1), available: true })
    timelineStore.set('s::a', { state: state('t1', 2), available: true })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('可用性变化时通知', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    timelineStore.set('s::a', { state: state(), available: true })
    timelineStore.set('s::a', { state: state(), available: false })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(timelineStore.get('s::a')?.available).toBe(false)
  })

  // 回归:批注与报告是旁路数据,任务树不变时它们仍可能变化。
  // 只比树会吞掉纯批注写入,表现为「写讨论成功但界面不刷新」。
  it('仅批注变化时通知', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    const first = state()
    timelineStore.set('s::a', { state: first, available: true })
    expect(listener).toHaveBeenCalledTimes(1)
    timelineStore.set('s::a', {
      state: {
        ...first,
        annotations: [
          {
            id: 'ann_1',
            target: { kind: 'task', tree: 't1', task: 'a' },
            text: '先把缓存层收敛',
            createdAt: 2,
            reply: null,
          },
        ],
      },
      available: true,
    })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(timelineStore.get('s::a')?.state.annotations).toHaveLength(1)
  })

  it('仅报告变化时通知', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    const first = state()
    timelineStore.set('s::a', { state: first, available: true })
    timelineStore.set('s::a', {
      state: {
        ...first,
        reports: [
          {
            id: 'rep_1',
            level: 1,
            start: 1,
            end: 2,
            createdAt: 2,
            children: [],
            source: 'model',
            toolCount: 0,
            covered: 0,
            summary: '完成存储层',
          },
        ],
      },
      available: true,
    })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('同一批注收到回复时也通知(同 id 内容变化)', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    const first = state()
    const annotation = {
      id: 'ann_1',
      target: { kind: 'task' as const, tree: 't1', task: 'a' },
      text: '先把缓存层收敛',
      createdAt: 2,
      reply: null,
    }
    timelineStore.set('s::a', { state: { ...first, annotations: [annotation] }, available: true })
    expect(listener).toHaveBeenCalledTimes(1)
    timelineStore.set('s::a', {
      state: {
        ...first,
        annotations: [{ ...annotation, reply: { text: '已处理', createdAt: 3 } }],
      },
      available: true,
    })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(timelineStore.get('s::a')?.state.annotations[0]?.reply?.text).toBe('已处理')
  })

  it('clear 删除条目并通知', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    timelineStore.set('s::a', { state: state(), available: true })
    timelineStore.clear('s::a')
    expect(timelineStore.get('s::a')).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('clear 不存在的条目时不通知', () => {
    timelineStore.reset()
    const listener = vi.fn()
    timelineStore.subscribe(listener)
    timelineStore.clear('missing')
    expect(listener).not.toHaveBeenCalled()
  })

  it('reset 清空全部', () => {
    timelineStore.reset()
    timelineStore.set('s::a', { state: state(), available: true })
    timelineStore.reset()
    expect(timelineStore.get('s::a')).toBeUndefined()
  })
})
