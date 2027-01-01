import { forwardRef, useImperativeHandle, type ForwardedRef } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InputBox } from './InputBox'
import i18n from '../../i18n'
import type { Command } from '../../api/command'
import type { Message } from '../../types/message'
import { layoutStore } from '../../store/layoutStore'
import { inputDraftStore } from '../../store/inputDraftStore'
import { promptSuggestionStore } from '../../store/promptSuggestionStore'
import { editTransactionStore } from '../../store/editTransactionStore'

let slashCommands: Command[] = []
let messagesMock: Message[] = []

function createHistoryMessage(text: string): Message {
  return {
    info: { role: 'user' },
    content: [{ type: 'text', text, synthetic: false }],
  } as unknown as Message
}

vi.mock('../attachment', () => ({
  AttachmentPreview: () => null,
}))

const viewportState = vi.hoisted(() => ({ enableCollapsedInputDock: false }))

vi.mock('./chatViewport', () => ({
  useChatViewport: () => ({
    presentation: { surfaceVariant: 'desktop', isCompact: false },
    interaction: {
      mode: 'pointer',
      touchCapable: false,
      sidebarBehavior: 'docked',
      rightPanelBehavior: 'docked',
      bottomPanelBehavior: 'docked',
      outlineInteraction: 'pointer',
      enableCollapsedInputDock: viewportState.enableCollapsedInputDock,
    },
  }),
}))

vi.mock('../mention', () => ({
  MentionMenu: () => null,
  detectMentionTrigger: () => null,
  normalizePath: (value: string) => value,
  toFileUrl: (value: string) => value,
}))

vi.mock('../slash-command', () => ({
  SlashCommandMenu: forwardRef(
    (
      { isOpen, onSelect }: { isOpen: boolean; onSelect: (command: Command) => void },
      ref: ForwardedRef<{ moveUp: () => void; moveDown: () => void; selectCurrent: () => void }>,
    ) => {
      useImperativeHandle(
        ref,
        () => ({
          moveUp: () => {},
          moveDown: () => {},
          selectCurrent: () => {
            const command = slashCommands[0]
            if (command) onSelect(command)
          },
        }),
        [onSelect],
      )

      return isOpen ? (
        <div>
          {slashCommands.map(command => (
            <button key={command.name} type="button" onClick={() => onSelect(command)}>
              {command.name}
            </button>
          ))}
        </div>
      ) : null
    },
  ),
}))

// 发送/停止已迁到右下角的 ChatFab；工具栏 mock 只保留结构占位。
vi.mock('./input/InputToolbar', () => ({
  InputToolbar: () => null,
}))

vi.mock('./input/InputFooter', () => ({
  InputFooter: () => null,
}))

vi.mock('./input/UndoStatus', () => ({
  UndoStatus: () => null,
}))

vi.mock('../../hooks', () => ({
  useIsMobile: () => false,
  usePresence: (show: boolean) => ({ shouldRender: show, ref: { current: null } }),
}))

vi.mock('../../store/messageStoreHooks', () => ({
  useMessages: () => messagesMock,
}))

vi.mock('../../store/keybindingStore', () => ({
  keybindingStore: {
    getKey: (action: string) => (action === 'sendMessage' ? 'Enter' : null),
  },
  matchesKeybinding: (event: KeyboardEvent, key: string) => key === 'Enter' && event.key === 'Enter',
}))

// 触摸能力可控：用于验证「触摸端 Enter 换行、按钮发送」。
const inputCaps = vi.hoisted(() => ({ preferTouchUi: false }))

vi.mock('../../hooks/useInputCapabilities', () => ({
  useInputCapabilities: () => ({
    canHover: !inputCaps.preferTouchUi,
    hasCoarsePointer: inputCaps.preferTouchUi,
    hasTouch: inputCaps.preferTouchUi,
    preferTouchUi: inputCaps.preferTouchUi,
  }),
}))

