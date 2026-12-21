import { describe, expect, it } from 'vitest'
import { countAnnotations, filterAnnotations } from './timelineAnnotations'
import { formatClock, formatClockSeconds, formatDuration, formatMinutes } from './timelineFormat'
import type { TimelineAnnotation } from '../../api/timeline'

function note(id: string, kind: 'tree' | 'task' | 'report', extra: Partial<TimelineAnnotation> = {}): TimelineAnnotation {
  return {
    id,
    target: {
      kind,
      tree: 't1',
      ...(kind === 'task' ? { task: 'a' } : {}),
      ...(kind === 'report' ? { report: 'r1' } : {}),
    },
    text: id,
    createdAt: 1,
    reply: null,
    ...extra,
  }
}

describe('filterAnnotations', () => {
  const notes = [
    note('tree-note', 'tree', { createdAt: 3 }),
    note('task-note', 'task', { createdAt: 1 }),
    { ...note('other-task', 'task', { createdAt: 2 }), target: { kind: 'task' as const, tree: 't1', task: 'b' } },
    note('report-note', 'report'),
  ]

  it('任务只取该任务的讨论', () => {
    const result = filterAnnotations(notes, { kind: 'task', tree: 't1', task: 'a' })
    expect(result.map(item => item.id)).toEqual(['task-note'])
  })

  it('报告只取该报告的讨论', () => {
    const result = filterAnnotations(notes, { kind: 'report', tree: 't1', report: 'r1' })
    expect(result.map(item => item.id)).toEqual(['report-note'])
  })

  it('树只取整树级讨论', () => {
    const result = filterAnnotations(notes, { kind: 'tree', tree: 't1' })
    expect(result.map(item => item.id)).toEqual(['tree-note'])
  })

  it('按创建时间升序', () => {
    const result = filterAnnotations(
      [
        note('late', 'tree', { createdAt: 9 }),
        note('early', 'tree', { createdAt: 2 }),
      ],
      { kind: 'tree', tree: 't1' },
    )
    expect(result.map(item => item.id)).toEqual(['early', 'late'])
  })

  it('不同树互不影响', () => {
    const foreign: TimelineAnnotation = { ...note('x', 'tree'), target: { kind: 'tree', tree: 't2' } }
    expect(filterAnnotations([...notes, foreign], { kind: 'tree', tree: 't1' }).map(i => i.id)).not.toContain('x')
  })
})

describe('countAnnotations', () => {
  it('统计条数', () => {
    const notes = [note('a', 'tree'), note('b', 'tree')]
    expect(countAnnotations(notes, { kind: 'tree', tree: 't1' })).toBe(2)
  })

  it('无匹配返回 0', () => {
    expect(countAnnotations([], { kind: 'tree', tree: 't1' })).toBe(0)
  })
})

describe('formatMinutes', () => {
  it('不足一分钟', () => {
    expect(formatMinutes(0.5)).toBe('<1m')
  })

  it('分钟级', () => {
    expect(formatMinutes(42)).toBe('42m')
  })

  it('小时级带分钟', () => {
    expect(formatMinutes(80)).toBe('1h 20m')
  })

  it('整小时', () => {
    expect(formatMinutes(120)).toBe('2h')
  })
})

describe('formatDuration', () => {
  it('毫秒换算成分钟', () => {
    expect(formatDuration(15 * 60_000)).toBe('15m')
  })
})

describe('formatClock / formatClockSeconds', () => {
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime()

  it('输出 HH:MM', () => {
    expect(formatClock(at)).toBe('03:04')
  })

  it('输出 HH:MM:SS', () => {
    expect(formatClockSeconds(at)).toBe('03:04:05')
  })
})
