import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { InputDockCard } from './InputDockCard'

describe('InputDockCard', () => {
  it('渲染头部、主体、操作区与底部说明', () => {
    const { container } = render(
      <InputDockCard
        icon={<span>I</span>}
        label="标签"
        badge={<span>徽标</span>}
        meta={<span>3/50</span>}
        actions={<button type="button">操作</button>}
        footer="补充说明"
        progress={<span>整宽进度</span>}
      >
        <span>主体内容</span>
      </InputDockCard>,
    )

    expect(screen.getByText('标签')).toBeInTheDocument()
    expect(screen.getByText('徽标')).toBeInTheDocument()
    expect(screen.getByText('3/50')).toBeInTheDocument()
    expect(screen.getByText('主体内容')).toBeInTheDocument()
    expect(screen.getByText('补充说明')).toBeInTheDocument()
    expect(screen.getByText('整宽进度')).toBeInTheDocument()
    expect(container.querySelector('[data-input-dock-card]')).toBeTruthy()
  })

  it('根节点使用与其他输入框上方功能条一致的外壳类名', () => {
    const { container } = render(<InputDockCard icon={null} label="x" />)
    const root = container.querySelector('[data-input-dock-card]') as HTMLElement
    const cls = root.className
    // 与 26px 外层托盘隔 1px 边框 + 4px 内距同心：26 − 1 − 4 = 21px
    expect(cls).toContain('rounded-composer-dock')
    expect(cls).toContain('border-edge')
    // 内嵌微光底：托盘内部区块用半透明底色 + 内高光语义档（shadow-inset-raised），
    // 不再用 glass 浮层投影。任意值阴影已收敛为 @theme 里的 --shadow-* 档位。
    expect(cls).toContain('bg-bg-000/70')
    expect(cls).toContain('shadow-inset-raised')
    expect(cls).not.toContain('glass')
    expect(cls).not.toContain('shadow-lg')
    // 宽度跟随输入框（占满槽位），不再写死 42rem
    expect(cls).toContain('w-full')
    expect(cls).not.toContain('42rem')
  })

  it('无主体与操作区时不渲染空行', () => {
    const { container } = render(<InputDockCard icon={null} label="只有头部" />)
    const root = container.querySelector('[data-input-dock-card]') as HTMLElement
    // 头部一行 + 根节点本身
    expect(root.children).toHaveLength(1)
  })

  it('透传 status 与额外 data 属性', () => {
    const { container } = render(
      <InputDockCard
        icon={null}
        label="x"
        status="active"
        rootAttrs={{ 'data-goal-bar': '', 'data-goal-status': 'active' }}
      />,
    )
    const root = container.querySelector('[data-input-dock-card]') as HTMLElement
    expect(root.getAttribute('data-dock-status')).toBe('active')
    expect(root.hasAttribute('data-goal-bar')).toBe(true)
    expect(root.getAttribute('data-goal-status')).toBe('active')
  })

  it('可折叠卡片默认收起，点击标题展开并切换箭头状态', () => {
    const onToggle = vi.fn()
    const { container, rerender } = render(
      <InputDockCard icon={null} label="标题" collapsible expanded={false} onToggle={onToggle}>
        <span>内容</span>
      </InputDockCard>,
    )
    const body = container.querySelector('[data-dock-collapsible]') as HTMLElement
    const root = container.querySelector('[data-input-dock-card]') as HTMLElement
    expect(body.getAttribute('data-state')).toBe('closed')
    expect(body.className).toContain('grid-rows-[0fr]')
    expect(body.hasAttribute('inert')).toBe(true)
    expect(root.firstElementChild).toBe(body)

    fireEvent.click(screen.getByRole('button', { name: '标题' }))
    expect(onToggle).toHaveBeenCalledTimes(1)

    rerender(
      <InputDockCard icon={null} label="标题" collapsible expanded onToggle={onToggle}>
        <span>内容</span>
      </InputDockCard>,
    )
    expect(body.getAttribute('data-state')).toBe('open')
    expect(body.className).toContain('grid-rows-[1fr]')
    expect(body.hasAttribute('inert')).toBe(false)
  })
})