beforeEach(() => {
  inputCaps.preferTouchUi = false
  inputDraftStore.reset()
})

describe('InputBox 收起动画', () => {
  beforeEach(() => {
    viewportState.enableCollapsedInputDock = false
  })

  it('展开态：输入区可见、无 data-collapsed、无胶囊内容层', () => {
    render(<InputBox paneId="pane-test" onSend={vi.fn()} />)

    const inputBox = document.querySelector('[data-input-box]') as HTMLElement
    expect(inputBox).not.toBeNull()
    // 收起态由容器自身的 data-collapsed + CSS 几何变形表达，展开态不应带该属性
    expect(inputBox.hasAttribute('data-collapsed')).toBe(false)
    // 独立胶囊组件已移除，收起文案改为容器内的绝对定位层
    expect(document.querySelector('.animate-composer-capsule-in')).toBeNull()
  })

  it('启用收起且离底时：同一个输入框容器带上 data-collapsed（单元素形变）', () => {
    viewportState.enableCollapsedInputDock = true
    render(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom={false} />)

    const inputBox = document.querySelector('[data-input-box]') as HTMLElement
    expect(inputBox).not.toBeNull()
    expect(inputBox.hasAttribute('data-collapsed')).toBe(true)
    // 仍然是同一个容器，没有被替换成独立的胶囊元素
    expect(document.querySelector('.animate-composer-capsule-in')).toBeNull()
  })

  it('不透明输入区底只在展开态铺开：收起成药丸后撤掉，露出下方消息', () => {
    viewportState.enableCollapsedInputDock = true
    const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom />)

    const surface = document.querySelector('[data-input-surface]') as HTMLElement
    const backdrop = document.querySelector('[data-input-backdrop]') as HTMLElement
    const fade = document.querySelector('[data-input-fade]') as HTMLElement
    expect(surface).not.toBeNull()
    expect(backdrop).not.toBeNull()
    expect(fade).not.toBeNull()
    // 展开态：底部不透明遮罩（从 26px 圆角切点以下铺设）与顶部渐隐同时可见。
    expect(backdrop.classList.contains('bg-background')).toBe(true)
    expect(backdrop.classList.contains('opacity-100')).toBe(true)
    expect(fade.classList.contains('opacity-100')).toBe(true)

    // 离底 → 收起成药丸（移动端/桌面端胶囊态）：遮罩与渐隐一同淡出，露出下方消息。
    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom={false} />)
    expect(backdrop.classList.contains('opacity-0')).toBe(true)
    expect(document.querySelector('[data-input-fade]')).toBe(fade)
    expect(fade.classList.contains('opacity-0')).toBe(true)
  })

  it('收起翻转时：挂上 data-morphing 打开 CSS 几何过渡，并把高度写成药丸像素值', () => {
    viewportState.enableCollapsedInputDock = true
    const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom />)

    const inputBox = document.querySelector('[data-input-box]') as HTMLElement
    expect(inputBox.hasAttribute('data-morphing')).toBe(false)

    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom={false} />)

    // 几何动画交给 CSS：翻转那一帧挂 data-morphing，收起态再叠加 data-collapsed。
    expect(inputBox.hasAttribute('data-morphing')).toBe(true)
    expect(inputBox.hasAttribute('data-collapsed')).toBe(true)
    // 高度两端都是确定像素值，CSS 才能插值（展开态由 syncBoxHeight 写自然高度）。
    // 收起态药丸高度与 ChatFab 收起态等高（--chat-fab-collapsed-size = 36px），
    // 两者并排时视觉上是一组；见 InputBox.tsx 的 COLLAPSED_BOX_HEIGHT。
    expect(inputBox.style.height).toBe('36px')
    // 宽度/圆角与 data-morphing 同帧写入内联样式（不能放 CSS 属性选择器，
    // 否则宽度会在过渡 armed 前被定型 → 横向瞬跳）。见 COLLAPSED_BOX_WIDTH。
    expect(inputBox.style.width).toBe('132px')
    expect(inputBox.style.borderRadius).toBe('24px')
  })

  it('FAB 在收起态是「回到底部」，展开态是「发送」，且是锚点的子节点', () => {
    viewportState.enableCollapsedInputDock = false
    const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} />)

    const anchor = document.querySelector('.chat-fab-anchor') as HTMLElement
    expect(anchor).not.toBeNull()
    // FAB 必须挂在锚点内部，right 才会相对输入框右缘解析
    const fab = anchor.querySelector('.chat-fab') as HTMLButtonElement
    expect(fab).not.toBeNull()
    expect(fab.dataset.collapsed).toBe('false')
    expect(fab.dataset.mode).toBe('send')

    // 离底 + 启用收起 → 收起态，FAB 变回底
    viewportState.enableCollapsedInputDock = true
    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom={false} />)
    expect(fab.dataset.collapsed).toBe('true')
    expect(fab.dataset.mode).toBe('scroll')
  })

  it('收起过渡已结束、收尾 rAF 未执行时立刻展开：旧世代的收尾不得摘掉新动画的 data-morphing', async () => {
    viewportState.enableCollapsedInputDock = true
    const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom />)

    const inputBox = document.querySelector('[data-input-box]') as HTMLElement

    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom={false} />)
    expect(inputBox.hasAttribute('data-morphing')).toBe(true)

    // 收起过渡结束：收尾被合并进 rAF，此刻还没执行
    fireEvent.transitionEnd(inputBox, { propertyName: 'width', elapsedTime: 0.52 })

    // rAF 落地之前用户又展开 → 进入新世代
    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} isAtBottom />)
    expect(inputBox.hasAttribute('data-morphing')).toBe(true)
    // 展开态清掉内联几何，回到 CSS 的 width:100%
    expect(inputBox.style.width).toBe('')
    expect(inputBox.style.borderRadius).toBe('')

    // 等旧世代的 rAF 执行完：它必须被世代号丢弃，新动画不能被它打断
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    expect(inputBox.hasAttribute('data-morphing')).toBe(true)
  })

  it('顶部状态条区域可收缩并内部滚动，输入框保持可见', () => {
    render(<InputBox paneId="pane-test" onSend={vi.fn()} topAccessory={<div>状态条</div>} />)

    const surface = document.querySelector('[data-input-surface]') as HTMLElement
    const tray = document.querySelector('[data-input-tray]') as HTMLElement
    const accessory = document.querySelector('[data-top-accessory]') as HTMLElement
    const inputWrapper = document.querySelector('[data-input-box]')?.parentElement as HTMLElement

    expect(surface.className).toContain('justify-end')
    expect(tray.className).toContain('min-h-0')
    expect(accessory.className).toContain('min-h-0')
    expect(accessory.className).toContain('overflow-y-auto')
    expect(inputWrapper.className).toContain('shrink-0')
  })

  it('顶部状态条展开后收起，占位高度限制在输入框预算内', () => {
    const innerHeightDescriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight')
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const rect = (height: number) =>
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
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.hasAttribute('data-input-surface')) return rect(900)
      if (this.hasAttribute('data-top-accessory-slot')) return rect(100)
      return rect(0)
    })

    try {
      viewportState.enableCollapsedInputDock = true
      const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} topAccessory={<div>状态条</div>} />)
      const surface = document.querySelector('[data-input-surface]') as HTMLElement
      expect(surface.style.maxHeight).toBe('704px')

      rerender(<InputBox paneId="pane-test" onSend={vi.fn()} topAccessory={<div>状态条</div>} isAtBottom={false} />)
      expect(surface.style.height).toBe('320px')
      expect(surface.style.minHeight).toBe('')
    } finally {
      spy.mockRestore()
      if (innerHeightDescriptor) Object.defineProperty(window, 'innerHeight', innerHeightDescriptor)
    }
  })

  it('运行中发送请求未返回（isSubmitting 仍为 true）时，FAB 是停止态且不禁用', async () => {
    viewportState.enableCollapsedInputDock = false
    let resolveSend: ((value: boolean) => void) | null = null
    const onSend = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveSend = resolve
        }),
    )
    const onAbort = vi.fn()

    const { rerender } = render(<InputBox paneId="pane-test" onSend={onSend} onAbort={onAbort} isStreaming />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'running' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    // 输入框已被乐观清空，但 prompt 请求尚未返回 → isSubmitting 仍为 true。
    // 此刻必须进入停止态且可点击，而不是回退到 disabled 的发送态。
    await waitFor(() => {
      expect(textarea.value).toBe('')
    })
    const fab = document.querySelector('.chat-fab') as HTMLButtonElement
    expect(fab.dataset.mode).toBe('stop')
    expect(fab.disabled).toBe(false)

    fireEvent.click(fab)
    expect(onAbort).toHaveBeenCalled()

    // 保持 isStreaming，请求返回后仍是停止态
    rerender(<InputBox paneId="pane-test" onSend={onSend} onAbort={onAbort} isStreaming />)
    await act(async () => {
      resolveSend?.(true)
    })
    expect((document.querySelector('.chat-fab') as HTMLButtonElement).dataset.mode).toBe('stop')
  })
})

