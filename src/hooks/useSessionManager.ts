// ============================================
// useSessionManager - Session 加载和状态管理
// ============================================
//
// 职责：
// 1. 加载 session 消息（初始加载 + 懒加载历史）
// 2. 处理 undo/redo（调用 API + 更新 store）
// 3. 只管理单个 session 的加载状态，不再承担全局当前 session 同步

import { useCallback, useEffect, useRef } from 'react'
import { logger } from '../utils/logger'
import { isUserUIMessage, toApiMessageWithParts, toUIMessage } from '../utils/messageConversion'
import { preferCompatibleText } from '../store/messagePartMerge'
import { activeSessionStore, messageStore, type RevertState, type SessionState } from '../store'
import { editTransactionStore } from '../store/editTransactionStore'
import { onionProjectionStore } from '../store/onionProjectionStore'
import { turnDetailCache } from '../store/conversationCache'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'
import { getHarnessId } from '../api/harness/registry'
import {
  getSessionTurnPage,
  getSessionFirstScreen,
  getSessionMessagePage,
  getSessionLightweightMessages,
  getSessionTurnMessages,
  peekLightweightSupport,
  probeLightweightSupport,
  peekTurnSupport,
  encodeBeforeCursor,
  getSession,
  getSessionStatus,
  revertMessage,
  unrevertSession,
  abortSession,
  extractUserMessageContent,
  LIGHTWEIGHT_MESSAGE_LIMIT,
  type ApiMessageWithParts,
  type ApiSession,
} from '../api'
import { sessionErrorHandler } from '../utils'
import { scheduleBackfillSessionUsage, scheduleHistoryBackfill } from '../api/contextBackfill'
import { clearHistoryPrefetch, pushHistoryPrefetch, takeHistoryPrefetch } from '../api/historyPrefetch'
import { isSessionNotFoundError } from '../utils/sessionErrors'
import { INITIAL_TURN_LIMIT, HISTORY_TURN_BATCH_SIZE, RECENT_FULL_TURNS } from '../constants'
import { extractTurnOutlineEntries } from '../components/outlineIndexModel'
import { turnOutlineStore } from '../store/turnOutlineStore'
import { backgroundJobStore } from '../store/backgroundJobStore'
import type { BackgroundJobStatus } from '../features/workStatus/backgroundJobs'
import { estimateHistoryPageSize } from '../constants/pagination'
import i18n from '../i18n'
import type { MessageError } from '../types/message'
import { isTurnBoundaryMessage } from '../types/message'

/**
 * 计算「需要按完整消息补拉」的轮次 id 集合。
 *
 * 骨架只覆盖**已定稿**的轮次；正在生成的那一轮必须先标记出来，调用方再用完整
 * 消息拉取代（骨架给的是截断快照，而实时 delta 是 ephemeral、不重放，直接拼接
 * 会重复或错位）。
 *
 * 两条判据，缺一不可：
 *
 * 1. **后端标记**（`settled: false`）：某条 assistant 还缺 `completed`。
 *    这是最准的，优先使用。
 *
 * 2. **前端补偿**：后端漏判的一类形态 —— 该轮所有 assistant 都已 `completed`，
 *    但会话仍在运行（agent 正在准备下一步），于是骨架里最后一轮 `reply: null`。
 *
 * 实测（2026-11-01，ARM 主机 ses_eaa3442ccffeFLuqH2Vt3aN9TA）：最后一轮
 * 92 步全部 completed、骨架 `reply: null`、`settled` 未标记，而
 * `/api/session/active` 里该会话是 `running`。新设备打开时这一轮只剩折叠块，
 * 用户看到的就是「正在处理的消息显示不全，只显示最新几条」。
 *
 * ⚠️ 第 2 条**必须**叠「会话正在运行」。只看 `reply === null` 会误伤：
 * 纯工具轮与中断轮的 `reply` 同样是 null（实测该会话 22 轮里有 4 个），
 * 那些轮次是正常的，补拉只会白白多拉几 MB。
 */
export function resolveUnsettledTurnIds(
  backendUnsettled: string[] | undefined,
  tailTurnId: string | undefined,
  sessionIsRunning: boolean,
): string[] {
  const ids = [...(backendUnsettled ?? [])]
  if (tailTurnId && sessionIsRunning && !ids.includes(tailTurnId)) ids.push(tailTurnId)
  return ids
}

/**
 * 从骨架消息里剔除指定轮次（按轮首 user 消息 id 匹配）的整段消息。
 *
 * 运行中的末轮可能被骨架投影当成已定稿（步骤间隙的竞态窗口，或状态查询滞后）：
 * 骨架 self 带一份该轮的压缩快照（user + 合成回复 / `<uid>-reply`），而尾轮随后
 * 又通过按轮投影补拉完整消息。两份并存会导致：
 *   - header 步数/思考数 = 快照 stats + 完整消息 parts（双倍，实测 8+10=18 / 9+11=20）；
 *   - 同轮存在 isCompressed 快照 → needsHydrate 为真 → 展开时再回拉一次，
 *     期间占位骨架条覆盖实时内容（用户看到的一直「加载中」）。
 * 尾轮补拉到完整消息后，骨架里那份过期快照必须去掉。
 */
export function dropSkeletonTurns(
  messages: ApiMessageWithParts[],
  turnIds: ReadonlySet<string>,
): ApiMessageWithParts[] {
  if (turnIds.size === 0) return messages
  const out: ApiMessageWithParts[] = []
  let skipping = false
  for (const message of messages) {
    if (message.info.role === 'user') {
      skipping = turnIds.has(message.info.id)
      if (!skipping) out.push(message)
      continue
    }
    if (!skipping) out.push(message)
  }
  return out
}

function toLoadMessageError(error: unknown): MessageError {
  const message = error instanceof Error ? error.message : String(error || i18n.t('chat:errors.loadSession'))
  return {
    name: 'APIError',
    data: {
      message,
      isRetryable: isRetryableLoadError(error),
      responseBody: error instanceof Error ? error.stack : undefined,
    },
  }
}

/**
 * 判定加载失败是否值得自动重试。
 *
 * 目标场景：本地 serve 进程短暂未就绪、传输层单次抖动，抛出的
 * `TypeError: Failed to fetch`（Tauri/webview 网络层失败）或超时/中止错误。
 * 这类错误是瞬态的，重试同一请求即可恢复，不必让用户手动刷新。
 *
 * 明确不重试：404/会话不存在（重试也不会出现），以及其它带 4xx 状态码的
 * 确定性错误。
 */
function isRetryableLoadError(error: unknown): boolean {
  if (isSessionNotFoundError(error)) return false
  // 主动取消不算瞬态错误，不重试
  if (error instanceof DOMException && error.name === 'AbortError') return false
  if (error instanceof Error && error.name === 'AbortError') return false
  // 已等满单次请求超时，立即回落/报错比再叠两轮超时更快恢复
  if (error instanceof Error && error.name === 'TimeoutError') return false

  const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : null
  const status =
    typeof record?.status === 'number'
      ? record.status
      : typeof record?.statusCode === 'number'
        ? record.statusCode
        : undefined
  if (status !== undefined && status >= 400 && status < 500) return false

  const message = error instanceof Error ? error.message : String(error ?? '')
  return /failed to fetch|network|timeout|timed out|aborted|econnrefused|connection (refused|reset|closed)|load failed/i.test(
    message,
  )
}

/**
 * 有限次退避重试；仅在 isRetryableLoadError 判定为可重试且未失效时重试。
 *
 * ⚠️ 退避必须短：这是**首屏阻塞路径**，用户在盯着加载动画。
 * 原先是 [500, 1500, 3000]，最坏情况单是等待就 5 秒；再叠加 4 次请求本身的耗时
 * （隧道下每次约 1s），一次失败的首屏能拖到十几秒甚至几十秒 —— 正是「加载好慢」。
 *
 * 现在改为 [300, 800]（最多 3 次尝试，总退避 1.1s）。瞬态抖动通常第一次重试就恢复；
 * 真连不上时，尽快把错误交给用户（显示重试按钮）比让他干等更有用。
 */
const LOAD_RETRY_DELAYS = [300, 800]

async function withLoadRetry<T>(fn: () => Promise<T>, isStale: () => boolean): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt <= LOAD_RETRY_DELAYS.length; attempt += 1) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (isStale() || !isRetryableLoadError(error) || attempt === LOAD_RETRY_DELAYS.length) throw error
      sessionErrorHandler('load session retry', error)
      await new Promise(resolve => setTimeout(resolve, LOAD_RETRY_DELAYS[attempt]))
    }
  }
  throw lastError
}

interface UseSessionManagerOptions {
  sessionId: string | null
  directory?: string // 当前项目目录
  onLoadComplete?: () => void
  onError?: (error: Error) => void
  onSessionMissing?: (sessionId: string) => void
}

/**
 * 历史分页的页大小按「本会话实际的每轮消息数」自适应。
 *
 * 服务端的 limit 是**消息条数**，而我们想要的是**轮次**。固定一个页大小，
 * 普通会话会为 3 轮下载 200 条（实测 947KB），工具密集会话则要翻好几页才凑够
 * 轮次（往返次数翻倍）。自适应后每次上滑基本是「一次往返取够需要的量」。
 */

function messageTimeIncomplete(time?: { completed?: number } | { created: number }) {
  if (!time) return true
  return !('completed' in time) || time.completed == null
}

/**
 * 从 `GET /api/session/{id}` 的返回值里取「会话绑定的模型」。
 *
 * v2 的形状是 `model: { id, providerID, variant }`（注意字段是 `id` 而不是
 * `modelID`），少数路径可能已经归一成 `{ providerID, modelID }`。两种都接受。
 * 缺 providerID 或 modelID 时返回 undefined —— 宁可不恢复，也不要用半条信息
 * 去覆盖用户的正确选择。
 */
function toSessionModelRef(
  session: ApiSession | null | undefined,
): { providerID: string; modelID: string } | undefined {
  if (!session) return undefined
  const raw = (session as { model?: { id?: string; modelID?: string; providerID?: string; variant?: string } }).model
  const providerID = raw?.providerID
  const modelID = raw?.modelID ?? raw?.id
  if (!providerID || !modelID) return undefined
  return { providerID, modelID }
}

