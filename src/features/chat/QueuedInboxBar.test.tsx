import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { QueuedInboxBar } from './QueuedInboxBar'
import type { QueuedInboxItem } from '../../store/messageStoreTypes'

function item(overrides: Partial<QueuedInboxItem> = {}): QueuedInboxItem {
  return { id: 'i1', text: '排队中的消息', ...overrides } as QueuedInboxItem
}

describe('QueuedInboxBar', () => {
  it('无排队项时不渲染', () => {
    const { container } = render(<QueuedInboxBar items={[]} onCancel={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('使用与其他输入框上方功能条一致的外壳', () => {
    const { container } = render(<QueuedInboxBar items={[item()]} onCancel={() => {}} />)
    const root = container.querySelector('[data-input-dock-card]') as HTMLElement
    expect(root).toBeTruthy()
    // 与 InputDockCard 同一外壳：半透明底色 + inset 微光，不用 glass 浮层投影
    expect(root.className).toContain('bg-bg-000/70')
    expect(root.className).toContain('rounded-composer')
    // 既有测试锚点保留
    expect(root.hasAttribute('data-queued-inbox')).toBe(true)
  })

  it('渲染每条消息并在取消时回调', () => {
    const onCancel = vi.fn()
    render(<QueuedInboxBar items={[item({ id: 'a' }), item({ id: 'b', text: '第二条' })]} onCancel={onCancel} />)
    expect(screen.getByText('排队中的消息')).toBeInTheDocument()
    expect(screen.getByText('第二条')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button')[0])
    expect(onCancel).toHaveBeenCalledWith('a')
  })

  it('提供立即发送入口时点击每条消息的提升按钮会回调对应 id', () => {
    const onPromote = vi.fn()
    render(<QueuedInboxBar items={[item({ id: 'a' }), item({ id: 'b' })]} onCancel={() => {}} onPromote={onPromote} />)

    fireEvent.click(screen.getAllByRole('button')[0])
    expect(onPromote).toHaveBeenCalledWith('a')
  })

  it('纯附件项只显示取消，不显示立即发送按钮', () => {
    const onPromote = vi.fn()
    render(<QueuedInboxBar items={[item({ id: 'a', text: '' })]} onCancel={() => {}} onPromote={onPromote} />)

    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(onPromote).not.toHaveBeenCalled()
  })
})