describe('InputBox slash command selection', () => {
  beforeEach(() => {
    slashCommands = []
    messagesMock = []
  })

  it('executes frontend commands immediately on selection', async () => {
    slashCommands = [{ name: 'compact', description: 'Compact session', source: 'frontend' }]
    const onCommand = vi.fn()

    render(<InputBox paneId="pane-test" onSend={vi.fn()} onCommand={onCommand} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })
    fireEvent.click(screen.getByRole('button', { name: 'compact' }))

    await waitFor(() => {
      expect(onCommand).toHaveBeenCalledWith('/compact')
      expect(textarea.value).toBe('')
    })
  })

  it('reports input popup open/close so the welcome layer can step aside', async () => {
    slashCommands = [{ name: 'compact', description: 'Compact session', source: 'frontend' }]
    const onInputPopupOpenChange = vi.fn()

    render(<InputBox paneId="pane-test" onSend={vi.fn()} onInputPopupOpenChange={onInputPopupOpenChange} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })

    await waitFor(() => {
      expect(onInputPopupOpenChange).toHaveBeenLastCalledWith(true)
    })

    // 清空触发条件后菜单关闭,应回报 false,让欢迎层恢复
    fireEvent.change(textarea, { target: { value: '', selectionStart: 0 } })

    await waitFor(() => {
      expect(onInputPopupOpenChange).toHaveBeenLastCalledWith(false)
    })
  })

  it('keeps api commands on attachment insertion path', async () => {
    slashCommands = [{ name: 'review', description: 'Run review', source: 'api' }]
    const onCommand = vi.fn()

    render(<InputBox paneId="pane-test" onSend={vi.fn()} onCommand={onCommand} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })
    fireEvent.click(screen.getByRole('button', { name: 'review' }))

    await waitFor(() => {
      expect(onCommand).not.toHaveBeenCalled()
      expect(textarea.value).toBe('/review ')
    })
  })

  it('keeps the draft when sending fails', async () => {
    const onSend = vi.fn().mockResolvedValue(false)

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'hello world' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('hello world', [], { agent: undefined, variant: undefined })
    })

    expect(textarea.value).toBe('hello world')
  })

  it('clears the draft optimistically and keeps it cleared after send succeeds', async () => {
    let resolveSend: ((value: boolean) => void) | null = null
    const onSend = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveSend = resolve
        }),
    )

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'pending send' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(textarea.value).toBe('')

    await act(async () => {
      resolveSend?.(true)
    })

    await waitFor(() => {
      expect(textarea.value).toBe('')
    })
  })

  it('restores the draft when the send fails and the user has not typed again', async () => {
    let resolveSend: ((value: boolean) => void) | null = null
    const onSend = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveSend = resolve
        }),
    )

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'will fail' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(textarea.value).toBe('')

    await act(async () => {
      resolveSend?.(false)
    })

    await waitFor(() => {
      expect(textarea.value).toBe('will fail')
    })
  })

  it('does not clobber text typed while the send was in flight', async () => {
    let resolveSend: ((value: boolean) => void) | null = null
    const onSend = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveSend = resolve
        }),
    )

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'first' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(textarea.value).toBe('')

    fireEvent.change(textarea, { target: { value: 'second' } })

    await act(async () => {
      resolveSend?.(false)
    })

    await waitFor(() => {
      expect(textarea.value).toBe('second')
    })
  })

  it('clears api slash command drafts immediately after keyboard submission', async () => {
    slashCommands = [{ name: 'review', description: 'Run review', source: 'api' }]
    let resolveCommand: ((value: boolean) => void) | null = null
    const onCommand = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveCommand = resolve
        }),
    )

    render(<InputBox paneId="pane-test" onSend={vi.fn()} onCommand={onCommand} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    await waitFor(() => {
      expect(textarea.value).toBe('/review ')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(onCommand).toHaveBeenCalledWith('/review')
    expect(textarea.value).toBe('')
    expect(textarea).not.toBeDisabled()

    fireEvent.change(textarea, { target: { value: 'next prompt' } })
    expect(textarea.value).toBe('next prompt')

    await act(async () => {
      resolveCommand?.(true)
    })
  })

  it('restores api slash command drafts when command submission fails', async () => {
    slashCommands = [{ name: 'review', description: 'Run review', source: 'api' }]
    let resolveCommand: ((value: boolean) => void) | null = null
    const onCommand = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveCommand = resolve
        }),
    )

    render(<InputBox paneId="pane-test" onSend={vi.fn()} onCommand={onCommand} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })
    fireEvent.click(screen.getByRole('button', { name: 'review' }))

    await waitFor(() => {
      expect(textarea.value).toBe('/review ')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(textarea.value).toBe('')

    await act(async () => {
      resolveCommand?.(false)
    })

    await waitFor(() => {
      expect(textarea.value).toBe('/review ')
    })
  })

  it('restores api slash command drafts when command submission fails synchronously', async () => {
    slashCommands = [{ name: 'review', description: 'Run review', source: 'api' }]
    const onCommand = vi.fn().mockReturnValue(false)

    render(<InputBox paneId="pane-test" onSend={vi.fn()} onCommand={onCommand} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })
    fireEvent.click(screen.getByRole('button', { name: 'review' }))

    await waitFor(() => {
      expect(textarea.value).toBe('/review ')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    await waitFor(() => {
      expect(textarea.value).toBe('/review ')
    })
  })

  it('does not send when Enter confirms IME composition', async () => {
    const onSend = vi.fn()

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '这是一个 test' } })

    fireEvent.compositionStart(textarea)
    fireEvent.compositionEnd(textarea)
    fireEvent.keyDown(textarea, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    fireEvent.keyDown(textarea, { key: 'Enter' })

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('这是一个 test', [], { agent: undefined, variant: undefined })
    })
  })

  it('does not send keydown events marked as IME composition', () => {
    const onSend = vi.fn()

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '正在输入' } })
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true })

    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps navigating multiline history entries with ArrowUp', async () => {
    messagesMock = [createHistoryMessage('first line\nsecond line'), createHistoryMessage('third line\nfourth line')]

    render(<InputBox paneId="pane-test" onSend={vi.fn()} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.keyDown(textarea, { key: 'ArrowUp' })

    await waitFor(() => {
      expect(textarea.value).toBe('third line\nfourth line')
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)
    })

    fireEvent.keyDown(textarea, { key: 'ArrowUp' })

    await waitFor(() => {
      expect(textarea.value).toBe('first line\nsecond line')
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)
    })
  })

  it('moves the caret to the end when navigating forward with ArrowDown', async () => {
    messagesMock = [createHistoryMessage('older line\nentry'), createHistoryMessage('newer line\nentry')]

    render(<InputBox paneId="pane-test" onSend={vi.fn()} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.keyDown(textarea, { key: 'ArrowUp' })
    await waitFor(() => {
      expect(textarea.value).toBe('newer line\nentry')
    })

    fireEvent.keyDown(textarea, { key: 'ArrowUp' })
    await waitFor(() => {
      expect(textarea.value).toBe('older line\nentry')
      expect(textarea.selectionStart).toBe(0)
    })

    fireEvent.keyDown(textarea, { key: 'ArrowDown' })

    await waitFor(() => {
      expect(textarea.value).toBe('newer line\nentry')
      expect(textarea.selectionStart).toBe('newer line\nentry'.length)
      expect(textarea.selectionEnd).toBe('newer line\nentry'.length)
    })
  })
})

