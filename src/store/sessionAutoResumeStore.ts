// ============================================
// SessionAutoResumeStore — 异常中断会话续跑
// ============================================
//
// 参考 deepseek-harness 的 session-auto-resume：
// 1. 持续记录当前处于服务端运行态（busy/retry）的会话快照到 localStorage；
// 2. 下次启动并在 activeSessionStore 首次与服务端对账完成后，比对上次退出前
//    仍在运行的会话：若服务端已不再 busy，则视为异常中断候选，在右上角弹出恢复卡片；
// 3. 用户可勾选要继续的会话（或忽略），逐个发送续跑提示并实时展示进度与结果。

import { useSyncExternalStore } from 'react'
import { writeStorageJson } from '../utils/storageUtils'

export const AUTO_RESUME_RUNNING_STORAGE_KEY = 'opencode:auto-resume-running'
export const AUTO_RESUME_ENABLED_STORAGE_KEY = 'opencode:auto-resume-enabled'

/** 超过 24 小时的历史运行记录不再提示续跑 */
const STALE_MARKER_MS = 24 * 60 * 60 * 1000

/** 参考 deepseek-harness 的续跑指令文本 */
export const AUTO_RESUME_CONTINUATION_TEXT =
  'The session was interrupted while you were working. The user wants you to continue the previous work. Review the conversation, check the outcome of any interrupted tool calls before repeating them, and continue from where you stopped.'

export type AutoResumeItemStatus = 'awaiting-decision' | 'queued' | 'resuming' | 'resumed' | 'failed'

export interface RunningSessionMarker {
  readonly sessionId: string
  readonly title?: string
  readonly directory?: string
  readonly serverId: string
  readonly updatedAt: number
}

export interface AutoResumeItem {
  readonly sessionId: string
  readonly title?: string
  readonly directory?: string
  readonly serverId: string
  readonly status: AutoResumeItemStatus
  readonly error?: string
}

export interface SessionAutoResumeState {
  readonly enabled: boolean
  readonly items: readonly AutoResumeItem[]
}

export type ResumeSessionExecutor = (item: AutoResumeItem, continuationText: string) => Promise<void>

type Subscriber = () => void

function loadEnabled(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_RESUME_ENABLED_STORAGE_KEY)
    if (raw === null) return true
    return raw !== 'false'
  } catch {
    return true
  }
}

function loadPersistedMarkers(): RunningSessionMarker[] {
  try {
    const raw = localStorage.getItem(AUTO_RESUME_RUNNING_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is RunningSessionMarker =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as RunningSessionMarker).sessionId === 'string' &&
        typeof (item as RunningSessionMarker).serverId === 'string' &&
        typeof (item as RunningSessionMarker).updatedAt === 'number',
    )
  } catch {
    return []
  }
}

function savePersistedMarkers(markers: readonly RunningSessionMarker[]): void {
  writeStorageJson(AUTO_RESUME_RUNNING_STORAGE_KEY, markers)
}

class SessionAutoResumeStore {
  private state: SessionAutoResumeState = {
    enabled: loadEnabled(),
    items: [],
  }
  private subscribers = new Set<Subscriber>()
  private reconciledServers = new Set<string>()
  /** 仅保存启动时读出的历史快照，避免首次对账前被当前运行列表覆盖 */
  private bootMarkers: RunningSessionMarker[] = loadPersistedMarkers()

  subscribe = (cb: Subscriber): (() => void) => {
    this.subscribers.add(cb)
    return () => this.subscribers.delete(cb)
  }

  getSnapshot = (): SessionAutoResumeState => this.state

  private emit(next: SessionAutoResumeState): void {
    this.state = next
    this.subscribers.forEach(cb => cb())
  }

  setEnabled(enabled: boolean): void {
    if (this.state.enabled === enabled) return
    try {
      localStorage.setItem(AUTO_RESUME_ENABLED_STORAGE_KEY, String(enabled))
    } catch {
      // ignore storage errors
    }
    this.emit({
      enabled,
      items: enabled ? this.state.items : [],
    })
  }

