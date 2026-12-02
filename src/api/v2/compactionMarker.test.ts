import { describe, expect, it } from 'vitest'
import { findCompactionMarker } from './message'

/**
 * v2 压缩记录的解析。
 *
 * 用户报的是：压缩完成后上下文占用不更新，圆环停在压缩前的高水位。V1 正常。
 *
 * 根因有两条：
 *   1. 压缩事件不一定发 —— 本机 39,446 条事件里没有任何 `session.compaction.*`，
 *      同一次压缩在消息列表里却有完整的 `type: "compaction"` 记录。所以消息列表
 *      才是权威来源。
 *   2. 该条目的 `tokens` 是**压缩前**用量（实测 input 342383 / cache.read 577024），
 *      不能拿来显示压缩后的占用；压缩后上下文 ≈ 摘要 + 保留的近期消息。
 */

function compactionEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'msg_compaction',
    type: 'compaction',
    status: 'completed',
    reason: 'manual',
    time: { created: 1_700_000_000_000 },
    // v2.1+ 用 metadata.keepID 指向「压缩后保留的第一条消息」,取代旧的 recent。
    metadata: { keepID: 'msg_keep_100' },
    summary: '## Objective\n- 重构前端',
    recent: 'x'.repeat(4000),
    tokens: { input: 342383, output: 2443, reasoning: 0, cache: { read: 577024, write: 0 } },
    ...overrides,
  }
}

describe('findCompactionMarker', () => {
  it('extracts the compaction boundary and summary sizes', () => {
    const marker = findCompactionMarker([compactionEntry()])

    expect(marker?.at).toBe(1_700_000_000_000)
    expect(marker?.id).toBe('msg_compaction')
    // 分隔条的定位依据:保留的第一条消息,来自 metadata.keepID
    expect(marker?.keepID).toBe('msg_keep_100')
    expect(marker?.summaryChars).toBeGreaterThan(0)
    expect(marker?.recentChars).toBe(4000)
  })

  it('uses the newest completed compaction', () => {
    const marker = findCompactionMarker([
      compactionEntry({ time: { created: 1_700_000_000_000 } }),
      compactionEntry({ time: { created: 1_700_000_500_000 }, recent: 'y'.repeat(100) }),
    ])

    expect(marker?.at).toBe(1_700_000_500_000)
    expect(marker?.recentChars).toBe(100)
  })

  it('ignores compaction entries that are not completed', () => {
    const marker = findCompactionMarker([
      compactionEntry({ status: 'failed', summary: undefined, recent: undefined }),
    ])

    expect(marker).toBeUndefined()
  })

  it('tolerates a compaction entry without summary/recent', () => {
    const marker = findCompactionMarker([
      compactionEntry({ summary: undefined, recent: undefined }),
    ])

    // 有边界但无规模：仍然记录 at（用于分隔条），规模按 0 计
    expect(marker?.at).toBe(1_700_000_000_000)
    expect(marker?.summaryChars).toBe(0)
    expect(marker?.recentChars).toBe(0)
  })

  it('reads the retained boundary from metadata.keepID (not from the record id)', () => {
    const marker = findCompactionMarker([
      compactionEntry({ id: 'msg_compaction_latest', metadata: { keepID: 'msg_retained_first' } }),
    ])

    // 记录自身 id 是最新 id,不能拿来当边界;边界是保留的第一条消息。
    expect(marker?.id).toBe('msg_compaction_latest')
    expect(marker?.keepID).toBe('msg_retained_first')
  })

  it('leaves keepID undefined when metadata is missing (pre-2.1 rows)', () => {
    const marker = findCompactionMarker([compactionEntry({ metadata: undefined })])
    expect(marker?.keepID).toBeUndefined()
  })

  it('computes resumeId as the first rendered message after the compaction record', () => {
    // 消息列表按最新在前返回:user(最新)→ idle → compaction(旧)→ assistant
    const page = [
      { id: 'msg_4afca8efca804fdd99c18b032d5c22f7', type: 'user', time: { created: 1796175162693 } },
      { id: 'msg_23461c6f3001x94jGXLOkezd4t', type: 'idle', time: { created: 1796175152883 } },
      compactionEntry({ id: 'msg_234612af0001UADbi44ro6NgVM', time: { created: 1796175112964 } }),
      { id: 'msg_203dfd8c3001Yj5kOxjVyRjkv9', type: 'assistant', time: { created: 1795361331422 } },
    ]
    const marker = findCompactionMarker(page)
    // 跳过不渲染的 idle,取压缩记录之后第一条 user/assistant
    expect(marker?.resumeId).toBe('msg_4afca8efca804fdd99c18b032d5c22f7')
  })

  it('leaves resumeId undefined when nothing rendered came after the record', () => {
    const marker = findCompactionMarker([
      compactionEntry({ id: 'msg_comp_latest' }),
      { id: 'msg_old', type: 'assistant', time: { created: 1 } },
    ])
    // 压缩记录已是最新(其后没有会渲染的消息)→ 没有 resumeId,分隔条落末尾
    expect(marker?.resumeId).toBeUndefined()
  })

  it('returns undefined when there is no compaction at all', () => {
    expect(findCompactionMarker([{ type: 'assistant' }, { type: 'user' }])).toBeUndefined()
  })
})
