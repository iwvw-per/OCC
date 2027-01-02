// ============================================
// Session API Functions
// 基于 @opencode-ai/sdk: /session 相关接口
// ============================================

import { getHarness } from './harness/registry'
import {
  nativeListSessions,
  nativeGetSession,
  nativeCreateSession,
  nativeUpdateSession,
  nativeRemoveSession,
  nativeInterruptSession,
  nativeWaitSession,
  nativeCancelInbox,
  nativeBackgroundSession,
  nativeRevertMessage,
  nativeUnrevertSession,
  nativeCompactSession,
  nativeListChildSessions,
  nativeActiveSessions,
} from './v2NativeSession'
import { peekLightweightSupport, probeLightweightSupport } from './message'
import { resolveSessionTarget } from '../utils/sessionKey'
import { formatPathForApi } from '../utils/directoryUtils'
import { buildPromptParts, getSessionMessages } from './message'
import { isEphemeralSession } from '../utils/ephemeralSessions'
import { normalizeFileDiffs } from '../types/api/file'
import { INITIAL_MESSAGE_LIMIT } from '../constants/pagination'
import { serverStore } from '../store/serverStore'
import {
  readSessionListCache,
  writeSessionListCache,
  invalidateSessionListCache,
  dedupeSessionListRequest,
  sessionListCacheToken,
} from './sessionListCache'
import { singleFlight } from '../utils/singleFlight'
import { microCache } from '../utils/microCache'
import { ttlCacheGet, ttlCacheSet, ttlCacheInvalidate } from '../utils/ttlCache'
import { stripSessionListDetails } from './sanitize'
import { collectTurnDiffsFromMessages } from '../features/message/parts/turnDiffs'
import type { ApiSession, SessionListParams, FileDiff, ApiMessageWithParts, ApiUserMessage, Attachment } from './types'
import type { SessionStatusMap } from '../types/api/session'
import type { TodoItem } from '../types/api/event'

export { invalidateSessionListCache }

// ============================================
// Session Status & Diff
// ============================================

/**
 * 获取所有 session 的当前状态
 *
 * 用 microCache 而非 singleFlight：这类「状态兜底拉取」会在初始化、目录切换、
 * SSE 重连时分几批先后触发（实测打开一个会话被拉 2 次），singleFlight 只能合并
 * 同一批。经隧道时每次约 1.1s，跨批次重复代价很高。
 *
 * TTL 取 1.5s 且不影响实时性：session 状态的权威更新走 SSE，这里只是兜底。
 */
export async function getSessionStatus(
  _directory?: string,
  serverId?: string,
  options: { fresh?: boolean } = {},
): Promise<SessionStatusMap> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const fetchStatus = async () => nativeActiveSessions(sid) as unknown as SessionStatusMap
  /**
   * 权威对账(`reconcileServerStatus`)要求**新鲜**快照:它用「服务端说不在跑」
   * 去落定本地仍在流式的轮次,而 1.5s 的缓存陈旧窗口足以把「本轮刚开始」误判
   * 成「已结束」——缓存的快照里根本没有这个刚起的轮次。故此处绕过 microCache。
   */
  if (options.fresh) return fetchStatus()
  /**
   * key **不含 directory**:`/api/session/active`(`nativeActiveSessions`)是全局
   * 接口,忽略 directory —— 同一份结果。此前 key 带 `directoryCacheKey(directory)`,
   * 于是传 dir 与传 undefined 的两个调用方(`useSessionManager` / `useGlobalEvents`)
   * 各拉一次,经隧道每次约 1.1s,还都能各自命中缓存而互不可见。
   * directory 仍保留在签名里以兼容既有调用方。
   */
  return microCache(`status:${sid}`, fetchStatus, { ttlMs: 1500 })
}

/**
 * 获取 session 的 diff
 * 返回可在 UI 中渲染的 SnapshotFileDiff（过滤缺少 file 的异常项）
 *
 * 参数顺序为 (sessionId, directory?, serverId?, messageId?)：serverId 放第 3 位，
 * 与项目内其它 API（getSession/getSessionMessages 等）一致，避免调用方把 serverId
 * 误传到 messageId 槽位（曾导致 session 模式的 diff 恒为空）。
 */
