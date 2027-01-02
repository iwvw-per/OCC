import { describe, expect, it } from 'vitest'
import type { ToolPart } from '../../types/message'
import { buildDescriptiveToolStepsSummary } from './toolStepsSummary'

const t = (key: string, opts?: Record<string, unknown>) => {
  if (key === 'toolSteps.separator') return ' · '
  return `${key}:${String(opts?.count ?? '')}`
}

function completed(tool: string): ToolPart {
  return { type: 'tool', tool, state: { status: 'completed' } } as unknown as ToolPart
}

describe('buildDescriptiveToolStepsSummary', () => {
  it('lists every finished category instead of collapsing extras into 等N项', () => {
    const parts = [
      completed('think'),
      completed('grep'),
      completed('read'),
      completed('shell'),
      completed('write'),
      completed('shell'),
    ]
    const segments = buildDescriptiveToolStepsSummary(parts, t)
    const text = segments.map(seg => seg.text).join('')
    expect(text).toContain('toolSteps.thinkDone:1')
    expect(text).toContain('toolSteps.searchDone:1')
    expect(text).toContain('toolSteps.readDone:1')
    expect(text).toContain('toolSteps.executeDone:2')
    expect(text).toContain('toolSteps.writeDone:1')
    expect(text).not.toContain('moreActions')
  })
  it('shows active category hints instead of 0/N steps when only running tools exist', () => {
    const parts = [
      { type: 'tool', tool: 'shell', state: { status: 'running' } } as unknown as ToolPart,
      { type: 'tool', tool: 'grep', state: { status: 'pending' } } as unknown as ToolPart,
    ]
    const segments = buildDescriptiveToolStepsSummary(parts, t)
    const text = segments.map(seg => seg.text).join('')
    expect(text).toContain('toolSteps.executeActive:1')
    expect(text).toContain('toolSteps.searchActive:1')
    expect(text).not.toContain('stepsCount')
  })
})
