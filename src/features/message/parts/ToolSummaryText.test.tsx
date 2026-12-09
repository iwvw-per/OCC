import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { SummarySegment } from '../toolStepsSummary'
import { ToolSummaryText } from './ToolSummaryText'

const segments: SummarySegment[] = [
  { text: '思考 3 · ', type: 'normal', category: 'think' },
  { text: '搜索 4', type: 'normal', category: 'search' },
  { text: ' · ', type: 'normal' },
  { text: '读取 5', type: 'normal', category: 'read' },
]

describe('ToolSummaryText', () => {
  it('renders every segment text', () => {
    render(<ToolSummaryText segments={segments} />)
    expect(screen.getByText('搜索 4')).toBeInTheDocument()
    expect(screen.getByText('读取 5')).toBeInTheDocument()
  })

  it('omits category icons by default (desktop keeps the standalone strip)', () => {
    const { container } = render(<ToolSummaryText segments={segments} />)
    expect(container.querySelector('svg')).toBeNull()
  })

  it('inlines a category icon next to each operation when inlineIcons is set', () => {
    const { container } = render(<ToolSummaryText segments={segments} inlineIcons />)
    // 三个带类别的片段（思考/搜索/读取）各内联一个图标
    expect(container.querySelectorAll('svg')).toHaveLength(3)
    expect(screen.getByText('思考 3')).toBeInTheDocument()
    expect(screen.getByText('搜索 4')).toBeInTheDocument()
    // 两个 middot 分隔符统一渲染为独立节点，避免 flex 吞掉空格导致粘连
    expect(screen.getAllByText('·')).toHaveLength(2)
  })
})
