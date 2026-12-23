import { inputDraftStore } from '../store/inputDraftStore'

export const INSERT_DRAFT_EVENT = 'occ:insert-draft'

export interface InsertDraftEventDetail {
  sessionId: string
  text: string
}

export function formatQuoteForMainChat(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  const quoted = trimmed
    .split(/\r?\n/)
    .map(line => `> ${line}`)
    .join('\n')
  return `${quoted}\n\n`
}

export function insertTextIntoMainSession(parentSessionId: string, rawText: string): boolean {
  const formatted = formatQuoteForMainChat(rawText)
  if (!formatted) return false

  const existing = inputDraftStore.load(parentSessionId)
  const prevText = existing?.text ?? ''
  const separator = prevText && !prevText.endsWith('\n') ? '\n\n' : ''
  inputDraftStore.save(parentSessionId, {
    text: `${prevText}${separator}${formatted}`,
    attachments: existing?.attachments ?? [],
  })

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<InsertDraftEventDetail>(INSERT_DRAFT_EVENT, {
        detail: { sessionId: parentSessionId, text: formatted },
      }),
    )
  }

  return true
}
