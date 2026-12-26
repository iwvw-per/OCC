// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { textSelectionStore } from './textSelectionStore'

describe('textSelectionStore', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    document.body.innerHTML = ''
  })

  it('tracks document selection in a chat pane and resets on detach', () => {
    const detach = textSelectionStore.attach()
    const pane = document.createElement('div')
    pane.setAttribute('data-chat-pane-root', 'true')
    pane.textContent = 'hello selection'
    document.body.appendChild(pane)

    const range = document.createRange()
    range.selectNodeContents(pane)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    textSelectionStore.refresh()
    expect(textSelectionStore.getSnapshot()).toMatchObject({
      text: 'hello selection',
      hasSelection: true,
      editable: false,
      insideChatPane: true,
    })

    detach()
    expect(textSelectionStore.getSnapshot().hasSelection).toBe(false)
  })

  it('tracks text field selection', () => {
    const detach = textSelectionStore.attach()
    const input = document.createElement('textarea')
    input.value = 'abcdef'
    document.body.appendChild(input)
    input.focus()
    input.setSelectionRange(0, 3)

    textSelectionStore.refresh()
    expect(textSelectionStore.getSnapshot()).toMatchObject({
      text: 'abc',
      hasSelection: true,
      editable: true,
      readOnly: false,
    })

    detach()
  })
})
