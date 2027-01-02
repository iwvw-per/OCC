import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

process.env.MCODE_BRIDGE_NO_SERVE = '1'

let buildMcodeTurnEntries
let countMcodeTurns

beforeAll(async () => {
  // mcode-bridge.mjs 首行是 node shebang；Vitest 的 module evaluator 会把
  // import 提到前面再用 vm.Script 执行，shebang 落到非首行会报 SyntaxError。
  // 这里去掉 shebang 后用 data URL 直接加载（模块只依赖 node: 内建模块）。
  const toFileHref = rel => {
    const url = new URL(rel, import.meta.url)
    return pathToFileURL(url.pathname.replace(/^\/([A-Za-z]:)/, '$1')).href
  }
  const source = readFileSync(new URL('./mcode-bridge.mjs', import.meta.url), 'utf8')
    .replace(/^#!.*\r?\n/, '')
    // data URL 模块无法解析相对 import，统一改成实际文件 URL
    .replace(/from '\.\/lib\/([^']+)'/g, (_match, file) => `from '${toFileHref(`./lib/${file}`)}'`)
  const mod = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  buildMcodeTurnEntries = mod.buildMcodeTurnEntries
  countMcodeTurns = mod.countMcodeTurns
})

function userMsg(id, turnId, content, extra = {}) {
  return {
    msg_id: id,
    role: 'user',
    timestamp: 1000,
    msg_content: content,
    source: 'api',
    turn_id: turnId,
    attachments: [],
    ...extra,
  }
}

function assistantMsg(id, turnId, content, extra = {}) {
  return {
    msg_id: id,
    role: 'assistant',
    timestamp: 2000,
    msg_content: content,
    source: 'api',
    turn_id: turnId,
    tool_calls: [],
    finish_reason: 'stop',
    ...extra,
  }
}

