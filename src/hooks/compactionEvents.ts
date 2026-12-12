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
import { refreshContextSnapshot } from '../api/contextBackfill'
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
    /**
     * 开始即落下边界:圆环不必等消息列表重拉就能立刻作废「压缩前」的实测值。
     *
     * 手动压缩带 `inputID`(= 压缩消息 id);自动压缩的 started 不带,用事件 id
     * 换 `evt_`→`msg_` 前缀推导(与上面的行 id 同源,实测只差末尾几位,仍在
     * 所有压缩前消息之后)。此前只在手动路径落下边界,自动压缩期间圆环会一直
     * 停在压缩前的高水位,直到消息列表重拉。
     */
    if (data.inputID || data.eventID) {
      messageStore.setCompactionBoundary(scopedId, compactionRowID)
    }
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
    return
  }

  // 失败:后端明确拒绝(如 "Nothing to compact yet")。必须提示,
  // 否则用户点 /compact 后界面毫无反应,会误以为功能坏掉。
  // 自动压缩失败不打扰用户(后台行为,下一轮仍会重试)。
  if (data.status === 'failed') {
    messageStore.setCompactionRunning(scopedId, false)
    const finished = messageStore.finishCompactionRow(scopedId, {
      ...(data.inputID ? { id: data.inputID } : {}),
      status: 'failed',
      ...(data.error ? { error: data.error } : {}),
    })
    if (!finished) {
      const fallbackId =
        data.inputID ?? (data.eventID ? data.eventID.replace(/^evt_/, 'msg_') : undefined)
      if (fallbackId) {
        messageStore.upsertCompactionRow(scopedId, {
          id: fallbackId,
          at: data.time || Date.now(),
          status: 'failed',
          reason: data.reason === 'auto' ? 'auto' : 'manual',
          ...(data.error ? { error: data.error } : {}),
        })
      }
    }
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
  /**
   * 压缩边界:**优先用压缩消息 id**(`inputID`),而不是保留窗口的起点
   * (`tailStartID` = `keepID`)。
   *
   * 圆环判「最后一条实测值早于压缩」靠的是 id 先后。保留窗口的起点位于
   * **窗口内部** —— 它比窗口里那些「压缩前」的消息还早(实测某会话
   * keepID=msg_23646a393 < 压缩前最后一条 assistant=msg_23664d454)。
   * 用它当边界,这些被保留、但用量已失效的实测值就判不出「早于压缩」,
   * 圆环会一直钉在压缩前的高水位(用户报的「压缩后上下文没更新」)。
   * 压缩消息 id 晚于所有压缩前消息、早于所有压缩后消息,才是正确的边界。
   */
  const existingBoundaryId = messageStore.getCompactionMarker(scopedId)?.id
  const compactionBoundaryId = data.inputID ?? (existingBoundaryId ? undefined : data.tailStartID)
  if (compactionBoundaryId) {
    messageStore.setCompactionBoundary(scopedId, compactionBoundaryId)
  }
  const finished = messageStore.finishCompactionRow(scopedId, {
    ...(data.inputID ? { id: data.inputID } : {}),
    status: 'completed',
    ...(data.summaryChars !== undefined ? { summaryChars: data.summaryChars } : {}),
  })
  if (!finished) {
    const fallbackId =
      data.inputID ?? (data.eventID ? data.eventID.replace(/^evt_/, 'msg_') : undefined)
    if (fallbackId) {
      messageStore.upsertCompactionRow(scopedId, {
        id: fallbackId,
        at: data.time || Date.now(),
        status: 'completed',
        reason: data.reason === 'auto' ? 'auto' : 'manual',
        ...(data.summaryChars !== undefined ? { summaryChars: data.summaryChars } : {}),
      })
    }
  }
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
  /**
   * 压缩改写了上下文,旧的占用快照(`session.context` 里最后一条带 tokens 的
   * assistant)描述的是压缩前的 prompt,必须作废。
   *
   * 为什么光靠边界不够:骨架投影的消息不带 tokens,圆环这时**只**认快照
   * (见 sessionStatsCompute 的取值顺序)。而 `session.context` 每个内存状态
   * 只拉一次(大会话可达十几 MB),压缩后不会自动重拉 —— 快照会一直停在
   * 压缩前的高水位(用户报的「压缩后上下文没更新」)。压缩后的窗口很小,
   * 重拉一次代价可接受,因此这里丢掉旧快照并允许重补一次。
   */
  refreshContextSnapshot(scopedId)
  messageStore.markServerSessionsStale(sessionKeyToServerId(scopedId))
  dispatch(scopedId, cb => cb.onSessionCompacted?.(data))
}