describe('InputBox 撤回重编辑', () => {
  it('用户改动后,父组件仅因 attachments 引用变化重渲染,不应把改动覆盖回原消息', async () => {
    const { rerender } = render(
      <InputBox paneId="pane-test" onSend={vi.fn()} revertedText="original" revertedAttachments={[]} />,
    )
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.value).toBe('original'))

    fireEvent.change(textarea, { target: { value: 'edited' } })
    expect(textarea.value).toBe('edited')

    // 模拟撤销态被服务端快照重建:文本没变,但 attachments 是新的数组引用
    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} revertedText="original" revertedAttachments={[]} />)

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(textarea.value).toBe('edited')
  })

  it('撤销目标换成另一条消息时会回填新内容(redo)', async () => {
    const { rerender } = render(
      <InputBox
        paneId="pane-test"
        onSend={vi.fn()}
        revertedText="first"
        revertedMessageId="m1"
        revertedAttachments={[]}
      />,
    )
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.value).toBe('first'))

    rerender(
      <InputBox
        paneId="pane-test"
        onSend={vi.fn()}
        revertedText="second"
        revertedMessageId="m2"
        revertedAttachments={[]}
      />,
    )
    await waitFor(() => expect(textarea.value).toBe('second'))
  })
})

describe('InputBox 回前台补拉状态', () => {
  const refreshingText = () => i18n.t('chat:resumeRefreshing') as string
  const updatedText = () => i18n.t('chat:resumeUpdated') as string

  it('输入框为空时用状态顶替 placeholder', () => {
    const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} resumeStatus="refreshing" />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(textarea.placeholder).toBe(refreshingText())

    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} resumeStatus="updated" />)
    expect(textarea.placeholder).toBe(updatedText())

    // 状态清除后恢复常规 placeholder
    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} resumeStatus="idle" />)
    expect(textarea.placeholder).not.toBe(updatedText())
  })

  it('输入框非空时把状态放到第一行右侧,不再顶替 placeholder', () => {
    const { rerender } = render(<InputBox paneId="pane-test" onSend={vi.fn()} resumeStatus="refreshing" />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'draft' } })

    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} resumeStatus="refreshing" />)

    expect(textarea.placeholder).not.toBe(refreshingText())
    expect(screen.getByRole('status').textContent).toContain(refreshingText())
  })
})