  /**
   * 首次与服务端对账完成时调用：找出上次退出前仍在跑、但此刻已不在服务端 busy 列表中的会话。
   */
  reconcileOnStartup(
    activeBusySessionIds: ReadonlySet<string>,
    serverId: string,
    now: number = Date.now(),
  ): void {
    if (this.reconciledServers.has(serverId)) return
    this.reconciledServers.add(serverId)

    if (!this.state.enabled) {
      this.bootMarkers = this.bootMarkers.filter(m => m.serverId !== serverId)
      return
    }

    const candidates = this.bootMarkers.filter(
      m =>
        m.serverId === serverId &&
        now - m.updatedAt <= STALE_MARKER_MS &&
        !activeBusySessionIds.has(m.sessionId),
    )

    // 消费掉该服务器的启动快照
    this.bootMarkers = this.bootMarkers.filter(m => m.serverId !== serverId)

    if (candidates.length === 0) return

    const existingIds = new Set(this.state.items.map(i => i.sessionId))
    const nextItems: AutoResumeItem[] = [
      ...this.state.items,
      ...candidates
        .filter(c => !existingIds.has(c.sessionId))
        .map(c => ({
          sessionId: c.sessionId,
          title: c.title,
          directory: c.directory,
          serverId: c.serverId,
          status: 'awaiting-decision' as const,
        })),
    ]
    this.emit({ ...this.state, items: nextItems })
  }

  /**
   * 记录当前服务端正在运行的会话，供下次异常重启时检测。
   * 仅在该服务器完成首次对账之后才允许覆盖持久化快照。
   */
  recordRunningSessions(
    running: readonly { sessionId: string; title?: string; directory?: string }[],
    serverId: string,
    now: number = Date.now(),
  ): void {
    if (!this.reconciledServers.has(serverId)) return
    const otherServers = loadPersistedMarkers().filter(m => m.serverId !== serverId)
    const current: RunningSessionMarker[] = running.map(entry => ({
      sessionId: entry.sessionId,
      title: entry.title,
      directory: entry.directory,
      serverId,
      updatedAt: now,
    }))
    savePersistedMarkers([...otherServers, ...current])
  }

  /** 服务端重新进入运行态（例如 durable 自动续跑）时，移除对应的待确认候选 */
  clearAwaitingForRunning(runningSessionIds: ReadonlySet<string>, serverId: string): void {
    if (this.state.items.length === 0) return
    const nextItems = this.state.items.filter(
      item =>
        item.status !== 'awaiting-decision' ||
        item.serverId !== serverId ||
        !runningSessionIds.has(item.sessionId),
    )
    if (nextItems.length === this.state.items.length) return
    this.emit({ ...this.state, items: nextItems })
  }

  /** 忽略指定或全部待确认会话 */
  dismiss(sessionIds?: readonly string[]): void {
    if (!sessionIds) {
      this.emit({
        ...this.state,
        items: this.state.items.filter(item => item.status !== 'awaiting-decision'),
      })
      return
    }
    const drop = new Set(sessionIds)
    this.emit({
      ...this.state,
      items: this.state.items.filter(item => !drop.has(item.sessionId)),
    })
  }

  /** 关闭已完成的续跑进度报告 */
  closeReport(): void {
    this.emit({
      ...this.state,
      items: this.state.items.filter(
        item => item.status === 'awaiting-decision' || item.status === 'queued' || item.status === 'resuming',
      ),
    })
  }

  /** 依次续跑用户选中的会话，未选中的 awaiting 会话一并清除 */
  async resumeSelected(selectedIds: readonly string[], executor: ResumeSessionExecutor): Promise<void> {
    const selected = new Set(selectedIds)
    const awaiting = this.state.items.filter(item => item.status === 'awaiting-decision')
    const toRun = awaiting.filter(item => selected.has(item.sessionId))

    if (toRun.length === 0) {
      this.dismiss()
      return
    }

    const retained = this.state.items.filter(item => item.status !== 'awaiting-decision')
    const queued: AutoResumeItem[] = toRun.map(item => ({ ...item, status: 'queued' }))
    this.emit({ ...this.state, items: [...retained, ...queued] })

    for (const target of toRun) {
      this.patchItem(target.sessionId, { status: 'resuming', error: undefined })
      try {
        await executor(target, AUTO_RESUME_CONTINUATION_TEXT)
        this.patchItem(target.sessionId, { status: 'resumed' })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.patchItem(target.sessionId, { status: 'failed', error: message })
      }
    }
  }

  private patchItem(sessionId: string, patch: Partial<Pick<AutoResumeItem, 'status' | 'error'>>): void {
    this.emit({
      ...this.state,
      items: this.state.items.map(item => (item.sessionId === sessionId ? { ...item, ...patch } : item)),
    })
  }

  /** 重置内部状态（供单元测试或偏好重载使用） */
  resetForTest(): void {
    this.reconciledServers.clear()
    this.bootMarkers = loadPersistedMarkers()
    this.emit({
      enabled: loadEnabled(),
      items: [],
    })
  }
}

export const sessionAutoResumeStore = new SessionAutoResumeStore()

export function useSessionAutoResume(): SessionAutoResumeState {
  return useSyncExternalStore(sessionAutoResumeStore.subscribe, sessionAutoResumeStore.getSnapshot)
}
