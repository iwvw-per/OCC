// ============================================
// useSessionRunning — 「这一轮是否还在跑」的唯一判据
// ============================================
//
// 此前同一个问题有三个各自为政的答案：
//   1. `messageStore.state.isStreaming`     —— 会话级标志，只由少数路径写
//   2. 末条 assistant 的 isStreaming/completed —— 渲染层判据（assistantHasLiveWork）
//   3. `/session/active` 的 busy/retry       —— 服务端权威快照
//
// 三者可能不同步：收尾路径只清 (1) 时，(2) 仍判「未完成」，界面继续显示处理中；
// 反过来 SSE 收尾事件丢失时 (1)(2) 都停在旧值，(3) 却已经说结束了。
// 各处各读一套，就出现「同一条会话在不同位置表现不一致」。
//
// 这里把三者收敛成一次判定，并明确优先级：**服务端权威 > 本地消息 > 会话标志**。
// 只读本地消息的地方（ChatArea 计时、空壳闸门）也能据此对齐。

import { useCallback, useSyncExternalStore } from 'react'
import { messageStore } from '../store/messageStore'
import { activeSessionStore, useSessionActiveEntry } from '../store/activeSessionStore'
import { isContinuationAssistantStep, messageCompletedAt } from '../store/messagePartMerge'
import { getHarnessId } from '../api/harness/registry'
import { sessionKeyToServerId } from '../utils/sessionKey'

/**
 * mcode 快照里的每条 assistant 都由适配层补了 `completed = timestamp`
 * （mcode 持久化消息本身没有耗时字段），所以运行中的轮次在快照里也长得像
 * 「已定稿」。它的服务端状态 `status_type` 由 mcode 自己维护、空闲即归零，
 * 不像 opencode 的 `/session/active` 会残留 running，因此对 mcode 必须直接
 * 采信服务端 busy：否则打开会话 / 回前台刷新快照的瞬间，最后一条消息会被
 * 误判成已结束而先折叠，等实时状态回来才展开。
 */
function serverSnapshotIsAuthoritative(sessionKey: string): boolean {
  try {
    return getHarnessId(sessionKeyToServerId(sessionKey)) === 'mcode'
  } catch {
    return false
  }
}

/**
 * 纯函数版本：给定三路信号，判断这一轮是否仍在进行。
 *
 * @param serverRunning 服务端是否报告 busy/retry（`/session/active` 权威）
 * @param localStreaming 会话级 `state.isStreaming`
 * @param lastAssistant 末条 assistant 消息（可为 undefined）
 */
export function isSessionRunning(input: {
  serverRunning?: boolean
  serverRunningLive?: boolean
  /** 服务端快照本身就是权威运行态（mcode），不因末条 assistant 看似定稿而否定 */
  trustServerSnapshot?: boolean
  localStreaming?: boolean
  /** 末条消息是否为 user（新一轮已发出、但本轮 assistant 尚未落盘，此时 lastAssistant 属于上一轮） */
  hasPendingUserTurn?: boolean
  lastAssistant?: {
    isStreaming?: boolean
    isCompressed?: boolean
    compressedStats?: { stepCount?: number; reasoningCount?: number } | null
    info?: { time?: { created?: number; completed?: number } | null; finish?: string; error?: unknown } | null
    content?: ReadonlyArray<{ type?: string; text?: string; synthetic?: boolean; state?: { status?: string } }>
  } | null
}): boolean {
  const { serverRunning, serverRunningLive, trustServerSnapshot, localStreaming, hasPendingUserTurn, lastAssistant } =
    input
  /**
   * 服务端说在跑 → 在跑（快照可能比本地旧，优先级最高）。
   *
   * ⚠️ 但 `/api/session/active` 会残留：实测（2026-10-31，opencode 2.x）一个已
   * `succeeded`、`time.idle` 早于现在 10 分钟的会话，仍然被它报成 running。
   * 那条会话的最后一条 assistant 也确实没有 `time.completed`（消息在结束那一帧
   * 之前就断流了），于是「服务端说 running」+「消息未定稿」两边互相印证，
   * 界面就永久停在「处理中」—— 用户看到的就是「回复已经写出来了，却一直处理中」。
   *
   * 所以：**服务端说在跑，但本地末条 assistant 已经定稿**时，说明那条 running
   * 是残留，以消息为准。真正的生成中不可能出现「末条已 completed 且没有在跑的
   * 工具」这种形态 —— 那正是这一轮写完的标志。
   *
   * ⚠️ 但**工具循环的换步空档**是唯一反例：上一步助手消息已 completed、下一步
   * 还没开始，此时既没有在跑的工具，消息也定稿了，可服务端仍报 busy。服务端在
   * `session.step.ended` 里给的 `finish` 是这形态的判据：`tool-calls` 表示模型还
   * 要继续调工具，这一轮没完（被中断/出错的步是 `finish: 'error'`，不会误判）。
   * 少了这一条，换步空档里 `sessionRunning` 会翻 false，消息区把正在处理的最后一轮
   * 判成已结束、过程折叠块突然收起（用户实测「正在处理却收起」）。
   *
   * 但若末条消息是新一轮的 `user`（`hasPendingUserTurn`），说明 `lastAssistant`
   * 属于上一轮，绝不能拿上一轮的定稿去否定新一轮的 `serverRunning` / `localStreaming`。
   */
  const hasSettledAssistant =
    !hasPendingUserTurn &&
    !localStreaming &&
    !!lastAssistant &&
    !lastAssistant.isStreaming &&
    lastAssistant.info?.time?.completed != null &&
    !lastAssistantHasLiveTool(lastAssistant) &&
    // tool-calls / tool_calls / 无最终文本的纯工具步表示模型还要继续跑，别拿它当「服务端残留」
    !isContinuationAssistantStep(lastAssistant)
  if (serverRunning) return Boolean(trustServerSnapshot) || Boolean(serverRunningLive) || !hasSettledAssistant
  if (!lastAssistant || hasPendingUserTurn) return Boolean(localStreaming)
  /**
   * 有 assistant 时以**消息本身是否定稿**为准。
   *
   * 这是渲染层实际使用的判据（`assistantHasLiveWork`），也是唯一能反映
   * 「这一轮内容是否已经写完」的信号。会话级标志只作补充：它可能已被
   * 收尾路径清掉，而消息仍未定稿（正是「已完成还显示处理中」的形态）。
   */
  if (lastAssistant.isStreaming) return true
  if (messageCompletedAt(lastAssistant) == null) return true
  return Boolean(localStreaming)
}

