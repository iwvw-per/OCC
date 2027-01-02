import { describe, expect, it } from 'vitest'
import {
  PROJECTION_VERSION,
  buildTurnProjection,
  findMcodeTurn,
  getPartDetail,
  getTurnBlockDetail,
  groupMcodeTurns,
  mapToolStatus,
  normalizeFinish,
} from './lib/mcode-projection.mjs'

function userMsg(id, content, extra = {}) {
  return { msg_id: id, role: 'user', turn_id: 'turn_1', timestamp: 1000, msg_content: content, source: 'api', ...extra }
}

function toolCall(name, id, args, result, extra = {}) {
  return {
    tool_name: name,
    tool_call_id: id,
    tool_call_status: 2,
    tool_call_args: typeof args === 'string' ? args : JSON.stringify(args),
    tool_call_result_data: typeof result === 'string' ? result : JSON.stringify(result),
    ...extra,
  }
}

function assistantMsg(id, content, extra = {}) {
  return {
    msg_id: id,
    role: 'assistant',
    turn_id: 'turn_1',
    timestamp: 2000,
    msg_content: content,
    thinking_content: '',
    tool_calls: [],
    finish_reason: 'stop',
    source: 'api',
    ...extra,
  }
}

const SECRET = 'THIS_IS_A_VERY_LONG_TOOL_OUTPUT_SECRET_MARKER_'.repeat(50)

function fixture() {
  return [
    userMsg('u1', '帮我改一下文件'),
    assistantMsg('a1', '先看看文件和目录。', {
      timestamp: 2000,
      thinking_content: '先检查相关代码，然后修改。'.repeat(20),
      finish_reason: 'toolUse',
      tool_calls: [
        toolCall('read', 'call_r1', { file_path: 'src/a.ts' }, { content: [{ type: 'text', text: SECRET }] }),
        toolCall('read', 'call_r2', { file_path: 'src/b.ts' }, { content: [{ type: 'text', text: 'b content' }] }),
        toolCall('edit', 'call_e1', { file_path: 'src/a.ts' }, { content: [{ type: 'text', text: 'ok' }] }),
        toolCall('edit', 'call_e2', { file_path: 'src/a.ts' }, { content: [{ type: 'text', text: 'ok2' }] }),
        toolCall('bash', 'call_b1', { command: 'npm test' }, { content: [{ type: 'text', text: SECRET }] }),
        toolCall('task', 'call_s1', { description: '调研' }, { content: [{ type: 'text', text: 'done' }] }),
        toolCall('mcp__x__y', 'call_m1', { query: 'hello' }, { content: [{ type: 'text', text: 'mcp ok' }] }),
      ],
    }),
    assistantMsg('a2', '已经改好了，测试通过。', {
      timestamp: 5000,
      thinking_content: '收尾',
      finish_reason: 'stop',
    }),
  ]
}

