export interface ChatSearchSource {
  messageId: string
  text: string
}

export interface ChatSearchMatch {
  messageId: string
  start: number
  end: number
}

export const OPEN_CHAT_SEARCH_EVENT = 'occ:open-chat-search'

export function normalizeChatSearchQuery(query: string): string {
  return query.trim().toLowerCase()
}

export function findChatMatches(sources: readonly ChatSearchSource[], query: string): ChatSearchMatch[] {
  const needle = normalizeChatSearchQuery(query)
  if (!needle) return []
  const matches: ChatSearchMatch[] = []
  for (const source of sources) {
    if (!source.text) continue
    const haystack = source.text.toLowerCase()
    let from = 0
    while (from <= haystack.length - needle.length) {
      const index = haystack.indexOf(needle, from)
      if (index === -1) break
      matches.push({ messageId: source.messageId, start: index, end: index + needle.length })
      from = index + needle.length
    }
  }
  return matches
}

export function countOccurrencesBefore(matches: readonly ChatSearchMatch[], activeIndex: number): number {
  if (activeIndex <= 0) return 0
  const target = matches[activeIndex]
  if (!target) return 0
  let count = 0
  for (let i = 0; i < activeIndex; i++) {
    if (matches[i]?.messageId === target.messageId) count++
  }
  return count
}