describe('InputBox 上下文过重提示', () => {
  it('允许点击隐藏按钮收起提示', () => {
    const onDismiss = vi.fn()
    render(
      <InputBox
        paneId="pane-test"
        onSend={vi.fn()}
        heavyContent={{ label: '上下文已含 10.3 MB 图片', onDismiss }}
      />,
    )

    const dismissButton = screen.getByRole('button', {
      name: i18n.t('chat:inputActions.dismissHeavyContext') as string,
    })
    fireEvent.click(dismissButton)

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})

describe('InputBox 触摸端发送键', () => {
  it('触摸端：裸 Enter 不发送（用于换行），点发送按钮才发送', () => {
    inputCaps.preferTouchUi = true
    const onSend = vi.fn()

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'first line' } })

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(onSend).toHaveBeenCalledWith('first line', [], { agent: undefined, variant: undefined })
  })

  it('桌面端：保持 Enter 直接发送', () => {
    inputCaps.preferTouchUi = false
    const onSend = vi.fn()

    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'desktop prompt' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('desktop prompt', [], { agent: undefined, variant: undefined })
  })
})

describe('InputBox Alt+Enter 投递方式', () => {
  beforeEach(() => {
    inputCaps.preferTouchUi = false
    layoutStore.setQueueFollowupMessages(false)
  })

  afterEach(() => {
    layoutStore.setQueueFollowupMessages(false)
  })

  it('输入框有内容且默认设置为立即发送时，Alt+Enter 改用排队投递', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'follow up' } })
    fireEvent.keyDown(textarea, { key: 'Enter', altKey: true })

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('follow up', [], {
        agent: undefined,
        variant: undefined,
        deliveryMode: 'queue',
      })
    })
  })

  it('设置开启排队后，Alt+Enter 改用立即发送', async () => {
    layoutStore.setQueueFollowupMessages(true)
    const onSend = vi.fn().mockResolvedValue(true)
    render(<InputBox paneId="pane-test" onSend={onSend} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'send now' } })
    fireEvent.keyDown(textarea, { key: 'Enter', altKey: true })

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('send now', [], {
        agent: undefined,
        variant: undefined,
        deliveryMode: 'immediate',
      })
    })
  })

  it('输入框为空且存在排队消息时，Alt+Enter 触发立即发送队头', () => {
    const onSend = vi.fn()
    const onPromoteQueued = vi.fn()
    render(<InputBox paneId="pane-test" onSend={onSend} hasQueuedMessages onPromoteQueued={onPromoteQueued} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.keyDown(textarea, { key: 'Enter', altKey: true })

    expect(onPromoteQueued).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()
  })
})