export async function getSessionDiff(
  sessionId: string,
  _directory?: string,
  serverId?: string,
  _messageId?: string,
): Promise<FileDiff[]> {
  const target = resolveSessionTarget(sessionId, serverId)
  const adapter = getHarness(target.serverId)
  if (!adapter.session.diff) return []
  const res = await adapter.session.diff(target.serverId, {
    sessionID: target.sessionId,
    directory: _directory,
  })
  return normalizeFileDiffs(res as unknown as FileDiff[])
}

function isUserMessage(message: ApiMessageWithParts): message is ApiMessageWithParts & { info: ApiUserMessage } {
  return message.info.role === 'user'
}

/**
 * 获取当前可见用户消息对应的本轮 diff
 *
 * 对齐 opencode 官方行为：官方 turn 模式的变更列表直接取最近一条 user 消息
 * 的 summary.diffs（见 packages/app/src/pages/session.tsx 的 turnDiffs），
 * 而不是全量拉取消息。这里只取最近一批消息（INITIAL_MESSAGE_LIMIT，分页语义），
 * 避免 limit=undefined 时的全量下载——带 directory 参数时，全量消息响应会包含
 * 整个工作区相关的文件 part，大项目里一次请求可能非常大（issue #157）。
 */
export async function getLastTurnDiff(sessionId: string, directory?: string, serverId?: string): Promise<FileDiff[]> {
  const target = resolveSessionTarget(sessionId, serverId)
  const turnDiff = getHarness(target.serverId).session.turnDiff
  if (turnDiff) {
    const diffs = await turnDiff(target.serverId, { sessionID: target.sessionId, directory })
    return normalizeFileDiffs(diffs as unknown as FileDiff[])
  }
  const [session, messages] = await Promise.all([
    getSession(sessionId, directory, serverId),
    // project:false —— 本轮 diff 依赖 summary.diffs，不能用消息流的裁剪投影
    getSessionMessages(sessionId, INITIAL_MESSAGE_LIMIT, directory, serverId, { project: false }),
  ])

  const userMessages = messages.filter(isUserMessage)
  const revertMessageId = session.revert?.messageID
  const visibleUserMessages = revertMessageId
    ? userMessages.filter(message => message.info.id < revertMessageId)
    : userMessages

  const summaryDiffs = normalizeFileDiffs(visibleUserMessages.at(-1)?.info.summary?.diffs)
  if (summaryDiffs.length > 0) return summaryDiffs

  // 回退：服务端未写回 summary.diffs（snapshot 关闭 / 版本差异 / 尚未定稿）时，
  // 从本轮工具调用的 metadata 聚合。tool metadata 与消息流工具卡片同源，
  // 因此「工具卡片能看到改动」的场景这里也一定能看到，不再误报「本轮无变更」。
  const fallbackMessages = revertMessageId
    ? messages.filter(message => message.info.id < revertMessageId)
    : messages
  return collectTurnDiffsFromMessages(fallbackMessages)
}

// ============================================
// Session CRUD
// ============================================

/**
 * 后台预热「轮次骨架」能力探测（A1）。
 *
 * 只在列表真实返回了会话、且该主机能力尚未确认时发一次：
 * - `peekLightweightSupport` 命中（内存或持久化已确认）→ 不发；
 * - 并发探测由 message.ts 的 per-server 在途合并收口，只发一次网络。
 *
 * 失败静默：探测失败时 loadSession 首屏仍会按需自行探测，这里只是预热，
 * 不 blocking 列表返回、也不承担任何正确性职责。
 */
export function prefetchLightweightProbe(sessionId: string, serverId: string): void {
  if (peekLightweightSupport(serverId) !== undefined) return
  void probeLightweightSupport(sessionId, undefined, serverId).catch(() => {})
}

/**
 * 获取 session 列表
 * 默认不返回归档会话（time.archived），避免归档后回显到侧栏/搜索/会话切换。
 * 传 includeArchived 时透传服务端 archived 参数（服务端语义为"也包含归档"），
 * 并在归档视图下按 time.archived 收窄，供「已归档」列表使用。
 *
 * 纯拉取：不碰 sessionListIndexStore。索引的读写由 hook（useSessions 等）
 * 负责，SSE 增量由 useGlobalEvents 负责——职责单一，避免多处双写。
 */
