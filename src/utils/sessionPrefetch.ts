// ============================================
// sessionPrefetch - 会话首页消息的后台预取
//
// 切换会话时 ChatPane 会等 getSessionMessagePage 返回、loadState 变 loaded
// 才挂载 ChatArea，期间只有全屏 loading。侧栏 hover 时提前把首页消息拉进
// messageStore，点击时命中缓存即可首帧出内容。
//
// 约束：
// - 只预取「未被加载过」的会话，已 loaded / stale 的交给正常加载路径，避免覆盖。
// - 同一会话并发只发一次；完成后按 TTL 去重，短时间内重复 hover 不重复请求。
// - 结果只写入 messageStore，不触发滚动 / onLoadComplete 等交互副作用。
// ============================================

import {
  getSession,
  getSessionLightweightMessages,
  getSessionTurnPage,
  peekLightweightSupport,
} from '../api'
import { activeSessionStore } from '../store/activeSessionStore'
import { messageStore } from '../store/messageStore'
import { serverStore } from '../store/serverStore'
import { makeSessionKey } from './sessionKey'
import { INITIAL_TURN_LIMIT } from '../constants/pagination'

/** 同一会话预取结果保留时长：期间再次 hover 不重复请求 */
const PREFETCH_TTL_MS = 30_000

const inflight = new Map<string, Promise<void>>()
const lastFetchedAt = new Map<string, number>()

function shouldPrefetch(sessionKey: string): boolean {
  const state = messageStore.getSessionState(sessionKey)
  // 已有内容或已定稿加载过，不再预取（正常路径会决定是否刷新）
  if (state && (state.messages.length > 0 || state.loadState === 'loaded')) return false
  if (inflight.has(sessionKey)) return false
  const at = lastFetchedAt.get(sessionKey)
  if (at != null && Date.now() - at < PREFETCH_TTL_MS) return false
  return true
}

/**
 * 预取某会话首页消息。失败静默（正常加载路径会兜底并报错）。
 *
 * 已知服务端支持轻量骨架时优先走 `getSessionLightweightMessages`（体积仅为全量分页的 1/10）；
 * 正在运行的会话跳过预取，交给 `loadSession` 补拉完整尾轮，避免把未定稿快照写入缓存。
 *
 * @param sessionId 原始 session id
 * @param directory 会话目录
 * @param serverId 服务器 id
 */
export function prefetchSessionMessages(sessionId: string, directory?: string, serverId?: string): void {
  if (!sessionId) return
  // D20：serverId 缺失时回退到活动服务器。此前用 '' 拼出 `::sessionId`，
  // 与正式加载路径的 `local::sessionId` 不一致，预取缓存永不命中，白拉一次。
  const resolvedServerId = serverId ?? serverStore.getActiveServerId()
  const sessionKey = makeSessionKey(resolvedServerId, sessionId)
  if (!shouldPrefetch(sessionKey)) return

  let localStatus: ReturnType<typeof activeSessionStore.getSessionStatus> | undefined
  try {
    localStatus = activeSessionStore?.getSessionStatus?.(sessionKey)
  } catch {
    // 单测可能只部分 mock 了 activeSessionStore，读取失败时降级跳过状态判断
  }
  if (localStatus && (localStatus.type === 'busy' || localStatus.type === 'retry')) return

  const revertGeneration = messageStore.getRevertGeneration(sessionKey)
  const useSkeleton =
    typeof peekLightweightSupport === 'function' && peekLightweightSupport(resolvedServerId) === true

  const request = (async () => {
    if (useSkeleton) {
      const [sessionInfo, skeleton] = await Promise.all([
        getSession(sessionId, directory, resolvedServerId).catch(() => null),
        getSessionLightweightMessages(sessionKey, directory, resolvedServerId),
      ])

      // 正在生成中的会话如果 summary 响应没有内联尾轮过程，不写不完整骨架，
      // 留给正式加载补拉；已内联则可以直接预取完整的首屏。
      const hasInlineTail = (skeleton?.tailMessages?.length ?? 0) > 0
      if (
        !skeleton ||
        skeleton.messages.length === 0 ||
        ((skeleton.unsettledTurns?.length ?? 0) > 0 && !hasInlineTail)
      )
        return

      const current = messageStore.getSessionState(sessionKey)
      if (current && (current.messages.length > 0 || current.loadState === 'loaded' || current.isStreaming)) return

      const tailMessages = skeleton.tailMessages ?? []
      const tailTurnId = tailMessages.find(m => m.info.role === 'user')?.info.id
      let skeletonMessages = skeleton.messages
      if (tailTurnId) {
        // 剔除骨架里同一轮的压缩快照，避免与原始尾轮消息重叠。
        const out: typeof skeletonMessages = []
        let skipping = false
        for (const message of skeletonMessages) {
          if (message.info.role === 'user') {
            skipping = message.info.id === tailTurnId
            if (!skipping) out.push(message)
            continue
          }
          if (!skipping) out.push(message)
        }
        skeletonMessages = out
      }
      const prefetchedMessages = tailMessages.length > 0 ? [...skeletonMessages, ...tailMessages] : skeletonMessages
      messageStore.setMessages(sessionKey, prefetchedMessages, {
        directory: sessionInfo?.directory ?? directory ?? '',
        title: sessionInfo?.title,
        hasMoreHistory: skeleton.nextCursor != null,
        historyCursor: skeleton.nextCursor,
        ...(sessionInfo && messageStore.getRevertGeneration(sessionKey) === revertGeneration
          ? { revertState: sessionInfo.revert ?? null }
          : {}),
        compactedAt: skeleton.compactedAt,
        compactionMarker: skeleton.compaction,
        ...(skeleton.compactions ? { compactions: skeleton.compactions } : {}),
      })
      if (skeleton.turns) messageStore.setTurnSkeleton(sessionKey, skeleton.turns)
      return
    }

    const [sessionInfo, page] = await Promise.all([
      getSession(sessionId, directory, resolvedServerId).catch(() => null),
      getSessionTurnPage(sessionId, INITIAL_TURN_LIMIT, undefined, directory, resolvedServerId),
    ])

    // 请求期间该会话可能已被正常加载（或已开始流式），不覆盖
    const current = messageStore.getSessionState(sessionKey)
    if (current && (current.messages.length > 0 || current.loadState === 'loaded' || current.isStreaming)) return

    messageStore.setMessages(sessionKey, page.messages, {
      directory: sessionInfo?.directory ?? directory ?? '',
      title: sessionInfo?.title,
      hasMoreHistory: page.hasMore,
      historyCursor: page.nextCursor,
      // 拿不到会话详情时不覆盖本地撤销态（三态语义见 messageStore.setMessages）
      ...(sessionInfo && messageStore.getRevertGeneration(sessionKey) === revertGeneration
        ? { revertState: sessionInfo.revert ?? null }
        : {}),
    })
  })()
    .catch(() => {
      // 预取失败静默
    })
    .finally(() => {
      inflight.delete(sessionKey)
      lastFetchedAt.set(sessionKey, Date.now())
    })

  inflight.set(sessionKey, request)
}

/** 测试用：清空预取登记 */
export function resetSessionPrefetch(): void {
  inflight.clear()
  lastFetchedAt.clear()
}
