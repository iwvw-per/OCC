/**
 * `session.compaction.*` 事件的处理逻辑。
 *
 * 从 `useGlobalEvents` 那 2000+ 行的巨型 hook 里抽出:压缩状态机(开始落 running 行、
 * 完成推进边界与规模、失败内联错误卡)是一整块内聚逻辑,单独成文件后便于阅读,
 * 也继续由 `useGlobalEvents.test.tsx` 覆盖。
 *
 * 依赖的 store 都是模块级单例,直接 import;`scope`(serverId → sessionKey)与
 * `dispatch`(转发给当前会话的消费者)由 hook 注入。
 */
import i18n from '../i18n'
import { messageStore } from '../store'
import { activeSessionStore } from '../store/activeSessionStore'
import { notificationStore } from '../store/notificationStore'
import { isEphemeralSession } from '../utils/ephemeralSessions'
import { sessionKeyToServerId } from '../utils/sessionKey'
import type { SessionCompactedPayload } from '../types/api/event'

export function handleSessionCompacted(
  data: SessionCompactedPayload,
  scope: (sessionId: string) => string,
  dispatch: (scopedId: string, invoke: (cb: { onSessionCompacted?: (data: SessionCompactedPayload) => void }) => void) => void,
): void {
  if (isEphemeralSession(data.sessionID)) return
  const scopedId = scope(data.sessionID)
  // started 只是开始信号:标记一下并等待结果,不提示也不刷新。
  if (data.status === 'started') {
    // 像 opencode GUI 那样把压缩当作时间线一行:开始即落一条 running 行。
    // id 必须与**消息列表里的压缩记录 id** 一致(手动=inputID;自动=事件 id
    // 换 `evt_`→`msg_` 前缀),否则消息列表重拉时同一压缩会并存两条 running 行。
    const compactionRowID =
      data.inputID ?? (data.eventID ? data.eventID.replace(/^evt_/, 'msg_') : `compaction:${Date.now()}`)
    messageStore.upsertCompactionRow(scopedId, {
      id: compactionRowID,
      at: Date.now(),
      status: 'running',
      reason: data.reason === 'auto' ? 'auto' : 'manual',
    })
    // 服务端自动压缩(auto)**在这里不做任何事**。
    //
    // 它由服务端自己调度(上下文逼近上限时),此刻往往还有一轮正在跑。客户端
    // 一旦在这里 interrupt,打断的不只是那一轮,还会把刚入队的压缩一起打断
    // —— 服务端回 session.compaction.failed
    // { type: aborted, message: Compaction cancelled },上下文不缩,界面还弹
    // 「会话压缩失败」。自动压缩的收尾交给后续状态事件处理。
    if (data.reason === 'auto') return

    // 用户手动触发(/compact 或面板的「压缩」按钮):压缩在后台进行,可能
    // 还有一轮正在跑。这里**只前移分隔条**,不置 idle、更不 handleSessionIdle ——
    // 后者会把仍在流式的消息就地定稿,表现就是「点压缩就把对话打断」。
    // 乐观置忙仅在确认没有一轮在跑时才收敛。
    // 压缩可能要 30~60s。只标记「正在压缩」,让界面立刻有反馈;
    // **不**推进 compactedAt —— 分隔条必须等压缩真正完成才出现,否则
    // 用户会把「刚开始」误读成「已完成」。状态收敛交给服务端 status。
    messageStore.setCompactionRunning(scopedId, true)
    // started 里带压缩边界 id(= 压缩消息 id):提前落下,圆环不必等消息
    // 列表重拉就能立刻作废「压缩前」的实测值。
    if (data.inputID) messageStore.setCompactionBoundary(scopedId, data.inputID)
    return
  }

  // 失败:后端明确拒绝(如 "Nothing to compact yet")。必须提示,
  // 否则用户点 /compact 后界面毫无反应,会误以为功能坏掉。
  // 自动压缩失败不打扰用户(后台行为,下一轮仍会重试)。
  if (data.status === 'failed') {
    messageStore.setCompactionRunning(scopedId, false)
    messageStore.finishCompactionRow(scopedId, {
      status: 'failed',
      ...(data.error ? { error: data.error } : {}),
    })
    // 压缩没成功:撤掉 started 落下的边界,让压缩前的实测值重新生效。
    messageStore.clearCompactionBoundary(scopedId)
    // 手动压缩的乐观 busy 是本地加的:失败后没有真实轮次在跑就立刻落 idle。
    if (!messageStore.getIsStreaming(scopedId)) {
      const busyEntry = activeSessionStore.getBusySessionEntry(scopedId)
      if (busyEntry?.source === 'local') activeSessionStore.updateStatus(scopedId, { type: 'idle' })
    }
    if (data.reason === 'auto') return
    notificationStore.toast(
      'error',
      i18n.t('chat:notification.compactionFailed'),
      data.error || i18n.t('chat:notification.compactionFailedHint'),
    )
    return
  }

  // 成功:先把压缩后的上下文规模落进 store,再失效消息缓存。
  //
  // ⚠️ 不能用 data.tokens:v2 实测那是**压缩前**用量(input 342383 /
  // cache.read 577024),压缩后实际约 24k。用它会让圆环在压缩后显得更满 ——
  // 正是「压缩完上下文没更新」的根因。真实构成是摘要 + 保留的近期消息,
  // 由 summaryChars / recentChars 表达。
  //
  // compaction part 这条路径(message.part.updated)不带摘要规模:
  // 此时只推进 compactedAt(分隔条),规模等重拉消息后由 message.list
  // 的 compaction 条目补上。写 0 会把圆环误算成 0。
  messageStore.setCompactionRunning(scopedId, false)
  /**
   * 收掉手动压缩留下的**纯本地**乐观 busy。
   *
   * `/compact` 为了让停止按钮立刻可用会 applyOptimisticBusy;压缩本身不是
   * 一轮生成,结束后若没有真实轮次在跑,这条 busy 最多会在「处理中」上多挂
   * 2 分钟(TTL),把最后一条已完成的对话重新显示成处理中。只清 source='local'
   * 的条目:真正在跑 / 服务端 busy 的会话不受影响。
   */
  if (!messageStore.getIsStreaming(scopedId)) {
    const busyEntry = activeSessionStore.getBusySessionEntry(scopedId)
    if (busyEntry?.source === 'local') {
      activeSessionStore.updateStatus(scopedId, { type: 'idle' })
    }
  }
  // 压缩边界:v2 compaction part 的 tail_start_id(压缩后保留内容首条 id)
  // 或 started 的 inputID。落下它,圆环判「最后一条实测值早于压缩」才有据可依,
  // 即使消息列表重拉没带上压缩记录也不会把压缩前的用量当成当前值。
  const compactionBoundaryId = data.tailStartID ?? data.inputID
  if (compactionBoundaryId) messageStore.setCompactionBoundary(scopedId, compactionBoundaryId)
  messageStore.finishCompactionRow(scopedId, {
    status: 'completed',
    ...(data.summaryChars !== undefined ? { summaryChars: data.summaryChars } : {}),
  })
  const hasSize = data.summaryChars !== undefined || data.recentChars !== undefined
  messageStore.recordCompactionResult(scopedId, {
    ...(hasSize ? { summaryChars: data.summaryChars, recentChars: data.recentChars } : {}),
    // 压缩后保留的第一条消息:分隔条靠它定位(事件顶层 metadata.keepID)。
    ...(data.keepID ? { keepID: data.keepID } : {}),
    at: data.time,
  })
  if (data.reason !== 'auto') {
    notificationStore.toast('completed', i18n.t('chat:notification.compactionDone'))
  }
  messageStore.markServerSessionsStale(sessionKeyToServerId(scopedId))
  dispatch(scopedId, cb => cb.onSessionCompacted?.(data))
}
