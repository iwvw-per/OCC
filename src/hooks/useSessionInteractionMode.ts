import { useEffect } from 'react'
import { getSession } from '../api/session'
import { planModeStore, useSessionPlanMode, type PlanInteractionMode } from '../store/planModeStore'
import { makeSessionKey, resolveSessionTarget } from '../utils/sessionKey'

/**
 * 读取会话当前的 mcode 交互模式（default / plan），并用 GetSession 初始化。
 * 实时变更由全局事件 session.interaction_mode.changed 写入 planModeStore。
 */
export function useSessionInteractionMode(
  sessionId: string | null | undefined,
  serverId?: string,
): PlanInteractionMode {
  const target = sessionId ? resolveSessionTarget(sessionId, serverId) : null
  const key = target && target.sessionId ? makeSessionKey(target.serverId, target.sessionId) : null
  const mode = useSessionPlanMode(key)

  useEffect(() => {
    if (!target || !target.sessionId) return
    let cancelled = false
    void getSession(target.sessionId, undefined, target.serverId)
      .then(session => {
        if (cancelled) return
        const next =
          session.interactionMode ??
          (session.metadata as { mcode?: { interactionMode?: 'default' | 'plan' } } | undefined)?.mcode?.interactionMode
        if (next === 'plan' || next === 'default') planModeStore.set(key!, next)
      })
      .catch(() => {
        // 读取失败保持当前状态
      })
    return () => {
      cancelled = true
    }
  }, [key, target?.serverId, target?.sessionId])

  return mode
}
