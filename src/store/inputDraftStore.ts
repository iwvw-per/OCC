import type { Attachment } from '../features/attachment'

// ============================================
// inputDraftStore - 按会话分桶的输入草稿
//
// 解决「预输入内容被切换会话/新建会话带过去」的问题：
// - 每个会话的草稿独立存储（Map<sessionId, { text, attachments }>）
// - 切回某会话时恢复该会话自己的草稿
// - 新建会话没有桶 → 输入框为空
// - 发送成功后清空对应桶，避免切回来又显示已发送内容
// 纯内存存储：同一应用会话内跨切换保留即可，不跨重启持久化
// （attachments 含 File/Blob 无法安全序列化进 localStorage）。
// ============================================

export interface InputDraft {
  text: string
  attachments: Attachment[]
}

export interface PromptHistoryEntry {
  text: string
  sessionId: string
  at: number
}

export interface PromptStashEntry {
  id: string
  text: string
  sessionId: string
  at: number
}

const PROMPT_HISTORY_KEY = 'occ.prompt-history.v1'
const PROMPT_STASH_KEY = 'occ.prompt-stash.v1'
const PROMPT_HISTORY_MAX = 200
const PROMPT_STASH_MAX = 50

class InputDraftStore {
  private drafts = new Map<string, InputDraft>()
  private history: PromptHistoryEntry[] | null = null
  private stashes: PromptStashEntry[] | null = null

  private readStored<T>(key: string): T[] {
    try {
      if (typeof localStorage === 'undefined') return []
      const raw = localStorage.getItem(key)
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? (parsed as T[]) : []
    } catch {
      return []
    }
  }

  private writeStored(key: string, value: unknown): void {
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* ignore */
    }
  }

  private loadHistory(): PromptHistoryEntry[] {
    if (this.history === null) {
      const raw = this.readStored<Record<string, unknown>>(PROMPT_HISTORY_KEY)
      this.history = raw
        .filter(
          entry =>
            entry &&
            typeof entry.text === 'string' &&
            typeof entry.sessionId === 'string' &&
            typeof entry.at === 'number',
        )
        .map(entry => ({
          text: entry.text as string,
          sessionId: entry.sessionId as string,
          at: entry.at as number,
        }))
    }
    return this.history
  }

  private loadStashes(): PromptStashEntry[] {
    if (this.stashes === null) {
      const raw = this.readStored<Record<string, unknown>>(PROMPT_STASH_KEY)
      this.stashes = raw
        .filter(
          entry =>
            entry &&
            typeof entry.id === 'string' &&
            typeof entry.text === 'string' &&
            typeof entry.sessionId === 'string' &&
            typeof entry.at === 'number',
        )
        .map(entry => ({
          id: entry.id as string,
          text: entry.text as string,
          sessionId: entry.sessionId as string,
          at: entry.at as number,
        }))
    }
    return this.stashes
  }

  recordSentPrompt(sessionId: string, text: string): void {
    const trimmed = text.trim()
    if (!trimmed) return
    const history = this.loadHistory()
    const last = history[history.length - 1]
    if (last && last.text === trimmed && last.sessionId === (sessionId ?? '')) {
      last.at = Date.now()
    } else {
      history.push({ text: trimmed, sessionId: sessionId ?? '', at: Date.now() })
    }
    while (history.length > PROMPT_HISTORY_MAX) history.shift()
    this.writeStored(PROMPT_HISTORY_KEY, history)
  }

  getPromptHistory(sessionId: string, scope: 'session' | 'all'): PromptHistoryEntry[] {
    const history = this.loadHistory()
    const scoped = scope === 'all' ? history : history.filter(entry => entry.sessionId === (sessionId ?? ''))
    return [...scoped]
  }

  saveStash(sessionId: string, text: string): void {
    const trimmed = text.trim()
    if (!trimmed || !sessionId) return
    const stashes = this.loadStashes()
    const existingIndex = stashes.findIndex(entry => entry.sessionId === sessionId)
    if (existingIndex >= 0) {
      if (stashes[existingIndex].text === trimmed) return
      stashes.splice(existingIndex, 1)
    }
    stashes.push({
      id: `stash_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      text,
      sessionId,
      at: Date.now(),
    })
    while (stashes.length > PROMPT_STASH_MAX) stashes.shift()
    this.writeStored(PROMPT_STASH_KEY, stashes)
  }

  loadStash(sessionId: string): PromptStashEntry | undefined {
    const stashes = this.loadStashes()
    for (let i = stashes.length - 1; i >= 0; i--) {
      if (stashes[i].sessionId === sessionId) return stashes[i]
    }
    return undefined
  }

  removeStash(sessionId: string): void {
    const stashes = this.loadStashes()
    const next = stashes.filter(entry => entry.sessionId !== sessionId)
    if (next.length === stashes.length) return
    this.stashes = next
    this.writeStored(PROMPT_STASH_KEY, next)
  }

  listStashes(): PromptStashEntry[] {
    return [...this.loadStashes()]
  }

  deleteStashById(id: string): void {
    const stashes = this.loadStashes()
    const next = stashes.filter(entry => entry.id !== id)
    if (next.length === stashes.length) return
    this.stashes = next
    this.writeStored(PROMPT_STASH_KEY, next)
  }

  reset() {
    this.drafts.clear()
    this.history = null
    this.stashes = null
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(PROMPT_HISTORY_KEY)
        localStorage.removeItem(PROMPT_STASH_KEY)
      }
    } catch {
      /* ignore */
    }
  }

  save(sessionId: string, draft: InputDraft) {
    this.drafts.set(sessionId, draft)
  }

  load(sessionId: string): InputDraft | undefined {
    return this.drafts.get(sessionId)
  }

  clear(sessionId: string) {
    this.drafts.delete(sessionId)
  }

  /**
   * 是否存在任何未发送的草稿。
   *
   * 自动更新重启前用它做闸门：用户可能停在一轮对话之后正在输入下一条，
   * 此时重启会把未发送的内容一起丢掉。只要还有草稿，就一直等到发出去或清空。
   *
   * 空草稿（没有正文也没有附件）不算：输入框失焦时也会 save 一个空壳，
   * 若把它当成「有内容」就永远等不到重启时机。
   */
  hasAnyDraft(): boolean {
    for (const draft of this.drafts.values()) {
      if (draft.text.trim().length > 0 || draft.attachments.length > 0) return true
    }
    return false
  }
}

export const inputDraftStore = new InputDraftStore()