export async function getSessions(
  params: SessionListParams & { includeArchived?: boolean; archivedOnly?: boolean; skipCache?: boolean } = {},
  serverId?: string,
): Promise<ApiSession[]> {
  const { directory, roots, start, search, limit, includeArchived, archivedOnly, skipCache } = params
  // 先解析目标服务器：下面的目录格式化必须按「目标服务器」的风格来。
  // 此前直接传 serverId，调用方省略 serverId 时会落到活动服务器（可能是另一台
  // Windows 主机），把 Linux 路径 /opt/code/OCC 转成 \opt\code\OCC 后请求失败。
  const cacheServerId = serverId ?? serverStore.getActiveServerId()
  // 归一 roots：undefined 保持 undefined（让服务端用默认），否则规约成 boolean。
  // 列表默认只返回 root 会话；只有显式 roots===false（如归档全量）才保留子会话。
  const rootsFlag = roots === undefined ? undefined : roots !== false && roots !== 'false'
  // 服务端的 active 过滤是 time_archived IS NULL，会把恢复后的会话
  // （time.archived === 0，falsy-but-present）排除掉，导致恢复的会话不回显。
  // 因此无论目标列表是活跃还是归档，都向服务端请求归档（archived: true 包含式），
  // 再在客户端按 time.archived 真值分桶（见 openchamber splitGlobalSessionsByArchived）。
  const sdkArchived = true
  const sdkQuery = {
    directory: formatPathForApi(directory, cacheServerId),
    roots,
    start,
    search,
    limit,
    archived: sdkArchived,
  }
  const cacheQuery = { ...sdkQuery, includeArchived, archivedOnly, skipCache }

  const cached = readSessionListCache(cacheServerId, cacheQuery)
  // 返回浅拷贝：调用方（如 getArchivedSessions 的 sort）可能就地修改数组，
  // 直接返回缓存引用会把缓存内容改坏。
  // 命中缓存也要再过滤临时会话：AI 重命名期间服务端列表可能带临时会话，
  // 且它写进缓存后才被删除，读侧过滤保证它绝不露面。
  if (cached) return cached.filter(session => !isEphemeralSession(session.id))

  return dedupeSessionListRequest(cacheServerId, cacheQuery, async () => {
    // 记下发起时的缓存代次:期间若发生删除/归档等失效,写入会被拒绝,
    // 避免把失效前的旧列表(含已删会话)重新塞回 30s 缓存
    const cacheToken = sessionListCacheToken(cacheServerId)
    // rootsOnly 交给服务端在分页前过滤（`parentID=null`），见 nativeListSessions 的注释：
    // 客户端过滤会让子会话白占一页名额，导致「展开更多」实际增量小于 limit。
    const sessions = (
      await nativeListSessions(cacheServerId, {
        directory: formatPathForApi(directory, cacheServerId),
        search,
        limit,
        rootsOnly: rootsFlag !== false,
      })
    ).sessions
    const filtered = archivedOnly
      ? sessions.filter(session => Boolean(session.time?.archived))
      : includeArchived
        ? sessions
        : sessions.filter(session => !session.time?.archived)
    // 服务端已按 parentID=null 过滤；这里仍兜底剔除一次 —— 历史响应可能带子会话，
    // 且 roots===false（归档全量）时服务端不过滤，必须保留原行为。
    const rootsFiltered = rootsFlag === false ? filtered : filtered.filter(session => !session.parentID)
    // 内部临时会话（如 AI 重命名用的临时会话）不进入任何用户可见列表。
    // 列表读侧与 SSE 增量读侧共用同一登记，见 utils/ephemeralSessions。
    const visible = rootsFiltered.filter(session => !isEphemeralSession(session.id))
    // 列表渲染不需要 summary.diffs / revert 快照 / permission 详情，
    // 这些字段单条可达数百 KB，且会被缓存 30s，去掉后缓存占用同步下降。
    const result = visible.map(stripSessionListDetails)

    writeSessionListCache(cacheServerId, cacheQuery, result, cacheToken)

    // A1：列表成功返回后**后台预热**骨架能力探测。
    //
    // 探测不挑会话（limit=1 + 拿到响应头就掐断 body，见 message.ts 的
    // probeLightweightSupport），列表是「这台主机第一个会话大概率会被打开」的
    // 前置信号，趁热探一次，让首屏从「冷缓存，先等 ~1.1s 探测再决定骨架/分页」
    // 变成「内存已缓存结果，零等待直接走骨架」。
    //
    // 安全边界（均已有机制兜底，不会产生请求风暴）：
    // - peek 命中（内存里已有 true/false，或持久化确认支持）→ 不发；
    // - 并发目录同时拉到列表 → probe 内部按 serverId 在途合并，只发一次；
    // - 探测失败静默（loadSession 首屏仍会按需自行探测），不影响列表返回。
    if (visible.length > 0) {
      prefetchLightweightProbe(visible[0].id, cacheServerId)
    }

    return result.slice()
  })
}

