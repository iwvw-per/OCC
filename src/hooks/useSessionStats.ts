import { useSyncExternalStore } from 'react'
import { paneLayoutStore } from '../store/paneLayoutStore'
import { useSessionStatsFor } from './useSessionStatsFor'
import type { SessionStats } from './sessionStatsTypes'

export type { SessionStats } from './sessionStatsTypes'
export { formatTokens, formatCost } from './sessionStatsUtils'

/**
 * 当前 focused session 的统计。
 * 直接订 messageStore，流式期间节流通知，避免 footer 每 token 重渲。
 */
export function useSessionStats(contextLimit: number = 0): SessionStats {
  const focusedSessionId = useSyncExternalStore(
    paneLayoutStore.subscribe,
    paneLayoutStore.getFocusedSessionId,
    paneLayoutStore.getFocusedSessionId,
  )
  return useSessionStatsFor(focusedSessionId, contextLimit)
}
