// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cutSelectionInEditable,
  pasteTextIntoEditable,
  replaceTextSelectionInField,
  selectAllInEditable,
} from './editableActions'

function mockClipboard() {
  const writeText = vi.fn(async () => {})
  const readText = vi.fn(async () => '')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText, readText },
  })
  return { writeText, readText }
}

describe('editableActions', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('replaces the selected range in a text field and dispatches input', () => {
    const input = document.createElement('input')
    input.value = 'hello world'
    input.setSelectionRange(6, 11)
    document.body.appendChild(input)
    const onInput = vi.fn()
    input.addEventListener('input', onInput)

    replaceTextSelectionInField(input, 'OCC')

    expect(input.value).toBe('hello OCC')
    expect(input.selectionStart).toBe(9)
    expect(input.selectionEnd).toBe(9)
    expect(onInput).toHaveBeenCalledTimes(1)
  })

  it('cuts selected text from an editable field into the clipboard', async () => {
    const { writeText } = mockClipboard()
    const textarea = document.createElement('textarea')
    textarea.value = 'hello world'
    textarea.setSelectionRange(0, 5)
    document.body.appendChild(textarea)

    await expect(cutSelectionInEditable(textarea)).resolves.toBe(true)

    expect(writeText).toHaveBeenCalledWith('hello')
    expect(textarea.value).toBe(' world')
    expect(textarea.selectionStart).toBe(0)
  })

  it('does not cut readonly fields', async () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'locked'
    textarea.readOnly = true
    textarea.setSelectionRange(0, 3)
    document.body.appendChild(textarea)

    await expect(cutSelectionInEditable(textarea)).resolves.toBe(false)
    expect(textarea.value).toBe('locked')
  })

  it('pastes text at the current selection in a text field', () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'hello world'
    textarea.setSelectionRange(6, 11)
    document.body.appendChild(textarea)

    expect(pasteTextIntoEditable(textarea, 'OCC')).toBe(true)
    expect(textarea.value).toBe('hello OCC')
    expect(textarea.selectionStart).toBe(9)
  })

  it('pastes text into a contenteditable element', () => {
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    editable.textContent = 'abc'
    document.body.appendChild(editable)
    const execCommand = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })

    expect(pasteTextIntoEditable(editable, 'X')).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'X')
  })

  it('selects all text in a text field', () => {
    const input = document.createElement('input')
    input.value = 'select me'
    document.body.appendChild(input)

    expect(selectAllInEditable(input)).toBe(true)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(9)
  })
})
