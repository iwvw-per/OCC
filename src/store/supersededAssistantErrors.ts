import type { Message } from '../types/message'
import { isAbortedMessage } from '../types/message'

function isSyntheticOnlyAssistant(message: Message): boolean {
  if (message.info.role !== 'assistant' || message.content.length === 0) return false
  return message.content.every(part => part.type === 'text' && part.synthetic === true)
}

function isFailedAssistant(message: Message): boolean {
  if (message.info.role !== 'assistant') return false
  return message.info.error != null && !isAbortedMessage(message.info)
}

export function dropSupersededFailedAssistants(messages: Message[]): Message[] {
  if (messages.length === 0) return messages
  const dropIndexes = new Set<number>()
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (!isFailedAssistant(message)) continue
    for (let j = i + 1; j < messages.length; j++) {
      const later = messages[j]
      if (later.info.role === 'user') break
      if (later.info.role !== 'assistant') continue
      if (isSyntheticOnlyAssistant(later)) continue
      dropIndexes.add(i)
      break
    }
  }
  if (dropIndexes.size === 0) return messages
  return messages.filter((_, index) => !dropIndexes.has(index))
}