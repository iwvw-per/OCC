// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { captureActiveTextSelection, captureTextSelection, findEditableTarget, isTextInputElement } from './textSelection'

function selectNodeContents(node: Node): Range {
  const range = document.createRange()
  range.selectNodeContents(node)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  return range
}

describe('textSelection', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    document.body.innerHTML = ''
  })

  it('detects editable targets including input, textarea and contenteditable', () => {
    const input = document.createElement('input')
    input.type = 'text'
    const textarea = document.createElement('textarea')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const child = document.createElement('span')
    editable.appendChild(child)
    document.body.append(input, textarea, editable)

    expect(isTextInputElement(input)).toBe(true)
    expect(findEditableTarget(input)).toBe(input)
    expect(findEditableTarget(textarea)).toBe(textarea)
    expect(findEditableTarget(child)).toBe(editable)
  })

  it('captures text field selection and readonly state', () => {
    const input = document.createElement('input')
    input.type = 'text'
    input.value = 'hello world'
    input.setSelectionRange(0, 5)
    document.body.appendChild(input)

    const snapshot = captureTextSelection(input)

    expect(snapshot.text).toBe('hello')
    expect(snapshot.hasSelection).toBe(true)
    expect(snapshot.editable).toBe(true)
    expect(snapshot.isTextField).toBe(true)
    expect(snapshot.readOnly).toBe(false)

    input.readOnly = true
    expect(captureTextSelection(input).readOnly).toBe(true)
  })

  it('captures document selection inside a chat pane', () => {
    const pane = document.createElement('div')
    pane.setAttribute('data-chat-pane-root', 'true')
    const paragraph = document.createElement('p')
    paragraph.textContent = 'alpha beta gamma'
    pane.appendChild(paragraph)
    document.body.appendChild(pane)

    selectNodeContents(paragraph)
    const snapshot = captureTextSelection(paragraph)

    expect(snapshot.text).toBe('alpha beta gamma')
    expect(snapshot.hasSelection).toBe(true)
    expect(snapshot.editable).toBe(false)
    expect(snapshot.insideChatPane).toBe(true)
    expect(snapshot.range).not.toBeNull()
  })

  it('captures contenteditable selection with range', () => {
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    editable.textContent = 'editable text'
    document.body.appendChild(editable)

    selectNodeContents(editable)
    const snapshot = captureTextSelection(editable)

    expect(snapshot.editable).toBe(true)
    expect(snapshot.isTextField).toBe(false)
    expect(snapshot.text).toBe('editable text')
    expect(snapshot.range).not.toBeNull()
  })

  it('marks terminal targets separately', () => {
    const terminal = document.createElement('div')
    terminal.className = 'xterm'
    const child = document.createElement('div')
    terminal.appendChild(child)
    document.body.appendChild(terminal)

    const snapshot = captureTextSelection(child)

    expect(snapshot.isTerminal).toBe(true)
    expect(snapshot.editable).toBe(false)
  })

  it('captures the active selection', () => {
    const input = document.createElement('textarea')
    input.value = 'abcdef'
    document.body.appendChild(input)
    input.focus()
    input.setSelectionRange(1, 4)

    const snapshot = captureActiveTextSelection()
    expect(snapshot.text).toBe('bcd')
    expect(snapshot.editable).toBe(true)
  })

  it('prefers document selection over a still-focused text field', () => {
    const input = document.createElement('textarea')
    input.value = 'abcdef'
    const paragraph = document.createElement('p')
    paragraph.textContent = 'paragraph text'
    document.body.append(input, paragraph)
    input.focus()
    input.setSelectionRange(0, 3)
    selectNodeContents(paragraph)

    const snapshot = captureActiveTextSelection()
    expect(snapshot.text).toBe('paragraph text')
    expect(snapshot.editable).toBe(false)
  })
})
