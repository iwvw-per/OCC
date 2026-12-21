import { describe, expect, it } from 'vitest'
import type { TodoItem } from '../../types/api/event'
import { doneRatio, elapsedMs, etaMs, summarizeTaskProgress } from './taskProgress'

function todo(content: string, status: TodoItem['status']): TodoItem {
  return { id: `todo-${content}`, content, status, priority: 'medium' }
}

const START = 1_700_000_000_000
const MINUTE = 60_000

describe('doneRatio', () => {
  it('按已完成占比计算', () => {
    expect(doneRatio([todo('a', 'completed'), todo('b', 'pending')])).toBe(0.5)
  })

  it('空列表返回 0 而不是 NaN', () => {
    expect(doneRatio([])).toBe(0)
  })

  it('全部已完成返回 1', () => {
    expect(doneRatio([todo('a', 'completed'), todo('b', 'completed')])).toBe(1)
  })

  it('cancelled 不计入分母', () => {
    expect(doneRatio([todo('a', 'completed'), todo('b', 'cancelled')])).toBe(1)
  })

  it('只有 cancelled 时的分母为 0，返回 0', () => {
    expect(doneRatio([todo('a', 'cancelled')])).toBe(0)
  })
})

describe('elapsedMs', () => {
  it('返回 now 与 start 的差', () => {
    expect(elapsedMs(START, START + 5 * MINUTE)).toBe(5 * MINUTE)
  })

  it('开始时刻缺失或非法时返回 null，不补 0', () => {
    expect(elapsedMs(undefined, START)).toBeNull()
    expect(elapsedMs(null, START)).toBeNull()
    expect(elapsedMs(0, START)).toBeNull()
    expect(elapsedMs(Number.NaN, START)).toBeNull()
  })

  it('now 早于 start 时返回 null', () => {
    expect(elapsedMs(START, START - 1000)).toBeNull()
  })

  it('now 非法时返回 null', () => {
    expect(elapsedMs(START, Number.NaN)).toBeNull()
  })
})

describe('etaMs', () => {
  it('按已完成项均速外推剩余项', () => {
    const todos = [
      todo('a', 'completed'),
      todo('b', 'completed'),
      todo('c', 'pending'),
      todo('d', 'pending'),
    ]
    // 2 项花 10 分钟 → 每项 5 分钟 → 剩 2 项约 10 分钟
    expect(etaMs(todos, 10 * MINUTE)).toBe(10 * MINUTE)
  })

  it('已完成少于 2 项时不给估算', () => {
    const todos = [todo('a', 'completed'), todo('b', 'pending')]
    expect(etaMs(todos, 10 * MINUTE)).toBeNull()
  })

  it('没有剩余项时不估算', () => {
    const todos = [todo('a', 'completed'), todo('b', 'completed')]
    expect(etaMs(todos, 10 * MINUTE)).toBeNull()
  })

  it('没有已用时长时不估算', () => {
    const todos = [todo('a', 'completed'), todo('b', 'completed'), todo('c', 'pending')]
    expect(etaMs(todos, null)).toBeNull()
    expect(etaMs(todos, 0)).toBeNull()
  })

  it('cancelled 不计入剩余项', () => {
    const todos = [
      todo('a', 'completed'),
      todo('b', 'completed'),
      todo('c', 'cancelled'),
    ]
    expect(etaMs(todos, 10 * MINUTE)).toBeNull()
  })
})

describe('summarizeTaskProgress', () => {
  it('汇总总数、完成数、百分比、已用与当前任务', () => {
    const todos = [
      todo('a', 'completed'),
      todo('b', 'completed'),
      todo('c', 'in_progress'),
      todo('d', 'pending'),
    ]
    const result = summarizeTaskProgress({ todos, startedAt: START, now: START + 6 * MINUTE })

    expect(result.total).toBe(4)
    expect(result.done).toBe(2)
    expect(result.remaining).toBe(2)
    expect(result.percent).toBe(50)
    expect(result.usedMs).toBe(6 * MINUTE)
    expect(result.etaMs).toBe(6 * MINUTE)
    expect(result.current).toBe('c')
  })

  it('全部完成时 percent 为 100 且无估算', () => {
    const todos = [todo('a', 'completed'), todo('b', 'completed')]
    const result = summarizeTaskProgress({ todos, startedAt: START, now: START + MINUTE })

    expect(result.percent).toBe(100)
    expect(result.remaining).toBe(0)
    expect(result.etaMs).toBeNull()
    expect(result.current).toBeNull()
  })

  it('没有开始时刻时 usedMs 与 etaMs 均为 null', () => {
    const todos = [todo('a', 'completed'), todo('b', 'pending')]
    const result = summarizeTaskProgress({ todos, startedAt: undefined, now: START })

    expect(result.usedMs).toBeNull()
    expect(result.etaMs).toBeNull()
  })

  it('空列表给出全零且不崩溃', () => {
    const result = summarizeTaskProgress({ todos: [], startedAt: START, now: START + MINUTE })

    expect(result.total).toBe(0)
    expect(result.done).toBe(0)
    expect(result.percent).toBe(0)
    expect(result.current).toBeNull()
  })

  it('取第一条进行中项作为当前任务', () => {
    const todos = [todo('a', 'pending'), todo('b', 'in_progress'), todo('c', 'in_progress')]
    const result = summarizeTaskProgress({ todos, startedAt: START, now: START + MINUTE })

    expect(result.current).toBe('b')
  })
})
