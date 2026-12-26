export const CHAT_PANE_ROOT_SELECTOR = '[data-chat-pane-root="true"]'
export const TERMINAL_SELECTOR = '.xterm'

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password', 'email'])

export interface TextSelectionSnapshot {
  text: string
  hasSelection: boolean
  editable: boolean
  editableElement: HTMLElement | null
  isTextField: boolean
  isTerminal: boolean
  readOnly: boolean
  insideChatPane: boolean
  range: Range | null
}

function isTextAreaElement(node: unknown): node is HTMLTextAreaElement {
  return typeof HTMLTextAreaElement !== 'undefined' && node instanceof HTMLTextAreaElement
}

function isInputElement(node: unknown): node is HTMLInputElement {
  return typeof HTMLInputElement !== 'undefined' && node instanceof HTMLInputElement
}

function isElementNode(node: unknown): node is Element {
  return typeof Element !== 'undefined' && node instanceof Element
}

export function isTextInputElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false
  if (isTextAreaElement(el)) return true
  return isInputElement(el) && TEXT_INPUT_TYPES.has(el.type)
}

export function isContentEditableElement(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false
  const attr = el.getAttribute('contenteditable')
  return attr === '' || attr === 'true' || attr === 'plaintext-only'
}

export function findEditableTarget(target: EventTarget | null): HTMLElement | null {
  let node: Element | null = null
  if (isElementNode(target)) {
    node = target
  } else if (typeof Node !== 'undefined' && target instanceof Node) {
    node = target.parentElement
  }
  while (node) {
    if (isTextInputElement(node) || isContentEditableElement(node)) return node
    node = node.parentElement
  }
  return null
}

export function isReadOnlyEditable(el: HTMLElement): boolean {
  if (isInputElement(el) || isTextAreaElement(el)) return el.readOnly || el.disabled
  return el.getAttribute('aria-readonly') === 'true' || Boolean(el.closest('[aria-disabled="true"]'))
}

export interface EditableSelection {
  text: string
  start: number
  end: number
}

export function getEditableSelection(el: HTMLElement): EditableSelection {
  if (isInputElement(el) || isTextAreaElement(el)) {
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? start
    if (end <= start) return { text: '', start, end: start }
    return { text: el.value.slice(start, end), start, end }
  }
  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return { text: '', start: 0, end: 0 }
  }
  const anchorInside = selection.anchorNode ? el.contains(selection.anchorNode) : false
  const focusInside = selection.focusNode ? el.contains(selection.focusNode) : false
  if (!anchorInside && !focusInside) return { text: '', start: 0, end: 0 }
  return { text: selection.toString(), start: 0, end: 0 }
}

export function captureTextSelection(target: EventTarget | null): TextSelectionSnapshot {
  let targetElement: Element | null = null
  if (isElementNode(target)) {
    targetElement = target
  } else if (typeof Node !== 'undefined' && target instanceof Node) {
    targetElement = target.parentElement
  }
  if (!targetElement && typeof document !== 'undefined' && document.activeElement instanceof Element) {
    targetElement = document.activeElement
  }

  const isTerminal = Boolean(targetElement?.closest(TERMINAL_SELECTOR))
  if (isTerminal) {
    return {
      text: '',
      hasSelection: false,
      editable: false,
      editableElement: null,
      isTextField: false,
      isTerminal: true,
      readOnly: false,
      insideChatPane: Boolean(targetElement?.closest(CHAT_PANE_ROOT_SELECTOR)),
      range: null,
    }
  }

  const editableElement = findEditableTarget(targetElement)
  if (editableElement) {
    const selection = getEditableSelection(editableElement)
    const contentEditable = isContentEditableElement(editableElement)
    const docSelection = contentEditable && typeof window !== 'undefined' ? window.getSelection() : null
    const range =
      contentEditable && docSelection && docSelection.rangeCount > 0 ? docSelection.getRangeAt(0) : null
    return {
      text: selection.text,
      hasSelection: selection.text.length > 0,
      editable: true,
      editableElement,
      isTextField: isTextInputElement(editableElement),
      isTerminal: false,
      readOnly: isReadOnlyEditable(editableElement),
      insideChatPane: Boolean(editableElement.closest(CHAT_PANE_ROOT_SELECTOR)),
      range,
    }
  }

  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  const range = selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const text = range && selection ? selection.toString() : ''
  const selectionNode = range?.commonAncestorContainer ?? null
  const selectionElement = isElementNode(selectionNode)
    ? selectionNode
    : selectionNode && typeof Node !== 'undefined' && selectionNode instanceof Node
      ? selectionNode.parentElement
      : null
  const contextElement = selectionElement ?? targetElement
  return {
    text,
    hasSelection: text.length > 0,
    editable: false,
    editableElement: null,
    isTextField: false,
    isTerminal: false,
    readOnly: false,
    insideChatPane: Boolean(contextElement?.closest(CHAT_PANE_ROOT_SELECTOR)),
    range,
  }
}

export function captureActiveTextSelection(): TextSelectionSnapshot {
  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  const range = selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const selectionNode = range?.commonAncestorContainer ?? null
  const selectionElement = isElementNode(selectionNode)
    ? selectionNode
    : selectionNode && typeof Node !== 'undefined' && selectionNode instanceof Node
      ? selectionNode.parentElement
      : null
  if (selectionElement) return captureTextSelection(selectionElement)
  const active = typeof document !== 'undefined' && document.activeElement instanceof Element ? document.activeElement : null
  return captureTextSelection(active)
}
