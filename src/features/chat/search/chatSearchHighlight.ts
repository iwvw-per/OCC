import { normalizeChatSearchQuery } from './chatSearch'

export const CHAT_SEARCH_HIGHLIGHT_NAME = 'chat-search'
export const CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME = 'chat-search-current'

type HighlightCtor = new (...ranges: Range[]) => unknown
type HighlightRegistry = Map<string, unknown>

function getHighlightRegistry(): HighlightRegistry | null {
  if (typeof CSS === 'undefined') return null
  const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights
  return registry ?? null
}

function getHighlightCtor(): HighlightCtor | null {
  const ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight
  return typeof ctor === 'function' ? ctor : null
}

export function isChatSearchHighlightSupported(): boolean {
  return getHighlightRegistry() !== null && getHighlightCtor() !== null
}

function visitTextOccurrences(
  root: Node,
  needle: string,
  visit: (range: Range, index: number) => boolean | void,
): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let index = 0
  let node = walker.nextNode()
  while (node) {
    const parentElement = (node as Text).parentElement
    if (parentElement?.closest('button, [role="button"], [aria-hidden="true"]')) {
      node = walker.nextNode()
      continue
    }
    const text = node.nodeValue ?? ''
    const haystack = text.toLowerCase()
    let from = 0
    while (from <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, from)
      if (found === -1) break
      const range = document.createRange()
      range.setStart(node, found)
      range.setEnd(node, found + needle.length)
      if (visit(range, index) === false) return
      index++
      from = found + needle.length
    }
    node = walker.nextNode()
  }
}

export function findOccurrenceRangeInElement(
  root: ParentNode,
  query: string,
  occurrenceIndex: number,
): Range | null {
  const needle = normalizeChatSearchQuery(query)
  if (!needle || occurrenceIndex < 0) return null
  let result: Range | null = null
  visitTextOccurrences(root as unknown as Node, needle, (range, index) => {
    if (index === occurrenceIndex) {
      result = range
      return false
    }
    return undefined
  })
  return result
}

export function collectChatSearchRanges(
  root: ParentNode,
  query: string,
  matchedMessageIds: ReadonlySet<string>,
): Map<string, Range[]> {
  const needle = normalizeChatSearchQuery(query)
  const result = new Map<string, Range[]>()
  if (!needle || matchedMessageIds.size === 0) return result
  const messageRoots = root.querySelectorAll<HTMLElement>('[data-message-id]')
  messageRoots.forEach(messageRoot => {
    const messageId = messageRoot.getAttribute('data-message-id')
    if (!messageId || !matchedMessageIds.has(messageId)) return
    const ranges: Range[] = []
    visitTextOccurrences(messageRoot, needle, range => {
      ranges.push(range)
    })
    if (ranges.length > 0) result.set(messageId, ranges)
  })
  return result
}

export function clearChatSearchHighlights(): void {
  const registry = getHighlightRegistry()
  if (!registry) return
  registry.delete(CHAT_SEARCH_HIGHLIGHT_NAME)
  registry.delete(CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME)
}

export function applyChatSearchHighlights(
  scrollRoot: ParentNode,
  query: string,
  matchedMessageIds: ReadonlySet<string>,
  activeMessageId: string | null,
  activeOccurrenceIndex: number,
): Range | null {
  const registry = getHighlightRegistry()
  const HighlightCtor = getHighlightCtor()
  if (!registry || !HighlightCtor) return null
  const rangesByMessage = collectChatSearchRanges(scrollRoot, query, matchedMessageIds)
  const allRanges: Range[] = []
  rangesByMessage.forEach(ranges => {
    allRanges.push(...ranges)
  })
  if (allRanges.length === 0) {
    clearChatSearchHighlights()
    return null
  }
  registry.set(CHAT_SEARCH_HIGHLIGHT_NAME, new HighlightCtor(...allRanges))
  let activeRange: Range | null = null
  if (activeMessageId) {
    const messageRanges = rangesByMessage.get(activeMessageId)
    if (messageRanges && messageRanges.length > 0) {
      const index = Math.min(Math.max(activeOccurrenceIndex, 0), messageRanges.length - 1)
      activeRange = messageRanges[index] ?? null
    }
  }
  if (activeRange) {
    registry.set(CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME, new HighlightCtor(activeRange))
  } else {
    registry.delete(CHAT_SEARCH_CURRENT_HIGHLIGHT_NAME)
  }
  return activeRange
}
