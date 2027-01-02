// ============================================
// useResumeRefresh — 移动端从后台返回时的补拉与反馈
// ============================================
//
// 移动端（iOS/Android）有「墓碑」机制：切到后台后 WebView 被冻结，JS 停止执行，
// SSE 事件不再被处理。返回前台时：
//
//   1. 长连接靠心跳仍显示存活，**不会触发 onReconnected**（连接真的没断，
//      只是没人消费事件），所以已有的「重连补拉」覆盖不到这个场景；
//   2. 冻结期间服务端继续产出消息（agent 还在跑），这些消息只在 SSE 里推过，
//      不落前端内存；
//   3. 于是界面停在离开时那一刻，用户要等很久才「一股脑刷新」。
//
// 这个 hook 负责：回到前台时判断「是否离开得够久」，主动补拉当前会话，
// 并把「正在更新」的状态暴露给 UI，避免用户面对冻结画面不知所措。
//
// 为什么按「离开时长」而不是无条件刷新：桌面端 alt-tab 很频繁，每次切回来
// 都发一次全量请求既费流量又会让滚动位置跳动。只有离开超过阈值才值得补。

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * 离开超过这个时长才触发回前台校验。
 *
 * 因为有「先轻量校验是否过期、过期才全量补拉」这一步（见 refreshOnResume），
 * 门槛可以比原先的 30s 短很多：短切换最多多一个元数据请求，不会产生全量负载。
 * 取 5s 覆盖「切出去看一眼再回来」的常规场景；桌面高频 alt-tab 仍会被过滤。
 */
const RESUME_REFRESH_THRESHOLD_MS = 5_000

export interface ResumeRefreshState {
  /** 正在补拉（UI 可据此显示「正在更新」） */
  refreshing: boolean
  /** 本次补拉拉到了新消息 */
  updated: boolean
}

export interface ResumeRefreshResult extends ResumeRefreshState {
  /** 清除「已更新」提示（UI 展示几秒后调用） */
  clearUpdated: () => void
}

export interface UseResumeRefreshOptions {
  /**
   * 校验并补拉当前会话；返回本次是否带来了新内容。
   *
   * `markPulling` 由调用方在**确认数据确实过期、真正开始全量拉取**时调用：
   * 前面的轻量校验往往只发一个元数据请求、且经常判定「无需补拉」，那段时间
   * 不该显示「正在更新...」——只展示真正的拉取状态。
   */
  onResume: (markPulling: () => void) => Promise<boolean> | boolean
  /** 是否启用（无会话时关掉，避免空跑） */
  enabled?: boolean
  /** 覆盖默认阈值（测试用） */
  thresholdMs?: number
}

/**
 * 监听「从后台返回」并触发一次补拉。
 *
 * 主路径是 `visibilitychange → visible`；移动端 WebView 被原生暂停时可能漏发
 * visibility/pageshow/focus，因此再用心跳间隔检测 JS 被冻结的时间缺口，并监听
 * 原生 onResume 派发的 `occ:native-resume` 事件兜底。
 */
export function useResumeRefresh({
  onResume,
  enabled = true,
  thresholdMs = RESUME_REFRESH_THRESHOLD_MS,
}: UseResumeRefreshOptions): ResumeRefreshResult {
  const [state, setState] = useState<ResumeRefreshState>({ refreshing: false, updated: false })
  /** 页面隐藏的时刻；0 表示当前在前台 */
  const hiddenAtRef = useRef(0)
  /** 页面最近一次处于前台/心跳正常的时刻，兜底漏收 hidden 事件的情况 */
  const lastActiveAtRef = useRef(0)
  /** 当前是否已有一轮补拉在进行，避免 visibility + focus 连发两次 */
  const runningRef = useRef(false)
  /** 用 ref 持有最新回调，避免它变化导致重新注册监听 */
  const onResumeRef = useRef(onResume)
  // 在 effect 里同步而不是渲染期赋值：渲染期写 ref 违反 react-hooks/refs，
  // 且在并发渲染下可能写入「未提交」的值。
  useEffect(() => {
    onResumeRef.current = onResume
  }, [onResume])

  /** 清除「已更新」提示（UI 展示几秒后调用） */
  const clearUpdated = useCallback(() => {
    setState(prev => (prev.updated ? { ...prev, updated: false } : prev))
  }, [])

  useEffect(() => {
    if (!enabled) return
    if (typeof document === 'undefined') return

    lastActiveAtRef.current = Date.now()

    const triggerResume = () => {
      if (runningRef.current) return
      runningRef.current = true
      lastActiveAtRef.current = Date.now()
      // 只有真正开始全量拉取时才会被调用（轻量校验判定「无需补拉」则不显示状态）
      let pulling = false
      const markPulling = () => {
        if (pulling) return
        pulling = true
        setState({ refreshing: true, updated: false })
      }

      void (async () => {
        let updated = false
        try {
          updated = await onResumeRef.current(markPulling)
        } catch {
          // 补拉失败不打扰用户：SSE 若恢复会自然补齐，且下次回前台还会再试
          updated = false
        }
        runningRef.current = false
        setState({ refreshing: false, updated })
      })()
    }

    /** 回前台：更新锚点并返回本次离开/冻结的时长。 */
    const markForeground = () => {
      const now = Date.now()
      const since = hiddenAtRef.current || lastActiveAtRef.current
      hiddenAtRef.current = 0
      lastActiveAtRef.current = now
      return now - since
    }

    const handleResume = (force = false) => {
      const elapsed = markForeground()
      if (!force && elapsed < thresholdMs) return
      triggerResume()
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now()
        return
      }
      if (document.visibilityState !== 'visible') return
      handleResume()
    }

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        lastActiveAtRef.current = Date.now()
        hiddenAtRef.current = 0
        return
      }
      // bfcache 恢复可能不经过成对的 hidden → visible，直接触发一次回前台校验
      handleResume(true)
    }

    const handleFocus = () => {
      if (document.visibilityState !== 'visible') return
      handleResume()
    }

    /**
     * Android WebView 被 WryActivity.onPause 暂停后恢复，可能根本不发
     * visibilitychange / pageshow / focus。由 MainActivity.onResume 主动派发
     * 这个事件，强制校验一次当前会话。
     */
    const handleNativeResume = () => {
      handleResume(true)
    }

    /**
     * 移动端墓碑冻结期间定时器暂停，恢复后首个 tick 会看到很大的时间缺口。
     * 即使页面可见性状态始终没变，也能据此补拉；正常前台时每 2s 刷新锚点。
     */
    const heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      const since = hiddenAtRef.current || lastActiveAtRef.current
      if (now - since >= thresholdMs) {
        handleResume(true)
        return
      }
      lastActiveAtRef.current = now
    }, 2_000)

    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('pageshow', handlePageShow)
    window.addEventListener('focus', handleFocus)
    window.addEventListener('occ:native-resume', handleNativeResume)
    return () => {
      window.clearInterval(heartbeatTimer)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('pageshow', handlePageShow)
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('occ:native-resume', handleNativeResume)
    }
  }, [enabled, thresholdMs])

  return { ...state, clearUpdated }
}

/** 供 UI 复用的「已更新」提示停留时长 */
export const RESUME_UPDATED_HINT_MS = 4000
