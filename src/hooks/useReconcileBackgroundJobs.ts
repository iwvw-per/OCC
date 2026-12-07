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
// 不轮询 —— 启停都有 `experimental.job.updated` 实时事件。

import { useEffect, useRef } from 'react'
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

export function useReconcileBackgroundJobs(sessionId: string | null, serverId?: string): void {
  const live = useLiveBackgroundJobs(sessionId)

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
      for (const job of jobs) {
        // 服务端已按 sessionID 过滤;仍兜底收窄一次,兼容不带该参数的旧实现
        if (job.sessionID && job.sessionID !== rawSessionId) continue
        const id = typeof job.id === 'string' ? job.id : ''
        const status = toLiveStatus(job.status)
        if (!id || !status) continue
        const started = job.time && typeof job.time === 'object' ? (job.time as { started?: unknown }).started : undefined
        const completed =
          job.time && typeof job.time === 'object' ? (job.time as { completed?: unknown }).completed : undefined
        const title = jobTitle(job)
        backgroundJobStore.applyAuthoritativeJob(sessionId, {
          id,
          status,
          at: typeof completed === 'number' ? completed : typeof started === 'number' ? started : Date.now(),
          ...(title ? { title } : {}),
        })
      }
    }

    const sessionScope = `${serverId ?? ''}\0${sessionId}`
    const isNewSession = reconciledKeyRef.current !== sessionScope
    // 首次进入会话或出现新的非权威条目时触发校正；权威回写把 unverifiedSignature 清空时不重复请求
    if (isNewSession || unverifiedSignature !== '') {
      reconciledKeyRef.current = sessionScope
      void run()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void run()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sessionId, serverId, unverifiedSignature])
}
