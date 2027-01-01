import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectedRowsVirtualList } from './ProjectedRowsVirtualList'
import { estimateRowSize } from './rowEstimate'
import type { RowModel } from './rowModel'

function rows(): RowModel[] {
  return [
    {
      kind: 'user',
      key: 'turn:t1:user',
      turnId: 't1',
      messageId: 'u1',
      text: '第一行',
      createdAt: 1,
      attachments: [],
    },
    {
      kind: 'commentary',
      key: 'turn:t1:step:a1:commentary:p1',
      turnId: 't1',
      stepId: 'a1',
      partId: 'p1',
      text: '第二行说明',
    },
    {
      kind: 'final-answer',
      key: 'turn:t1:step:a2:final:p2',
      turnId: 't1',
      stepId: 'a2',
      partIds: ['p2'],
      text: '第三行最终回答',
      isLatestFinal: true,
    },
    {
      kind: 'footer',
      key: 'turn:t1:footer',
      turnId: 't1',
      outcome: 'succeeded',
      stats: { stepCount: 2, reasoningCount: 0, toolCount: 0, messageCount: 3 },
      durationMs: 1200,
    },
  ]
}

const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')

afterEach(() => {
  vi.restoreAllMocks()
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth)
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
  else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
})

describe('ProjectedRowsVirtualList', () => {
  it('estimateRowSize 按行类型估算且限制上下界', () => {
    const list = rows()
    expect(estimateRowSize(list[0]!)).toBe(64)
    expect(estimateRowSize(list[3]!)).toBe(32)
    const longFinal: RowModel = { ...(list[2] as Extract<RowModel, { kind: 'final-answer' }>), text: '字'.repeat(2000) }
    expect(estimateRowSize(longFinal)).toBeGreaterThan(100)
    expect(estimateRowSize(longFinal)).toBeLessThanOrEqual(4000)
  })

  it('使用 initialRect 初始化虚拟视口并渲染可见行', async () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 })
    const { container } = render(
      <ProjectedRowsVirtualList rows={rows()} initialRect={{ width: 800, height: 600 }} />,
    )
    expect(container.querySelector('[data-testid="projected-rows-virtual"]')).toBeTruthy()
    await waitFor(() => expect(container.querySelectorAll('[data-index]').length).toBeGreaterThan(0))
    expect(screen.getByText('第一行')).toBeTruthy()
    // 每行有稳定 data-row-key
    expect(container.querySelector('[data-row-key="turn:t1:user"]')).toBeTruthy()
  })
})