/**
 * 获取已归档的 session 列表（按归档时间倒序）
 *
 * `skipCache` 透传给 getSessions：归档面板读的是「服务端真值」，不接受
 * 30s 列表缓存——跨端归档不会通知本端，读缓存会拿到归档前的快照。
 */
export async function getArchivedSessions(
  params: SessionListParams & { skipCache?: boolean } = {},
  serverId?: string,
): Promise<ApiSession[]> {
  const sessions = await getSessions({ ...params, archivedOnly: true }, serverId)
  return [...sessions].sort((a, b) => (b.time?.archived ?? 0) - (a.time?.archived ?? 0))
}

/**
 * 恢复已归档的 session（把 time.archived 清为 0）
 */
export async function restoreSession(sessionId: string, directory?: string, serverId?: string): Promise<ApiSession> {
  return updateSession(sessionId, { time: { archived: 0 } }, directory, serverId)
}

/**
 * 获取单个 session
 *
 * 会话元数据变动不频繁，加一层短 TTL 缓存：首屏时 loadSession、SidePanel
 * 元数据补齐、getLastTurnDiff 会先后各取一次同一会话，singleFlight 只能合并
 * 同时在途的请求，串行调用仍会各发一次。TTL 内命中缓存直接返回，避免串行重复
 * 拉取；create/update/delete/revert 等写操作后按前缀失效，保证不长期陈旧。
 *
 * ⚠️ 缓存键**不含 directory**：
 * 会话由 sessionID 全局唯一标识，同一个会话无论从哪个目录上下文查询，返回的
 * 都是同一份元数据。此前把 directory 拼进键，导致同一会话在不同调用点
 * （有的传目录、有的传 undefined、有的目录斜杠不一致）各算一次缓存未命中，
 * 于是同一个 GET /api/session/{id} 在一次打开里被打了 3 次 —— 生产日志实测
 * 可见（777ms / 905ms / 310ms 三次相同请求）。在网关隧道下单次 274ms，
 * 这直接浪费了近 1 秒。
 */
const SESSION_META_TTL_MS = 15_000
const SESSION_META_CACHE_PREFIX = 'session-meta:'

function sessionMetaCacheKey(serverId: string, sessionId: string, _directory?: string): string {
  return `${SESSION_META_CACHE_PREFIX}${serverId}:${sessionId}`
}

/** 写操作后失效某会话的元数据缓存（含各目录键，简单起见按 server:session 前缀） */
export function invalidateSessionMetaCache(serverId: string, sessionId: string): void {
  /**
   * 不能再带尾部冒号。
   *
   * 实际缓存键是 `session-meta:${serverId}:${sessionId}`（不含 directory），
   * 此前失效前缀多拼了一个 `:`，`startsWith` 永远不命中 —— 改名/归档后 15s 内
   * 再读仍是旧元数据，表现为「标题改了又不更新、刷新才恢复」。
   */
  ttlCacheInvalidate(`${SESSION_META_CACHE_PREFIX}${serverId}:${sessionId}`)
}

