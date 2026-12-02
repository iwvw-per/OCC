// ============================================
// useSessionGoal — 读取会话的持久目标(`/goal`)
// ============================================
//
// 数据来源是插件 RPC(`api/pluginRpc.ts` 的 `getSessionGoal`),因为服务端没有
// 专门的目标 REST 端点:目标由 `packages/core/src/plugin/goal.ts` 注册在
// `opencode.goal` 这个 RPC 上,客户端用 `get` 读、用 `changed` 事件跟。
//
// 兼容性:老服务端没有该 RPC 时 `available` 为 false,UI 应隐藏目标条而不是报错。
//
// 实现注意:loading 由「已加载的 sessionId 是否等于当前 sessionId」**派生**,
// 不在 effect 里同步 setState(那个写法会触发级联渲染告警,也容易和竞态打架)。

import { useCallback, useEffect, useRef, useState } from 'react'
import { getSessionGoal, type GoalState } from '../api/pluginRpc'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'

export interface SessionGoalResult {
  goal: GoalState | null
  loading: boolean
  /** 该服务端是否提供 goal RPC */
  available: boolean
  refresh: () => void
}

interface LoadedState {
  sessionId: string
  goal: GoalState | null
  available: boolean
}

export function useSessionGoal(
  sessionId: string | null,
  directory?: string,
  serverId?: string,
): SessionGoalResult {
  const [loaded, setLoaded] = useState<LoadedState | null>(null)
  const [nonce, setNonce] = useState(0)
  const requestRef = useRef(0)

  const refresh = useCallback(() => setNonce(n => n + 1), [])

  useEffect(() => {
    if (!sessionId) return
    const requestId = ++requestRef.current
    let cancelled = false

    const resolvedServerId = serverId ?? sessionKeyToServerId(sessionId)
    const rawSessionId = sessionKeyToSessionId(sessionId)

    getSessionGoal(rawSessionId, directory, resolvedServerId)
      .then(goal => {
        if (cancelled || requestRef.current !== requestId) return
        setLoaded({ sessionId, goal, available: true })
      })
      .catch(() => {
        if (cancelled || requestRef.current !== requestId) return
        // RPC 不存在(旧服务端)或插件未启用:降级为「没有目标」,并标记不可用
        setLoaded({ sessionId, goal: null, available: false })
      })

    return () => {
      cancelled = true
    }
  }, [sessionId, directory, serverId, nonce])

  // 只有「已加载的就是当前会话」时才认为就绪;否则视为加载中
  const ready = sessionId != null && loaded?.sessionId === sessionId
  return {
    goal: ready ? loaded.goal : null,
    loading: sessionId != null && !ready,
    available: ready ? loaded.available : true,
    refresh,
  }
}
