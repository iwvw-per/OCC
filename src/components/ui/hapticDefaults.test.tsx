import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { ContextMenuItem } from './ContextMenuItem'

/**
 * 震动分级默认值回归。
 *
 * 全局点击监听（useGlobalHaptics）按元素最近的 `data-haptic` 决定强度，
 * 未标注时默认 light。这里锁定共享原语的语义映射，保证「提交/破坏性操作」
 * 不会退化成普通轻触，也保证调用方仍可用 data-haptic 覆盖。
 */
describe('haptic level defaults', () => {
  it('maps Button variants to semantic haptic levels', () => {
    const { rerender } = render(<Button variant="primary">发送</Button>)
    expect(screen.getByRole('button')).toHaveAttribute('data-haptic', 'medium')

    rerender(<Button variant="danger">删除</Button>)
    expect(screen.getByRole('button')).toHaveAttribute('data-haptic', 'strong')

    rerender(<Button variant="ghost">取消</Button>)
    expect(screen.getByRole('button')).toHaveAttribute('data-haptic', 'light')
  })

  it('lets callers override the default level', () => {
    render(
      <Button variant="danger" data-haptic="light">
        删除
      </Button>,
    )
    expect(screen.getByRole('button')).toHaveAttribute('data-haptic', 'light')
  })

  it('maps destructive icon buttons to strong', () => {
    render(
      <IconButton aria-label="删除" variant="danger">
        x
      </IconButton>,
    )
    expect(screen.getByRole('button', { name: '删除' })).toHaveAttribute('data-haptic', 'strong')
  })

  it('maps destructive context menu items to strong', () => {
    render(<ContextMenuItem tone="danger">删除</ContextMenuItem>)
    expect(screen.getByRole('button')).toHaveAttribute('data-haptic', 'strong')
  })
})
