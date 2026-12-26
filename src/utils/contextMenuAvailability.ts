import type { TextSelectionSnapshot } from './textSelection'

export interface ContextMenuAvailability {
  cut: boolean
  copy: boolean
  paste: boolean
  selectAll: boolean
  searchInChat: boolean
  quoteSelection: boolean
  copyLink: boolean
  hasAny: boolean
}

export function getContextMenuAvailability(
  snapshot: TextSelectionSnapshot,
  linkHref: string | null,
): ContextMenuAvailability {
  const hasSelection = snapshot.hasSelection && snapshot.text.length > 0
  const hasLink = Boolean(linkHref)
  if (snapshot.isTerminal) {
    return {
      cut: false,
      copy: true,
      paste: true,
      selectAll: false,
      searchInChat: false,
      quoteSelection: false,
      copyLink: hasLink,
      hasAny: true,
    }
  }
  if (snapshot.editable) {
    const cut = hasSelection && !snapshot.readOnly
    const copy = hasSelection
    const paste = !snapshot.readOnly
    const selectAll = true
    const searchInChat = hasSelection && snapshot.insideChatPane
    const quoteSelection = hasSelection && snapshot.insideChatPane
    const copyLink = hasLink
    return {
      cut,
      copy,
      paste,
      selectAll,
      searchInChat,
      quoteSelection,
      copyLink,
      hasAny: cut || copy || paste || selectAll || searchInChat || quoteSelection || copyLink,
    }
  }
  const copy = hasSelection
  const searchInChat = hasSelection && snapshot.insideChatPane
  const quoteSelection = hasSelection && snapshot.insideChatPane
  const copyLink = hasLink
  return {
    cut: false,
    copy,
    paste: false,
    selectAll: false,
    searchInChat,
    quoteSelection,
    copyLink,
    hasAny: copy || searchInChat || quoteSelection || copyLink,
  }
}