describe('InputBox 引用来源', () => {
  it('插入带来源的引用块，并支持跳转原消息与移除引用', async () => {
    const onScrollToMessage = vi.fn()
    render(<InputBox paneId="pane-test" onSend={vi.fn()} onScrollToMessage={onScrollToMessage} />)

    act(() => {
      window.dispatchEvent(
        new CustomEvent('occ:quote-selection', {
          detail: {
            paneId: 'pane-test',
            text: '需要引用的内容',
            messageId: 'msg-1',
            role: 'assistant',
            prompt: '',
          },
        }),
      )
    })

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    const role = i18n.t('chat:quoteSource.roleAssistant')
    expect(textarea.value).toBe('> 需要引用的内容\n')

    const jumpButton = await screen.findByRole('button', { name: i18n.t('chat:quoteSource.jump') })
    expect(screen.getByText(i18n.t('chat:quoteSource.fromLabel').replace('{{role}}', role))).toBeTruthy()
    fireEvent.click(jumpButton)
    expect(onScrollToMessage).toHaveBeenCalledWith('msg-1')

    fireEvent.click(screen.getByRole('button', { name: i18n.t('chat:quoteSource.remove') }))
    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(screen.queryByRole('button', { name: i18n.t('chat:quoteSource.jump') })).toBeNull()
    })
  })

  it('只匹配当前 pane 的引用事件，并在重复引用时保留单条来源', async () => {
    render(<InputBox paneId="pane-test" onSend={vi.fn()} />)

    act(() => {
      window.dispatchEvent(
        new CustomEvent('occ:quote-selection', {
          detail: {
            paneId: 'other-pane',
            text: '别的分屏',
            messageId: 'msg-other',
            role: 'user',
            prompt: '',
          },
        }),
      )
    })
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(textarea.value).toBe('')

    act(() => {
      window.dispatchEvent(
        new CustomEvent('occ:quote-selection', {
          detail: { paneId: 'pane-test', text: '第一段', messageId: 'msg-1', role: 'assistant', prompt: '' },
        }),
      )
    })
    act(() => {
      window.dispatchEvent(
        new CustomEvent('occ:quote-selection', {
          detail: { paneId: 'pane-test', text: '第一段', messageId: 'msg-1', role: 'assistant', prompt: '' },
        }),
      )
    })

    const role = i18n.t('chat:quoteSource.roleAssistant')
    await waitFor(() => {
      expect(textarea.value).toBe('> 第一段\n\n> 第一段\n')
    })
    expect(screen.getByText(i18n.t('chat:quoteSource.fromLabel').replace('{{role}}', role))).toBeTruthy()
    expect(screen.getAllByRole('button', { name: i18n.t('chat:quoteSource.jump') })).toHaveLength(1)
  })
})