function mergePartsForReload(
  localParts: ApiMessageWithParts['parts'],
  apiParts: ApiMessageWithParts['parts'],
): ApiMessageWithParts['parts'] {
  const localById = new Map(localParts.map(part => [part.id, part]))
  return apiParts.map(part => {
    const local = localById.get(part.id)
    if (!local || !('text' in local) || !('text' in part)) return part
    if (typeof local.text !== 'string' || typeof part.text !== 'string') return part
    const text = preferCompatibleText(local.text, part.text)
    if (text === part.text) return part
    return { ...part, text: text as typeof part.text }
  })
}

/**
 * 把服务端快照与本地消息合并。
 *
 * 导出仅为可测试：这是「切后台再回前台后对话变空」这类问题的关键路径，
 * 需要能直接构造「本地有历史 + 快照只有一窗口」的场景来回归。
 */
export function mergeWithLocalStreamingMessages(
  apiMessages: ApiMessageWithParts[],
  localState?: SessionState,
  options?: {
    /**
     * 本地在请求期间被 SSE 推进过。
     *
     * 此时快照是**旧**的：它在服务端生成完之后，本地又收到了新的增量。
     * 对同一条消息，若本地已定稿而快照未定稿，必须保留本地（否则「刷新后
     * 反而少了一段」）；其余情况仍以服务端为准。
     */
    localAdvanced?: boolean
  },
): ApiMessageWithParts[] {
  if (!localState || localState.messages.length === 0) return apiMessages

  const localById = new Map(localState.messages.map(message => [message.info.id, message]))
  const apiIds = new Set(apiMessages.map(m => m.info.id))
  const localAdvanced = options?.localAdvanced ?? false

  // 同 message：仅未定稿时 part 文本不回退；incoming 已 completed 则强制服务端
  const mergedApi = apiMessages.map(apiMessage => {
    const local = localById.get(apiMessage.info.id)
    if (!local) return apiMessage
    /**
     * 本地已定稿、快照未定稿 → 快照是旧的，保留本地。
     *
     * 只在 `localAdvanced` 时启用：否则快照通常更新（服务端刚收尾），
     * 反过来压住它会让我们永远看不到最终版。
     */
    if (localAdvanced && !messageTimeIncomplete(local.info.time) && messageTimeIncomplete(apiMessage.info.time)) {
      return {
        ...toApiMessageWithParts(local),
        info: { ...local.info },
      } as ApiMessageWithParts
    }
    if (!messageTimeIncomplete(apiMessage.info.time)) return apiMessage
    const preserve = local.isStreaming || messageTimeIncomplete(local.info.time) || localState.isStreaming
    if (!preserve) return apiMessage
    return {
      ...apiMessage,
      parts: mergePartsForReload(local.content as ApiMessageWithParts['parts'], apiMessage.parts),
    }
  })

  // D6：本地独有消息（服务端快照未包含）的保留判定，不再只依赖 isStreaming。
  // setMessages 会按最后一条重算 isStreaming，completed→idle 之间可能已为 false，
  // 此时若只按 isStreaming 判定，本地刚流式完成、快照页尚未包含的消息会被整体覆盖丢失。
  //
  // ⚠️ 已定稿且不在快照里的消息**也必须保留**，不能「交给服务端」。
  //
  // 快照天然只覆盖一段窗口（v2 单次 limit 上限 200；骨架首屏更是只有最近几页）。
  // 移动端切后台再回前台会触发 network 重连 → force 重载，若只保留「流式中/未定稿」
  // 的消息，窗口之外的历史会被整段丢掉 —— 实测表现为助手消息全部消失、只剩用户
  // 消息（用户看到的就是「切回来后对话空了一半」）。
  //
  // 服务端快照仍是权威：**在快照里**的消息一律用服务端版本（见上面的 mergedApi），
  // 这里只在「本地有、快照没有」时保留本地副本，属于补集而非覆盖。
  const localOnly = localState.messages.filter(m => !apiIds.has(m.info.id)).map(toApiMessageWithParts)

  if (localOnly.length === 0) return mergedApi

  return [...mergedApi, ...localOnly].sort((a, b) => {
    const aCreated = a.info.time?.created ?? 0
    const bCreated = b.info.time?.created ?? 0
    return aCreated - bCreated
  })
}

/** 同一轮次的在途回拉合并，避免展开 + 悬停预取 + 首屏补拉重复请求。 */
const inflightTurnHydrations = new Map<string, Promise<void>>()

export function resetTurnHydrationCache(): void {
  inflightTurnHydrations.clear()
}

