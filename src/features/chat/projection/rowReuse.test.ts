import { describe, expect, it } from 'vitest'
import { reuseRowModels, sameRowModel } from './rowReuse'
import type { RowModel } from './rowModel'
import type { CanonicalToolCallPart } from '../../../api/conversation/canonical'

const userRow = (text: string): RowModel => ({
  kind: 'user',
  key: 'turn:t1:user',
  turnId: 't1',
  messageId: 'u1',
  text,
  createdAt: 1,
  attachments: [],
})

const footerRow = (stepCount: number): RowModel => ({
  kind: 'footer',
  key: 'turn:t1:footer',
  turnId: 't1',
  outcome: 'succeeded',
  stats: { stepCount, reasoningCount: 0, toolCount: 0, messageCount: 2 },
  durationMs: 100,
})

describe('reuseRowModels', () => {
  it('结构等价的行复用旧对象，变化行替换新对象', () => {
    const firstRows = [userRow('你好'), footerRow(1)]
    const nextRows: RowModel[] = [
      userRow('你好'),
      footerRow(2),
    ]
    expect(sameRowModel(firstRows[0]!, nextRows[0]!)).toBe(true)
    expect(sameRowModel(firstRows[1]!, nextRows[1]!)).toBe(false)
    const reused = reuseRowModels(firstRows, nextRows)
    expect(reused[0]).toBe(firstRows[0])
    expect(reused[1]).toBe(nextRows[1])
  })

  it('全部行未变且顺序一致时复用 previous 数组引用', () => {
    const firstRows = [userRow('你好'), footerRow(1)]
    const nextRows: RowModel[] = [userRow('你好'), footerRow(1)]
    const reused = reuseRowModels(firstRows, nextRows)
    expect(reused).toBe(firstRows)
  })

  it('顺序变化时返回新数组但按 key 复用行对象', () => {
    const firstRows = [userRow('你好'), footerRow(1)]
    const nextRows: RowModel[] = [footerRow(1), userRow('你好')]
    const reused = reuseRowModels(firstRows, nextRows)
    expect(reused).not.toBe(firstRows)
    expect(reused[0]).toBe(firstRows[1])
    expect(reused[1]).toBe(firstRows[0])
  })

  it('没有上一帧时直接返回 next', () => {
    const nextRows = [userRow('你好')]
    expect(reuseRowModels(undefined, nextRows)).toBe(nextRows)
  })
})

function toolPart(overrides: Partial<CanonicalToolCallPart> = {}): CanonicalToolCallPart {
  return {
    type: 'tool',
    id: 't1',
    callId: 'c1',
    nameRaw: 'read',
    kind: 'read',
    status: 'completed',
    input: { filePath: 'a.ts' },
    result: { text: 'ok' },
    ...overrides,
  }
}

function toolRow(part: CanonicalToolCallPart): RowModel {
  return { kind: 'tool', key: `turn:t1:step:a1:part:${part.id}`, turnId: 't1', stepId: 'a1', part }
}

describe('sameRowModel 工具 part 结构复用', () => {
  it('重新构造但结构等价的工具 part 复用旧行；结果变化则替换', () => {
    const first = toolRow(toolPart())
    const same = toolRow(toolPart())
    const changed = toolRow(toolPart({ result: { text: 'changed' } }))
    expect(sameRowModel(first, same)).toBe(true)
    expect(sameRowModel(first, changed)).toBe(false)
    const reused = reuseRowModels([first], [same])
    expect(reused[0]).toBe(first)
  })

  it('PTC children 变化会使父工具行失效；未变则复用', () => {
    const parent = toolPart({
      id: 'parent',
      kind: 'code',
      nameRaw: 'run_code',
      children: [toolPart({ id: 'child', callId: 'child' })],
    })
    const a = toolRow(parent)
    const sameParent = toolPart({ ...parent, children: [toolPart({ id: 'child', callId: 'child' })] })
    const changedParent = toolPart({
      ...parent,
      children: [toolPart({ id: 'child', callId: 'child', status: 'error' })],
    })
    expect(sameRowModel(a, toolRow(sameParent))).toBe(true)
    expect(sameRowModel(a, toolRow(changedParent))).toBe(false)
  })
})
