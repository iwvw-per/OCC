export type QuoteRole = 'user' | 'assistant'

export interface QuoteSourceItem {
  id: string
  messageId: string
  role: QuoteRole | null
  preview: string
  insertedText: string
}

export function buildQuoteInsertion(text: string, prompt?: string): { block: string; insertedText: string } {
  const quoted = text
    .trim()
    .split(/\r?\n/)
    .map(line => (line.trim().length > 0 ? `> ${line}` : '>'))
    .join('\n')
  const trimmedPrompt = prompt?.trim()
  const block = trimmedPrompt ? `${quoted}\n\n${trimmedPrompt}` : quoted
  return { block, insertedText: `${block}\n` }
}

export function appendQuoteText(previous: string, insertedText: string): string {
  const base = previous.replace(/\n+$/, '')
  if (!base.trim()) return insertedText
  return `${base}\n\n${insertedText}`
}

export function removeQuoteText(current: string, insertedText: string): string {
  const index = current.indexOf(insertedText)
  if (index < 0) return current
  const before = current.slice(0, index).replace(/\n+$/, '')
  const after = current.slice(index + insertedText.length).replace(/^\n+/, '')
  if (!before) return after
  if (!after) return before
  return `${before}\n\n${after}`
}

export function quotePreview(text: string): string {
  const firstLine = text.trim().split(/\r?\n/).find(line => line.trim().length > 0) ?? ''
  return firstLine.replace(/\s+/g, ' ').trim().slice(0, 120)
}

export function pruneQuoteSources<T extends { insertedText: string }>(sources: T[], text: string): T[] {
  if (sources.length === 0) return sources
  const next = sources.filter(item => text.includes(item.insertedText))
  return next.length === sources.length ? sources : next
}
