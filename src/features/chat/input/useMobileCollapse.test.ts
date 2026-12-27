// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useMobileCollapse } from './useMobileCollapse'

function elementWithHeight(height: number): HTMLDivElement {
  const element = document.createElement('div')
  element.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      width: 320,
      height,
      top: 0,
      right: 320,
      bottom: height,
      left: 0,
      toJSON: () => ({}),
    }) as DOMRect
  return element
}

function renderCollapse(options: { contentHeight: number; excludeHeight?: number; isAtBottom?: boolean }) {
  const textarea = document.createElement('textarea')
  const inputContainer = document.createElement('div')
  const contentWrap = elementWithHeight(options.contentHeight)
  const excluded = options.excludeHeight === undefined ? undefined : elementWithHeight(options.excludeHeight)
  const footer = document.createElement('div')
  return renderHook(
    ({ isAtBottom }) =>
      useMobileCollapse({
        enabled: true,
        hasContent: false,
        isAtBottom,
        textareaRef: { current: textarea },
        inputContainerRef: { current: inputContainer },
        contentWrapRef: { current: contentWrap },
        excludeHeightRef: excluded ? { current: excluded } : undefined,
        footerRef: { current: footer },
      }),
    { initialProps: { isAtBottom: options.isAtBottom ?? true } },
  )
}

describe('useMobileCollapse', () => {
  it('采样展开高度时扣除顶部状态条高度', () => {
    const { result } = renderCollapse({ contentHeight: 260, excludeHeight: 140 })
    expect(result.current.expandedHeightRef.current).toBe(120)
  })

  it('无顶部状态条时使用完整展开高度', () => {
    const { result } = renderCollapse({ contentHeight: 220 })
    expect(result.current.expandedHeightRef.current).toBe(220)
  })

  it('收起后保留不含顶部状态条的展开高度', () => {
    const { result, rerender } = renderCollapse({ contentHeight: 260, excludeHeight: 140 })
    expect(result.current.isCollapsed).toBe(false)
    expect(result.current.expandedHeightRef.current).toBe(120)

    rerender({ isAtBottom: false })
    expect(result.current.isCollapsed).toBe(true)
    expect(result.current.expandedHeightRef.current).toBe(120)
  })
})
