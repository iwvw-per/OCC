// ============================================
// promptSuggestionStore — mcode 下一轮输入建议
// ============================================
//
// mcode 在一轮结束后通过全局事件 `turn.prompt_suggestion.generated` 推送一条
// 建议输入。这里按会话缓存最近一条建议，供输入区展示可点击的建议 chip；
// 用户发送新消息/点击填入/关闭后清理，避免旧建议一直挂着。

import { useSyncExternalStore } from 'react'

export interface PromptSuggestion {
  sessionID: string
  turnID: string
  messageID: string
  suggestion: string
  promptVersion?: string
  model?: string
  elapsedMs?: number
  receivedAt: number
}

const listeners = new Set<() => void>()
const suggestions = new Map<string, PromptSuggestion>()

function emit(): void {
  for (const listener of listeners) listener()
}

export const promptSuggestionStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  get(sessionKey: string | null | undefined): PromptSuggestion | null {
    if (!sessionKey) return null
    return suggestions.get(sessionKey) ?? null
  },
  set(sessionKey: string, suggestion: Omit<PromptSuggestion, 'receivedAt'> & { receivedAt?: number }): void {
    if (!sessionKey || !suggestion.suggestion.trim()) return
    const prev = suggestions.get(sessionKey)
    const next: PromptSuggestion = {
      ...suggestion,
      receivedAt: suggestion.receivedAt ?? Date.now(),
    }
    if (
      prev &&
      prev.turnID === next.turnID &&
      prev.messageID === next.messageID &&
      prev.suggestion === next.suggestion
    ) {
      return
    }
    suggestions.set(sessionKey, next)
    emit()
  },
  clear(sessionKey: string | null | undefined): void {
    if (!sessionKey) return
    if (!suggestions.delete(sessionKey)) return
    emit()
  },
  clearAll(): void {
    if (suggestions.size === 0) return
    suggestions.clear()
    emit()
  },
}

export function usePromptSuggestion(sessionKey: string | null | undefined): PromptSuggestion | null {
  return useSyncExternalStore(
    promptSuggestionStore.subscribe,
    () => promptSuggestionStore.get(sessionKey),
    () => promptSuggestionStore.get(sessionKey),
  )
}
