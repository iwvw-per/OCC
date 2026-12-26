import type { Message } from '../types/message'
import { getMessageText } from '../types/message'
import { saveData } from './downloadUtils'

function sanitizeFileName(name: string): string {
  let sanitized = ''
  for (const char of name) {
    const code = char.charCodeAt(0)
    sanitized += code < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char
  }
  return sanitized.trim() || 'messages'
}

export function buildSelectedMessagesMarkdown(messages: Message[], selectedIds: readonly string[]): string {
  const idSet = new Set(selectedIds)
  const lines: string[] = []
  for (const message of messages) {
    if (!idSet.has(message.info.id)) continue
    const role = message.info.role === 'user' ? 'User' : 'Assistant'
    const text = getMessageText(message).trim()
    lines.push(`### ${role}`, '')
    if (text) lines.push(text, '')
    const attachments =
      message.info.role === 'user' ? (message.info.attachments ?? []) : []
    for (const attachment of attachments) {
      lines.push(`> Attachment: ${attachment.displayName || attachment.url}`, '')
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function saveSelectedMessagesMarkdown(
  messages: Message[],
  selectedIds: readonly string[],
  baseName = 'messages',
): number {
  const markdown = buildSelectedMessagesMarkdown(messages, selectedIds)
  if (!markdown) return 0
  const fileName = `${sanitizeFileName(baseName)}.md`
  saveData(new TextEncoder().encode(markdown), fileName, 'text/markdown;charset=utf-8')
  return selectedIds.length
}
