import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'

/**
 * 索引条的悬停标题胶囊必须可点击直达。
 *
 * 用户报的是「点击气泡没有跳转，只有点击索引点才能跳转」。根因是胶囊一直挂着
 * `pointer-events-none`：视觉上它吸附时就浮在索引点左侧，但点击直接穿透，
 * 只有内层索引点列绑了 onClick。
 *
 * 这里锁定修复后的行为：吸附态下胶囊接收指针事件，点击按它自己的 messageId 跳转。
 */

vi.mock('../features/chat/chatViewport', () => ({
  useChatViewport: () => ({
    presentation: { isCompact: false },
    interaction: { outlineInteraction: 'pointer' },
    layout: { viewportWidth: 1440, viewportHeight: 900 },
  }),
  CHAT_VIEWPORT_MOBILE_BREAKPOINT: 768,
}))

const { OutlineIndex } = await import('./OutlineIndex')

const entries = [
  { messageId: 'msg-1', title: '第一条对话', loaded: true },
  { messageId: 'msg-2', title: '第二条对话', loaded: true },
  { messageId: 'msg-3', title: '第三条对话', loaded: true },
]

describe('OutlineIndex label click', () => {
  it('jumps to the focused entry when its hover label is clicked', () => {
    const onScroll = vi.fn()
    const { container } = render(<OutlineIndex sourceEntries={entries} onScrollToMessageId={onScroll} />)

    const zone = container.querySelector('[data-haptic]') as HTMLElement | null
    expect(zone).not.toBeNull()
    // 未聚合时最后一个子元素就是承载吸附逻辑的命中列
    const column = zone?.lastElementChild as HTMLElement | null
    expect(column).not.toBeNull()

    // clientY 落在第一个刻度中心附近（轨道顶端为 0，圆点高约 5.5px）
    fireEvent.mouseEnter(column as HTMLElement, { clientY: 2 })

    const label = container.querySelectorAll('[data-oi-label]')[0] as HTMLElement
    expect(label.style.pointerEvents).toBe('auto')

    fireEvent.click(label)
    expect(onScroll).toHaveBeenCalledWith('msg-1')
  })

  it('keeps non-focused labels click-through', () => {
    const onScroll = vi.fn()
    const { container } = render(<OutlineIndex sourceEntries={entries} onScrollToMessageId={onScroll} />)
    const labels = container.querySelectorAll('[data-oi-label]')
    expect(labels[1]).toBeTruthy()
    expect((labels[1] as HTMLElement).style.pointerEvents).not.toBe('auto')
  })
})