export function useSessionManager({
  sessionId,
  directory,
  onLoadComplete,
  onError,
  onSessionMissing,
}: UseSessionManagerOptions) {
  const loadSequenceRef = useRef<Map<string, number>>(new Map())
  const historyPrefetchGenRef = useRef<Map<string, number>>(new Map())
  /** 每个 session 是否正在加载更早的历史，防止并发 loadMore 造成分页错位 */
  const isLoadingMoreRef = useRef<Map<string, boolean>>(new Map())
  const loadSessionRef = useRef<(sid: string, options?: { force?: boolean; metaOnly?: boolean }) => Promise<void>>(
    async () => {},
  )
  const hydrateTurnRef = useRef<(turnUserMessageId: string) => Promise<void>>(async () => {})
  /**
   * 补回「因内存预算被裁掉的最旧一段」的入口。
   *
   * loadSession 定义在 loadMoreHistory 之前，无法直接引用后者，故经 ref 转发。
   * 用途：首屏一次拉全后被裁剪时自动补缺口，避免会话最前面几轮永久不可见。
   */
  const recoverTrimmedHistoryRef = useRef<((sid: string) => Promise<void>) | null>(null)
  /**
   * 每个 session 初始页加载的 AbortController：切走时取消在途请求。
   * 快速连点多个会话时，旧会话的消息请求即使晚归也会被 seq 丢弃，但取消能
   * 立刻释放连接与解析开销，让新会话的请求更快拿到带宽。
   * 仅用于初始页（getSessionTurnPage 底层不走 singleFlight，取消不会误伤共享请求）。
   */
  const loadAbortRef = useRef<Map<string, AbortController>>(new Map())

  // 使用 ref 保存 directory，避免依赖变化
  const directoryRef = useRef(directory)

  useEffect(() => {
    directoryRef.current = directory
  }, [directory])

  // ============================================
  // Load Session
  // ============================================

  const loadSession = useCallback(
    async (sid: string, options?: { force?: boolean; metaOnly?: boolean }) => {
      const force = options?.force ?? false
      /**
       * `metaOnly`：只刷新会话级元数据，不碰消息。
       *
       * 与 `force` 是**正交**的两件事，此前混在 `force` 一个开关上：
       *   - `metaOnly: true`  → 标题/目录/分页游标/模型等，绝不覆盖消息
       *   - `force: true`     → 消息也要用服务端权威版本覆盖（即使本地正在流式）
       *
       * 合并成一个开关的后果：想让标题刷新就得接受消息被覆盖，想保住正在流式的
       * 内容就只能连标题一起放弃。多端场景下尤其致命 —— B 端拿到中途快照后，
       * 唯一能纠错的路径被「正在流式」挡掉，而只想刷新标题的调用又不敢传 force。
       */
      const metaOnly = options?.metaOnly ?? false
      if (force && !metaOnly) onionProjectionStore.clearSession(sid)

      /**
       * 本地内容代际：请求发出前记一份，落地时比对。
       *
       * 快照与 SSE 是两条并发通道，快照可能比本地已收到的增量**更旧**。
       * 此前落地时直接 `setMessages` 覆盖，旧快照会把期间到达的新内容盖掉
       * （表现为「刷新后反而少了一段」）。记下代际，落地时若本地已前进，
       * 就改为合并保留本地更新。
       */
      const snapshotGeneration = messageStore.getSessionChangeVersion(sid)

      /**
       * 撤销态本地代际:同样在请求发出前记一份。
       *
       * 撤销/重做是**本地先落状态**的(见 handleUndoWithAnimation 的乐观提交),
       * 而本次请求的 sessionInfo 可能在 stage 落库之前就已发出、`revert` 仍是
       * 旧值(null 或上一个撤销点)。若拿它覆盖本地,表现就是「消息进入编辑态,
       * 又立刻弹回对话,过一会儿才回来」。落地时代际变了就跳过,不碰撤销态。
       */
      const revertGeneration = messageStore.getRevertGeneration(sid)

      const seq = (loadSequenceRef.current.get(sid) ?? 0) + 1
      loadSequenceRef.current.set(sid, seq)
      const isStale = () => loadSequenceRef.current.get(sid) !== seq

      // 每次加载前取消该 session 上一次在途的初始页请求（重载/切走都会走到这里）
      loadAbortRef.current.get(sid)?.abort()
      const abortController = new AbortController()
      loadAbortRef.current.set(sid, abortController)

      const dir = directoryRef.current

      // 检查是否已有消息（SSE 可能已经推送了）
      const existingState = messageStore.getSessionState(sid)
      const hasExistingMessages = existingState && existingState.messages.length > 0
      const hasLoadedBaseline = existingState?.loadState === 'loaded' && !existingState?.isStale

      // 如果已经有消息且正在 streaming，不能覆盖消息，但仍需加载元数据
      // 仅在「已经完整加载过」时才跳过覆盖；
      // 对于仅靠 SSE 暂存出来的 session（loadState=idle），仍要做一次完整拉取
      //
      // ⚠️ `force` 不再被这条挡住。
      //
      // 原来这里写成「force 模式下也不覆盖正在 streaming 的消息」，于是重连、
      // 轮次定稿这类**明确要求以服务端为准**的场景也被跳过 —— 多端时 B 端
      // 一旦拼错内容就再无纠正机会。现在：force 直接穿透（下面用服务端版本
      // 覆盖），普通加载与 metaOnly 仍走这条轻量分支。
      if (!force && (metaOnly || (hasExistingMessages && existingState.isStreaming && hasLoadedBaseline))) {
        // 异步加载 session 元数据（不阻塞）
        const dir = directoryRef.current
        const serverId = sessionKeyToServerId(sid)
        /**
         * `metaOnly` 只取会话元数据：连 turn page 都不发。
         *
         * 该分支的用途是「标题/目录/模型等变了，但消息不能动」。顺手拉一页消息
         * 既浪费（结果只用来读分页游标），又会在慢网下拖住整次刷新。
         */
        const pagePromise = metaOnly
          ? Promise.resolve({ ok: true as const, page: null })
          : getSessionTurnPage(sid, INITIAL_TURN_LIMIT, undefined, dir, serverId, {
              signal: abortController.signal,
            })
              .then(page => ({ ok: true as const, page }))
              .catch(() => ({
                ok: false as const,
                page: { messages: [] as ApiMessageWithParts[], nextCursor: undefined, hasMore: false },
              }))
        Promise.all([getSession(sid, dir, serverId).catch(() => null), pagePromise])
          .then(([sessionInfo, pageResult]) => {
            if (isStale()) return

            messageStore.updateSessionMetadata(sid, {
              ...(pageResult.ok && pageResult.page
                ? {
                    hasMoreHistory: pageResult.page.hasMore,
                    historyCursor: pageResult.page.nextCursor,
                    compactedAt: pageResult.page.compactedAt,
                    compactionMarker: pageResult.page.compaction,
                    compactions: pageResult.page.compactions,
                  }
                : {}),
              directory: sessionInfo?.directory ?? dir ?? '',
              title: sessionInfo?.title,
            })
            /**
             * 这条分支同样是「轮次已结束」的权威校正入口。
             *
             * ⚠️ 实测故障（2026-10-31，arm 主机 ses_e6dc660c7ffe6Xn7Xdra1K0YpH）：
             * 对话跑到第 6 步才打开页面 → 首屏是中途快照 → 此后只有 ephemeral
             * delta 在补。轮次结束时服务端已 idle，但这里的 `page` 才用来取分页
             * 游标，**没有**读 `page.idle`，也没调用 `settleByAuthoritativeIdle`：
             *   - 本地末条 assistant 永远拿不到 completed → 界面一直「处理中」；
             *   - `isLastTurnComplete` 永远不会判「不完整」→ 不给服务端对账；
             *   - 正文定格在 29 字（服务端完整 739 字），刷新才恢复。
             *
             * 与下面 `shouldKeepStreamingOnly` 分支不同，这里必须**先**把
             * `lastTurn` 写进 store：`settleByAuthoritativeIdle` 从 store 读它。
             */
            const idle = pageResult.ok ? pageResult.page?.idle : undefined
            if (idle) {
              const lastTurn = {
                at: idle.at,
                outcome: idle.outcome,
                ...(idle.error ? { error: idle.error } : {}),
              }
              messageStore.updateSessionMetadata(sid, { loadState: 'loaded', lastTurn })
              messageStore.settleByAuthoritativeIdle(sid)
            }
          })
          .catch(() => {
            // 元数据加载失败不影响 streaming，静默忽略
          })
        if (!isStale()) {
          onLoadComplete?.()
        }
        return
      }

      const prefetchGen = (historyPrefetchGenRef.current.get(sid) ?? 0) + 1
      historyPrefetchGenRef.current.set(sid, prefetchGen)
      const isPrefetchStale = () => historyPrefetchGenRef.current.get(sid) !== prefetchGen
      clearHistoryPrefetch(sid)

      // 已有可显示内容时，刷新走「后台替换」而不打回 loading。
      //
      // ChatPane 用 `loadState === 'loaded'` 决定是否挂载 ChatArea，回落成
      // loading 会卸载已渲染的对话、闪一次全屏 loading、再重新挂载并跳回顶部
      // ——用户看到的就是「切换主机 / 重连 / 切回前台时对话整个刷新一遍」。
      // 保留 loaded 状态让旧内容留在屏上，数据到达后原地替换，滚动位置不丢。
      // 只有首次加载（屏上还没有内容）才需要 loading 占位并显示骨架。
      const hasContentToKeep =
        !!existingState && (existingState.loadState === 'loaded' || existingState.messages.length > 0)
      if (!hasContentToKeep) {
        messageStore.setLoadState(sid, 'loading')
      }

      try {
        // 并行加载 session 信息和消息（传递 directory）。
        // 瞬态网络失败（本地 serve 短暂未就绪、传输层抖动）自动重试，避免
        // 首屏或重连时一次 Failed to fetch 就把用户卡在错误页。
        const serverId = sessionKeyToServerId(sid)
        /**
         * 首屏优先走**轮次骨架**，拿不到再退回按量分页。
         *
         * 骨架由主机 Agent（agent-rust）实现：按轮投影成「用户提问 + 最终回复 +
         * 过程计数」，reasoning 与工具过程留在服务端。实测同一个 168 轮 / 7000 条
         * 消息的会话：
         *   - 按量分页（多页 × 数百 KB，加上 18MB 的大纲补全）
         *   - 骨架（单请求）                 0.39 MB
         * 而且骨架天然是「整段」的，首屏一次到手，不必上滑补历史。
         *
         * ⚠️ 前置条件是主机 Agent 已升级。旧版 Agent 不认识 `X-Lightweight: skeleton`，
         * 会把它原样透传给 opencode（不带 X-Lightweight 响应头）——此时请求拿到的是
         * **单条**普通消息，不是整段，退回分页即可，不会白下载。
         *
         * 探测本身很便宜（只要响应头，body 立刻 cancel），因此**首次加载等它一下**
         * 比「先分页、下次才用骨架」更划算：探测约一个隧道往返，而分页要多拉几 MB。
         * 已知支持时直接命中缓存，不额外等待。
         */
        const sessionInfoPromise = getSession(sid, dir, serverId).catch(() => null)

        let skeletonSupported = peekLightweightSupport(serverId) === true
        if (peekLightweightSupport(serverId) === undefined) {
          skeletonSupported = await probeLightweightSupport(sid, dir, serverId).catch(() => false)
        }
        // 99% 的历史会话在本地 activeSessionStore 里是空闲（null）；
        // 若等骨架返回后再串行查 getSessionStatus，会白白多等一整次网络往返。
        // 在已知支持骨架且本地无运行态时，直接与骨架并行发起状态查询。
        const initialLocalStatus = activeSessionStore.getSessionStatus(sid)
        const sessionStatusPromise =
          skeletonSupported && initialLocalStatus == null ? getSessionStatus(dir, serverId).catch(() => null) : null
        const skeleton = skeletonSupported
          ? await withLoadRetry(
              () => getSessionLightweightMessages(sid, dir, serverId, { signal: abortController.signal }),
              isStale,
            ).catch(() => null)
          : null

        if (skeleton && skeleton.messages.length > 0) {
          const sessionInfo = await sessionInfoPromise
          if (isStale()) return

          /**
           * 骨架 + 未定稿轮次补拉（方案 A）。
           *
           * 骨架只覆盖**已定稿**的历史轮次。正在生成的那一轮被 Agent 标成
           * `settled: false` 并从骨架里剔除 —— 因为骨架给的是「此刻的截断快照」，
           * 而后续 `session.text.delta` 是 ephemeral（不重放、不带 seq），
           * 前端无法判断新 delta 与快照是否重叠，直接拼会重复或错位。
           *
           * 所以这一轮单独用完整消息拉取：轮次规模通常几十条，成本可控，
           * 而且拿到的是「当前完整正文」，后续 delta 可以安全追加。
           */
          /**
           * ⚠️ 这一段失败 = **正在进行的回复整段消失**（骨架里没有它，补拉也没
           * 拿到）。此前 catch 静默吞掉、锚点找不到时 tailMessages 为空，
           * 于是页面只剩历史轮次 —— 用户看到的就是「刷新后最新回复一片空白」。
           *
           * 因此这里：失败自动重试；锚点找不到时退化为「从最后一条 user 开始」，
           * 而不是直接放弃。
           */
          /**
           * 首屏 summary 响应内联返回的最新尾轮过程（`tail=process`）。
           *
           * 新版 Agent 会在同一响应里把最新一轮（含未定稿轮）的完整有序过程带回，
           * 前端无需再串行发一次 turn 请求，也不会先显示缺尾轮的半截骨架。
           */
          let tailMessages: ApiMessageWithParts[] = skeleton.tailMessages ?? []
          const inlineTailTurnId = tailMessages.find(m => m.info.role === 'user')?.info.id ?? skeleton.tailTurnId
          /**
           * 需要按完整消息补拉的轮次。
           *
           * 后端标记（`settled: false`）之外，还要补偿「会话仍在运行但骨架没标
           * 未定稿」的最后一轮 —— 详见 `resolveUnsettledTurnIds` 的说明。
           */
          const turnsMap = skeleton.turns
          const tailTurnId =
            inlineTailTurnId ??
            (skeleton.unsettledTurns ?? []).slice(-1)[0] ??
            (turnsMap && turnsMap.size > 0 ? [...turnsMap.keys()].pop() : undefined)
          let sessionIsRunning = false
          if (tailTurnId && (skeleton.unsettledTurns ?? []).length === 0) {
            try {
              /**
               * A2：本地运行态优先，命中才省下回源；只有本地**没有运行证据**时才
               * 发网络请求，因此至多只会少发、不会多发。
               *
               * `activeSessionStore.statusMap` 与服务端同源（fetchAndInitialize /
               * 周期对账 / SSE 都在维护，见 useGlobalEvents），键就是**复合 key**
               * （`sid` 可直接查）；`getSessionStatus` 返回的 map 以**裸 session id**
               * 为键（`nativeActiveSessions` 直接透传 `/api/session/active`），
               * 回源时须解析成裸 id 再查，否则永远查不到 —— 补偿分支会静默失效。
               *
               * 为什么「本地非运行态」不能直接采信、必须回源：statusMap 只含
               * busy/retry（idle 且无 pending 即被移除），且 fetchActiveScopeData
               * 还按 directory 分片，别的目录里在跑的会话不会出现在本地，因此
               * 「本地没有」≠「服务端没在跑」。这里只用本地**正向证据**跳过请求，
               * 判定语义与旧实现完全一致。
               */
              const localStatus = activeSessionStore.getSessionStatus(sid)
              sessionIsRunning = localStatus != null && (localStatus.type === 'busy' || localStatus.type === 'retry')
              if (localStatus == null) {
                const statusMap = sessionStatusPromise
                  ? await sessionStatusPromise
                  : await getSessionStatus(dir, serverId).catch(() => null)
                const state = statusMap?.[sessionKeyToSessionId(sid)]
                sessionIsRunning = state?.type === 'busy' || state?.type === 'retry'
              }
            } catch {
              // 状态查询失败：不影响正常加载，只是不做这次补偿
            }
          }
          const unsettledTurns = resolveUnsettledTurnIds(skeleton.unsettledTurns, tailTurnId, sessionIsRunning)
          const unsettledSet = new Set(unsettledTurns)
          const inlineTailCoversUnsettled =
            unsettledTurns.length > 0 &&
            unsettledTurns.every(
              turnId =>
                turnId === inlineTailTurnId || tailMessages.some(m => m.info.role === 'user' && m.info.id === turnId),
            )
          /**
           * ⚠️ 不能在尾轮补拉完成前先把 skeleton.messages 单独上屏。
           *
           * 骨架剔除了未定稿末轮；提前 setMessages 并结束 loading 会让首屏先
           * 展示上一轮，等 tail 回来才跳到最新一轮 —— 用户看到的就是「打开
           * 会话先显示倒数第二个对话」。必须等 tailMessages 合并后一次性落地。
           */
          if (unsettledTurns.length > 0 && !inlineTailCoversUnsettled) {
            /**
             * 取「正在进行的这一轮」的完整消息。
             *
             * ⚠️ 单页 200 条常常不够：实测有一轮 218 条 assistant 消息，
             * 从最新端取 200 条时**把该轮的 user 消息挤出了窗口**。
             * 而前端按 user 切分轮次，没有 user 打头的 assistant 会被整体
             * 丢弃（见 chatPageModel 的 `currentUserCreated == null → continue`）
             * —— 于是最新一轮从页面上彻底消失。
             *
             * 因此必须按游标向前翻页，直到拿到该轮的 user 消息为止。
             * 按消息条数预算（约 2000 条）换算页数上限，避免小页时 10 页就只回翻 200 条。
             */
            // mcode 没有轻量投影，小页足以覆盖多数最新轮，避免为一条
            // 刚开始的轮次把整页 200 条（约 2MB）原始消息拉回来。
            const tailPageLimit = getHarnessId(serverId) === 'mcode' ? 20 : LIGHTWEIGHT_MESSAGE_LIMIT
            const MAX_TAIL_PAGES = Math.max(10, Math.ceil(2000 / tailPageLimit))

            const pickTurnStart = (messages: ApiMessageWithParts[]) => {
              const exact = messages.findIndex(m => m.info.role === 'user' && unsettledSet.has(m.info.id))
              if (exact >= 0) return messages.slice(exact)
              for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i].info.role === 'user') return messages.slice(i)
              }
              return messages
            }

            // 最新一轮属于实时层：始终用原始消息拉取，不做过程投影/截断，
            // 这样后续 SSE delta 能直接落在完整消息上，不会出现投影快照与流式
            // 正文重复或错位。按页回翻直到拿到本轮 user 起点。
            if (tailMessages.length === 0) {
              let cursor: string | undefined
              let collected: ApiMessageWithParts[] = []
              /** 是否已找到本轮起点（user 消息） */
              let foundTurnStart = false

              for (let pageIndex = 0; pageIndex < MAX_TAIL_PAGES; pageIndex++) {
                if (isStale() || abortController.signal.aborted) return
                const page: Awaited<ReturnType<typeof getSessionMessagePage>> | null = await withLoadRetry(
                  () =>
                    getSessionMessagePage(sid, tailPageLimit, cursor, dir, serverId, {
                      signal: abortController.signal,
                      timeoutMs: 15_000,
                    }),
                  isStale,
                ).catch(() => null)
                if (!page || page.messages.length === 0) break

                collected = [...page.messages, ...collected]

                // 本轮起点有两种判定：命中 unsettled 的 user id，或页内出现任何 user
                const hasTurnUser = page.messages.some(m => m.info.role === 'user' && unsettledSet.has(m.info.id))
                const hasAnyUser = page.messages.some(m => m.info.role === 'user')
                if (hasTurnUser || hasAnyUser) {
                  foundTurnStart = true
                  break
                }

                // 没有 user 说明这一轮还没到头，继续向前
                if (!page.nextCursor) break
                cursor = page.nextCursor
              }

              if (foundTurnStart) {
                tailMessages = pickTurnStart(collected)
              } else {
                /**
                 * 翻满上限仍未找到 user（异常数据）：保留已有消息。
                 *
                 * 这些消息没有 user 打头会被切分逻辑丢弃，但不塞进去更糟 ——
                 * 至少 store 里留下了它们，后续 loadMoreHistory 补到 user 时
                 * 能自然接上。
                 */
                tailMessages = collected
              }
            }
          }

          if (isStale() || abortController.signal.aborted) return

          const localAdvanced = !force && messageStore.getSessionChangeVersion(sid) !== snapshotGeneration
          const currentState = messageStore.getSessionState(sid)
          /**
           * 尾轮补拉成功后，骨架里同轮的压缩快照必须剔除（以完整消息为准）。
           * 否则两份并存 → 步数双倍 + needsHydrate 为真 → 展开时再次回拉并显示加载占位。
           */
          const replacedTurnId =
            tailMessages.length > 0 ? tailMessages.find(message => message.info.role === 'user')?.info.id : undefined
          const skeletonForMerge = replacedTurnId
            ? dropSkeletonTurns(skeleton.messages, new Set([replacedTurnId]))
            : skeleton.messages
          const mergedMessages = mergeWithLocalStreamingMessages(
            tailMessages.length > 0 ? [...skeletonForMerge, ...tailMessages] : skeleton.messages,
            currentState,
            { localAdvanced },
          )

          const sessionModel = toSessionModelRef(sessionInfo)
          const sessionAgent = sessionInfo?.agent || undefined
          const configModel = skeleton.config?.model
          const configAgent = skeleton.config?.agent
          const resolvedModel = configModel
            ? { providerID: configModel.providerID, modelID: configModel.modelID }
            : sessionModel
          const resolvedAgent = configAgent?.agent ?? sessionAgent
          const lastTurn = skeleton.idle
            ? {
                at: skeleton.idle.at,
                outcome: skeleton.idle.outcome,
                ...(skeleton.idle.error ? { error: skeleton.idle.error } : {}),
              }
            : undefined

          messageStore.setMessages(sid, mergedMessages, {
            directory: sessionInfo?.directory ?? dir ?? '',
            title: sessionInfo?.title,
            /**
             * 骨架首屏只取最近几页（约 0.7s），更早的轮次留待上滑再取。
             *
             * `nextCursor` 是主机 Agent 回的 v2 消息游标：带着它再请求一次骨架
             * 就能拿到更早一段。此前这里写死 `hasMoreHistory: false`，于是
             * 「一次取全」变成「永远只有最近几页」——上滑到底也拉不到更早的历史。
             */
            hasMoreHistory: skeleton.nextCursor != null,
            historyCursor: skeleton.nextCursor,
            /**
             * 只有真正读到了会话详情才传达 revert 态。
             *
             * `sessionInfo` 可能是 null（请求失败）或来自一次**早于 stage 的**
             * 请求（loadSession 里 sessionInfoPromise 与骨架并发，撤销刚发生时
             * 它可能还没有 revert）。这时若传 `null`，setMessages 会认为
             * 「服务端确认无撤销」而清掉本地刚建立的撤销态 —— 表现就是
             * 「点了撤销、消息闪一下又全回来了」。传 undefined 表示「本次不涉及」，
             * 保留本地状态。
             */
            ...(sessionInfo && messageStore.getRevertGeneration(sid) === revertGeneration
              ? { revertState: sessionInfo.revert ?? null }
              : {}),
            compactedAt: skeleton.compactedAt,
            compactionMarker: skeleton.compaction,
            ...(skeleton.compactions ? { compactions: skeleton.compactions } : {}),
          })
          if (resolvedModel || resolvedAgent || lastTurn) {
            messageStore.updateSessionMetadata(sid, {
              ...(resolvedModel ? { model: resolvedModel } : {}),
              ...(resolvedAgent ? { agent: resolvedAgent } : {}),
              ...(lastTurn ? { lastTurn } : {}),
            })
          }
          if (skeleton.turns) messageStore.setTurnSkeleton(sid, skeleton.turns)
          /**
           * 骨架带回的后台任务。
           *
           * 骨架剥掉了工具 part，前端无法自己从消息推导（判据 metadata.shellID
           * 与被剥掉的回执文本），所以由主机 Agent 单独带回并在这里落到实时表。
           *
           * ⚠️ 这些状态是**主机 Agent 从历史消息推导**出来的，只能证明任务曾经
           * 启动过，不能证明它已经结束。因此标记为非权威：随后 `shell.list`
           * 校正或 `shell.created` 事件可以立刻把它纠正成 running。
           * 之前这里没做这个区分，叠加 store 的「终态不可回退」，
           * 真正在跑的后台任务就被永久钉在「已完成」上。
           */
          for (const job of skeleton.backgroundJobs ?? []) {
            /**
             * 状态交给 `shell.list` 校正，这里只放一个**非权威**占位。
             *
             * 主机 Agent 对「轮次已定稿但没收到完成通知」的后台任务写 unknown
             * —— 它从历史消息无法判断任务是否还在跑。这里先按已完成占位
             * （历史任务绝大多数确实已结束），随后 `useReconcileRunningShells`
             * 会用 `shell.list` 把真正还在跑的改成 running。
             *
             * ⚠️ 不能把 unknown 当成 running 占位：那样面板会在没有任何任务
             * 运行时显示一大片「运行中」（实测出现 13/30 的误报）。
             */
            backgroundJobStore.set(sid, {
              id: job.id,
              status: job.status === 'unknown' ? 'completed' : (job.status as BackgroundJobStatus),
              // 骨架里没有任务时间戳：用会话最后一条消息的时间兜底，
              // 而不是 Date.now()（否则「已结束」会显示成刚刚结束）
              at: skeleton.messages[skeleton.messages.length - 1]?.info.time?.created ?? Date.now(),
              title: job.title,
              // 骨架里任务挂在轮次上：用轮次 id 当跳转锚点（此前为空，
              // 于是面板点条目毫无反应）
              ...(job.messageId ? { messageId: job.messageId } : {}),
              // 推导出来的状态：允许被实时事件 / shell.list 校正
              authoritative: false,
            })
          }
          onLoadComplete?.()

          const tailCursor = skeleton.nextCursor
          if (tailCursor) {
            const signal = abortController.signal
            scheduleHistoryBackfill(() => {
              void (async () => {
                let cursor: string | undefined = tailCursor
                /**
                 * 预取页数上限。
                 *
                 * 原来会一直循环到最早：大会话 132 轮 / 3400 条消息会连续发出 8+ 个
                 * 骨架请求（每个 50 条原始页 + 投影），全部走低优先级池占着隧道，
                 * 用户此时发送/切换会话的请求都被挤在它们后面 —— 表现为远程连接
                 * 比本地慢很多。只预取最近几页（覆盖继续上滑的前两次），更早的由
                 * loadMoreHistory 按需拉取。
                 */
                const MAX_PREFETCH_PAGES = 3
                let prefetchedPages = 0
                while (cursor && prefetchedPages < MAX_PREFETCH_PAGES) {
                  if (isPrefetchStale() || signal.aborted) return
                  const older: Awaited<ReturnType<typeof getSessionLightweightMessages>> | null =
                    await getSessionLightweightMessages(sid, dir, serverId, { cursor }).catch(() => null)
                  if (!older || isPrefetchStale() || signal.aborted) return
                  const nextCursor: string | undefined = older.nextCursor
                  if (older.messages.length === 0 && !nextCursor) return
                  pushHistoryPrefetch(sid, {
                    fromCursor: cursor,
                    messages: older.messages,
                    turns: older.turns,
                    nextCursor,
                    compactedAt: older.compactedAt,
                    compaction: older.compaction,
                    compactions: older.compactions,
                  })
                  prefetchedPages += 1
                  if (older.messages.length > 0) {
                    const entries = extractTurnOutlineEntries(
                      older.messages.map(message => toUIMessage(message, { serverId, sessionId: sid })),
                    )
                    if (entries.length > 0) turnOutlineStore.merge(serverId, sid, entries)
                  }
                  if (!nextCursor || nextCursor === cursor) return
                  cursor = nextCursor
                }
              })()
            })
          }

          /**
           * 骨架路径**必须**也补用量 —— 它是唯一需要补的路径。
           *
           * 骨架投影每轮只留「提问 + 最终回复 + 过程计数」，assistant 消息
           * 不带 tokens。于是 `lastAssistantWithTokens` 为 null，圆环只能按
           * 字符估算、轮次统计全是「—」、TPS 为 0 —— 正是用户看到的
           * 「上下文 0%、发一条消息后才对」（发消息会拉完整消息）。
           *
           * 这条分支下面直接 `return` 了，所以不能指望末尾那个统一调用。
           */
          scheduleBackfillSessionUsage(sid)

          // 后台静默回拉最新已定稿一轮的完整 tool part：仅当主机 Agent 没给出
          // changedFiles 时才有必要 —— 给了清单就已经能渲染 DiffChips；此前无条件
          // 回拉，大会话里最新一轮可达数百条/数 MB，首屏刚出来就立刻再拉一遍，
          // 在隧道上会把后续交互（发消息、切会话）挤到队列后面。
          const inlineTailIsFull = tailMessages.some(m => m.info.role === 'user' && m.info.id === tailTurnId)
          if (tailTurnId && !inlineTailIsFull && !unsettledTurns.includes(tailTurnId)) {
            const tailTurn = turnsMap?.get(tailTurnId)
            const missingChangedFiles = !tailTurn?.changedFiles || tailTurn.changedFiles.length === 0
            if (tailTurn && tailTurn.stepCount > 0 && missingChangedFiles) {
              queueMicrotask(() => {
                if (isStale()) return
                void hydrateTurnRef.current(tailTurnId)
              })
            }
          }
          return
        }

        /**
         * 退回按量分页（主机 Agent 未升级，或骨架拉取失败）。
         *
         * 此时首屏只发「刚好够看」的小页（FIRST_SCREEN_PAGE_LIMIT），其余按需分页：
         * 大会话里「一次取够 N 轮」会让首屏等一个大响应（实测 200 条 947KB），
         * 而用户真正需要先看到的是最近几轮。
         */
        const firstScreen = await withLoadRetry(
          () =>
            getSessionFirstScreen(sid, INITIAL_TURN_LIMIT, dir, serverId, {
              signal: abortController.signal,
              timeoutMs: 15_000,
            }),
          isStale,
        )

        const page = firstScreen

        const sessionInfo = await sessionInfoPromise
        const apiMessages = page.messages

        if (isStale()) return

        // 再次检查：加载期间 SSE 可能已经推送了更多消息
        // force 模式下（重连）始终用服务器数据覆盖，因为本地数据可能不完整
        const currentState = messageStore.getSessionState(sid)
        const shouldKeepStreamingOnly =
          !force &&
          !!currentState &&
          !currentState.isStale &&
          currentState.loadState === 'loaded' &&
          currentState.messages.length > apiMessages.length

        const paging = { hasMoreHistory: page.hasMore, historyCursor: page.nextCursor }

        /**
         * 会话级权威状态，三个来源，优先级从高到低：
         *
         * 1. 消息列表里的 `model-switched` / `agent-switched` / `idle` 记录
         *    （`page.config` / `page.idle`）——最精确，记录了「什么时候切成了什么」；
         * 2. `GET /api/session/{id}` 的 `model` / `agent` 字段——当前生效值；
         * 3. 本地缓存（不在服务端返回值里的情况下兜底）。
         *
         * v2 的 user 消息**没有** model 字段（实测只有 time/text/files），
         * 所以「无痕窗口/新设备打开同一会话显示成默认模型」只能靠前两者还原。
         */
        const sessionModel = toSessionModelRef(sessionInfo)
        const sessionAgent = sessionInfo?.agent || undefined
        const configModel = page.config?.model
        const configAgent = page.config?.agent
        const resolvedModel = configModel
          ? { providerID: configModel.providerID, modelID: configModel.modelID }
          : sessionModel
        const resolvedAgent = configAgent?.agent ?? sessionAgent
        const lastTurn = page.idle
          ? { at: page.idle.at, outcome: page.idle.outcome, ...(page.idle.error ? { error: page.idle.error } : {}) }
          : undefined

        if (shouldKeepStreamingOnly) {
          // SSE 推送的消息比 API 返回的多，说明有新消息，跳过覆盖
          // 但仍需更新元数据，否则 hasMoreHistory 等状态可能停留在默认值
          messageStore.updateSessionMetadata(sid, {
            ...paging,
            directory: sessionInfo?.directory ?? dir ?? '',
            title: sessionInfo?.title,
            loadState: 'loaded',
            compactedAt: page.compactedAt,
            compactionMarker: page.compaction,
            compactions: page.compactions,
            ...(resolvedModel ? { model: resolvedModel } : {}),
            ...(resolvedAgent ? { agent: resolvedAgent } : {}),
            ...(lastTurn ? { lastTurn } : {}),
          })
          /**
           * 保留本地消息 ≠ 放弃校正运行态。
           *
           * 这条分支以前在写完元数据后直接 return，于是「本地条数 ≥ 快照条数」
           * 的中途会话永远拿不到定稿校正：`page.idle` 是服务端说「这一轮已经
           * 结束」的唯一权威信号，而 `settleByAuthoritativeIdle` 只认它（或上一次
           * 加载记下的 `lastTurn`）。错过之后，本地那条未定稿 assistant 会一直
           * 显示「处理中」，也就永远走不到 `isLastTurnComplete` 的服务端对账，
           * 正文定格在半截 —— 只有整页刷新（重建 store）才对齐。
           *
           * 实测（arm 主机 ses_e6dc660c7ffe6Xn7Xdra1K0YpH）：对话跑到第 6 步才
           * 打开页面，轮次结束界面停在 Working / 正文 29 字，服务端完整 739 字，
           * 刷新后 563 字。
           */
          if (lastTurn) {
            activeSessionStore.setSessionIdleAt(sid, lastTurn.at)
            messageStore.settleByAuthoritativeIdle(sid)
          }
          onLoadComplete?.()
          return
        }

        /**
         * 落地前再判一次：期间本地是否已被 SSE 推进。
         *
         * 推进了就说明这份快照是旧的，直接覆盖会丢掉更新过的内容。此时改用
         * `mergeWithLocalStreamingMessages`（它在「快照里有的用服务端、快照里
         * 没有的保留本地」之上，还对未定稿的本地消息保留更长文本），属于补集式
         * 合并而非覆盖。
         *
         * force 的目的正是「以服务端为准」，所以 force 不走这条。
         */
        const localAdvanced = !force && messageStore.getSessionChangeVersion(sid) !== snapshotGeneration
        const mergedMessages = mergeWithLocalStreamingMessages(apiMessages, currentState, { localAdvanced })

        // 设置消息到 store
        messageStore.setMessages(sid, mergedMessages, {
          directory: sessionInfo?.directory ?? dir ?? '',
          title: sessionInfo?.title,
          ...paging,
          // 同上：拿不到会话详情时不覆盖本地撤销态
          ...(sessionInfo && messageStore.getRevertGeneration(sid) === revertGeneration
            ? { revertState: sessionInfo.revert ?? null }
            : {}),
          compactedAt: page.compactedAt,
          compactionMarker: page.compaction,
          compactions: page.compactions,
        })
        // 会话绑定的模型/agent 与轮次结论单独写一次（setMessages 的入参不含这些，
        // 它们不属于「消息页」的语义，而是会话级元数据）。
        if (resolvedModel || resolvedAgent || lastTurn) {
          messageStore.updateSessionMetadata(sid, {
            ...(resolvedModel ? { model: resolvedModel } : {}),
            ...(resolvedAgent ? { agent: resolvedAgent } : {}),
            ...(lastTurn ? { lastTurn } : {}),
          })
        }
        // 记下权威 idle：供「/api/session/active 残留」判据使用（见 activeSessionStore.setSessionIdleAt）
        if (lastTurn) activeSessionStore.setSessionIdleAt(sid, lastTurn.at)
        // 首屏只覆盖最近 INITIAL_TURN_LIMIT 轮，无需压缩；保留调用以应对
        // SSE 已把更早轮次推入内存的情况。
        messageStore.compressHistoricalTurns(sid, RECENT_FULL_TURNS)

        /**
         * 用消息列表里的 `idle` 记录校正「残留的流式态」。
         *
         * 事件负责**及时**（`session.execution.succeeded` 到了就立刻收尾），
         * 而 idle 记录负责**正确**：只要存在一条不早于最后一条 assistant 消息的
         * idle 记录，就说明那一轮在服务端已经结束 —— 此时界面还显示「生成中」
         * 纯粹是事件丢失（断线重连、隧道抖动、进程重启）造成的假象。
         *
         * 这一步在下面 `settleByAuthoritativeIdle` 里做了严格的时序校验。
         */
        if (lastTurn) messageStore.settleByAuthoritativeIdle(sid)

        // force 模式（如 SSE 重连）只静默刷新数据，不触发滚动
        if (!force) {
          onLoadComplete?.()
        }

        /**
         * 首屏已上屏：在后台把剩余轮次补齐，然后**增量前插**。
         *
         * 关键约束（不破坏体验）：
         *   - 不回到 loading 态：ChatArea 已挂载，用户看到的是可读内容；
         *   - 不跳滚动位置：前插保留既有消息对象引用，滚动锚点不变；
         *   - 失败静默：已显示的内容仍然可用，缺口由用户上滑时按需加载。
         *
         * ⚠️ 这里必须用「前插」而不是 setMessages 整表替换：
         * setMessages 会把每条消息都重新构造成新对象（toUIMessage），
         * 于是 React 认为「所有消息都变了」，整条会话被全量重渲染 ——
         * 用户在补齐期间正好开始操作/滚动，就会被这轮重渲染卡住。
         * 前插只新增更早的消息，已渲染的消息对象引用不变，React 直接跳过。
         */
        if (!firstScreen.complete && firstScreen.rest) {
          const restPromise = firstScreen.rest
          void restPromise()
            .then(rest => {
              /**
               * 用本次加载的 abort 信号判废,**不用 `isStale()`**。
               *
               * `isStale()` 比对的是共享的 `loadSequenceRef`,而紧随其后的 trim 恢复
               * (下面的 `recoverTrimmedHistoryRef`)会走 `loadMoreHistory`,它自己也会
               * 递增该序号 —— 续补结果一到就被判为过期、静默丢弃。首次加载若裁过内存
               * (大会话首屏最常见的形态),「后台补齐剩余轮次」就永远不生效。
               * abort 信号只在「新的一次 loadSession / 切走会话」时触发,正是应当
               * 作废续补的场景。
               */
              if (abortController.signal.aborted) return
              // 期间用户可能已切走/重新加载，只在仍是同一请求时替换
              const latest = messageStore.getSessionState(sid)
              if (!latest) return
              // 只取「本次新拿到的更早消息」：首屏那些已经在内存里了。
              const existingIds = new Set(latest.messages.map(m => m.info.id))
              const older = rest.messages.filter(m => !existingIds.has(m.info.id))
              if (older.length === 0) {
                // 没有新内容：只更新分页游标，避免停在旧游标上反复空拉。
                messageStore.prependMessages(sid, [], rest.hasMore, rest.nextCursor, {
                  compactedAt: rest.compactedAt,
                  compaction: rest.compaction,
                })
                return
              }
              messageStore.prependMessages(sid, older, rest.hasMore, rest.nextCursor, {
                compactedAt: rest.compactedAt,
                compaction: rest.compaction,
              })
              messageStore.compressHistoricalTurns(sid, RECENT_FULL_TURNS)
            })
            .catch(() => {
              // 补齐失败：保留首段内容，用户上滑时会再触发按需加载
            })
        }

        // 首屏若因内存预算裁掉了最旧的一段，自动把缺口补回来。
        //
        // 不这么做的话缺口只能靠用户手动上滑到顶才可能补 —— 而那条路径还有
        // userScrolled 判定问题，实际表现为「会话最前面几轮永远看不到」。
        // 这里在加载完成后主动补一次，让首屏即完整；补拉失败不影响已渲染内容。
        if (messageStore.getTrimmedCount(sid) > 0) {
          void recoverTrimmedHistoryRef.current?.(sid)
        }

        // 后台补会话累计用量：`session.usage.updated` 是 ephemeral 事件，重连/刷新
        // 后不会再补发，此时统计会退化成「按已加载消息累加」（首屏仅 50 条，
        // 真实上下文 300+ 条 → 数字小一个数量级）。`session.context` 能补上这个洞。
        // 不 await：纯补数据，失败/慢都不该影响首屏。
        scheduleBackfillSessionUsage(sid)
      } catch (error) {
        if (isStale() || abortController.signal.aborted) return
        sessionErrorHandler('load session', error)
        messageStore.setLoadError(sid, toLoadMessageError(error))
        if (isSessionNotFoundError(error)) {
          onSessionMissing?.(sid)
        }
        onError?.(error instanceof Error ? error : new Error(String(error)))
      }
    },
    [onLoadComplete, onError, onSessionMissing],
  )

  // 保持 ref 同步，避免 effect 依赖 loadSession 导致重复触发
  useEffect(() => {
    loadSessionRef.current = loadSession
  }, [loadSession])

  // ============================================
  // Load More History
  // ============================================

  const loadMoreHistory = useCallback(
    async (targetSessionId?: string) => {
      const sid = targetSessionId ?? sessionId
      if (!sid) return

      // 并发保护：同一 session 只允许一个 loadMore 在途
      if (isLoadingMoreRef.current.get(sid)) return

      const state = messageStore.getSessionState(sid)
      if (!state) return

      const dir = state.directory || directoryRef.current
      const before = state.historyCursor
      // 进入条件：要么有服务端游标，要么服务端说还有更早，要么本地存在被裁剪的
      // 内存缺口。最后一项必须有 —— 裁剪不再置 hasMoreHistory（否则大会话会陷入
      // 空拉循环），缺口信息只能从 trimmedCount 拿到。
      const trimmed = messageStore.getTrimmedCount(sid)
      if (!before && !state.hasMoreHistory && trimmed === 0) return

      // 与 loadSession 相同的序号校验：仅当本次请求仍是最新请求时才应用结果
      const seq = (loadSequenceRef.current.get(sid) ?? 0) + 1
      loadSequenceRef.current.set(sid, seq)
      const isStale = () => loadSequenceRef.current.get(sid) !== seq

      isLoadingMoreRef.current.set(sid, true)
      try {
        const serverId = sessionKeyToServerId(sid)

        /**
         * 骨架路径：上滑继续取更早的**骨架页**。
         *
         * 首屏只翻最近几页（保 0.7s 出内容），更早的轮次在这里按同一游标续取。
         * 不能退回按量分页 —— 那会把已被剥掉的过程正文重新拉一遍（单页可达
         * 数百 KB），而用户当前只想看到更早的「用户提问 + 回复」。
         */
        if (state.loadedFromSkeleton && before) {
          const prefetched = takeHistoryPrefetch(sid, before)
          if (prefetched) {
            const latest = messageStore.getSessionState(sid)
            if (!latest) return
            const existing = new Set(latest.messages.map(m => m.info.id))
            const prepend = prefetched.messages
              .filter(m => !existing.has(m.info.id))
              .sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0))
            const prefetchOptions = {
              ...(prefetched.compactedAt != null ? { compactedAt: prefetched.compactedAt } : {}),
              ...(prefetched.compaction ? { compaction: prefetched.compaction } : {}),
              ...(prefetched.compactions ? { compactions: prefetched.compactions } : {}),
            }
            if (Object.keys(prefetchOptions).length > 0) {
              messageStore.prependMessages(
                sid,
                prepend,
                prefetched.nextCursor != null,
                prefetched.nextCursor,
                prefetchOptions,
              )
            } else {
              messageStore.prependMessages(sid, prepend, prefetched.nextCursor != null, prefetched.nextCursor)
            }
            if (prefetched.turns && prefetched.turns.size > 0) {
              messageStore.mergeTurnSkeleton(sid, prefetched.turns)
            }
            return
          }
          const older = await getSessionLightweightMessages(sid, dir, serverId, {
            cursor: before,
          })
          if (isStale()) return
          const latest = messageStore.getSessionState(sid)
          if (!latest) return
          const existing = new Set(latest.messages.map(m => m.info.id))
          const prepend = older.messages
            .filter(m => !existing.has(m.info.id))
            .sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0))
          const olderOptions = {
            ...(older.compactedAt != null ? { compactedAt: older.compactedAt } : {}),
            ...(older.compaction ? { compaction: older.compaction } : {}),
            ...(older.compactions ? { compactions: older.compactions } : {}),
          }
          if (Object.keys(olderOptions).length > 0) {
            messageStore.prependMessages(sid, prepend, older.nextCursor != null, older.nextCursor, olderOptions)
          } else {
            messageStore.prependMessages(sid, prepend, older.nextCursor != null, older.nextCursor)
          }
          if (older.turns && older.turns.size > 0) {
            messageStore.mergeTurnSkeleton(sid, older.turns)
          }
          return
        }

        /**
         * 页大小按「本会话实际的每轮消息数」自适应。
         *
         * 服务端的 limit 是**消息条数**，而我们想要的是**轮次**。两者比例差别极大：
         * 普通聊天一轮 2~4 条消息；工具密集的会话一轮可达 30+ 条（实测某会话
         * 4810 条消息只有 135 个用户轮次 ≈ 35 条/轮）。
         *
         * 固定一个大的 limit（比如 200）时，普通会话会为了 3 轮去下载 200 条
         * （实测 947KB）；固定一个小的 limit 时，工具密集会话要翻好几页才能凑够
         * 轮次，字节数一样但往返次数翻倍。
         *
         * 所以按已加载部分的密度反推需要多少条，一次取够，**一轮往返搞定**，
         * 且不超出实际需要的量。
         */
        const userCount = state.messages.reduce((count, m) => count + (m.info.role === 'user' ? 1 : 0), 0)
        // 样本不足 2 个用户轮次时密度不可信（首屏那十几条常常一条用户消息都没有），
        // 交给 estimateHistoryPageSize 用默认值。
        const messagesPerTurn = userCount >= 2 ? state.messages.length / userCount : 0
        const pageLimit = estimateHistoryPageSize(messagesPerTurn, HISTORY_TURN_BATCH_SIZE)
        // 按完整轮次向前加载：
        // - 有游标：以游标为界向前取一批。
        // - 无游标但有内存缺口：按「当前条数 + 缺口」重拉最新一页，把被裁掉的
        //   那段补回来；多留一档余量以便顺带探测更早内容。
        // - 无游标也无缺口：服务端说还有更早（旧版 serve 不给游标），从最新端
        //   按增大条数重拉，避免 limit 递增的 O(N²) 重拉。
        const targetTurns = HISTORY_TURN_BATCH_SIZE
        let page: Awaited<ReturnType<typeof getSessionTurnPage>>
        if (before) {
          page = await getSessionTurnPage(sid, targetTurns, before, dir, serverId, { pageLimit })
        } else if (trimmed > 0) {
          // 有内存缺口（窗口超字节上限被从最旧端裁掉）：必须从「内存里最旧一条」
          // 向前翻页补回。此前用 before=undefined 重拉的是**最新**一页，与内存窗口
          // 高度重叠 → 去重后 0 条 → trimmedCount 永不归零 → hasTrimmedHistory 恒真
          // → ChatArea 在顶部无限自动加载（表现为「加载历史记录…」一直转）。
          const oldest = state.messages[0]
          const gapCursor = oldest
            ? encodeBeforeCursor({ info: oldest.info, parts: [] } as ApiMessageWithParts, serverId)
            : undefined
          page = await getSessionTurnPage(sid, targetTurns, gapCursor, dir, serverId, { pageLimit })
        } else {
          // 无游标也无缺口：服务端说还有更早（旧版 serve 不给游标），从最新端
          // 按增大条数重拉，避免 limit 递增的 O(N²) 重拉。
          const wanted = Math.max(targetTurns, Math.ceil(state.messages.length / 2))
          page = await getSessionTurnPage(sid, wanted, undefined, dir, serverId, {
            // 这里要的是「更多」而不是「更早」，页大小跟着 wanted 走，
            // 但同样受自适应上限约束，避免一次性拖回几百 KB。
            pageLimit: Math.min(pageLimit, estimateHistoryPageSize(messagesPerTurn, wanted)),
          })
        }

        // 期间发生了新的加载（loadSession 或再次 loadMore），丢弃本次结果
        if (isStale()) return

        const latestState = messageStore.getSessionState(sid)
        if (!latestState) return

        // 去重 + 按时间排序
        const existingIds = new Set(latestState.messages.map(m => m.info.id))
        const prependCandidates = page.messages
          .filter(m => !existingIds.has(m.info.id))
          .sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0))

        // 补拉结果必须与「本次是否真的补到了更早的连续内容」一致。
        //
        // 重拉路径（无游标）或 v2 边界返回的重叠页（有游标但内容全是已加载的），去重后
        // 可能一条不剩。此时若照抄 page.hasMore，就会把「其实没有更早内容」写成「还有
        // 历史」，ChatArea 随即在顶部反复自动加载 —— 空拉循环。因此只有「确实补进了更早
        // 内容」且服务端仍报 hasMore 时才认定还有历史。
        //
        // 游标：补到内容就前进到新游标；本来没游标（裁剪缺口补拉）也保留新游标，让下一次
        // 能继续向更早翻；只有在「带着游标却没补到任何内容」时清空游标——该游标已耗尽，
        // 留着只会让下一轮拿它再拉一次重叠页，循环不止。
        const madeProgress = prependCandidates.length > 0
        const hasMoreAfter = madeProgress && page.hasMore
        const nextHistoryCursor = madeProgress || !before ? page.nextCursor : undefined

        messageStore.prependMessages(sid, prependCandidates, hasMoreAfter, nextHistoryCursor)
        // 缺口补拉却没拿到任何更早内容 → 最旧一条其实就是会话第一条，缺口是误记。
        // 清掉它，否则 hasTrimmedHistory 恒真会让 ChatArea 在顶部反复空拉。
        if (trimmed > 0 && !madeProgress) messageStore.clearTrimmedGap(sid)
        // 前插后，超出最近 RECENT_FULL_TURNS 轮的旧轮次压缩，控制内存与渲染成本
        messageStore.compressHistoricalTurns(sid, RECENT_FULL_TURNS)
      } catch (error) {
        sessionErrorHandler('load more history', error)
      } finally {
        isLoadingMoreRef.current.set(sid, false)
      }
    },
    [sessionId],
  )

  /**
   * 向前翻页直到目标消息进入内存（侧边轴点到未加载轮次时调用）。
   *
   * 有界循环：最多补拉 MAX_PAGES 批，避免目标不可达时无限翻页；每批仍走
   * loadMoreHistory 的完整轮次分页，命中即停。返回是否已加载到目标。
   */ const loadUntilMessage = useCallback(
    async (messageId: string): Promise<boolean> => {
      if (!sessionId) return false
      const MAX_PAGES = 20
      for (let i = 0; i < MAX_PAGES; i++) {
        const state = messageStore.getSessionState(sessionId)
        if (!state) return false
        if (state.messages.some(m => m.info.id === messageId)) return true
        if (!state.hasMoreHistory && !state.historyCursor) return false
        await loadMoreHistory()
        // loadMoreHistory 未产生新历史时提前结束，避免空转
        const after = messageStore.getSessionState(sessionId)
        if (!after || after.messages.length === state.messages.length)
          return after?.messages.some(m => m.info.id === messageId) ?? false
      }
      const finalState = messageStore.getSessionState(sessionId)
      return finalState?.messages.some(m => m.info.id === messageId) ?? false
    },
    [sessionId, loadMoreHistory],
  )

  // 把「补缺口」入口暴露给 loadSession（后者定义在前，无法直接引用）。
  useEffect(() => {
    recoverTrimmedHistoryRef.current = async (sid: string) => {
      // 补拉失败不冒泡：已渲染内容保持可用，缺口留待下次加载或用户上滑再补。
      await loadMoreHistory(sid).catch(() => {})
    }
    return () => {
      recoverTrimmedHistoryRef.current = null
    }
  }, [loadMoreHistory])

  // ============================================
  // Hydrate Compressed Turn
  // ============================================

  /**
   * 按需回拉某个轮次的完整 parts（展开被压缩的「已处理」折叠块时调用）。
   *
   * 两种压缩形态，处理方式不同：
   *
   * 1. **压缩态**（老轮次只是被剥字段，消息本身还在）：按 id 原地替换。
   * 2. **骨架态**（整轮 40 条被压成 2 条，消息已不在内存里）：必须整段替换，
   *    把中间消息补回来，否则展开后仍只有「用户 + 回复」。
   *
   * 两种都用「下一轮首条 user 消息」构造游标向前取，恰好覆盖本轮，无需单条接口。
   */
  const hydrateTurn = useCallback(
    async (turnUserMessageId: string) => {
      if (!sessionId) return

      const hydrationKey = `${sessionId}::${turnUserMessageId}`
      const inflightHydration = inflightTurnHydrations.get(hydrationKey)
      if (inflightHydration) return inflightHydration

      const runHydration = (async () => {
        const state = messageStore.getSessionState(sessionId)
        if (!state) return

        const messages = state.messages
        const startIndex = messages.findIndex(m => m.info.id === turnUserMessageId)
        if (startIndex === -1) return

        // 找到下一轮首条 user 消息，作为本轮结束边界
        let endIndex = messages.length
        for (let i = startIndex + 1; i < messages.length; i++) {
          if (isTurnBoundaryMessage(messages[i].info)) {
            endIndex = i
            break
          }
        }
        const turnMessages = messages.slice(startIndex, endIndex)
        if (turnMessages.length === 0) return

        // 本轮已被压缩的消息才需要回拉
        const hasCompressed = turnMessages.some(m => m.isCompressed)
        if (!hasCompressed) return

        const dir = state.directory || directoryRef.current
        const serverId = sessionKeyToServerId(sessionId)
        const nextTurnUser = endIndex < messages.length ? messages[endIndex] : undefined
        /**
         * 续跑轮的合成 user 消息 id 是 `${首条原始消息id}-continuation`，
         * 不是上游真实存在的消息 id。向上游取数据时要用去掉后缀的原始锚点，
         * 否则 mcode 会忽略无效 before 游标，从最新消息重新拉取。
         */
        const resolveTurnAnchorId = (id: string): string =>
          id.endsWith('-continuation') ? id.slice(0, -'-continuation'.length) : id
        const nextTurnAnchorId = nextTurnUser ? resolveTurnAnchorId(nextTurnUser.info.id) : undefined
        const before = nextTurnUser
          ? encodeBeforeCursor(
              { info: { ...nextTurnUser.info, id: nextTurnAnchorId! }, parts: [] } as ApiMessageWithParts,
              serverId,
            )
          : undefined

        /**
         * 请求条数。
         *
         * 骨架态下 turnMessages 只有 2 条，但真实轮次可能有几十条 —— 用它当 limit
         * 只会拉回两条，展开后依旧缺内容。骨架轮次无法据此推断规模，因此直接按
         * 单页上限取（游标本身限定了区间，服务端不会跨轮返回）。
         *
         * 骨架轮的判定：该轮助手消息带 `isCompressed` 且**没有 tool part**。
         * 压缩态（老轮次）剥掉了工具大输出但 tool part 壳还在，两者可以区分。
         * 纯工具轮（骨架里 reply 为 null）同样符合「没有 tool part」+ 压缩标记。
         */
        const assistantOfTurn = turnMessages.filter(m => m.info.role === 'assistant')
        // 骨架轮不一定所有 assistant 都是压缩态：一轮有多条骨架回复时，
        // lightweight 只挂在最后一条上（turnSkeleton.ts），前面的回复没有
        // isCompressed。只认 every(isCompressed) 会把这种轮次误判成普通压缩轮，
        // 走 hydrateMessages 原地替换而不补回中间工具消息，展开后仍然缺内容。
        // skeletonSnapshot 是 lightweight 投影的专用标记，命中任意一条即按骨架轮
        // 整段替换。
        const isSkeletonTurn =
          assistantOfTurn.some(m => m.skeletonSnapshot) ||
          (assistantOfTurn.length > 0 &&
            assistantOfTurn.every(m => m.isCompressed) &&
            assistantOfTurn.every(m => !m.content.some(part => part.type === 'tool')))
        const requestLimit = LIGHTWEIGHT_MESSAGE_LIMIT
        const anchorId = resolveTurnAnchorId(turnUserMessageId)
        const isContinuationTurn = turnUserMessageId.endsWith('-continuation')

        let usable: ApiMessageWithParts[] = []
        let usedProjectedTurn = false

        // 展开缓存优先：同一会话内重复展开同一轮直接命中本轮完整消息，避免重复请求。
        const cachedTurnDetail = turnDetailCache.get(sessionId, turnUserMessageId)
        if (Array.isArray(cachedTurnDetail) && cachedTurnDetail.length > 0) {
          usable = cachedTurnDetail as ApiMessageWithParts[]
          usedProjectedTurn = true
        }

        if (usable.length === 0) {
          // 按轮拉取本身就是 Capability 判定，无需再单独 probe 一次。
          const turnSupported = peekTurnSupport(serverId)
          if (turnSupported === true && !isContinuationTurn) {
            try {
              const turnPage = await getSessionTurnMessages(sessionId, turnUserMessageId, before, dir, serverId)
              if (turnPage && turnPage.messages.length > 0) {
                const anchorIndex = turnPage.messages.findIndex(m => m.info.id === anchorId)
                if (anchorIndex >= 0) {
                  usable = turnPage.messages.slice(anchorIndex)
                  usedProjectedTurn = true
                }
              }
            } catch {
              // 新档位失败时回退到普通分页，避免展开入口直接报错
            }
          } else if (turnSupported === undefined && !isContinuationTurn) {
            // 未探测过（极端情况）：直接尝试按轮请求，结果会写回能力缓存（成功/不支持）。
            try {
              const turnPage = await getSessionTurnMessages(sessionId, turnUserMessageId, before, dir, serverId)
              if (turnPage && turnPage.messages.length > 0) {
                const anchorIndex = turnPage.messages.findIndex(m => m.info.id === anchorId)
                if (anchorIndex >= 0) {
                  usable = turnPage.messages.slice(anchorIndex)
                  usedProjectedTurn = true
                }
              }
            } catch {
              // 同上：失败回退普通分页
            }
          }

          if (!usedProjectedTurn) {
            try {
              const MAX_HYDRATE_PAGES = 10
              let collected: ApiMessageWithParts[] = []
              let pageCursor = before
              for (let pageIndex = 0; pageIndex < MAX_HYDRATE_PAGES; pageIndex++) {
                const page = await getSessionMessagePage(sessionId, requestLimit, pageCursor, dir, serverId, {
                  timeoutMs: 15_000,
                })
                collected = [...page.messages, ...collected]
                if (page.messages.some(m => m.info.id === anchorId)) break
                if (!page.nextCursor) break
                pageCursor = page.nextCursor
              }

              const nextTurnId = nextTurnAnchorId
              const anchorIndex = collected.findIndex(m => m.info.id === anchorId)
              if (anchorIndex >= 0) {
                const nextIndex = nextTurnId ? collected.findIndex(m => m.info.id === nextTurnId) : -1
                usable =
                  nextIndex > anchorIndex ? collected.slice(anchorIndex, nextIndex) : collected.slice(anchorIndex)
              } else {
                const turnStart = turnMessages[0].info.time?.created ?? 0
                const turnEnd = nextTurnUser?.info.time?.created ?? Number.POSITIVE_INFINITY
                usable = collected.filter(m => {
                  const created = m.info.time?.created ?? 0
                  return created >= turnStart && created < turnEnd
                })
              }
              if (usable.length === 0) usable = collected
              if (usable.length === 0) return
            } catch (error) {
              sessionErrorHandler('hydrate turn', error)
              throw error
            }
          }
          if (usable.length > 0) {
            void turnDetailCache.put(sessionId, turnUserMessageId, usable)
          }
        }

        if (usable.length === 0) return

        if (isContinuationTurn) {
          // 续跑轮的真实消息只有 assistant，没有合成 user 边界；整段替换但保留边界消息。
          messageStore.replaceTurnMessages(sessionId, turnUserMessageId, usable, { keepLeadingMessage: true })
        } else if (isSkeletonTurn || usedProjectedTurn) {
          const containsAnchor = usable.some(m => m.info.id === turnUserMessageId)
          if (containsAnchor) {
            messageStore.replaceTurnMessages(sessionId, turnUserMessageId, usable)
          } else {
            messageStore.hydrateMessages(sessionId, usable)
          }
        } else {
          messageStore.hydrateMessages(sessionId, usable)
        }
      })()
      inflightTurnHydrations.set(hydrationKey, runHydration)
      try {
        await runHydration
      } finally {
        if (inflightTurnHydrations.get(hydrationKey) === runHydration) {
          inflightTurnHydrations.delete(hydrationKey)
        }
      }
    },
    [sessionId],
  )

  // ============================================
  // Undo
  // ============================================

  /**
   * 发起撤销请求并计算 redo 历史，但不提交状态。
   *
   * 拆出「网络请求」与「状态提交」两步，是为了让动画与网络并行：
   * 调用方可先发起本请求，同时播放淡出动画，动画结束后再 commitUndo，
   * 从而把网络往返从串行路径上移出（原来先等动画再发请求，两段耗时叠加）。
   */
  // 回退状态（v2 session.revert.stage）：仅 stage 即撤销态本身。
  // 若会话正在运行，服务端返回 409 SessionBusyError —— 调用方应先 abort，
  // 这里在撤销入口做兜底重试，避免把「忙」误判成「撤销失败」后 clearRevert，
  // 导致消息立刻弹回对话、无法编辑。
  const requestUndo = useCallback(
    async (userMessageId: string): Promise<RevertState | null> => {
      if (!sessionId) return null

      const state = messageStore.getSessionState(sessionId)
      if (!state) return null

      const dir = state.directory || directoryRef.current
      const serverId = sessionKeyToServerId(sessionId)

      try {
        // 调用 API 设置 revert 点（传递 directory）
        try {
          await revertMessage(sessionId, userMessageId, undefined, dir, serverId)
        } catch (error) {
          const name = (error as { name?: string } | null)?.name
          if (name === 'SessionBusyError') {
            await abortSession(sessionId, dir, serverId).catch(() => {})
            await revertMessage(sessionId, userMessageId, undefined, dir, serverId)
          } else {
            throw error
          }
        }

        // 找到 revert 点的索引
        const revertIndex = state.messages.findIndex(m => m.info.id === userMessageId)
        if (revertIndex === -1) return null

        // 收集被撤销的用户消息，构建 redo 历史
        const revertedUserMessages = state.messages.slice(revertIndex).filter(isUserUIMessage)

        const history = revertedUserMessages.map(m => {
          const content = extractUserMessageContent(m)
          const userInfo = m.info
          return {
            messageId: m.info.id,
            text: content.text,
            attachments: content.attachments,
            model: userInfo.model,
            variant: userInfo.model.variant,
            agent: userInfo.agent,
          }
        })

        return { messageId: userMessageId, history }
      } catch (error) {
        sessionErrorHandler('undo', error)
        return null
      }
    },
    [sessionId],
  )

  /** 提交撤销状态（由 requestUndo 得到的 revertState） */
  const commitUndo = useCallback(
    (revertState: RevertState) => {
      if (!sessionId) return
      messageStore.setRevertState(sessionId, revertState)
      // 事务 store 兜底：非动画路径（handleUndo）没有同步建事务，这里补建并标记 synced
      if (!editTransactionStore.get(sessionId)) {
        const state = messageStore.getSessionState(sessionId)
        const messages = state?.messages ?? []
        const index = messages.findIndex(m => m.info.id === revertState.messageId)
        if (index >= 0) {
          const target = messages[index]
          const created = editTransactionStore.start(sessionId, {
            target: {
              messageId: revertState.messageId,
              createdAt: target?.info.time?.created ?? Date.now(),
              boundaryIndex: index,
              hiddenMessageIds: messages.slice(index).map(m => m.info.id),
              history: revertState.history,
              ...(target?.info.turnId ? { turnId: target.info.turnId } : {}),
            },
          })
          editTransactionStore.markSynced(sessionId, created.transaction.revertTxId)
        }
      }
    },
    [sessionId],
  )

  const handleUndo = useCallback(
    async (userMessageId: string) => {
      const revertState = await requestUndo(userMessageId)
      if (revertState) commitUndo(revertState)
    },
    [requestUndo, commitUndo],
  )

  // ============================================
  // Redo
  // ============================================

  const handleRedo = useCallback(async () => {
    if (!sessionId) return

    const state = messageStore.getSessionState(sessionId)
    if (!state?.revertState) return
    const activeTx = editTransactionStore.get(sessionId)
    if (activeTx) editTransactionStore.cancel(sessionId, activeTx.revertTxId)

    const { history } = state.revertState
    if (history.length === 0) return

    const dir = state.directory || directoryRef.current

    try {
      // 移除第一条历史记录（最早撤销的）
      const newHistory = history.slice(1)

      if (newHistory.length > 0) {
        // 还有更多历史，设置新的 revert 点
        const newRevertMessageId = newHistory[0].messageId
        await revertMessage(sessionId, newRevertMessageId, undefined, dir, sessionKeyToServerId(sessionId))

        messageStore.setRevertState(sessionId, {
          messageId: newRevertMessageId,
          history: newHistory,
        })
      } else {
        // 没有更多历史，完全清除 revert 状态
        await unrevertSession(sessionId, dir, sessionKeyToServerId(sessionId))
        messageStore.setRevertState(sessionId, null)
      }
    } catch (error) {
      sessionErrorHandler('redo', error)
    }
  }, [sessionId])

  // ============================================
  // Redo All
  // ============================================

  const handleRedoAll = useCallback(async () => {
    if (!sessionId) return

    const state = messageStore.getSessionState(sessionId)
    const dir = state?.directory || directoryRef.current
    const activeTx = editTransactionStore.get(sessionId)
    if (activeTx) editTransactionStore.cancel(sessionId, activeTx.revertTxId)

    try {
      await unrevertSession(sessionId, dir, sessionKeyToServerId(sessionId))
      messageStore.setRevertState(sessionId, null)
    } catch (error) {
      sessionErrorHandler('redo all', error)
    }
  }, [sessionId])

  // ============================================
  // Clear Revert
  // ============================================

  const clearRevert = useCallback(() => {
    if (!sessionId) return
    messageStore.setRevertState(sessionId, null)
    const tx = editTransactionStore.get(sessionId)
    if (tx) editTransactionStore.cancel(sessionId, tx.revertTxId)
  }, [sessionId])

  // ============================================
  // Effects
  // ============================================

  // 根据 sessionId 切换缓存视图。
  // focused pane / URL 的同步由 App 顶层统一负责，
  // 这里不再写任何“全局当前 session”状态。
  useEffect(() => {
    if (sessionId) {
      // 切换会话时清掉展开明细缓存的内存热项，避免跨会话/跨快照读到旧过程内容
      void turnDetailCache.invalidate(sessionId)
      const cached = messageStore.getSessionState(sessionId)
      const canUseCached = !!cached && cached.loadState === 'loaded' && !cached.isStale && cached.messages.length > 0

      if (canUseCached) {
        logger.log('[SessionManager] switch:use-cached', {
          sessionId,
          cachedCount: cached.messages.length,
        })
        return
      }

      logger.log('[SessionManager] switch:fetch-session', { sessionId })
      void loadSessionRef.current(sessionId)
    }

    // 切走时取消上一个 session 在途的初始页请求，避免其占用连接与带宽
    const abortMap = loadAbortRef.current
    return () => {
      if (sessionId) abortMap.get(sessionId)?.abort()
    }
  }, [sessionId])

  useEffect(() => {
    hydrateTurnRef.current = hydrateTurn
  }, [hydrateTurn])

  // 卸载时取消所有在途请求
  useEffect(() => {
    const abortMap = loadAbortRef.current
    return () => {
      for (const controller of abortMap.values()) controller.abort()
      abortMap.clear()
    }
  }, [])

  return {
    loadSession,
    loadMoreHistory,
    loadUntilMessage,
    hydrateTurn,
    handleUndo,
    requestUndo,
    commitUndo,
    handleRedo,
    handleRedoAll,
    clearRevert,
  }
}
