// ============================================
// useSessionTimeline — 会话任务树(`opencode.timeline`)的首次读取
// ============================================
//
// 与 useSessionGoal 同构:本 hook 只负责首屏 RPC 读取并写进 timelineStore,
// 之后的变更由 `rpc.timeline.changed` 事件推送(见 api/events.ts + useGlobalEvents),
// 订阅方通过 `useTimeline` 读 store,不需要轮询。

import { useEffect, useRef } from 'react'
import { getSessionTimeline } from '../api/timeline'
import type { TimelineState } from '../api/timeline'
import { PluginRpcError } from '../api/pluginRpc'
import { timelineStore, useTimeline, type TimelineEntry } from '../store/timelineStore'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'

const EMPTY_STATE: TimelineState = { trees: [], selected: null, annotations: [], reports: [] }

export interface SessionTimelineResult {
  state: TimelineEntry['state'] | null
  loading: boolean
  /** 该服务端是否提供 timeline RPC */
  available: boolean
}

export function useSessionTimeline(
  sessionKey: string | null,
  directory?: string,
  serverId?: string,
): SessionTimelineResult {
  const entry = useTimeline(sessionKey)
  const requestRef = useRef(0)

  useEffect(() => {
    if (!sessionKey) return
    if (timelineStore.get(sessionKey)) return
    const requestId = ++requestRef.current
    let cancelled = false

    const resolvedServerId = serverId ?? sessionKeyToServerId(sessionKey)
    const rawSessionId = sessionKeyToSessionId(sessionKey)

    getSessionTimeline(rawSessionId, directory, resolvedServerId)
      .then(state => {
        if (cancelled || requestRef.current !== requestId) return
        // 事件可能已经先写入更新的值:不要用更旧的 RPC 结果盖回去。
        if (timelineStore.get(sessionKey)) return
        timelineStore.set(sessionKey, { state: state ?? EMPTY_STATE, available: true })
      })
      .catch((error: unknown) => {
        if (cancelled || requestRef.current !== requestId) return
        // 只有「方法不存在 / 插件未启用」才标记不可用;网络/超时/5xx 是瞬时
        // 失败,不能永久降级,否则一次抖动后任务条再也不出现。
        const unavailable = error instanceof PluginRpcError && error.unavailable
        if (!unavailable) return
        timelineStore.set(sessionKey, { state: EMPTY_STATE, available: false })
      })

    return () => {
      cancelled = true
    }
  }, [sessionKey, directory, serverId])

  return {
    state: entry?.state ?? null,
    loading: sessionKey != null && entry === undefined,
    available: entry?.available ?? true,
  }
}
