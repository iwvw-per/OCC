// ============================================
// useSlashTrigger — 输入框 / 斜杠命令的触发态与选中逻辑
//
// 从 InputBox.tsx 抽出。与 mention 同构：维护「是否打开 + 查询词 + 触发位」，
// 选中时替换整段 `/query` 并落一个 command 附件（输入框据此渲染命令胶囊）。
// ============================================

import { useCallback, useState, type MutableRefObject } from 'react'
import { reconcileAttachmentTextRanges } from './inputUtils'
import type { Attachment } from '../../attachment'
import type { Command } from '../../../api/command'

export interface UseSlashTriggerOptions {
  text: string
  setText: (value: string) => void
  setAttachments: (updater: (prev: Attachment[]) => Attachment[]) => void
  textareaRef: MutableRefObject<HTMLTextAreaElement | null>
  /**
   * 打开/关闭菜单时是否把焦点交回输入框。
   * 桌面端依赖焦点接收方向键与 Enter；触摸端保持 false，避免点击加号或
   * 选择「上传附件」时主动唤起软键盘。
   */
  autoFocusInput?: boolean
  /** 前端命令（如 /new）：不走消息流，直接执行 */
  onCommand?: (command: string) => Promise<boolean> | boolean
  submitCommandOptimistically: (command: string) => void
}

export interface UseSlashTriggerResult {
  open: boolean
  query: string
  startIndex: number
  setOpen: (open: boolean) => void
  updateQuery: (nextQuery: string, nextStartIndex?: number) => void
  openMenu: () => void
  select: (command: Command) => void
  close: () => void
}

export function useSlashTrigger({
  text,
  setText,
  setAttachments,
  textareaRef,
  autoFocusInput = true,
  onCommand,
  submitCommandOptimistically,
}: UseSlashTriggerOptions): UseSlashTriggerResult {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [startIndex, setStartIndex] = useState(-1)

  const updateQuery = useCallback((nextQuery: string, nextStartIndex?: number) => {
    setQuery(nextQuery)
    if (nextStartIndex !== undefined) setStartIndex(nextStartIndex)
  }, [])

  const select = useCallback(
    (command: Command) => {
      // 前端命令：不插入文本，直接执行
      if (command.source === 'frontend') {
        if (!onCommand) return
        setOpen(false)
        submitCommandOptimistically(`/${command.name}`)
        requestAnimationFrame(() => textareaRef.current?.focus())
        return
      }

      const commandText = `/${command.name}`
      // 通过加号菜单打开时没有 `/query` 触发位：命令插到文本最前面，
      // 已有内容整体作为命令参数保留，避免吞掉首字符。
      const effectiveStart = startIndex >= 0 ? startIndex : 0
      const beforeSlash = text.slice(0, effectiveStart)
      const afterQuery = startIndex >= 0 ? text.slice(startIndex + 1 + query.length) : text
      const newText = `${beforeSlash}${commandText} ${afterQuery}`

      const attachment: Attachment = {
        id: crypto.randomUUID(),
        type: 'command',
        displayName: command.name,
        commandName: command.name,
        textRange: {
          value: commandText,
          start: effectiveStart,
          end: effectiveStart + commandText.length,
        },
      }

      setText(newText)
      setAttachments(prev => [...reconcileAttachmentTextRanges(prev, newText), attachment])
      setOpen(false)

      // 光标移到命令后
      requestAnimationFrame(() => {
        const node = textareaRef.current
        if (!node) return
        const cursor = effectiveStart + commandText.length + 1
        node.setSelectionRange(cursor, cursor)
        node.focus()
      })
    },
    [onCommand, query.length, setAttachments, setText, startIndex, submitCommandOptimistically, text, textareaRef],
  )

  const openMenu = useCallback(() => {
    setQuery('')
    setStartIndex(-1)
    setOpen(true)
    if (!autoFocusInput) return
    // 加号入口不会自动聚焦输入框；不聚焦时键盘导航收不到事件，且 Enter 会再次触发加号按钮把菜单关掉。
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [autoFocusInput, textareaRef])

  const close = useCallback(() => {
    setOpen(false)
    if (autoFocusInput) textareaRef.current?.focus()
  }, [autoFocusInput, textareaRef])

  return { open, query, startIndex, setOpen, updateQuery, openMenu, select, close }
}