describe('InputBox mcode 推荐回复', () => {
  it('把建议显示为输入框内候选文字，按 Tab 填入并清除建议', async () => {
    promptSuggestionStore.clearAll()
    promptSuggestionStore.set('local::ses_1', {
      sessionID: 'ses_1',
      turnID: 'turn_1',
      messageID: 'msg_1',
      suggestion: '继续检查测试',
    })
    render(<InputBox paneId="pane-test" onSend={vi.fn()} sessionId="local::ses_1" />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(screen.getByTestId('composer-prompt-suggestion').textContent).toContain('继续检查测试')
    expect(textarea.placeholder).toBe('')

    fireEvent.keyDown(textarea, { key: 'Tab' })
    await waitFor(() => {
      expect(textarea.value).toBe('继续检查测试')
      expect(promptSuggestionStore.get('local::ses_1')).toBeNull()
      expect(screen.queryByTestId('composer-prompt-suggestion')).toBeNull()
    })
  })

  it('输入框已有内容或会话运行中时不显示候选文字', () => {
    promptSuggestionStore.clearAll()
    promptSuggestionStore.set('local::ses_2', {
      sessionID: 'ses_2',
      turnID: 'turn_2',
      messageID: 'msg_2',
      suggestion: '下一步',
    })
    const { rerender } = render(
      <InputBox paneId="pane-test" onSend={vi.fn()} sessionId="local::ses_2" isStreaming />,
    )
    expect(screen.queryByTestId('composer-prompt-suggestion')).toBeNull()

    rerender(<InputBox paneId="pane-test" onSend={vi.fn()} sessionId="local::ses_2" />)
    expect(screen.getByTestId('composer-prompt-suggestion')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '手动输入' } })
    expect(screen.queryByTestId('composer-prompt-suggestion')).toBeNull()
    promptSuggestionStore.clearAll()
  })
})

describe('InputBox 撤回事务草稿保护', () => {
  it('事务未结束时 revertedText 短暂变 undefined 不清空输入框草稿', async () => {
    editTransactionStore.reset()
    editTransactionStore.start('s1', {
      revertTxId: 'rtx_input',
      target: {
        messageId: 'u1',
        createdAt: 1,
        boundaryIndex: 0,
        hiddenMessageIds: ['u1'],
        history: [],
      },
    })
    const { rerender } = render(
      <InputBox
        paneId="pane-test"
        sessionId="s1"
        onSend={vi.fn()}
        revertedText="恢复内容"
        revertedMessageId="u1"
      />,
    )
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    expect(textarea.value).toBe('恢复内容')

    // 事务仍在进行时快照瞬断（revertedText -> undefined）：不得清空用户草稿
    rerender(<InputBox paneId="pane-test" sessionId="s1" onSend={vi.fn()} />)
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    expect(textarea.value).toBe('恢复内容')

    // 取消事务后恢复原行为：revertedText 缺失时可清空
    editTransactionStore.reset()
    rerender(<InputBox paneId="pane-test" sessionId="s1" onSend={vi.fn()} />)
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    expect(textarea.value).toBe('')
  })
})