describe('buildMcodeTurnEntries', () => {
  it('splits goal continuation turns that have no visible user message', () => {
    const raw = [
      userMsg('u1', 'turn_1', '完成所有任务'),
      assistantMsg('a1', 'turn_1', '阶段 0 完成'),
      assistantMsg('a2', 'turn_2', '阶段 1 完成', { source: 'thread-goal' }),
      assistantMsg('a3', 'turn_3', '阶段 2 完成', { source: 'thread-goal' }),
    ]
    const result = buildMcodeTurnEntries(raw, 20)
    expect(result.entries).toHaveLength(3)
    expect(result.droppedOlder).toBe(false)
    const [first, second, third] = result.entries
    expect(first.id).toBe('u1')
    expect(second.id).toBe('a2-continuation')
    expect(second.user.text).toBe('')
    expect(second.user).toMatchObject({
      triggerKind: 'goal',
      triggerLabel: '目标模式',
      triggerPlacement: 'user',
      triggerTitle: '目标模式续跑',
      mcodeSource: 'thread-goal',
      turnId: 'turn_2',
    })
    expect(second.replies.map(r => r.text)).toEqual(['阶段 1 完成'])
    expect(third.id).toBe('a3-continuation')
    expect(third.user.turnId).toBe('turn_3')
  })

  it('maps unknown continuation sources to a system notice turn', () => {
    const raw = [
      userMsg('u1', 'turn_1', 'hi'),
      assistantMsg('a1', 'turn_1', 'ok'),
      assistantMsg('a2', 'turn_2', 'second', { source: 'mystery' }),
    ]
    const result = buildMcodeTurnEntries(raw, 20)
    expect(result.entries).toHaveLength(2)
    expect(result.entries[1].user).toMatchObject({
      triggerKind: 'system',
      triggerPlacement: 'notice',
      triggerLabel: '续跑',
    })
  })

  it('keeps trigger metadata on real user messages from goal source', () => {
    const raw = [
      userMsg('u1', 'turn_1', '继续推进阶段 1', { source: 'thread-goal' }),
      assistantMsg('a1', 'turn_1', 'done', { source: 'thread-goal' }),
    ]
    const result = buildMcodeTurnEntries(raw, 20)
    expect(result.entries[0].user).toMatchObject({
      triggerKind: 'goal',
      triggerPlacement: 'user',
      triggerLabel: '目标模式',
      triggerTitle: '继续推进阶段 1',
      mcodeSource: 'thread-goal',
      turnId: 'turn_1',
    })
  })

  it('emits compaction entries without counting them as turns or stats', () => {
    const raw = [
      userMsg('u1', 'turn_1', 'q'),
      assistantMsg('a1', 'turn_1', 'a', { tool_calls: [{ id: 't1' }] }),
      {
        msg_id: 'compaction-["agent-host",1]',
        role: 'assistant',
        timestamp: 2000,
        kind: 'compaction',
        source: 'agent',
        turn_id: 'turn_comp',
        tool_calls: [],
      },
      userMsg('u2', 'turn_2', 'q2', { timestamp: 3000 }),
      assistantMsg('a2', 'turn_2', 'a2', { timestamp: 4000 }),
    ]
    const result = buildMcodeTurnEntries(raw, 20)
    expect(result.entries.map(e => e.type)).toEqual(['turn', 'compaction', 'turn'])
    const compaction = result.entries[1]
    expect(compaction).toEqual({
      type: 'compaction',
      id: 'compaction-["agent-host",1]',
      time: { created: 2000 },
      status: 'completed',
      summaryChars: 0,
    })
    expect(result.entries[0].stats.stepCount).toBe(1)
    expect(result.entries[2].stats.stepCount).toBe(0)
  })

  it('attaches reply usage and timing from raw assistant for first-screen stats', () => {
    const raw = [
      userMsg('u1', 'turn_1', 'q', { timestamp: 1000 }),
      assistantMsg('a1', 'turn_1', 'done', {
        timestamp: 5000,
        usage: { input_tokens: 100, output_tokens: 20, cache_read: 50 },
        raw_json: JSON.stringify({ usage: { request_duration_ms: 1000, decode_duration_ms: 200 } }),
      }),
    ]
    const result = buildMcodeTurnEntries(raw, 20)
    expect(result.entries[0].replies[0].usage).toEqual({
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 50, write: 0 } },
      cost: 0,
      time: { created: 4000, firstToken: 4800, streamed: 5000, completed: 5000 },
    })
  })

  it('does not split turns on background-task receipts and merges their continuation', () => {
    const raw = [
      userMsg('u1', 'turn_1', '跑构建'),
      assistantMsg('a1', 'turn_1', '构建通过'),
      { ...userMsg('bg1', '', 'Background task succeeded', { source: 'background-task' }), turn_id: undefined },
      assistantMsg('a2', 'turn_task_delivery_1', '收尾完成', { source: 'background-task' }),
      userMsg('u2', 'turn_2', '下一问', { timestamp: 5000 }),
      assistantMsg('a3', 'turn_2', '好', { timestamp: 6000 }),
    ]
    const result = buildMcodeTurnEntries(raw, 20)
    expect(result.entries).toHaveLength(2)
    expect(result.entries[0].id).toBe('u1')
    expect(result.entries[0].replies.map(r => r.text)).toEqual(['构建通过', '收尾完成'])
    expect(result.entries[1].id).toBe('u2')
    expect(countMcodeTurns(raw)).toBe(2)
  })

  it('slices by turn count and returns the raw anchor cursor of the oldest kept turn', () => {
    const raw = [
      userMsg('u1', 'turn_1', 'q1', { timestamp: 1000 }),
      assistantMsg('a1', 'turn_1', 'a1', { timestamp: 1500 }),
      assistantMsg('a2', 'turn_2', 'cont', { timestamp: 2000, source: 'thread-goal' }),
      userMsg('u3', 'turn_3', 'q3', { timestamp: 3000 }),
      assistantMsg('a3', 'turn_3', 'a3', { timestamp: 3500 }),
    ]
    const result = buildMcodeTurnEntries(raw, 2)
    expect(result.droppedOlder).toBe(true)
    expect(result.entries).toHaveLength(2)
    expect(result.entries[0].id).toBe('a2-continuation')
    expect(result.oldestAnchor).toBe('a2')
  })
})

describe('countMcodeTurns', () => {
  it('counts user messages plus turn_id changes', () => {
    const raw = [
      userMsg('u1', 'turn_1', 'q'),
      assistantMsg('a1', 'turn_1', 'a'),
      assistantMsg('a2', 'turn_2', 'cont'),
      { msg_id: 'compaction-1', role: 'assistant', timestamp: 2500, kind: 'compaction' },
      userMsg('u2', 'turn_3', 'q2'),
    ]
    expect(countMcodeTurns(raw)).toBe(3)
  })
})
