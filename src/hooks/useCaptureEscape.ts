// ============================================
// useCaptureEscape — 用 Esc 关闭覆盖主区的承载页
// ============================================
//
// 为什么不用普通的 window 冒泡监听:
// 全局快捷键层(useGlobalKeybindings)把 Escape 绑成了 cancelMessage,并在
// **document 的捕获阶段**处理它、随后 stopPropagation。承载页挂在 window 冒泡
// 阶段时根本收不到 Escape(用户表现为「按 Esc 没反应」)。
//
// 这里改挂 window 的**捕获阶段**:它早于 document 捕获,
// 关闭页面的同时 stopPropagation,顺带挡住误触发的「取消消息」。
//
// 若页面内部还开着下拉/菜单/模态框,先把这一下 Esc 让给它们
// (Selector 覆盖 Radix Select 的 listbox、DropdownMenu/ContextMenu 的 menu、
//  Dialog 的 aria-modal、Popover 的 data-state=open)。

import { useEffect } from 'react'

const INNER_OVERLAY_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  '[role="dialog"][data-state="open"]',
  '[role="listbox"]',
  '[role="menu"]',
].join(', ')

export function useCaptureEscape(active: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!active) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector(INNER_OVERLAY_SELECTOR)) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }

    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [active, onClose])
}