const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi

function hasUnbalancedTrailingPair(url: string, open: string, close: string): boolean {
  const opens = url.split(open).length - 1
  const closes = url.split(close).length - 1
  return closes > opens
}

export function trimUrlTrailingPunctuation(candidate: string): string {
  let url = candidate
  while (url.length > 0) {
    const last = url[url.length - 1]
    if ('.,;:!?\'"`'.includes(last)) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ')' && hasUnbalancedTrailingPair(url, '(', ')')) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ']' && hasUnbalancedTrailingPair(url, '[', ']')) {
      url = url.slice(0, -1)
      continue
    }
    break
  }
  return url
}

export function extractUrlAtOffset(text: string, offset: number): string | null {
  if (!text) return null
  const clamped = Math.max(0, Math.min(offset, text.length))
  URL_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_PATTERN.exec(text))) {
    const start = match.index
    const url = trimUrlTrailingPunctuation(match[0])
    const end = start + url.length
    if (url && clamped >= start && clamped <= end) return url
    if (match[0].length === 0) URL_PATTERN.lastIndex++
  }
  return null
}

interface CaretPositionLike {
  offsetNode: Node
  offset: number
}

interface CaretPointDocument {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionLike | null
  caretRangeFromPoint?: (x: number, y: number) => Range | null
}

export function resolveUrlAtPoint(x: number, y: number): string | null {
  if (typeof document === 'undefined') return null
  const doc = document as unknown as CaretPointDocument
  let node: Node | null = null
  let offset = 0
  if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(x, y)
    if (position) {
      node = position.offsetNode
      offset = position.offset
    }
  } else if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y)
    if (range) {
      node = range.startContainer
      offset = range.startOffset
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null
  return extractUrlAtOffset(node.textContent ?? '', offset)
}
