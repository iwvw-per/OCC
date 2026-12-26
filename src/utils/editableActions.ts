import { copyTextToClipboard } from './clipboard'
import {
  getEditableSelection,
  isReadOnlyEditable,
  isTextInputElement,
  TERMINAL_SELECTOR,
} from './textSelection'

function dispatchInputEvent(el: HTMLElement, text: string): void {
  if (typeof InputEvent === 'function') {
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
    return
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) {
    setter.call(el, value)
  } else {
    el.value = value
  }
}

export function replaceTextSelectionInField(
  el: HTMLInputElement | HTMLTextAreaElement,
  text: string,
): void {
  const start = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? start
  const next = el.value.slice(0, start) + text + el.value.slice(end)
  setNativeValue(el, next)
  const caret = start + text.length
  el.setSelectionRange(caret, caret)
  dispatchInputEvent(el, text)
}

export function restoreRange(range: Range | null): void {
  if (!range || typeof window === 'undefined') return
  const selection = window.getSelection()
  if (!selection) return
  selection.removeAllRanges()
  selection.addRange(range.cloneRange())
}

export async function cutSelectionInEditable(el: HTMLElement, range: Range | null = null): Promise<boolean> {
  if (isReadOnlyEditable(el)) return false
  if (isTextInputElement(el)) {
    const selection = getEditableSelection(el)
    if (!selection.text) return false
    await copyTextToClipboard(selection.text)
    el.focus({ preventScroll: true })
    replaceTextSelectionInField(el, '')
    return true
  }
  el.focus({ preventScroll: true })
  restoreRange(range)
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return false
  const text = selection.toString()
  if (!text) return false
  const copied = typeof document.execCommand === 'function' && document.execCommand('cut')
  if (!copied) {
    await copyTextToClipboard(text)
    document.execCommand('delete')
  }
  return true
}

export function pasteTextIntoEditable(el: HTMLElement, text: string, range: Range | null = null): boolean {
  if (!text || isReadOnlyEditable(el)) return false
  if (isTextInputElement(el)) {
    el.focus({ preventScroll: true })
    replaceTextSelectionInField(el, text)
    return true
  }
  el.focus({ preventScroll: true })
  restoreRange(range)
  const inserted = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)
  if (inserted) return true
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return false
  const currentRange = selection.getRangeAt(0)
  currentRange.deleteContents()
  const textNode = document.createTextNode(text)
  currentRange.insertNode(textNode)
  currentRange.setStartAfter(textNode)
  currentRange.collapse(true)
  selection.removeAllRanges()
  selection.addRange(currentRange)
  dispatchInputEvent(el, text)
  return true
}

export function selectAllInEditable(el: HTMLElement): boolean {
  el.focus({ preventScroll: true })
  if (isTextInputElement(el)) {
    el.select()
    return true
  }
  const selection = window.getSelection()
  if (!selection) return false
  const range = document.createRange()
  range.selectNodeContents(el)
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}

function findTerminalTextarea(target: Element | null): HTMLTextAreaElement | null {
  const root = target?.closest(TERMINAL_SELECTOR) ?? null
  return root?.querySelector<HTMLTextAreaElement>('textarea') ?? null
}

export function copySelectionInTerminal(target: Element | null): boolean {
  const textarea = findTerminalTextarea(target)
  if (!textarea) return false
  textarea.focus({ preventScroll: true })
  return typeof document.execCommand === 'function' && document.execCommand('copy')
}

export function pasteTextIntoTerminal(target: Element | null, text: string): boolean {
  const textarea = findTerminalTextarea(target)
  if (!textarea || !text) return false
  textarea.focus({ preventScroll: true })
  try {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', text)
    const event = new ClipboardEvent('paste', {
      clipboardData: dataTransfer,
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(event)
    return true
  } catch {
    return false
  }
}