describe('mcode-projection', () => {
  it('normalizes finish and tool status', () => {
    expect(normalizeFinish('end_turn')).toBe('stop')
    expect(normalizeFinish('max_tokens')).toBe('length')
    expect(normalizeFinish('toolUse')).toBe('tool-calls')
    expect(normalizeFinish('aborted')).toBe('aborted')
    expect(mapToolStatus(2)).toBe('completed')
    expect(mapToolStatus(1)).toBe('running')
    expect(mapToolStatus(3)).toBe('error')
  })

  it('groups turns with synthetic continuations and skips compaction/background receipts', () => {
    const raw = [
      userMsg('u1', 'q1'),
      assistantMsg('a1', 'a1', { turn_id: 'turn_1' }),
      { msg_id: 'compaction-1', role: 'assistant', kind: 'compaction', timestamp: 3000 },
      {
        msg_id: 'bg1',
        role: 'user',
        source: 'background-task',
        timestamp: 4000,
        msg_content: 'Background task succeeded',
      },
      assistantMsg('a2', 'after bg', { turn_id: 'turn_delivery', source: 'background-task' }),
      assistantMsg('a3', 'goal', { turn_id: 'turn_2', source: 'thread-goal' }),
    ]
    const turns = groupMcodeTurns(raw)
    expect(turns.map(turn => turn.id)).toEqual(['u1', 'a3-continuation'])
    const found = findMcodeTurn(raw, 'turn_2')
    expect(found?.id).toBe('a3-continuation')
  })

  it('builds L1 block shells without leaking inner payloads', () => {
    const raw = fixture()
    const turn = findMcodeTurn(raw, 'turn_1')
    const projection = buildTurnProjection(turn, { limit: 20 })
    expect(projection.projectionVersion).toBe(PROJECTION_VERSION)
    expect(projection.node.kind).toBe('turn')
    expect(projection.node.summary.stats.toolCount).toBe(7)
    expect(projection.node.summary.stats.reasoningCount).toBe(2)
    expect(projection.children.map(block => block.kind)).toEqual([
      'context-group',
      'commentary',
      'read-group',
      'file-group',
      'shell-group',
      'subagent',
      'tool-group',
      'context-group',
    ])
    const serialized = JSON.stringify(projection)
    expect(serialized).not.toContain(SECRET)
    expect(serialized).not.toContain('先检查相关代码'.repeat(4))
    expect(serialized).not.toContain('"items"')
    expect(projection.children.every(block => block.expand?.layer === 'block')).toBe(true)
    expect(projection.children.find(block => block.kind === 'file-group').childCount).toBe(2)
  })

  it('paginates L1 blocks with a stable cursor', () => {
    const turn = findMcodeTurn(fixture(), 'turn_1')
    const first = buildTurnProjection(turn, { limit: 2 })
    expect(first.children).toHaveLength(2)
    expect(first.page.hasMore).toBe(true)
    const second = buildTurnProjection(turn, { limit: 2, cursor: first.page.cursor })
    expect(second.children[0].id).not.toBe(first.children[0].id)
    expect(second.page.total).toBe(8)
  })

  it('returns L2 row previews only and supports pagination', () => {
    const raw = fixture()
    const turn = findMcodeTurn(raw, 'turn_1')
    const projection = buildTurnProjection(turn)
    const readBlock = projection.children.find(block => block.kind === 'read-group')
    const detail = getTurnBlockDetail(turn, readBlock.id, { limit: 1 })
    expect(detail.children).toHaveLength(1)
    expect(detail.children[0].summary.title).toBe('read')
    expect(detail.children[0].summary.preview).toContain('src/a.ts')
    expect(detail.children[0].summary.resultPreview).toContain('LONG_TOOL_OUTPUT')
    expect(JSON.stringify(detail)).not.toContain(SECRET)
    expect(detail.page.hasMore).toBe(true)
    const next = getTurnBlockDetail(turn, readBlock.id, { limit: 1, cursor: detail.page.cursor })
    expect(next.children[0].summary.preview).toContain('src/b.ts')
    expect(next.page.hasMore).toBe(false)
    expect(getTurnBlockDetail(turn, 'block:missing', {})).toBeNull()
  })

  it('returns L3 full detail and chunks oversized fields with offset', () => {
    const raw = fixture()
    const turn = findMcodeTurn(raw, 'turn_1')
    const detail = getPartDetail(turn, 'part:a1:call_r1')
    expect(detail.detail.toolName).toBe('read')
    expect(detail.detail.output.value).toContain(SECRET)
    expect(detail.detail.hasMore).toBe(false)

    const chunk1 = getPartDetail(turn, 'part:a1:call_r1', { offset: 0, limit: 1024 })
    expect(chunk1.detail.hasMore).toBe(true)
    expect(chunk1.detail.nextOffset).toBe(1024)
    expect(chunk1.detail.output.truncated).toBe(true)
    const chunk2 = getPartDetail(turn, 'part:a1:call_r1', { offset: chunk1.detail.nextOffset, limit: 524288 })
    expect(chunk1.detail.output.value + chunk2.detail.output.value).toBe(detail.detail.output.value)

    const reasoning = getPartDetail(turn, 'part:a1:reasoning:0')
    expect(reasoning.detail.kind).toBe('reasoning')
    expect(reasoning.detail.thinking.value.length).toBeGreaterThan(50)
    expect(getPartDetail(turn, 'part:a1:missing')).toBeNull()
  })

  it('keeps L1 response small for a turn with hundreds of steps', () => {
    const raw = [userMsg('u1', 'long')]
    for (let i = 0; i < 200; i += 1) {
      const kind = i % 2 === 0 ? 'bash' : 'read'
      raw.push(
        assistantMsg(`a${i}`, '', {
          timestamp: 2000 + i,
          finish_reason: 'toolUse',
          thinking_content: `thinking ${i} `.repeat(60),
          tool_calls: [
            toolCall(kind, `call_${i}`, kind === 'bash' ? { command: `echo ${i}` } : { file_path: `src/f${i}.ts` }, {
              content: [{ type: 'text', text: `${SECRET}${i}` }],
            }),
          ],
        }),
      )
    }
    raw.push(assistantMsg('a-final', 'done', { timestamp: 9000 }))
    const turn = findMcodeTurn(raw, 'turn_1')
    const projection = buildTurnProjection(turn, { limit: 20 })
    expect(projection.children).toHaveLength(20)
    expect(projection.page.total).toBeGreaterThan(20)
    expect(projection.node.childCount).toBe(projection.page.total)
    expect(JSON.stringify(projection).length).toBeLessThan(64 * 1024)
    expect(JSON.stringify(projection)).not.toContain(SECRET)
  })
})
