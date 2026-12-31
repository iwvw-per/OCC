// ============================================
// useReconcileBackgroundJobs — 用服务端 Job registry 校正后台任务状态
// ============================================
//
// v2 有权威的 `GET /api/experimental/job?sessionID=...`
// （`packages/protocol/src/groups/job.ts` 的 `job.list`），返回服务端 Job
// registry 里的**五种 kind**（shell / subagent / image / video / codemode）、
// 结构化 `time` 与终态 `status`。这与 `shell.list` 的本质区别：
//
//   - `shell.list` 只返回仍在跑的 shell，**分不出前后台**，只能用来「确认还在跑」；
//   - `job.list` 是**任务注册表**，后台任务才有条目，且带终态 ——
//     刷新后不必再靠工具输出文本反推「是否已结束」。
//
// 因此这里直接把结果写进 `backgroundJobStore`（`applyAuthoritativeJob`），
// 不再需要白名单过滤。旧服务端没有该端点时静默降级（保留消息推导）。
//
// 触发时机与 shell 校正一致：挂载 / 会话切换 / 页面重新可见 / 任务表变化。
// 另外在存在 running 任务时低频轮询一次：移动端切后台或隧道抖动可能丢掉
// `experimental.job.updated`，只靠事件会让已完成的任务永久停在「后台命令运行中」。

import { useEffect, useRef, useState } from 'react'
import { listBackgroundJobs, type BackgroundJob } from '../api/opencodeFeatures'
import { backgroundJobStore, useLiveBackgroundJobs } from '../store/backgroundJobStore'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'

/** 服务端 job kind → 前端状态机认识的状态（unknown 不收） */
function toLiveStatus(status: string | undefined): 'running' | 'completed' | 'error' | 'cancelled' | null {
  if (status === 'running' || status === 'completed' || status === 'error' || status === 'cancelled') return status
  return null
}

/** 服务端 job 的一行标题：命令 > 子代理描述 > 产物路径 > title */
function jobTitle(job: BackgroundJob): string | undefined {
  const pick = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
  return (
    pick(job.title) ??
    pick(job.command) ??
    pick(job.description) ??
    pick(job.path)
  )
}

export const BACKGROUND_JOB_RECONCILE_INTERVAL_MS = 15_000

export function useReconcileBackgroundJobs(sessionId: string | null, serverId?: string): void {
  const live = useLiveBackgroundJobs(sessionId)
  const hasRunningJobs = (() => {
    for (const job of live.values()) {
      if (job.status === 'running') return true
    }
    return false
  })()

  /**
   * 仅追踪「非权威来源（骨架/历史推导）」的任务签名：
   * 骨架写入发生在首屏之后，出现新的非权威条目时需要再校正一次；
   * 而本 hook 自己通过 `applyAuthoritativeJob` 写入权威状态后，签名会清空为 ''，
   * 不应反过来再触发一次多余的 `listBackgroundJobs` 请求。
   */
  const unverifiedSignature = (() => {
    if (live.size === 0) return ''
    const parts: string[] = []
    for (const [id, job] of live) {
      if (!job.authoritative) parts.push(`${id}:${job.status}`)
    }
    return parts.join(',')
  })()

  const reconciledKeyRef = useRef<string | null>(null)
  /** 上一次服务端明确返回仍在运行的 job id，用于避免权威回写后重复拉取 */
  const [verifiedRunning, setVerifiedRunning] = useState<Set<string>>(() => new Set())
  const unverifiedRunningSignature = (() => {
    if (live.size === 0) return ''
    const parts: string[] = []
    for (const [id, job] of live) {
      if (job.status === 'running' && !verifiedRunning.has(id)) parts.push(id)
    }
    return parts.sort().join(',')
  })()

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false

    const run = async () => {
      const resolvedServerId = serverId ?? sessionKeyToServerId(sessionId)
      const rawSessionId = sessionKeyToSessionId(sessionId)
      // 只取本会话直接拥有的任务:子代理任务由 childSessionStore 单独呈现,
      // 这里用 descendants 会把同一子会话在面板里列两次。
      let jobs: BackgroundJob[]
      try {
        jobs = await listBackgroundJobs(resolvedServerId, rawSessionId)
      } catch {
        // 旧服务端没有 job.list(404)或网络失败:静默降级,保留消息推导。
        // `void run()` 没有 await 方,catch 必须在这里,否则是未处理的 rejection。
        return
      }
      if (cancelled) return
      const running = new Map<string, { at: number; title?: string }>()
      const present = new Set<string>()
      for (const job of jobs) {
        // 服务端已按 sessionID 过滤;仍兜底收窄一次,兼容不带该参数的旧实现
        if (job.sessionID && job.sessionID !== rawSessionId) continue
        const id = typeof job.id === 'string' ? job.id : ''
        const status = toLiveStatus(job.status)
        if (!id || !status) continue
        present.add(id)
        const started = job.time && typeof job.time === 'object' ? (job.time as { started?: unknown }).started : undefined
        const completed =
          job.time && typeof job.time === 'object' ? (job.time as { completed?: unknown }).completed : undefined
        const title = jobTitle(job)
        if (status === 'running') {
          running.set(id, {
            at: typeof started === 'number' ? started : Date.now(),
            ...(title ? { title } : {}),
          })
        }
        backgroundJobStore.applyAuthoritativeJob(sessionId, {
          id,
          status,
          at: typeof completed === 'number' ? completed : typeof started === 'number' ? started : Date.now(),
          ...(title ? { title } : {}),
        })
      }
      // 服务端 Job registry 是权威快照：仍在本地表里 running、但不在快照里的条目
      // 说明已经结束（或从未是真实后台任务），必须收敛为完成，否则断线/漏事件
      // 后会永久残留「后台命令 N 条运行中」。
      const snapshot = backgroundJobStore.getSnapshot(sessionId)
      const candidates = [...snapshot.entries()]
        .filter(([, job]) => job.status === 'running')
        .map(([id]) => id)
      if (candidates.length > 0) {
        backgroundJobStore.reconcileRunning(sessionId, running, candidates, present)
      }
      setVerifiedRunning(prev => {
        if (prev.size === running.size && [...running.keys()].every(id => prev.has(id))) return prev
        return new Set(running.keys())
      })
    }

    const sessionScope = `${serverId ?? ''}\0${sessionId}`
    const isNewSession = reconciledKeyRef.current !== sessionScope
    // 首次进入会话、出现新的非权威条目、或出现未被服务端确认过的 running 条目时触发校正
    if (isNewSession || unverifiedSignature !== '' || unverifiedRunningSignature !== '') {
      reconciledKeyRef.current = sessionScope
      void run()
    }

    // 有任务在跑时低频对账，兜住丢失的实时终态事件；没有 running 任务就立即停表
    const pollTimer = hasRunningJobs
      ? window.setInterval(() => {
          void run()
        }, BACKGROUND_JOB_RECONCILE_INTERVAL_MS)
      : null

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void run()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      if (pollTimer != null) window.clearInterval(pollTimer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sessionId, serverId, unverifiedSignature, unverifiedRunningSignature, hasRunningJobs])
}
