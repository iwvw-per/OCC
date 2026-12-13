import { describe, expect, it } from 'vitest'
import { finishCompactionRow, mergeCompactionRows, upsertCompactionRow } from './compactionRows'
import type { CompactionRow } from '../types/api/message'

const row = (id: string, at: number, patch: Partial<CompactionRow> = {}): CompactionRow => ({
  id,
  at,
  status: 'completed',
  summaryChars: 0,
  ...patch,
})

describe('mergeCompactionRows', () => {
  it('dedupes by id (incoming wins) and sorts by time', () => {
    const existing = [row('b', 20, { status: 'running' }), row('a', 10)]
    const merged = mergeCompactionRows(existing, [row('b', 20, { status: 'failed', error: 'boom' })])
    expect(merged.map(r => r.id)).toEqual(['a', 'b'])
    expect(merged[1]).toMatchObject({ status: 'failed', error: 'boom' })
  })

  it('treats undefined existing as an empty list', () => {
    expect(mergeCompactionRows(undefined, [row('a', 1)])).toHaveLength(1)
  })

  it('keeps a just-landed event row when a page merge arrives', () => {
    // 事件期插入的失败行 + 新版页面(不含它)不应把它抹掉 —— 这正是「刷新抹掉失败行」的回归
    const eventRow = row('msg_x', 100, { status: 'failed', error: 'gateway down' })
    const merged = mergeCompactionRows([eventRow], [row('msg_y', 50)])
    expect(merged.map(r => r.id)).toEqual(['msg_y', 'msg_x'])
  })

  it('drops a superseded SSE running row when server reload brings a completed row with a different id', () => {
    // 自动压缩 started 用 evt_→msg_ 猜测 id，可能与服务端真实消息 id 不同
    const guessedRunning = row('msg_guess_1', 1000, { status: 'running', reason: 'auto' })
    const serverCompleted = row('msg_real_2', 5000, { status: 'completed', reason: 'auto', summaryChars: 120 })
    const merged = mergeCompactionRows([guessedRunning], [serverCompleted])
    expect(merged).toEqual([serverCompleted])
  })
})

describe('upsertCompactionRow', () => {
  it('inserts new rows in time order and replaces by id', () => {
    let rows = upsertCompactionRow(undefined, { id: 'c2', at: 20, status: 'completed' })
    rows = upsertCompactionRow(rows, { id: 'c1', at: 10, status: 'running', reason: 'manual' })
    expect(rows.map(r => r.id)).toEqual(['c1', 'c2'])
    expect(rows[0]).toMatchObject({ status: 'running', reason: 'manual', summaryChars: 0 })

    rows = upsertCompactionRow(rows, { id: 'c1', at: 10, status: 'completed' })
    expect(rows).toHaveLength(2)
    expect(rows[0].status).toBe('completed')
  })

  it('does not downgrade a terminal row back to running (replayed started event)', () => {
    const completed = upsertCompactionRow(undefined, {
      id: 'c1',
      at: 10,
      status: 'completed',
      summaryChars: 42,
    })
    // durable 的 started 重连补发晚到：不得把已完成改回进行中，也不能丢掉规模
    const next = upsertCompactionRow(completed, { id: 'c1', at: 10, status: 'running', reason: 'manual' })
    expect(next).toBe(completed)
    expect(next[0]).toMatchObject({ status: 'completed', summaryChars: 42 })

    const failed = upsertCompactionRow(undefined, { id: 'c2', at: 20, status: 'failed', error: 'boom' })
    const afterReplay = upsertCompactionRow(failed, { id: 'c2', at: 20, status: 'running' })
    expect(afterReplay).toBe(failed)
    expect(afterReplay[0]).toMatchObject({ status: 'failed', error: 'boom' })
  })
})

describe('finishCompactionRow', () => {
  it('returns null when there is no running row (caller skips notify)', () => {
    expect(finishCompactionRow(undefined, { status: 'completed' })).toBeNull()
    expect(finishCompactionRow([row('c1', 1)], { status: 'completed' })).toBeNull()
  })

  it('converges the most recent running row', () => {
    const rows = [row('c1', 1, { status: 'running' }), row('c2', 2, { status: 'running' })]
    const next = finishCompactionRow(rows, { status: 'failed', error: 'boom' })
    expect(next?.[0].status).toBe('running')
    expect(next?.[1]).toMatchObject({ status: 'failed', error: 'boom' })
    // 原始数组不被就地修改
    expect(rows[1].status).toBe('running')
  })

  it('carries summaryChars when provided', () => {
    const next = finishCompactionRow([row('c1', 1, { status: 'running' })], {
      status: 'completed',
      summaryChars: 42,
    })
    expect(next?.[0].summaryChars).toBe(42)
  })

  it('prefers exact id match when provided', () => {
    const rows = [row('c1', 1, { status: 'running' }), row('c2', 2, { status: 'running' })]
    const next = finishCompactionRow(rows, { id: 'c1', status: 'completed', summaryChars: 88 })
    expect(next?.[0]).toMatchObject({ id: 'c1', status: 'completed', summaryChars: 88 })
    expect(next?.[1].status).toBe('running')
  })
})
