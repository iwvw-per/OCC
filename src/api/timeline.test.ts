import { describe, expect, it } from 'vitest'
import { isTimelineUnavailableError, normalizeTimelineState, TIMELINE_RPC_ID } from './timeline'
import { PluginRpcError } from './pluginRpc'

describe('normalizeTimelineState', () => {
  it('空值收敛成空状态', () => {
    const empty = { trees: [], selected: null, annotations: [], reports: [] }
    expect(normalizeTimelineState(null)).toEqual(empty)
    expect(normalizeTimelineState('nope')).toEqual(empty)
    expect(normalizeTimelineState({})).toEqual(empty)
  })

  it('缺失字段补默认值', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1' }] })
    expect(state.trees[0]).toMatchObject({ id: 't1', title: 't1', description: '', tasks: [] })
  })

  it('非法树与任务被过滤', () => {
    const state = normalizeTimelineState({
      trees: [{ id: 't1', tasks: [{ noId: true }, { id: 'ok' }, null] }],
    })
    expect(state.trees[0]?.tasks.map(task => task.id)).toEqual(['ok'])
  })

  it('selected 指向不存在的树时置空', () => {
    expect(normalizeTimelineState({ trees: [{ id: 't1' }], selected: 'missing' }).selected).toBeNull()
  })

  it('未知状态回落到 pending', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1', tasks: [{ id: 'a', status: 'weird' }] }] })
    expect(state.trees[0]?.tasks[0]?.status).toBe('pending')
  })

  it('非法 priority 置空', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1', tasks: [{ id: 'a', priority: 'P9' }] }] })
    expect(state.trees[0]?.tasks[0]?.priority).toBeNull()
  })

  it('done 不是数组时不崩溃', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1', tasks: [{ id: 'a', done: 'x' }] }] })
    expect(state.trees[0]?.tasks[0]?.done).toEqual([0, 1])
  })

  it('timeShare 非正数回落为 1', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1', tasks: [{ id: 'a', timeShare: 0 }] }] })
    expect(state.trees[0]?.tasks[0]?.timeShare).toBe(1)
  })

  it('remaining 为 null 时保持 null', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1', tasks: [{ id: 'a', remaining: null }] }] })
    expect(state.trees[0]?.tasks[0]?.remaining).toBeNull()
  })

  it('保留 history 条目', () => {
    const state = normalizeTimelineState({
      trees: [{ id: 't1', tasks: [{ id: 'a', history: [{ at: 5, from: 'pending', to: 'active', note: 'start' }] }] }],
    })
    expect(state.trees[0]?.tasks[0]?.history).toEqual([{ at: 5, from: 'pending', to: 'active', note: 'start' }])
  })

  it('mode 只认 parallel', () => {
    const state = normalizeTimelineState({ trees: [{ id: 't1', tasks: [{ id: 'a', mode: 'parallel' }, { id: 'b' }] }] })
    expect(state.trees[0]?.tasks.map(task => task.mode)).toEqual(['parallel', 'serial'])
  })
})

describe('TIMELINE_RPC_ID', () => {
  it('与插件注册的 id 一致', () => {
    expect(TIMELINE_RPC_ID).toBe('timeline')
  })
})

describe('isTimelineUnavailableError', () => {
  it('把 404 与 mcode bridge 缺少时间线核心/参数的 500 归为不可用', () => {
    expect(isTimelineUnavailableError(new PluginRpcError('missing', 404, true))).toBe(true)
    expect(
      isTimelineUnavailableError(Object.assign(new Error('timeline core not found next to bridge'), { status: 500 })),
    ).toBe(true)
    expect(
      isTimelineUnavailableError(Object.assign(new Error('timeline store unavailable (missing --data-dir)'), { status: 500 })),
    ).toBe(true)
  })

  it('普通 500 仍视为瞬时错误', () => {
    expect(isTimelineUnavailableError(Object.assign(new Error('internal error'), { status: 500 }))).toBe(false)
  })
})