/**
 * 只读缓存：命中就返回，未命中返回 undefined，**绝不发请求**。
 *
 * 给延迟敏感的路径用（如发送前判断「是否还需要 switchAgent/switchModel」）。
 * 这类调用方宁可拿不到答案走保守分支，也不能在发送链路上多串一次往返。
 */
export function peekSessionCache(sessionId: string, directory?: string, serverId?: string): ApiSession | undefined {
  const target = resolveSessionTarget(sessionId, serverId)
  return ttlCacheGet<ApiSession>(sessionMetaCacheKey(target.serverId, target.sessionId, directory), SESSION_META_TTL_MS)
}

export async function getSession(sessionId: string, directory?: string, serverId?: string): Promise<ApiSession> {
  const target = resolveSessionTarget(sessionId, serverId)
  const cacheKey = sessionMetaCacheKey(target.serverId, target.sessionId, directory)
  const cached = ttlCacheGet<ApiSession>(cacheKey, SESSION_META_TTL_MS)
  if (cached) return cached

  // 首屏时 loadSession、SidePanel、元数据补齐会各取一次同一会话，
  // 合并同 key 在途请求。key 与缓存键一致：不含 directory（见上方说明）。
  const session = await singleFlight(`session:${target.serverId}:${target.sessionId}`, async () => {
    return nativeGetSession(target.serverId, target.sessionId)
  })
  ttlCacheSet(cacheKey, session, SESSION_META_TTL_MS)
  return session
}

/**
 * 读取会话元数据,**绕过 15s TTL 缓存**。
 *
 * 仅供「从后台返回时判断前端数据是否过期」这类需要服务端真值的场景:
 * 若这里命中 `getSession` 的缓存,回前台轻量校验就会在缓存陈旧的 15s 窗口
 * 内误判「没有更新」,从而跳过补拉 —— 而补拉的意义正是覆盖冻结期间。
 *
 * 不合并 singleFlight:与 `getSession` 共用同一在途请求会让缓存写入时序
 * 变得难以推理,而这条路径只在回前台触发一次,重复请求可以接受。
 */
export async function getSessionFresh(sessionId: string, serverId?: string): Promise<ApiSession> {
  const target = resolveSessionTarget(sessionId, serverId)
  return nativeGetSession(target.serverId, target.sessionId)
}

/**
 * 创建 session
 */
export async function createSession(
  params: {
    directory?: string
    title?: string
    parentID?: string
  } = {},
  serverId?: string,
): Promise<ApiSession> {
  const { directory, title, parentID } = params
  const sid = serverId ?? serverStore.getActiveServerId()
  const session = await nativeCreateSession(sid, { directory, title, parentID })
  // 无显式 serverId 时按活动服务器失效，避免误伤其它服务器的列表缓存
  invalidateSessionListCache(serverId ?? serverStore.getActiveServerId())
  return session
}

/**
 * 更新 session
 */
export async function updateSession(
  sessionId: string,
  params: { title?: string; time?: { archived?: number } },
  _directory?: string,
  serverId?: string,
): Promise<ApiSession> {
  const target = resolveSessionTarget(sessionId, serverId)
  const session = await nativeUpdateSession(target.serverId, {
    sessionID: target.sessionId,
    title: params.title,
    archived: params.time?.archived,
  })
  invalidateSessionMetaCache(target.serverId, target.sessionId)
  invalidateSessionListCache(target.serverId)
  return session
}

/**
 * 删除 session
 */
export async function deleteSession(sessionId: string, _directory?: string, serverId?: string): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  await nativeRemoveSession(target.serverId, target.sessionId)
  invalidateSessionMetaCache(target.serverId, target.sessionId)
  invalidateSessionListCache(target.serverId)
  return true
}

// ============================================
// Session Actions
// ============================================

/**
 * 中止 session
 */
/**
 * 撤销一条尚未投递的入队用户消息(v2 `session.inbox.cancel`)。
 *
 * 为什么需要:排队中的消息在界面上给出「取消」入口。此前用户只有两条路 ——
 * 中止整个会话(代价太大),或眼睁睁看它在前一轮结束后被执行。
 */
export async function cancelInboxItem(
  sessionId: string,
  inboxID: string,
  _directory?: string,
  serverId?: string,
): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  await nativeCancelInbox(target.serverId, target.sessionId, inboxID)
  return true
}