/** 末条 assistant 里是否还有在跑/待执行的工具（有 = 这一轮其实还没完） */
function lastAssistantHasLiveTool(message: {
  content?: ReadonlyArray<{ type?: string; state?: { status?: string } }>
}): boolean {
  const content = message.content ?? []
  return content.some(
    part => part.type === 'tool' && (part.state?.status === 'running' || part.state?.status === 'pending'),
  )
}

/** 反向扫描取末条 assistant，并判断是否已有新一轮 user 消息挂在后面 */
function extractTurnTail(messages: ReadonlyArray<{ info: { role: string } }>) {
  const lastMsg = messages.at(-1)
  const hasPendingUserTurn = lastMsg?.info.role === 'user'
  let lastAssistant: (typeof messages)[number] | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].info.role === 'assistant') {
      lastAssistant = messages[i]
      break
    }
  }
  return { lastAssistant, hasPendingUserTurn }
}

/** 从 store 现算（非 hook 场景，如事件回调、发送链路） */
export function readSessionRunning(sessionKey: string | null | undefined): boolean {
  if (!sessionKey) return false
  const entry = activeSessionStore.getBusySessionEntry(sessionKey)
  // source === 'pending' 表示服务端已 idle，只是在等用户回复权限/问答，不算运行中
  const serverRunning = Boolean(
    entry && entry.source !== 'pending' && (entry.status.type === 'busy' || entry.status.type === 'retry'),
  )
  const serverRunningLive = serverRunning && entry?.serverStatusLive === true
  const state = messageStore.getSessionState(sessionKey)
  if (!state) return serverRunning
  const { lastAssistant, hasPendingUserTurn } = extractTurnTail(state.messages)
  return isSessionRunning({
    serverRunning,
    serverRunningLive,
    trustServerSnapshot: serverSnapshotIsAuthoritative(sessionKey),
    localStreaming: state.isStreaming,
    hasPendingUserTurn,
    lastAssistant: lastAssistant as Parameters<typeof isSessionRunning>[0]['lastAssistant'],
  })
}

/**
 * 订阅版本：合并服务端状态与本地消息变化。
 *
 * 本地消息用 `getSessionChangeVersion` 做变化信号（每帧最多触发一次通知），
 * 避免每帧都遍历 messages 找末条 assistant。
 */
export function useSessionRunning(sessionId: string | null | undefined): boolean {
  const entry = useSessionActiveEntry(sessionId ?? '')
  const serverRunning = Boolean(
    sessionId && entry && entry.source !== 'pending' && (entry.status.type === 'busy' || entry.status.type === 'retry'),
  )
  const serverRunningLive = serverRunning && entry?.serverStatusLive === true
  const trustServerSnapshot = sessionId ? serverSnapshotIsAuthoritative(sessionId) : false

  const subscribe = useCallback((cb: () => void) => messageStore.subscribeSession(sessionId ?? '', cb), [sessionId])
  const getSnapshot = useCallback(() => {
    if (!sessionId) return ''
    const version = messageStore.getSessionChangeVersion(sessionId)
    const state = messageStore.getSessionState(sessionId)
    if (!state) return `${version}:${serverRunning ? 1 : 0}`
    const { lastAssistant, hasPendingUserTurn } = extractTurnTail(state.messages)
    const running = isSessionRunning({
      serverRunning,
      serverRunningLive,
      trustServerSnapshot,
      localStreaming: state.isStreaming,
      hasPendingUserTurn,
      lastAssistant: lastAssistant as Parameters<typeof isSessionRunning>[0]['lastAssistant'],
    })
    return `${version}:${running ? 1 : 0}`
  }, [sessionId, serverRunning, serverRunningLive, trustServerSnapshot])

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return snapshot.endsWith(':1')
}
