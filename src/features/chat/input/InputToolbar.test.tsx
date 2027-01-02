import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { InputToolbar } from './InputToolbar'

const useIsMobileMock = vi.fn()

vi.mock('../../../hooks', () => ({
  useIsMobile: () => useIsMobileMock(),
}))

vi.mock('../chatViewport', () => ({
  useChatViewport: () => ({
    presentation: { surfaceVariant: 'desktop', isCompact: false },
    interaction: {
      mode: 'pointer',
      touchCapable: false,
      sidebarBehavior: 'docked',
      rightPanelBehavior: 'docked',
      bottomPanelBehavior: 'docked',
      outlineInteraction: 'pointer',
      enableCollapsedInputDock: false,
    },
  }),
}))

vi.mock('../../../components/ui', () => ({
  DropdownMenu: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
  MenuItem: ({
    label,
    onClick,
    selectionRole,
    selected,
  }: {
    label: string
    onClick: () => void
    selectionRole?: 'menuitemradio' | 'option'
    selected?: boolean
  }) => {
    const selectionProps =
      selectionRole === 'menuitemradio'
        ? { role: selectionRole, 'aria-checked': selected, tabIndex: selected ? 0 : -1 }
        : selectionRole === 'option'
          ? { role: selectionRole, 'aria-selected': selected, tabIndex: selected ? 0 : -1 }
          : {}

    return (
      <button type="button" onClick={onClick} {...selectionProps}>
        {label}
      </button>
    )
  },
  Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  NativeTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  HintTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock('../ModelSelector', () => ({
  ModelSelector: () => null,
}))

describe('InputToolbar', () => {
  beforeEach(() => {
    useIsMobileMock.mockReturnValue(false)
  })

  it('左侧加号打开斜杠命令入口，且不再显示附件按钮', () => {
    const onToggleSlashMenu = vi.fn()
    const { container } = render(<InputToolbar onToggleSlashMenu={onToggleSlashMenu} />)

    expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument()
    const trigger = container.querySelector('[data-slash-command-trigger]') as HTMLButtonElement
    expect(trigger).toBeTruthy()
    fireEvent.click(trigger)
    expect(onToggleSlashMenu).toHaveBeenCalledTimes(1)
  })

  it('工具栏图标按钮统一带 data-icon-button，触屏下等比放大为方形', () => {
    const { container } = render(
      <InputToolbar
        onToggleSlashMenu={() => {}}
        showPermissionManager
        onTogglePermissionManager={() => {}}
      />,
    )
    for (const selector of [
      '[data-slash-command-trigger]',
      '[data-harness-selector]',
      '[data-permission-manager-trigger]',
    ]) {
      const el = container.querySelector(selector)
      expect(el).toBeTruthy()
      expect(el?.hasAttribute('data-icon-button')).toBe(true)
    }
  })

  it('左侧放模型选择器（桌面带 harness），右侧依次是权限、上下文圆环、附件入口；触摸端隐藏 harness', () => {
    const renderToolbar = () =>
      render(
        <InputToolbar
          onToggleSlashMenu={() => {}}
          showPermissionManager
          onTogglePermissionManager={() => {}}
        />,
      )

    const { container, unmount } = renderToolbar()
    const permission = container.querySelector('[data-permission-manager-trigger]')!
    const slash = container.querySelector('[data-slash-command-trigger]')!
    const harness = container.querySelector('[data-harness-selector]')!
    expect(harness).toBeTruthy()
    // 视觉与 DOM 顺序：左侧 harness 在前，右侧权限在附件加号之前
    expect(harness.compareDocumentPosition(permission) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(permission.compareDocumentPosition(slash) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    unmount()

    useIsMobileMock.mockReturnValue(true)
    const mobile = renderToolbar()
    expect(mobile.container.querySelector('[data-harness-selector]')).toBeNull()
    expect(mobile.container.querySelector('[data-slash-command-trigger]')).toBeTruthy()
    expect(mobile.container.querySelector('[data-permission-manager-trigger]')).toBeTruthy()
  })

  it('工具栏不再提供 Agent 模式选择(Build/Plan 已从输入框移除)', () => {
    // 回归:模式选择曾占据工具栏最左位,与模型选择器抢空间。
    // 现在只能通过快捷键 / 命令面板切换 Agent;思维强度也已并入模型菜单。
    render(
      <InputToolbar
        variants={['low', 'high']}
        selectedVariant="low"
        onVariantChange={vi.fn()}
      />,
    )

    expect(screen.queryByRole('menuitemradio', { name: 'Build' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitemradio', { name: 'Plan' })).not.toBeInTheDocument()
    // 独立的「思考强度」触发器已移除(ModelSelector 已按合并控件 mock 成 null)
    expect(screen.queryByTitle('Low')).not.toBeInTheDocument()
  })
})
