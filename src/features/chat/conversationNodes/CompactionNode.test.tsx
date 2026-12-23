import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { CompactionDivider, CompactionNode } from './CompactionNode'

describe('CompactionNode', () => {
  it('renders a completed row as a plain divider', () => {
    const { container } = render(<CompactionNode status="completed" />)
    expect(container.querySelector('[data-compaction-row="completed"]')).toBeTruthy()
    expect(container.querySelector('[data-compaction-divider]')).toBeTruthy()
    expect(container.querySelector('[data-compaction-count]')).toBeNull()
    expect(container.querySelector('[data-compaction-error]')).toBeNull()
    expect(container.querySelector('[data-compaction-delta]')).toBeNull()
  })

  it('shows a count badge when adjacent completed compactions were grouped', () => {
    const { container } = render(<CompactionNode status="completed" count={3} />)
    expect(container.querySelector('[data-compaction-count]')?.textContent).toContain('3')
  })

  it('renders the streaming delta while running', () => {
    const { container, rerender } = render(<CompactionNode status="running" delta="摘要进行中" />)
    expect(container.querySelector('[data-compaction-row="running"]')).toBeTruthy()
    expect(container.querySelector('[data-compaction-delta]')?.textContent).toContain('摘要进行中')

    // 没有增量时不画空盒子
    rerender(<CompactionNode status="running" />)
    expect(container.querySelector('[data-compaction-delta]')).toBeNull()
  })

  it('keeps a persistent red error card for a failed compaction', () => {
    const { container, rerender } = render(
      <CompactionNode status="failed" error="网关无可用渠道(模型 deepseek-v4.1-flash)" />,
    )
    expect(container.querySelector('[data-compaction-row="failed"]')).toBeTruthy()
    const error = container.querySelector('[data-compaction-error]')
    expect(error?.textContent).toContain('网关无可用渠道')

    // 失败但没有错误文案时不应渲染空错误卡
    rerender(<CompactionNode status="failed" />)
    expect(container.querySelector('[data-compaction-error]')).toBeNull()
  })

  it('does not render the delta on a failed row', () => {
    const { container } = render(<CompactionNode status="failed" error="boom" delta="delta" />)
    expect(container.querySelector('[data-compaction-delta]')).toBeNull()
    expect(container.querySelector('[data-compaction-error]')).toBeTruthy()
  })
})

describe('CompactionDivider', () => {
  it('renders the fallback divider with a label', () => {
    const { container } = render(<CompactionDivider />)
    const divider = container.querySelector('[data-compaction-divider]')
    expect(divider).toBeTruthy()
    expect(divider?.textContent?.trim().length).toBeGreaterThan(0)
  })
})
