import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { SummarySegment } from '../toolStepsSummary'
import { ToolSummaryText } from './ToolSummaryText'

const segments: SummarySegment[] = [
  { text: '思考 3 · ', type: 'normal', category: 'think', count: 3 },
  { text: '搜索 4', type: 'normal', category: 'search', count: 4 },
  { text: ' · ', type: 'normal' },
  { text: '读取 5', type: 'normal', category: 'read', count: 5 },
]

describe('ToolSummaryText', () => {
  it('renders every segment text with highlighted counts', () => {
    const { container } = render(<ToolSummaryText segments={segments} />)
    const labels = [...container.querySelectorAll('[data-summary-label]')].map(node => (node.textContent || '').trim())
    expect(labels).toEqual(['思考 3', '搜索 4', '读取 5'])
    const numbers = [...container.querySelectorAll('[data-rolling-number]')]
    expect(numbers.map(node => node.textContent)).toEqual(['3', '4', '5'])
    expect(numbers[0].className).toContain('font-semibold')
    expect(numbers[0].className).toContain('text-text-100')
    expect(numbers[0].className).not.toContain('tool-color-')
  })

  it('omits category icons by default (desktop keeps the standalone strip)', () => {
    const { container } = render(<ToolSummaryText segments={segments} />)
    expect(container.querySelector('svg')).toBeNull()
  })

  it('inlines a category icon next to each operation when inlineIcons is set', () => {
    const { container } = render(<ToolSummaryText segments={segments} inlineIcons />)
    // 三个带类别的片段（思考/搜索/读取）各内联一个图标
    expect(container.querySelectorAll('svg')).toHaveLength(3)
    const icons = [...container.querySelectorAll('[data-summary-icon]')]
    // 图标盒固定 20px 高并与文字/数字共享 items-center；图标本体统一 14px
    for (const icon of icons) {
      expect(icon.className).toContain('h-5')
      expect(icon.className).toContain('items-center')
      expect(icon.className).toContain('[&>svg]:h-3.5')
    }
    expect(icons).toHaveLength(3)
    // 两个 middot 分隔符统一渲染为独立节点，避免 flex 吞掉空格导致粘连
    expect([...container.querySelectorAll('span[aria-hidden="true"]')].filter(el => el.textContent === '·')).toHaveLength(2)
  })

  it('rolls the count vertically when the number changes', () => {
    const { container, rerender } = render(<ToolSummaryText segments={segments} />)
    expect(container.querySelector('.rolling-number-in')).toBeNull()

    rerender(
      <ToolSummaryText
        segments={[
          { text: '思考 4 · ', type: 'normal', category: 'think', count: 4 },
          { text: '搜索 4', type: 'normal', category: 'search', count: 4 },
          { text: ' · ', type: 'normal' },
          { text: '读取 5', type: 'normal', category: 'read', count: 5 },
        ]}
      />,
    )

    const thinkNumber = container.querySelector('[data-rolling-number]')!
    expect(thinkNumber.textContent).toContain('4')
    expect(thinkNumber.querySelector('.rolling-number-in')).not.toBeNull()
    expect(thinkNumber.querySelector('.rolling-number-out')?.textContent).toBe('3')
  })

  it('follows reference opencode inline-grid RollingNumber without fixed-height number boxes', () => {
    const { container } = render(<ToolSummaryText segments={segments} inlineIcons />)
    const summary = container.querySelector('[data-tool-summary]') as HTMLElement
    expect(summary.className).toContain('items-center')
    expect(summary.className).toContain('leading-5')
    const rows = [...container.querySelectorAll('[data-summary-segment]')]
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.className).toContain('items-center')
      expect(row.className).toContain('gap-1')
    }
    for (const label of container.querySelectorAll('[data-summary-label]')) {
      expect(label.className).toContain('inline-block')
      expect(label.className).toContain('leading-5')
    }
    for (const number of container.querySelectorAll('[data-rolling-number]')) {
      expect(number.className).toContain('inline-flex')
      expect(number.className).toContain('tabular-nums')
      // 数字不再套固定高度盒；逐位 inline-grid 裁切并继承周围文本基线
      expect(number.className).not.toContain('h-5')
      expect(number.className).not.toContain('align-baseline')
      expect(number.className).not.toContain('align-middle')
      const digits = number.querySelectorAll('[data-rolling-digit]')
      expect(digits.length).toBeGreaterThan(0)
      for (const digit of digits) {
        expect(digit.className).toContain('inline-grid')
        expect(digit.className).toContain('overflow-hidden')
      }
      const glyphs = number.querySelectorAll('[data-rolling-glyph="in"]')
      expect(glyphs.length).toBeGreaterThan(0)
      for (const glyph of glyphs) {
        expect(glyph.className).toContain('[grid-area:1/1]')
      }
    }
  })
})
