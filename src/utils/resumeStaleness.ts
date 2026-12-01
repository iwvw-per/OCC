// ============================================
// resumeStaleness — 回前台补拉的「是否过期」判定
// ============================================
//
// 移动端从后台返回时,先用一条元数据请求做轻量校验,确认服务端确实比本地新
// 才走全量补拉。这里只放纯判定逻辑,便于单测覆盖各种时间戳边界。

export interface ResumeLocalAnchor {
  /** 本地这一轮是否仍在流式(离开时还没结束 → 必然过期) */
  isStreaming?: boolean
  /** 最近一次已知的轮次结束时间(消息流里的 idle 记录时间) */
  lastTurnAt?: number
  /** 本地最新一条消息的时间(completed 优先,缺省 created) */
  newestMessageAt?: number
}

export interface ResumeServerAnchor {
  /** 服务端 `time.idle`:每轮结束的权威时间,一轮内不变 */
  idle?: number
  /** 服务端 `time.updated`:会被流式输出持续抬高 */
  updated?: number
}

/**
 * 服务端数据是否比本地新。
 *
 * 判定口径:
 * - 本地还在流式 → 一定过期(离开时那一轮没跑完);
 * - 否则比较服务端 `idle`/`updated` 与本地已知锚点,留 `slackMs` 容差:
 *   `time.updated` 会被流式输出持续抬高,收尾后可能略晚于本地最后一条消息,
 *   没有容差会「刚拉完又立刻判定过期」。
 */
export function isResumeDataStale(
  local: ResumeLocalAnchor,
  server: ResumeServerAnchor,
  slackMs = 2_000,
): boolean {
  if (local.isStreaming) return true
  const serverAnchor = Math.max(server.idle ?? 0, server.updated ?? 0)
  const localAnchor = Math.max(local.lastTurnAt ?? 0, local.newestMessageAt ?? 0)
  return serverAnchor > localAnchor + slackMs
}