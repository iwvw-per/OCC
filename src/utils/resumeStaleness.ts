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
/**
 * mcode 的消息可能复用同一个 assistant 消息 id 持续追加正文（思考 → 工具 → 最终回答），
 * 因此只比较末条消息 id 会误判为「没有更新」，导致回前台后停在旧内容，只有重启才恢复。
 * 这里用消息 id、finish、完成时间、正文/思考全文与工具状态生成快照判据，兼容本地
 * UI 消息（content）与服务端消息（parts）两种形状。
 */
export interface ResumeMessageSnapshotLike {
  info?: {
    id?: string
    role?: string
    finish?: string
    time?: { created?: number; completed?: number } | null
  } | null
  parts?: ReadonlyArray<{
    type?: string
    text?: string
    tool?: string
    state?: { status?: string } | null
  }> | null
  content?: ReadonlyArray<{
    type?: string
    text?: string
    tool?: string
    state?: { status?: string } | null
  }> | null
}

function snapshotParts(message: ResumeMessageSnapshotLike) {
  const parts = message.parts ?? message.content ?? []
  let text = ''
  let reasoning = ''
  const tools: string[] = []
  for (const part of parts) {
    if (!part) continue
    if (part.type === 'text' && typeof part.text === 'string') {
      text += part.text
    } else if (part.type === 'reasoning' && typeof part.text === 'string') {
      reasoning += part.text
    } else if (part.type === 'tool') {
      tools.push(`${part.tool ?? ''}:${part.state?.status ?? ''}`)
    }
  }
  const info = message.info
  return {
    id: info?.id ?? '',
    role: info?.role ?? '',
    finish: info?.finish ?? '',
    created: info?.time?.created ?? 0,
    completed: info?.time?.completed ?? 0,
    partCount: parts.length,
    text,
    reasoning,
    tools,
  }
}

export function isResumeMessageStale(
  local: ResumeMessageSnapshotLike | null | undefined,
  server: ResumeMessageSnapshotLike | null | undefined,
): boolean {
  if (!server) return Boolean(local)
  if (!local) return true
  const a = snapshotParts(local)
  const b = snapshotParts(server)
  if (
    a.id !== b.id ||
    a.role !== b.role ||
    a.finish !== b.finish ||
    a.created !== b.created ||
    a.completed !== b.completed ||
    a.partCount !== b.partCount ||
    a.text !== b.text ||
    a.reasoning !== b.reasoning ||
    a.tools.length !== b.tools.length
  ) {
    return true
  }
  for (let i = 0; i < a.tools.length; i++) {
    if (a.tools[i] !== b.tools[i]) return true
  }
  return false
}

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