export async function abortSession(sessionId: string, _directory?: string, serverId?: string): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  return nativeInterruptSession(target.serverId, target.sessionId)
}

export async function waitForSession(sessionId: string, serverId?: string): Promise<void> {
  const target = resolveSessionTarget(sessionId, serverId)
  await nativeWaitSession(target.serverId, target.sessionId)
}

/**
 * 把会话里正在前台阻塞的工具转入后台观察（v2 `session.background`）。
 *
 * 场景：某个工具（长命令、大文件搜索）卡住，会话被它占着无法继续。
 * 之前唯一的出路是「中止整个会话」—— 代价太大，已经跑了的内容全废。
 * 这个接口让工具转后台继续跑，会话可以立刻继续下一轮；空闲会话上是 no-op。
 */
export async function backgroundSessionTools(
  sessionId: string,
  _directory?: string,
  serverId?: string,
): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  await nativeBackgroundSession(target.serverId, target.sessionId)
  return true
}

/**
 * 回退消息
 */
export async function revertMessage(
  sessionId: string,
  messageId: string,
  _partId?: string,
  _directory?: string,
  serverId?: string,
): Promise<ApiSession> {
  const target = resolveSessionTarget(sessionId, serverId)
  const session = await nativeRevertMessage(target.serverId, { sessionID: target.sessionId, messageID: messageId })
  invalidateSessionMetaCache(target.serverId, target.sessionId)
  return session
}

/**
 * 恢复已回退的消息
 */
export async function unrevertSession(sessionId: string, _directory?: string, serverId?: string): Promise<ApiSession> {
  const target = resolveSessionTarget(sessionId, serverId)
  const session = await nativeUnrevertSession(target.serverId, target.sessionId)
  invalidateSessionMetaCache(target.serverId, target.sessionId)
  return session
}

/**
 * Fork session
 */
export async function forkSession(
  sessionId: string,
  messageId?: string,
  _directory?: string,
  serverId?: string,
  options?: { title?: string; useSuggestedTitle?: boolean; createIsolatedWorktree?: boolean },
): Promise<ApiSession> {
  const target = resolveSessionTarget(sessionId, serverId)
  const adapter = getHarness(target.serverId)
  return adapter.session.fork(target.serverId, {
    sessionID: target.sessionId,
    messageID: messageId,
    ...(options ?? {}),
  })
}


/**
 * 原生编辑并重发用户消息（mcode `POST /session/:id/message/edit`）。
 *
 * 一次请求原子完成 rewind + 替换用户消息内容/附件 + 启动新一轮；不支持该能力的
 * harness 会抛错，调用方应回退到原有的 rewind + send 两步流程。
 */
export async function editSessionMessage(
  sessionId: string,
  input: { userMessageID: string; text: string; attachments?: Attachment[]; rewindTurnDiff?: boolean },
  _directory?: string,
  serverId?: string,
): Promise<import('./harness/types').HarnessEditMessageResult> {
  const target = resolveSessionTarget(sessionId, serverId)
  const edit = getHarness(target.serverId).message.edit
  if (!edit) throw new Error('Session message editing is not supported by the current backend')
  return edit(target.serverId, {
    sessionID: target.sessionId,
    userMessageID: input.userMessageID,
    parts: buildPromptParts(input.text, input.attachments ?? []),
    ...(input.rewindTurnDiff === true ? { rewindTurnDiff: true } : {}),
  })
}

export async function getSessionForkOptions(
  sessionId: string,
  assistantMessageId?: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = getHarness(target.serverId).session.forkOptions
  if (!fn) return { canFork: true }
  return fn(target.serverId, { sessionID: target.sessionId, assistantMessageID: assistantMessageId })
}

/**
 * 总结 session
 */
export async function summarizeSession(
  sessionId: string,
  _params: { providerID: string; modelID: string; auto?: boolean },
  _directory?: string,
  serverId?: string,
): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  return nativeCompactSession(target.serverId, target.sessionId)
}

/**
 * 获取子 session
 */
