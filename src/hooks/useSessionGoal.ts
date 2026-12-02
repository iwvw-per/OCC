// ============================================
// useSessionGoal — 会话的持久目标(`/goal`)
// ============================================
//
// 服务端没有专门的目标 REST 端点:读走插件 RPC(`api/pluginRpc.ts` 的
// `getSessionGoal`),写走 `/goal` 命令,变更由 `rpc.opencode.goal.changed`
// 事件推送(见 `api/v2/events.ts` + `useGlobalEvents`)。
//
// 因此本 hook 只负责**首次读取**:结果写进 `goalStore`,之后由事件实时更新。
// 订阅方通过 `useGoal` 读 store,不需要轮询。
//
// 兼容性:老服务端没有该 RPC 时 `available` 为 false,UI 应隐藏目标条。

import { useEffect, useRef } from 'react'
import { getSessionGoal, PluginRpcError } from '../api/pluginRpc'
import { goalStore, useGoal, type GoalEntry } from '../store/goalStore'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'

export interface SessionGoalResult {
  goal: GoalEntry['goal']
  loading: boolean
  /** 该服务端是否提供 goal RPC */
  available: boolean
}

export function useSessionGoal(
  sessionId: string | null,
  directory?: string,
  serverId?: string,
): SessionGoalResult {
  const entry = useGoal(sessionId)
  const requestRef = useRef(0)

  useEffect(() => {
    if (!sessionId) return
    // 已有缓存(含事件推送写进来的)就不再重复读一次
    if (goalStore.get(sessionId)) return
    const requestId = ++requestRef.current
    let cancelled = false

    const resolvedServerId = serverId ?? sessionKeyToServerId(sessionId)
    const rawSessionId = sessionKeyToSessionId(sessionId)

    getSessionGoal(rawSessionId, directory, resolvedServerId)
      .then(goal => {
        if (cancelled || requestRef.current !== requestId) return
        // 事件可能已经先写入更新的值(自动轮次推进、自动暂停都走事件):
        // 不要用更旧的 RPC 结果把它盖回去。
        if (goalStore.get(sessionId)) return
        goalStore.set(sessionId, { goal, available: true })
      })
      .catch((error: unknown) => {
        if (cancelled || requestRef.current !== requestId) return
        // 只有「方法不存在 / 插件未启用」才标记不可用。网络/超时/5xx 是瞬时
        // 失败,不能永久降级 —— 否则一次抖动会让目标条再也不出现(本 effect
        // 只在 store 为空时运行一次,没有第二次机会)。
        const unavailable = error instanceof PluginRpcError && error.unavailable
        if (!unavailable) return
        goalStore.set(sessionId, { goal: null, available: false })
      })

    return () => {
      cancelled = true
    }
  }, [sessionId, directory, serverId])

  // 「有会话但还没读到过」才算加载中;事件可能先于 RPC 结果到达
  return {
    goal: entry?.goal ?? null,
    loading: sessionId != null && entry === undefined,
    available: entry?.available ?? true,
  }
}