export async function getSessionChildren(
  sessionId: string,
  _directory?: string,
  serverId?: string,
): Promise<ApiSession[]> {
  const target = resolveSessionTarget(sessionId, serverId)
  return nativeListChildSessions(target.serverId, target.sessionId)
}

/**
 * Session Todo
 */
export type ApiTodo = TodoItem

/**
 * 获取 session 的 todo 列表。
 *
 * v2 **没有** todo 查询端点（实测 `GET /api/session/{id}/todo` 返回 404），
 * 也没有 `todo.updated` 事件。todo 只存在于 agent 的 `todowrite` 工具调用里，
 * 由 `utils/todoSource` 从消息流投影进 todoStore（见 `utils/todoSyncBridge`）。
 *
 * 保留这个函数是为了不破坏既有调用点，但调用方应知道它恒返回空数组，
 * 真正的数据源是 todoStore。
 */
export async function getSessionTodos(sessionId: string, directory?: string, serverId?: string): Promise<ApiTodo[]> {
  void sessionId
  void directory
  void serverId
  return []
}

// ============================================
// mcode 扩展能力：输入摘要 / 来源 / 建议 / 回退预览 / turn-diff
// ============================================

function sessionExtras(serverId: string | undefined) {
  return getHarness(serverId).session
}

export async function getSessionActivity(
  sessionId: string,
  serverId?: string,
): Promise<import('./harness/types').HarnessSessionActivity | null> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).activity
  if (!fn) return null
  return fn(target.serverId, target.sessionId)
}

export async function listSessionInputSummaries(
  sessionId: string,
  input: { limit?: number; before?: string } = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).inputSummaries
  if (!fn) throw new Error('input summaries are not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function getSessionPeekContext(
  sessionId: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).peekContext
  if (!fn) throw new Error('peek context is not supported by this harness')
  return fn(target.serverId, target.sessionId)
}

export async function listSessionSources(
  sessionId: string,
  input: { limit?: number; before?: string } = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).sources
  if (!fn) throw new Error('session sources are not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function getSessionSourceDetail(
  sessionId: string,
  input: { messageID: string; toolCallID: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).sourceDetail
  if (!fn) throw new Error('session source detail is not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function listSessionFiles(
  sessionId: string,
  input: { limit?: number; cursor?: string } = {},
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).files
  if (!fn) throw new Error('session files are not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function getPromptSuggestion(
  sessionId: string,
  turnID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).promptSuggestion
  if (!fn) throw new Error('prompt suggestion is not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, turnID })
}

export async function cancelPromptSuggestion(
  sessionId: string,
  turnID: string,
  serverId?: string,
): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).cancelPromptSuggestion
  if (!fn) return false
  return fn(target.serverId, { sessionID: target.sessionId, turnID })
}

export async function listTaskSuggestions(sessionId: string, serverId?: string): Promise<unknown[]> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).taskSuggestions
  if (!fn) return []
  return fn(target.serverId, target.sessionId)
}

export async function updateTaskSuggestion(
  sessionId: string,
  input: {
    id: string
    revision: number
    action: string
    title?: string
    summary?: string
    context?: unknown
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).updateTaskSuggestion
  if (!fn) throw new Error('task suggestions are not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function previewSessionRewind(
  sessionId: string,
  userMessageID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).rewindPreview
  if (!fn) throw new Error('rewind preview is not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, userMessageID })
}

export async function revertSessionTurnDiff(
  sessionId: string,
  input: { changeSetID?: string; assistantMessageID?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).revertTurnDiff
  if (!fn) throw new Error('turn-diff revert is not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function reapplySessionTurnDiff(
  sessionId: string,
  input: { changeSetID?: string; assistantMessageID?: string; turnID?: string },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).reapplyTurnDiff
  if (!fn) throw new Error('turn-diff reapply is not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}

export async function updateSessionQueueItem(
  sessionId: string,
  input: {
    itemID: string
    content?: string
    model?: Record<string, unknown>
    attachments?: unknown[]
    expiresAt?: number
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  const target = resolveSessionTarget(sessionId, serverId)
  const fn = sessionExtras(target.serverId).updateQueueItem
  if (!fn) throw new Error('queue item update is not supported by this harness')
  return fn(target.serverId, { sessionID: target.sessionId, ...input })
}
