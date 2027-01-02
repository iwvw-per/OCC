// ============================================
// useGlobalEvents - 全局 SSE 事件订阅
// ============================================
//
// 职责：
// 1. 订阅全局 SSE 事件流
// 2. 将事件分发到 messageStore
// 3. 追踪子 session 关系（用于权限请求冒泡）
// 4. 与具体 session 无关，处理所有 session 的事件

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { logger } from '../utils/logger'
import i18n from '../i18n'
import { messageStore, childSessionStore, paneLayoutStore, serverStore } from '../store'
import { activeSessionStore } from '../store/activeSessionStore'
import { backgroundJobStore } from '../store/backgroundJobStore'
import { parseBackgroundNotice } from '../features/workStatus/backgroundJobs'
import { notificationStore } from '../store/notificationStore'
import { readWatermarkStore } from '../store/readWatermarkStore'
import { soundStore } from '../store/soundStore'
import { playNotificationSoundDeduped } from '../utils/notificationSoundBridge'
import { clearSessionRuntimeState } from '../utils/sessionLifecycle'
import { isEphemeralSession } from '../utils/ephemeralSessions'
import { handleSessionCompacted } from './compactionEvents'
import { goalStore } from '../store/goalStore'
import { promptSuggestionStore } from '../store/promptSuggestionStore'
import { timelineStore } from '../store/timelineStore'
import { planModeStore } from '../store/planModeStore'
import { getSessionTimeline, normalizeTimelineState } from '../api/timeline'
import { getHarness, getHarnessId } from '../api/harness/registry'
import { isMcodeLocalStreamActive, wasMcodeLocalStreamActiveRecently, wasMcodeLocalStreamTerminalRecently } from '../api/harness/mcode/native'
import {
  addPending,
  cleanupExpired,
  drainPending,
  getScopeKey,
  pendingPermissions,
  pendingQuestions,
  pruneLatePendingRequests,
  removePendingByRequestId,
  type LatePendingRequest,
} from './pendingRequests'

/**
 * seq 缺口批量处理窗口。
 *
 * 一次断连/背压恢复后,同一台服务器上可能有多个会话同时报缺口;逐个立即重拉
 * 会在隧道上打出并发风暴。300ms 足够吸收一次重连风暴,又不会让用户明显等待。
 */
const SEQ_GAP_FLUSH_MS = 300

/** 旧实时事件 → ConversationPatch 桥接（活动轮次 Canonical 实时状态预览）。 */
const livePatchBridge = new LivePatchBridge()

function feedLiveBridge(sessionKey: string, patches: ConversationPatch[]): void {
  if (patches.length === 0) return
  try {
    // 只为已加载到内存的会话维护实时 Canonical 状态，避免为后台会话白建状态树
    if (!messageStore.getSessionState(sessionKey)) return
    if (!liveTurnStore.get(sessionKey)) {
      liveTurnStore.init(sessionKey, {
        sessionId: sessionKeyToSessionId(sessionKey),
        revision: 1,
        turns: [],
        compactions: [],
        notices: [],
      })
    }
    liveTurnStore.enqueueMany(sessionKey, patches)
  } catch {
    // 桥接失败不影响旧消息流路径
  }
}
import { contextWindowKey, looksLikeContextOverflow, recordContextOverflow } from '../utils/contextWindowObservation'
import { makeSessionKey, sessionKeyToServerId, sessionKeyToSessionId } from '../utils/sessionKey'
import { subscribeToServerEvents, getSession, getSessionStatus, getPendingPermissions, getPendingQuestions, invalidateSessionMetaCache } from '../api'
import { onSeqGap } from '../api/events'
import { invalidatePluginStatus } from '../api/plugin'
import { loadCompactionConfig } from '../api/compactionConfig'
import { refreshModelsDebounced } from './useModels'
import { reportSessionViewed } from '../api/sessionView'
import { recoverPendingInbox } from '../api/inboxRecovery'
import { scheduleReconcileSessionUsage } from '../api/contextBackfill'
import { enqueueLowPriority } from '../utils/lowPriorityQueue'
import { invalidateSessionListCache } from '../api/sessionListCache'
import { sessionListIndexStore } from '../store/sessionListIndexStore'
import type { EventCallbacks, PromptSuggestionPayload, SessionCompactedPayload } from '../types/api/event'
import { replyPermission } from '../api/permission'
import { stripMessageSummaryDiffs, sanitizeStreamPart } from '../api/sanitize'
import { toPartDeltaInput } from './partDeltaInput'
import { autoApproveStore } from '../store/autoApproveStore'
import { classifyTriggerSource, deriveTriggerDisplayText } from '../api/conversation/trigger'
import { LivePatchBridge, type BridgeMessageInfo, type BridgePart, type BridgePartDelta } from '../api/conversation/livePatchBridge'
import { liveTurnStore } from '../features/chat/live/liveTurnStore'
import type { ConversationPatch } from '../api/conversation/livePatch'
import type { ApiMessage, ApiPart, ApiPermissionRequest, ApiQuestionRequest, ApiSession } from '../api/types'
import type { SessionStatusMap } from '../types/api/session'

/** mcode 的 idle 事件与本地 POST /message 流是两条连接：idle 往往先到，等一小段再核对最终帧。 */
const MCODE_IDLE_RECONCILE_DELAY_MS = 400
/** 延迟对账触发快照回拉后的兜底定稿时限：避免快照一直不回来时永久停在处理中。 */
const MCODE_IDLE_RECONCILE_FALLBACK_MS = 5000

interface McodeIdleMessageLike {
  info?: { role?: string; finish?: string; error?: unknown; syntheticSource?: string }
  content?: ReadonlyArray<{ type?: string; text?: string; synthetic?: boolean }>
}

function isMcodeSyntheticCarrier(message: McodeIdleMessageLike): boolean {
  const source = message.info?.syntheticSource
  return typeof source === 'string' && source.length > 0
}

/**
 * mcode 单条消息的 finish_reason：`toolUse` / `stop` / `length` / `error`。
 * 只有终态 finish（或带 error）才代表这一轮真正收尾；停在 `toolUse` 说明
 * 还有下一步，最终回复帧丢了时本地就会停在这个状态。
 */
function isMcodeTerminalFinish(finish: string | undefined): boolean {
  const normalized = finish?.trim().toLowerCase()
  return (
    normalized === 'stop' ||
    normalized === 'length' ||
    normalized === 'error' ||
    normalized === 'end_turn' ||
    normalized === 'endturn' ||
    normalized === 'completed' ||
    normalized === 'complete' ||
    normalized === 'stop_sequence' ||
    normalized === 'stopsequence' ||
    normalized === 'eos'
  )
}

function isMcodeToolCallsFinish(finish: string | undefined): boolean {
  const normalized = finish?.trim().toLowerCase()
  return (
    normalized === 'tool-calls' ||
    normalized === 'toolcalls' ||
    normalized === 'tooluse' ||
    normalized === 'tool_use' ||
    normalized === 'tool_calls' ||
    normalized === 'tool-call'
  )
}

function mcodeTurnAssistants(sessionKey: string): McodeIdleMessageLike[] {
  const state = messageStore.getSessionState(sessionKey)
  const messages = (state?.messages ?? []) as unknown as readonly McodeIdleMessageLike[]
  if (messages.length === 0) return []
  let lastUserIndex = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.info?.role === 'user') {
      lastUserIndex = i
      break
    }
  }
  const turnMessages = lastUserIndex === -1 ? messages : messages.slice(lastUserIndex + 1)
  return turnMessages.filter(message => message.info?.role === 'assistant')
}

/**
 * 本地这一轮是否已经收到终态结论（不依赖 completed 时间戳，mcode 快照会补假时间）。
 *
 * 不能只看最后一条 assistant：mcode 会在最终回复之后追加 system event 载体
 * （subagent.lifecycle / runtime.warning，syntheticSource 非空且没有 finish）。
 * 这类消息排在末尾时，只看末条会误判「本轮还没收尾」，把定稿推迟到快照回拉
 * 甚至 5s 兜底计时器，表现为最终回复要过几秒才出现。
 */
function isMcodeTurnLocallyComplete(sessionKey: string): boolean {
  const assistants = mcodeTurnAssistants(sessionKey)
  if (assistants.length === 0) return false
  if (assistants.some(message => message.info?.error != null)) return true
  const meaningful = assistants.filter(message => !isMcodeSyntheticCarrier(message))
  if (meaningful.length === 0) return false
  return meaningful.some(message => isMcodeTerminalFinish(message.info?.finish))
}

function mcodeEndsWithVisibleText(message: McodeIdleMessageLike): boolean {
  const content = message.content
  if (!Array.isArray(content)) return false
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const part = content[i]
    if (!part) continue
    if (part.type === 'text') {
      if (!part.synthetic && (part.text ?? '').trim().length > 0) return true
      continue
    }
    if (part.type === 'reasoning') {
      if ((part.text ?? '').trim().length > 0) return false
      continue
    }
    return false
  }
  return false
}

/**
 * 本轮最后一条有意义的回答是否已经写出可见正文（忽略末尾 system event 载体）。
 * 配合「本端流已收到正常终态帧」使用，覆盖最终回答缺少 finish 标记的情况。
 */
function mcodeTurnEndsWithVisibleFinalText(sessionKey: string): boolean {
  const meaningful = mcodeTurnAssistants(sessionKey).filter(message => !isMcodeSyntheticCarrier(message))
  const last = meaningful[meaningful.length - 1]
  if (!last) return false
  const finish = last.info?.finish
  if (last.info?.error != null || isMcodeToolCallsFinish(finish) || finish?.trim().toLowerCase() === 'error') {
    return false
  }
  return mcodeEndsWithVisibleText(last)
}

// ============================================
// Session-level pub/sub 消费者注册
// ============================================
//
// 支持多个消费者（每个 pane 一个）按 sessionId 注册回调。
// SSE 事件到达后，按 sessionId 找到匹配的消费者分发。

/** 消费者可以注册的回调类型（与 GlobalEventsCallbacks 的子集对应） */
export interface SessionEventCallbacks {
  onPermissionAsked?: (request: ApiPermissionRequest) => void
  onPermissionReplied?: (data: { sessionID: string; requestID: string }) => void
  onQuestionAsked?: (request: ApiQuestionRequest) => void
  onQuestionReplied?: (data: { sessionID: string; requestID: string }) => void
  onQuestionRejected?: (data: { sessionID: string; requestID: string }) => void
  onScrollRequest?: () => void
  onSessionIdle?: (sessionID: string) => void
  /**
   * 会话转 idle，且**本地这一轮内容可能不完整**。
   *
   * 在 `handleSessionIdle` 落定之前分发，因此 `incomplete` 反映的是落定前的
   * 真实状态。消费者据此决定要不要跟服务端对一次内容。
   */
  onSessionIncomplete?: (sessionID: string, incomplete: boolean) => void
  /** 会话压缩结束（v2）：用于刷新消息或提示 */
  onSessionCompacted?: (data: SessionCompactedPayload) => void
  onSessionError?: (sessionID: string) => void
  onReconnected?: (reason: 'network' | 'server-switch', serverId: string) => void
}

interface SessionConsumer {
  sessionId: string | null
  callbacks: SessionEventCallbacks
}

/** 全局消费者注册表 */
const sessionConsumers = new Map<string, SessionConsumer>()

/**
 * 注册一个 session 级事件消费者。
 * @param consumerId 唯一标识（通常用 paneId）
 * @param sessionId 关心的 sessionId（null = 不接收事件）
 * @param callbacks 回调函数集
 * @returns 注销函数
 */
export function registerSessionConsumer(
  consumerId: string,
  sessionId: string | null,
  callbacks: SessionEventCallbacks,
): () => void {
  sessionConsumers.set(consumerId, { sessionId, callbacks })
  return () => {
    sessionConsumers.delete(consumerId)
  }
}

/** 更新已注册消费者的 sessionId（pane 切换 session 时，无需重新注册） */
export function updateConsumerSessionId(consumerId: string, sessionId: string | null) {
  const c = sessionConsumers.get(consumerId)
  if (c) c.sessionId = sessionId
}

/** 按 sessionId 找到所有匹配的消费者回调（包括子 session 冒泡） */
function dispatchToConsumers(sessionId: string, invoke: (cb: SessionEventCallbacks) => void): boolean {
  let dispatched = false
  for (const consumer of sessionConsumers.values()) {
    if (!consumer.sessionId) continue
    // D21：同时认裸 id（isSameSessionKey），与 belongsToCurrentSession 口径一致。
    // 此前只做精确匹配 + 父子关系，跨服务器同后端（local::x 与 remote::x 指向同一实例）
    // 时 belongsToCurrentSession 判为「在看」，这里却无 consumer 命中，权限弹窗被静默丢弃。
    if (
      consumer.sessionId === sessionId ||
      isSameSessionKey(sessionId, consumer.sessionId) ||
      childSessionStore.belongsToSession(sessionId, consumer.sessionId)
    ) {
      invoke(consumer.callbacks)
      dispatched = true
    }
  }
  return dispatched
}

/** 检查是否有任何消费者关心此 sessionId */
function hasConsumerForSession(sessionId: string): boolean {
  for (const consumer of sessionConsumers.values()) {
    if (!consumer.sessionId) continue
    if (consumer.sessionId === sessionId) return true
    if (isSameSessionKey(sessionId, consumer.sessionId)) return true
    if (childSessionStore.belongsToSession(sessionId, consumer.sessionId)) return true
  }
  return false
}

function shouldPlayPermissionSound(sessionId: string): boolean {
  if (autoApproveStore.fullAutoMode === 'global') return false

  for (const [consumerId, consumer] of sessionConsumers.entries()) {
    if (!consumer.sessionId) continue
    if (autoApproveStore.getPaneFullAutoMode(consumerId) !== 'session') continue
    if (consumer.sessionId === sessionId || childSessionStore.belongsToSession(sessionId, consumer.sessionId)) {
      return false
    }
  }

  return true
}

/** 检查是否有“其他”消费者仍在使用该 sessionId（排除当前 pane 自己） */
export function hasOtherConsumerForSession(sessionId: string, consumerId: string): boolean {
  for (const [id, consumer] of sessionConsumers.entries()) {
    if (id === consumerId) continue
    if (!consumer.sessionId) continue
    if (consumer.sessionId === sessionId) return true
    if (childSessionStore.belongsToSession(sessionId, consumer.sessionId)) return true
  }
  return false
}


/**
 * 从消息 part 里识别「已转入后台」的任务；不是后台任务返回 null。
 *
 * 与 `workStatus/backgroundJobs.ts` 的判定同源：`background=true` 的工具调用
 * 会立刻返回（工具本身 completed），真正的任务 id 在 `metadata.shellID` 或
 * 输出回执里。
 */
/**
 * `shell.created` 见到、但尚未被工具 part 认领的 shell。
 *
 * 用途：启动事件能给出真实开始时刻与归属会话，但**单凭它无法区分前后台**
 * （前台命令也会触发）。所以这里只暂存，等工具 part 带来
 * `background: true` 或后台回执时再认领入表。未认领的候选不显示。
 *
 * 有界：按 id 覆盖写入，并在认领时删除；长期不认领的条目由容量上限兜底。
 */
const pendingShellCandidates = new Map<
  string,
  { sessionId: string; startedAt: number; command?: string }
>()

/** 候选上限：防止极端情况下无限增长（正常只有个位数） */
const PENDING_SHELL_CANDIDATE_LIMIT = 50

function rememberPendingShell(
  id: string,
  value: { sessionId: string; startedAt: number; command?: string },
): void {
  if (pendingShellCandidates.size >= PENDING_SHELL_CANDIDATE_LIMIT) {
    const oldest = pendingShellCandidates.keys().next()
    if (!oldest.done) pendingShellCandidates.delete(oldest.value)
  }
  pendingShellCandidates.set(id, value)
}

/**
 * 早到的 `shell.exited` 终态:退出可能先于「工具 part 认领候选」到达。
 *
 * 此时按 id 反查不到归属(`sessionIdsFor` 为空),候选也还没进 store,终态会被
 * 直接丢弃 —— 表现为面板先写 running、再靠 `useReconcileRunningShells` 轮询纠正,
 * 期间一直显示「运行中」,退出码/输出还会丢。这里按 id 暂存终态,供随后认领候选
 * 时直接落成终态。有界:与候选同一容量上限。
 */
const pendingShellTerminals = new Map<
  string,
  { status: 'completed' | 'error' | 'cancelled'; at: number; exit?: number }
>()

function rememberPendingShellTerminal(
  id: string,
  value: { status: 'completed' | 'error' | 'cancelled'; at: number; exit?: number },
): void {
  if (pendingShellTerminals.size >= PENDING_SHELL_CANDIDATE_LIMIT) {
    const oldest = pendingShellTerminals.keys().next()
    if (!oldest.done) pendingShellTerminals.delete(oldest.value)
  }
  pendingShellTerminals.set(id, value)
}

/**
 * 工具 part 是否「已转入后台」。
 *
 * ⚠️ 不能只看 `metadata.shellID`：opencode 的 shell 工具会给**所有** shell
 * （包括前台阻塞执行的）都写这个字段。只认它就会把正在跑的前台命令
 * （例如 `sleep 12; ...`）也列成后台任务 —— 实测如此。
 *
 * 真正的判据是**后台回执**：
 *   - 输入显式 `background: true`；或
 *   - 输出正文里有「Command moved to the background (shell ID: ...)」。
 *     前台调用即使中途被用户转后台，也会补发这条回执。
 */
function backgroundJobFromToolPart(part: unknown): { id: string; title: string } | null {
  if (!part || typeof part !== 'object') return null
  const record = part as {
    type?: unknown
    state?: { metadata?: unknown; content?: unknown; input?: unknown }
  }
  if (record.type !== 'tool') return null

  const shellId = extractShellId(record.state)
  if (!shellId) return null

  const input = record.state?.input
  const inputRecord = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  if (!isBackgroundedCall(inputRecord, record.state?.content)) return null

  const rawTitle =
    (typeof inputRecord.description === 'string' && inputRecord.description) ||
    (typeof inputRecord.command === 'string' && inputRecord.command) ||
    shellId
  return { id: shellId, title: rawTitle.length > 80 ? `${rawTitle.slice(0, 80)}…` : rawTitle }
}

/** 后台回执文案（v2 shell 工具固定措辞） */
const BACKGROUND_RECEIPT_RE = /moved to the background/i

function isBackgroundedCall(
  input: Record<string, unknown>,
  content: unknown,
): boolean {
  if (input.background === true) return true
  if (!Array.isArray(content)) return false
  const text = content
    .map(item => (item && typeof item === 'object' ? (item as { text?: unknown }).text : undefined))
    .filter((value): value is string => typeof value === 'string')
    .join('')
  return BACKGROUND_RECEIPT_RE.test(text)
}

function extractShellId(state: { metadata?: unknown; content?: unknown } | undefined): string | null {
  if (!state) return null
  const metadata = state.metadata
  if (metadata && typeof metadata === 'object') {
    const shellID = (metadata as Record<string, unknown>).shellID
    if (typeof shellID === 'string' && shellID) return shellID
  }
  const content = state.content
  if (Array.isArray(content)) {
    const text = content
      .map(item => (item && typeof item === 'object' ? (item as { text?: unknown }).text : undefined))
      .filter((value): value is string => typeof value === 'string')
      .join('')
    const match = text.match(/shell ID:\s*([\w-]+)/)
    if (match?.[1]) return match[1]
  }
  return null
}


/**
 * 该会话本地已知的最近一条消息的创建时间;会话未加载消息时返回 0。
 */
function latestMessageAt(sessionKey: string): number {
  const state = messageStore.getSessionState(sessionKey)
  if (!state || state.messages.length === 0) return 0
  let latest = 0
  for (const message of state.messages) {
    const created = message.info.time?.created ?? 0
    if (created > latest) latest = created
  }
  return latest
}

/**
 * `/api/session/active` 里的这条是否已被权威 idle 证伪(残留 running)。
 *
 * 该接口会把已结束的会话残留成 running(实测 2026-10-31,见 fetchActiveScopeData
 * 的说明):只要过程中有一条 assistant 缺 `time.completed`,它就永远挂在 active 里。
 * 判据:该会话记录过权威 idle,且 idle 时间不早于本地最近一条消息 —— 说明那次 idle
 * 属于当前(或更晚)的轮次,active 里这条是残留,不能当作运行中。
 *
 * ⚠️ 仅在**本地有消息可比对**时才判残留。会话未加载消息时 latestMessageAt 为 0,
 * `idleAt >= 0` 恒真,拿它判残留会误伤「另一台设备新起一轮、只经 /active 轮询暴露、
 * 且 busy 事件恰好丢失」的后台会话 —— 表现为折叠行反而不转圈。没有基准就不下结论,
 * 宁可暂时保留(与「不确定就别判死」一致)。
 *
 * ⚠️ 另一面:开新轮时必须作废旧 idleAt(见 activeSessionStore.updateStatus /
 * applyOptimisticBusy),否则上一轮的 idleAt 会把这一轮真实运行判成残留。
 *
 * 统一在这里收口:初始化/重连(fetchActiveScopeData)与周期对账(reconcileServerStatus)
 * 是仅有的两个「无条件采信 /active」的地方,两条路径必须用同一判据。
 */
function isResidualActiveStatus(sessionKey: string): boolean {
  const idleAt = activeSessionStore.getSessionMeta(sessionKey)?.idleAt
  if (idleAt == null) return false
  const lastMessageAt = latestMessageAt(sessionKey)
  if (lastMessageAt === 0) return false
  return idleAt >= lastMessageAt
}

async function fetchActiveScopeData(directories: string[] | undefined, serverId: string) {
  const scopes = directories && directories.length > 0 ? directories : [undefined]

  /**
   * 运行态与权限在 v2 都是**全局**接口：
   *   - GET /api/session/active 不接受 directory；
   *   - permission.request.list 也不接受 directory。
   *
   * 之前按目录循环调用它们，把同一份全局结果请求了 N 次，并且把返回的**每个**
   * 会话都归到「当前这个目录」。同一会话会被依次塞进 N 个目录的 meta，最后一次
   * 写入者获胜 —— 于是「KomiDash 里正在跑的会话」被记成了别的项目的目录，项目行
   * 按目录汇总状态时，那个项目就一直转圈，展开却找不到在跑的会话。
   *
   * 现在只取一次，目录由会话自身的 meta 决定（见下方 resolveDirectory）。
   */
  const [statusMap, permissions, questionResults] = await Promise.all([
    getSessionStatus(undefined, serverId).catch(() => ({}) as SessionStatusMap),
    getPendingPermissions(undefined, undefined, serverId).catch(() => []),
    Promise.all(scopes.map(directory => getPendingQuestions(undefined, directory, serverId).catch(() => []))),
  ])

  const mergedStatusMap: SessionStatusMap = {}
  const permissionMap = new Map<string, ApiPermissionRequest>()
  const questionMap = new Map<string, ApiQuestionRequest>()
  const sessionMetaEntries: Array<{ sessionId: string; directory?: string }> = []

  // 全局接口不返回目录：已知的从 store 的 session meta 取；未知的（应用启动前
  // 就在跑、本次还没收到 session.updated）单独查一次会话详情。只查真正在跑的，
  // 数量很少，且 getSession 自带短 TTL 缓存。
  const unknownDirectoryIds = new Set<string>()
  const knownDirectory = (sessionId: string): string | undefined => {
    const directory = activeSessionStore.getSessionMeta(sessionId)?.directory
    if (directory) return directory
    unknownDirectoryIds.add(sessionId)
    return undefined
  }

  /**
   * ⚠️ 不能把 `/api/session/active` 里的条目当成「会话仍在运行」的证据。
   *
   * 该接口实现的是「相关聚合里有没有 running 状态的执行」，但实测（2026-10-31，
   * opencode 2.x）它会残留：被中断/正常结束的会话，只要过程中有一条 assistant
   * 消息缺 `time.completed`，就会一直出现在 active 里。
   *
   * 现场（本机 127.0.0.1:4096）：
   *   22:47  `/api/session/active` 同时报两个会话 running
   *   而 `GET /api/session/{id}` 里 `time.idle` 已存在：
   *     ses_e73dbf… idle=1793456303944 outcome=interrupted（比「现在」早 30 分钟）
   *     ses_e6e0b3… idle=1793457422703 outcome=succeeded  （比「现在」早 10 分钟）
   *
   * 前端只要把它当作 serverRunning，`isSessionRunning` 就会一直返回 true：
   * 停止按钮可点、折叠块不收、状态栏一直「处理中」；而收尾事件是确实到过的，
   * 所以消息本身是定稿的 —— 用户看到的就是「回复已经写出去了，但一直显示处理中」。
   *
   * 因此只把**没被 idle 结论证伪**的条目当作运行中：idle 时间不早于该会话最近
   * 一条消息，就说明那次 idle 属于更早的轮次，不能据此判死（否则新一轮刚发出、
   * 快照尚未更新的瞬间会被误判成已结束）。
   */
  for (const [sid, status] of Object.entries(statusMap)) {
    const scopedId = makeSessionKey(serverId, sid)
    if (status.type === 'idle') {
      mergedStatusMap[scopedId] = status
      continue
    }
    if (isResidualActiveStatus(scopedId)) {
      // 该会话已被权威记录的 idle 收尾，active 里的这条是残留
      mergedStatusMap[scopedId] = { type: 'idle' }
      continue
    }
    mergedStatusMap[scopedId] = status
    const directory = knownDirectory(scopedId)
    if (directory) sessionMetaEntries.push({ sessionId: scopedId, directory })
  }


  for (const permission of permissions) {
    const scopedId = makeSessionKey(serverId, permission.sessionID)
    permissionMap.set(permission.id, { ...permission, sessionID: scopedId })
    const directory = knownDirectory(scopedId)
    if (directory) sessionMetaEntries.push({ sessionId: scopedId, directory })
  }

  questionResults.forEach((questions, index) => {
    // form.list 接受 location，因此这里的目录是**查询时指定的那个**，可信。
    const directory = scopes[index]
    for (const question of questions) {
      const scopedId = makeSessionKey(serverId, question.sessionID)
      questionMap.set(question.id, { ...question, sessionID: scopedId })
      if (directory) sessionMetaEntries.push({ sessionId: scopedId, directory })
    }
  })

  if (unknownDirectoryIds.size > 0) {
    const resolved = await Promise.all(
      [...unknownDirectoryIds].map(async scopedId => {
        const sid = scopedId.slice(scopedId.indexOf('::') + 2)
        try {
          const session = await getSession(sid, undefined, serverId)
          return { sessionId: scopedId, directory: session.directory || undefined }
        } catch {
          // 会话可能刚被删除；拿不到目录就不写 meta，状态自然不会挂到任何项目行
          return null
        }
      }),
    )
    for (const entry of resolved) {
      if (entry?.directory) sessionMetaEntries.push(entry)
    }
  }

  return {
    statusMap: mergedStatusMap,
    permissions: Array.from(permissionMap.values()),
    questions: Array.from(questionMap.values()),
    sessionMetaEntries,
  }
}

/**
 * 检查 sessionID 是否属于当前活跃的 session family。
 * 依次检查：
 *   1. focused pane 的 session family
 *   2. pub/sub 消费者注册表（其他 pane）
 *
 * 比较时同时认「裸 sessionId」：两台已连接服务器指向同一后端时，同一个会话
 * 会被两条 SSE 以不同前缀推事件（`local::ses_x` 与 `aiagent:...::ses_x`）。
 * 只比复合 key 会把另一个前缀的事件误判为「不在看」，从而推送一条永远点不掉的
 * 未读通知。
 */
function belongsToCurrentSession(sessionId: string): boolean {
  const focusedSessionId = paneLayoutStore.getFocusedSessionId()

  // 检查当前 focused pane 的 session family
  if (focusedSessionId) {
    if (sessionId === focusedSessionId) return true
    if (isSameSessionKey(sessionId, focusedSessionId)) return true
    if (childSessionStore.belongsToSession(sessionId, focusedSessionId)) return true
  }

  // 检查 pub/sub 消费者注册表（多 pane 模式下各 pane 注册的 session）
  if (hasConsumerForSession(sessionId)) return true

  return false
}

/** 两个复合 key 是否指向同一个会话（忽略服务器前缀差异） */
function isSameSessionKey(left: string, right: string): boolean {
  const leftId = sessionKeyToSessionId(left)
  return !!leftId && leftId === sessionKeyToSessionId(right)
}

/**
 * 是否是子 agent 会话。
 *
 * 子会话默认不在侧栏出现，对它的完成/错误事件推通知只会留下点不到也清不掉的
 * 孤儿未读点（项目行常亮）。以 childSessionStore 的注册记录为准。
 */
function isChildSession(sessionId: string): boolean {
  return !!childSessionStore.getSessionInfo(sessionId)
}

/**
 * 检查 session 是否被某个 pane 直接打开。
 *
 * 和 belongsToCurrentSession() 的区别：
 * - belongsToCurrentSession(): 包含当前 session 的子 session family
 * - isSessionDirectlyOpen(): 只认 pane 直接打开的 session 本身
 *
 * 这样父 session 正在查看时，子 session 的事件可以继续在界面内冒泡，
 * 但不会再被当成“当前 session 自己”的提示音来播放。
 */
function isSessionDirectlyOpen(sessionId: string): boolean {
  const focusedSessionId = paneLayoutStore.getFocusedSessionId()
  if (focusedSessionId === sessionId) return true
  if (focusedSessionId && isSameSessionKey(sessionId, focusedSessionId)) return true

  for (const consumer of sessionConsumers.values()) {
    if (consumer.sessionId === sessionId) return true
    if (consumer.sessionId && isSameSessionKey(sessionId, consumer.sessionId)) return true
  }

  return false
}

/**
 * 收集当前活跃服务器：
 * - 所有 pane 打开的 session 所属 server
 * - active server
 * - 多服务器模式：白名单订阅的服务器（即使没有 pane 打开也要保持 SSE 连接，避免列表断连）
 */
/**
 * 需要保持事件连接的服务器集合。
 *
 * 现在无条件连接**所有已配置服务器**：主机列表要把每台的状态点、版本号都显示
 * 成实时值，切换主机也要瞬时生效，这都要求连接先建好。
 *
 * 此前只有「多服务器模式」开启时才连白名单，关闭时只连活动服务器 ——
 * 结果是主机列表里其他服务器全是灰点，看起来像"没生效"。
 * 该模式已取消，同时订阅多服务器会话成为默认行为。
 */
function collectActiveServerIds(): string[] {
  const ids = new Set<string>()
  // 已打开会话所属的服务器（即使它已从配置里被移除，也要保持连接以便收尾）
  for (const leaf of paneLayoutStore.allLeaves()) {
    if (leaf.sessionId) ids.add(sessionKeyToServerId(leaf.sessionId))
  }
  for (const server of serverStore.getEnabledServers()) {
    ids.add(server.id)
  }
  const activeId = serverStore.getActiveServerId()
  if (activeId) ids.add(activeId)
  // 过滤未注册服务器：getServerBaseUrl 对未知 id 会静默回退到 local，不过滤就会
  // 把 local 的数据写到该 id 的键下（数据串服）。服务器注册进 serverStore 时
  // 会 notify，届时重算自然入集。
  return Array.from(ids).filter(id => serverStore.getServer(id) !== null)
}

export function useGlobalEvents(directoriesByServer?: ReadonlyMap<string, readonly string[]>) {
  const directoriesByServerRef = useRef(directoriesByServer)
  const refreshRef = useRef<((strategy?: 'replace' | 'merge', onlyServerId?: string) => void) | null>(null)
  const initializedDirectoriesRef = useRef(false)
  // 已做过全量初始化的 serverId。用于区分「首次连接」（走 replace 建基线）与
  // 「effect 因服务器列表变化重跑」（走 merge，避免清掉别的服务器刚拉到的状态）。
  // 见下方 activeServerIds.forEach 处的说明。
  const initializedServersRef = useRef<Set<string>>(new Set())

  /**
   * 取指定服务器自己的目录列表（无则返回 undefined，表示全局 scope）。
   *
   * 目录属于各自的服务器：把 A 的路径拿去查 B 既无意义（路径在其文件系统上
   * 不存在），又会白白多发请求。因此按 serverId 取，而不是共用一份扁平列表。
   */
  const directoriesFor = useCallback((serverId: string): string[] | undefined => {
    const list = directoriesByServerRef.current?.get(serverId)
    return list && list.length > 0 ? [...list] : undefined
  }, [])

  // 活跃服务器集合：所有 pane 打开的 session 所属 server + active server
  const [activeServerIds, setActiveServerIds] = useState<string[]>(() => collectActiveServerIds())

  // 内容不变时保持引用稳定，避免 useGlobalEvents effect 因新数组引用重跑导致 SSE 全量重连
  const updateActiveServerIds = useCallback(() => {
    setActiveServerIds(prev => {
      const next = collectActiveServerIds()
      if (prev.length === next.length && prev.every((id, index) => id === next[index])) return prev
      return next
    })
  }, [])
  const activeServerIdsRef = useRef(activeServerIds)

  // 已配置过的服务器 id 集合：用于在服务器被删除时清掉其列表索引桶
  const knownServerIdsRef = useRef<Set<string>>(new Set(serverStore.getEnabledServers().map(server => server.id)))

  useEffect(() => {
    activeServerIdsRef.current = activeServerIds
  }, [activeServerIds])

  // pane 布局变化（打开/关闭 session、切换 server）时重算活跃服务器
  useEffect(() => {
    const unsubscribeLayout = paneLayoutStore.subscribe(() => {
      updateActiveServerIds()
      // 会话成为当前焦点即视为已读，清掉它的 completed 未读点。
      //
      // 为什么不能只靠点击列表项来清：completed 通知的推送条件是
      // !belongsToCurrentSession(scopedId)，而它读的 focusedSessionId 更新是
      // 异步的。用户点开会话的瞬间若会话刚好完成，会误判为「不在看」而推送一条
      // 通知；等状态稳定后已无人再触发标记已读，小点就永久残留。
      // 这里在焦点真正落到该会话时补一次，覆盖所有打开路径（点击、键盘、分屏、URL）。
      const focused = paneLayoutStore.getFocusedSessionId()
      if (focused) {
        notificationStore.markSessionNotificationsRead(focused, 'completed')
        // 同步把已读水位推给服务端（v2 session.view），让其它端也看到已读。
        // 焦点变化时手上没有 idle 水位，向服务端要一次（getSession 有短 TTL 缓存，
        // 且这个分支只在切换会话时触发，频率很低）。失败静默，绝不阻塞打开流程。
        void getSession(focused)
          .then(session => reportSessionViewed(focused, session?.time?.idle))
          .catch(() => {})
      }
    })
    // 服务器列表变化（新增/删除/改名）也要重算：现在连接集合 = 所有已配置服务器
    const unsubscribeServers = serverStore.subscribe(() => {
      updateActiveServerIds()
      // 已配置服务器集合缩小（删除）时，清掉被删服务器的列表索引桶，
      // 否则那份数据永远不会再被刷新，只会白占内存。
      const known = new Set(serverStore.getEnabledServers().map(server => server.id))
      for (const id of knownServerIdsRef.current) {
        if (!known.has(id)) sessionListIndexStore.dropServer(id)
      }
      knownServerIdsRef.current = known
    })
    return () => {
      unsubscribeLayout()
      unsubscribeServers()
    }
  }, [updateActiveServerIds])

  useEffect(() => {
    // 节流滚动
    let scrollPending = false
    const pendingScrollSessionIds = new Set<string>()
    const fetchVersions = new Map<string, number>()
    // 整台状态对账用的独立版本号：与 fetchVersions 分开，避免重连时
    // reconcileServerStatus 与 fetchAndInitialize 并发调用互相作废（两者共用同一
    // 计数器时，后者的递增会让前者的 .then 因版本不符被丢弃）。
    const reconcileVersions = new Map<string, number>()
    const activeFetchVersions = new Map<string, number>()
    let disposed = false
    const latePendingRequests = new Map<string, LatePendingRequest>()

    const scheduleScroll = (sessionId: string) => {
      pendingScrollSessionIds.add(sessionId)
      if (scrollPending) return
      scrollPending = true
      requestAnimationFrame(() => {
        scrollPending = false

        // 分发到 pub/sub 消费者
        for (const sid of pendingScrollSessionIds) {
          dispatchToConsumers(sid, cb => cb.onScrollRequest?.())
        }
        pendingScrollSessionIds.clear()
      })
    }

    // ============================================
    // 拉取 session 状态 + pending requests（初始化 & 重连共用，按 server）
    // ============================================

    const fetchAndInitialize = (serverId: string, strategy?: 'replace' | 'merge') => {
      // 默认 merge：现在始终连接多台服务器，各服务器的状态/待处理请求是并集的
      // 一部分，用 replace 会把其他服务器刚拉到的状态清掉。
      // replace 只在「单台服务器的全量刷新」时显式传入。
      const effectiveStrategy = strategy ?? 'merge'
      const currentVersion = (fetchVersions.get(serverId) ?? 0) + 1
      fetchVersions.set(serverId, currentVersion)
      activeFetchVersions.set(serverId, currentVersion)
      const serverDirectories = directoriesFor(serverId)

      const startFetch = () => {
        void fetchActiveScopeData(serverDirectories, serverId)
          .then(({ statusMap, permissions, questions, sessionMetaEntries }) => {
            if (disposed || currentVersion !== fetchVersions.get(serverId)) return
            if (effectiveStrategy === 'merge') {
              activeSessionStore.mergeStatusRefresh(statusMap)
              activeSessionStore.mergePendingRequests(permissions, questions)
            } else {
              // 传 serverId：按服务器作用域替换，多台服务器并发首次连接时不互相清空
              activeSessionStore.initialize(statusMap, serverId)
              activeSessionStore.initializePendingRequests(permissions, questions, serverId)
            }
            const currentDirectories = serverDirectories
            const currentScopeKey = getScopeKey(currentDirectories)
            for (const pending of latePendingRequests.values()) {
              // 只处理属于该 server 的 pending（复合 key 前缀）
              if (!pending.sessionId.startsWith(`${serverId}::`)) continue
              const matchesScope = pending.directory
                ? !currentDirectories ||
                  currentDirectories.length === 0 ||
                  currentDirectories.includes(pending.directory)
                : pending.scopeKey === currentScopeKey
              if (!matchesScope) continue
              activeSessionStore.addPendingRequest(
                pending.requestId,
                pending.sessionId,
                pending.type,
                pending.description,
              )
              // 已消费的条目立即移除，避免下次重连重复处理
              latePendingRequests.delete(pending.requestId)
            }
            pruneLatePendingRequests(latePendingRequests)
            activeSessionStore.setSessionMetaBulk(sessionMetaEntries)
          })
          .catch(() => {
            // best effort: 下次目录切换或 SSE 重连会再拉一次
          })
          .finally(() => {
            if (currentVersion === fetchVersions.get(serverId)) {
              activeFetchVersions.set(serverId, 0)
            }
          })
      }

      // 数据拉取不依赖版本探测：v2 是唯一协议，直接开始拉取。
      startFetch()
    }

    const refreshServerHealth = (serverId: string) => {
      void serverStore.checkHealth(serverId).catch(() => {})
    }

    /**
     * 回前台时对齐某台服务器的 session 状态。
     *
     * 应用在后台被冻结期间 SSE 事件可能未被处理，而连接靠心跳仍显示存活、
     * 不会触发 onReconnected。这里拉取该服务器的全量状态（不带 directory，
     * 服务端返回该实例所有 busy/retry 会话），整台替换其名下条目，清掉残留的
     * 陈旧 busy，同时保留其它服务器状态。失败则静默，下次重连会再对齐。
     */
    const reconcileServerStatus = (serverId: string) => {
      const currentVersion = (reconcileVersions.get(serverId) ?? 0) + 1
      reconcileVersions.set(serverId, currentVersion)
      // 必须绕过 microCache(1.5s TTL)取权威快照:缓存可能已略旧,而本轮若在
      // 缓存生成之后才开始,旧快照的「不在运行」会误判本轮已结束(见下方注释)。
      const requestedAt = Date.now()
      void getSessionStatus(undefined, serverId, { fresh: true })
        .then(statusMap => {
          if (disposed || currentVersion !== reconcileVersions.get(serverId)) return
          const scoped: SessionStatusMap = {}
          for (const [sid, status] of Object.entries(statusMap)) {
            const scopedId = makeSessionKey(serverId, sid)
            /**
             * ⚠️ 不能无条件采信 /active 的「在跑」。
             *
             * 该接口会把已结束的会话**残留**成 running(判据见 isResidualActiveStatus)。
             * 这里每 60s 跑一次;若原样喂给 replaceServerStatus,就会把那条残留反复
             * 重新加回 busy 集合 —— 折叠的项目行于是**永久**转圈,直到整页刷新
             * (而 fetchActiveScopeData 的初始化路径本来就会把它过滤掉,所以刷新即好,
             * 这个「不刷新就一直转圈」的形态正是本条漏网导致的)。
             *
             * 被证伪的条目一律不写入:留给下方「服务端不认为在跑」的分支用
             * settleByAuthoritativeIdle 收尾并补 idleAt。
             */
            if (status.type !== 'idle' && isResidualActiveStatus(scopedId)) continue
            scoped[scopedId] = status
          }
          activeSessionStore.replaceServerStatus(serverId, scoped)
          /**
           * 同时校正 messageStore 的「生成中」状态。
           *
           * 这是 messageStore 唯一的**独立于 SSE** 的兜底：收尾事件（idle /
           * execution.succeeded）一旦丢失，界面会永久显示生成中 —— 停止按钮、
           * 项目行转圈、消息半透明都停不下来。而 `/session/active` 是权威快照，
           * 它说「不在跑」就一定不在跑。
           *
           * 判据用 `requestedAt`（快照请求发出的时刻），不用 `Date.now()`：快照是
           * 权威的，但它反映的是**请求发出那一瞬**的状态。若本轮在该请求之后才开始，
           * `Date.now()` 恒 ≥ 所有消息时间，`settleByAuthoritativeIdle` 的时间守卫
           * 会形同虚设，把刚开始的轮次误判为已结束；用 requestedAt 作上界才能否决。
           */
          const now = requestedAt
          for (const sessionKey of messageStore.getAllSessionKeys()) {
            if (sessionKeyToServerId(sessionKey) !== serverId) continue
            // 服务端仍认为它在跑 → 不动
            if (scoped[sessionKey]) continue
            /**
             * 不再先按会话级 `isStreaming` 过滤：那是另一套标志，可能已被先到的
             * 路径清掉，而消息级仍判「未完成」（末条 assistant 无 completed）。
             * 只看它会漏掉这类残留，界面就一直卡在「处理中」。
             * 是否有待落定的内容由 settleByAuthoritativeIdle 自己判断。
             */
            messageStore.settleByAuthoritativeIdle(sessionKey, now)
            // 记下这次对账的结论，供下一轮 reconcileServerStatus 识别 active 残留
            activeSessionStore.setSessionIdleAt(sessionKey, now)
          }
          markSettledSessionsStale(serverId, scoped)
        })
        .catch(() => {})
    }

    /**
     * 后台会话的收尾兜底：SSE 收尾事件丢了以后重拉一次消息尾部。
     *
     * `settleByAuthoritativeIdle` 只能把**已经拿到**的消息定稿。若收尾事件
     * （execution.succeeded / step.ended）与随后的快照都被丢弃，本地那条
     * assistant 可能连 `completed` 来源都没有，图片/工具输出也会缺。
     *
     * 只对「服务端已不认为在跑、但本地仍觉得未定稿」的会话触发，且走
     * `messageStore.markSessionStale` 让下次进入时重拉，而不是在这里立刻
     * 连续请求 —— 侧栏里可能同时有很多这类会话，逐个拉消息会打出一波大响应。
     */
    const markSettledSessionsStale = (serverId: string, scoped: SessionStatusMap) => {
      for (const sessionKey of messageStore.getAllSessionKeys()) {
        if (sessionKeyToServerId(sessionKey) !== serverId) continue
        if (scoped[sessionKey]) continue
        if (!messageStore.hasUnsettledAssistant(sessionKey)) continue
        messageStore.markSessionStale(sessionKey)
      }
    }

    const markPermissionReplied = (sessionID: string, requestID: string) => {
      removePendingByRequestId(pendingPermissions, sessionID, requestID)
      latePendingRequests.delete(requestID)
      activeSessionStore.resolvePendingRequest(requestID)

      // Broadcast to ALL consumers regardless of session match.
      // Each consumer clears its local state by requestID (which is globally unique),
      // so a no-op for consumers that don't have this request.
      for (const { callbacks } of sessionConsumers.values()) {
        callbacks.onPermissionReplied?.({ sessionID, requestID })
      }
    }

    refreshRef.current = (strategy?: 'replace' | 'merge', onlyServerId?: string) => {
      const serverIds = onlyServerId ? [onlyServerId] : activeServerIdsRef.current
      for (const serverId of serverIds) {
        fetchAndInitialize(serverId, strategy)
      }
    }

    const approveGlobalPendingPermissions = () => {
      if (!autoApproveStore.approvePendingOnFullAuto || autoApproveStore.fullAutoMode !== 'global') return

      const serverIds = activeServerIdsRef.current

      void Promise.all(
        serverIds.flatMap(serverId => {
          // 每台服务器只查自己的目录；无目录时查全局 scope
          const serverDirectories = directoriesFor(serverId) ?? [undefined]
          return serverDirectories.map(async directory => {
            const permissions = await getPendingPermissions(undefined, directory, serverId).catch(() => [])

            await Promise.all(
              permissions.map(async request => {
                if (!autoApproveStore.claimAutoReply(request.id)) return

                const dir =
                  directory ?? activeSessionStore.getSessionMeta(makeSessionKey(serverId, request.sessionID))?.directory
                try {
                  await replyPermission(request.id, 'once', undefined, dir, request.sessionID, serverId)
                  if (!disposed) markPermissionReplied(makeSessionKey(serverId, request.sessionID), request.id)
                } catch {
                  autoApproveStore.releaseAutoReply(request.id)
                }
              }),
            )
          })
        }),
      )
    }

    const unsubscribeAutoApprove = autoApproveStore.subscribe(approveGlobalPendingPermissions)
    const unsubscribeServerChange = serverStore.onServerChange(serverId => {
      void serverStore.checkHealth(serverId).catch(() => {})
    })

    // ============================================
    // 每个活跃服务器一条 SSE 订阅（事件回调按 server 作用域复合 sessionId）
    // ============================================

    const buildServerCallbacks = (serverId: string): EventCallbacks => {
      const scope = (sid: string) => makeSessionKey(serverId, sid)

      /**
       * mcode 没有 `rpc.timeline.changed` 事件：在 timeline 工具完成与会话轮次
       * 结束时回拉一次。写操作本身会返回最新 view，这里只补模型侧写入的刷新。
       * 同一会话短时间多次触发时合并成一次，避免并发风暴。
       */
      const pendingTimelineRefresh = new Map<string, ReturnType<typeof setTimeout>>()
      /**
       * mcode idle 后的延迟核对：本地流仍活跃时，最终 type 2/terminal 帧通常
       * 在 idle 事件之后几十毫秒内才被应用。等一小段再看末条 assistant 是否
       * 真的以终态 finish 收尾；仍停在 toolUse/无 finish 就回拉权威快照补齐，
       * 避免「最终回复丢了，发下一条消息才刷出来」。
       */
      const pendingMcodeReconcile = new Map<string, ReturnType<typeof setTimeout>>()
      /**
       * mcode idle 落定：延迟到最终帧或快照到达后再把本地这轮定稿。
       *
       * idle 往往先于最终回复帧到达；此前 idle 时立刻 handleSessionIdle 会把停在
       * toolUse 的过程消息定稿成「已处理」，最终回复被折进折叠块，直到最终帧或
       * 延迟回拉的快照到达（几秒后）才重新展开显示。这里改为：
       *   - 400ms 内最终帧已到（本地有终态 finish）→ 立即定稿，回复不会消失；
       *   - 仍不完整 → 触发快照回拉，等快照 setMessages 清掉 streaming 并带入
       *     最终回复；若 5s 仍未回来再兜底定稿，避免卡在处理中。
       */
      const scheduleMcodeIdleReconcile = (
        scopedId: string,
        rawSessionId: string,
        outcome: string,
        finalizeIdleTurn: () => void,
      ): void => {
        const previous = pendingMcodeReconcile.get(scopedId)
        if (previous) clearTimeout(previous)
        let reloadTriggered = false
        const clearPending = () => pendingMcodeReconcile.delete(scopedId)
        const finalize = () => {
          messageStore.handleSessionIdle(scopedId)
          feedLiveBridge(scopedId, livePatchBridge.handleSessionIdle(scopedId, outcome))
          finalizeIdleTurn()
        }
        const scheduleNext = (delay: number) => {
          const timer = setTimeout(tick, delay)
          pendingMcodeReconcile.set(scopedId, timer)
        }
        const tick = (): void => {
          clearPending()
          const state = messageStore.getSessionState(scopedId)
          if (!state) {
            finalizeIdleTurn()
            return
          }
          const last = state.messages[state.messages.length - 1]
          // 新一轮已经开始（乐观 user 消息/服务端已转 busy）：旧的 idle 不能再触发回拉
          if (!last || last.info.role === 'user') return
          if (isMcodeTurnLocallyComplete(scopedId)) {
            finalize()
            return
          }
          const localActive = isMcodeLocalStreamActive(serverId, rawSessionId)
          if (localActive) {
            /**
             * 本地流仍活跃：mcode 的中段 status idle（模型步收尾/工具执行中）并不代表
             * 整轮结束。此时不能提前定稿，也不再启动「5s 兜底定稿」——否则工具跑超过
             * 5s 处理块就会闪成「已处理」，下一步开始又变回「处理中」。继续等最终帧/
             * 流结束；流结束后再按快照对账。
             */
            if (!reloadTriggered) {
              scheduleNext(MCODE_IDLE_RECONCILE_DELAY_MS)
              return
            }
          }
          if (!reloadTriggered) {
            reloadTriggered = true
            /**
             * 本端流已经收到正常终态帧（turn-terminal / session_status terminal /
             * [DONE]），且末条有意义的回答已写出可见正文：只是缺 finish 标记。
             * 此时立即定稿让最终回复出现，再后台回拉快照补齐元数据，避免把用户
             * 晾在 5s 兜底计时器上（此前表现为「最终回复要等几秒才显示」）。
             */
            const terminalRecently = wasMcodeLocalStreamTerminalRecently(serverId, rawSessionId)
            if (!localActive && terminalRecently && mcodeTurnEndsWithVisibleFinalText(scopedId)) {
              finalize()
              dispatchToConsumers(scopedId, cb => cb.onSessionIncomplete?.(scopedId, true))
              return
            }
            dispatchToConsumers(scopedId, cb => cb.onSessionIncomplete?.(scopedId, true))
          }
          const fallback = setTimeout(() => {
            clearPending()
            const latest = messageStore.getSessionState(scopedId)
            if (!latest) {
              finalizeIdleTurn()
              return
            }
            const tail = latest.messages[latest.messages.length - 1]
            if (!tail || tail.info.role === 'user') return
            finalize()
          }, MCODE_IDLE_RECONCILE_FALLBACK_MS)
          pendingMcodeReconcile.set(scopedId, fallback)
        }
        scheduleNext(MCODE_IDLE_RECONCILE_DELAY_MS)
      }
      const refreshTimelineForSession = (rawSessionId: string): void => {
        if (getHarnessId(serverId) !== 'mcode') return
        if (isEphemeralSession(rawSessionId)) return
        const scopedId = scope(rawSessionId)
        const previous = pendingTimelineRefresh.get(scopedId)
        if (previous) clearTimeout(previous)
        const timer = setTimeout(() => {
          pendingTimelineRefresh.delete(scopedId)
          const entry = timelineStore.get(scopedId)
          if (!entry) return
          void getSessionTimeline(rawSessionId, undefined, serverId)
            .then(state => {
              const current = timelineStore.get(scopedId)
              if (!current) return
              timelineStore.set(scopedId, {
                ...current,
                state: state ?? { trees: [], selected: null, annotations: [], reports: [] },
                available: true,
              })
            })
            .catch(() => {
              // 瞬时失败保持原状态，等下一次事件重试
            })
        }, 150)
        pendingTimelineRefresh.set(scopedId, timer)
      }

      /**
       * 会话完成的统一落定：把 activeSessionStore 置 idle，并在「由忙转闲」时
       * 触发一次完成提示（应用内未读点 / 提示音）。
       *
       * session.idle 与 session.status(idle) 都可能先到，两者都调用本函数；
       * 只有第一个到达者会看到 wasBusy=true 并弹提示，后到者因已是 idle 自动跳过，
       * 从而既保证数量下降、又不会重复提示。
       */
      const settleSessionIdle = (
        scopedId: string,
        rawSessionId: string,
        completedAt?: number,
        options?: { suppressCompletion?: boolean },
      ) => {
        const prevStatus = activeSessionStore.getSnapshot().statusMap[scopedId]
        const wasBusy = prevStatus && (prevStatus.type === 'busy' || prevStatus.type === 'retry')
        /**
         * 记下权威 idle 时间。
         *
         * 收尾事件（idle / execution.succeeded）是「这一轮真的结束了」的直接证据，
         * 而 `/api/session/active` 可能残留同一条会话（见 fetchActiveScopeData 的
         * 注释）。把时间留下，后续对账时才能判定 active 里那条是残留而不是真相 ——
         * 否则界面会在回复已经写完的情况下一直显示「处理中」。
         */
        if (completedAt != null) activeSessionStore.setSessionIdleAt(scopedId, completedAt)
        // updateStatus 返回 true 表示会话真正被清除；仍有未回复 pending 时返回
        // false（条目保留），此时会话并未完成，不弹完成提示。
        const cleared = activeSessionStore.updateStatus(scopedId, { type: 'idle' })
        if (!wasBusy || !cleared) return
        if (options?.suppressCompletion) return

        /**
         * 子 agent 会话不播完成提示音。
         *
         * 子代理是主对话内部的一步:用户在等的是**主会话**的结论,子代理跑完马上
         * 还会继续下一段,单独响一声只会让人误以为整件事结束了(尤其是直接点开
         * 子会话查看时,这个分支此前会照常播)。完成/出错事件只对主会话有意义。
         */
        if (isChildSession(scopedId)) {
          dispatchToConsumers(scopedId, cb => cb.onSessionIdle?.(scopedId))
          return
        }

        if (belongsToCurrentSession(scopedId)) {
          // 正在看的会话：补一次标记已读。
          // 推送条件读的 focusedSessionId 更新是异步的，点开会话瞬间若会话
          // 刚好完成，会被误判为「不在看」而推一条通知，之后没人再触发标记，
          // 小点就永久留在项目行上。这里在状态落定时兜底清一次。
          notificationStore.markSessionNotificationsRead(scopedId, 'completed')
          // 把已读水位推给服务端（v2 session.view），让其它端也看到已读。
          // completedAt 就是这一轮的 idle 时间，正是 session.view 要的水位。
          void reportSessionViewed(scopedId, completedAt)
          if (isSessionDirectlyOpen(scopedId) && soundStore.getSnapshot().currentSessionEnabled) {
            playNotificationSoundDeduped('completed')
          }
        } else {
          // 走到这里必定不是子 agent 会话（已在上面提前 return）：
          // 没有推送就没人能点开清除的未读点，因此仍需推一条完成通知。
          const meta = activeSessionStore.getSessionMeta(scopedId)
          const sessionLabel = meta?.title || rawSessionId.slice(0, 8)
          notificationStore.push(
            'completed',
            sessionLabel,
            i18n.t('chat:notification.sessionCompleted'),
            scopedId,
            meta?.directory,
            completedAt,
          )
        }
      }

      return {
        // ============================================
        // Message Events → messageStore
        // ============================================

        onMessageUpdated: (apiMsg: ApiMessage) => {
          // SSE 的 message.updated 会携带 summary.diffs 全文（整轮 patch），
          // 不去掉就会随每个事件进入 store 并参与不可变拷贝。
          // 与分页拉取共用同一份裁剪，保证两条路径的数据形态一致。
          const info = stripMessageSummaryDiffs(apiMsg)
          const messageScopedId = scope(apiMsg.sessionID)
          messageStore.handleMessageUpdated({ ...info, sessionID: messageScopedId })
          feedLiveBridge(
            messageScopedId,
            livePatchBridge.handleMessageUpdated(messageScopedId, info as unknown as BridgeMessageInfo),
          )
          // 有真实消息活动 = 这一轮确实在跑：为本地乐观条目续期，避免运行中被回收
          activeSessionStore.touchSession(messageScopedId)
        },

        onPartUpdated: (apiPart: ApiPart) => {
          if ('sessionID' in apiPart && 'messageID' in apiPart) {
            activeSessionStore.touchSession(scope(apiPart.sessionID))
            const scopedId = scope(apiPart.sessionID)
            // 工具 part 里 timeline_* 完成/失败时刷新任务树（MCP 工具名带 mcp__ 前缀，
            // 用子串匹配即可覆盖）。
            const toolPart = apiPart as ApiPart & { tool?: string; state?: { status?: string } }
            if (
              toolPart.type === 'tool' &&
              typeof toolPart.tool === 'string' &&
              toolPart.tool.toLowerCase().includes('timeline_') &&
              (toolPart.state?.status === 'completed' || toolPart.state?.status === 'error')
            ) {
              refreshTimelineForSession(apiPart.sessionID)
            }
            const sanitizedPart = sanitizeStreamPart({
              ...(apiPart as ApiPart & { sessionID: string; messageID: string }),
              sessionID: scopedId,
            })
            messageStore.handlePartUpdated(sanitizedPart)
            feedLiveBridge(
              scopedId,
              livePatchBridge.handlePartUpdated(scopedId, sanitizedPart as unknown as BridgePart),
            )
            /**
             * 工具一转入后台就立刻标记「运行中」。
             *
             * 只靠 synthetic 完成通知是不够的：那是**结束**信号，任务刚开始跑时
             * 面板上什么都不会出现。这里在工具 part 更新时识别「已转入后台」，
             * 先落成 running，等完成通知到达再纠正为终态。
             *
             * 这是任务进入 store 的**主登记路径** —— 骨架只覆盖已定稿轮次，
             * 正在跑的这一轮不在骨架里，`shell.created` 又可能早于本次
             * part.updated 到达，所以必须在这里登记。
             */
            const job = backgroundJobFromToolPart(apiPart)
            if (job) {
              /**
               * 认领启动事件留下的候选：它能提供**真实开始时刻**（比
               * part.updated 的到达时间准确），也确认了归属会话。
               */
              const candidate = pendingShellCandidates.get(job.id)
              if (candidate) pendingShellCandidates.delete(job.id)
              /**
               * 退出事件若早于本次认领到达,直接用终态登记,避免先写 running、
               * 再靠轮询纠正(期间面板一直显示「运行中」且丢失退出码)。
               */
              const terminal = pendingShellTerminals.get(job.id)
              if (terminal) pendingShellTerminals.delete(job.id)
              backgroundJobStore.set(scopedId, {
                id: job.id,
                status: terminal?.status ?? 'running',
                at: terminal?.at ?? candidate?.startedAt ?? Date.now(),
                ...(terminal?.exit != null ? { exit: terminal.exit } : {}),
                title: job.title,
                authoritative: true,
              })
            }
            scheduleScroll(scopedId)
          }
        },

onPartDelta: data => {
          // partID / field 必须**直接使用** v2 映射给出的那份(它已按 ordinal 预拼)。
          // 旧实现用 assistantMessageID + ordinal 重算,而映射并不转发 ordinal,
          // 运行期拼出 `${id}-text-undefined`,永远匹配不到 part → 增量全部进
          // pending 缓冲后被丢弃(表现为「不流式、整段一次出现」)。
          const input = toPartDeltaInput(data)
          if (!input) return
          const scopedId = scope(input.sessionID)
          activeSessionStore.touchSession(scopedId)
          messageStore.handlePartDelta({ ...input, sessionID: scopedId })
          feedLiveBridge(
            scopedId,
            livePatchBridge.handlePartDelta(scopedId, input as unknown as BridgePartDelta),
          )
          scheduleScroll(scopedId)
        },

        onPartRemoved: data => {
          messageStore.handlePartRemoved({ ...data, sessionID: scope(data.sessionID) })
        },

        // 用户消息入队后被撤销（v2 session.inbox.cancelled）：移除本地占位，
        // 否则会留下一条永远不会被处理的用户消息。
        onMessageRemoved: data => {
          const scopedId = scope(data.sessionID)
          messageStore.removeMessage(scopedId, data.messageID)
          // 被撤销的入队项也要从「排队中」摘掉
          messageStore.removeQueuedInbox(scopedId, data.messageID)
          scheduleScroll(scopedId)
        },

        /** 入队项被 runner 取走:摘掉「排队中」，v2 同时把它落成聊天消息 */
        onInboxDelivered: data => {
          const scopedId = scope(data.sessionID)
          if (data.materialize) {
            if (data.optimistic) messageStore.promoteQueuedInboxMessage(scopedId, data.inboxID, { optimistic: true })
            else messageStore.promoteQueuedInboxMessage(scopedId, data.inboxID)
          }
          messageStore.removeQueuedInbox(scopedId, data.inboxID)
        },

        /**
         * 用户消息入队（v2 session.inbox.enqueued）→ 建立可见的用户消息。
         *
         * 这是 v2 唯一的实时用户消息信号（流里没有 message.updated）。不处理它，
         * 其他端在 agent 开始处理前完全看不到这条消息；连发多条时中间那些会被
         * 彻底跳过 —— 用户说的「多端同时用会吞消息」。
         *
         * 同一端自己发送时，本地已有乐观占位（id 相同，因为客户端传的 messageID
         * 就是 inboxID）。这里按 id 写入会替换掉占位而不是新增一条，所以不会重复。
         */
        onPromptSuggestion: (data: PromptSuggestionPayload) => {
          const scopedId = scope(data.sessionID)
          promptSuggestionStore.set(scopedId, {
            sessionID: data.sessionID,
            turnID: data.turnID,
            messageID: data.messageID,
            suggestion: data.suggestion,
            promptVersion: data.promptVersion,
            model: data.model,
            elapsedMs: data.elapsedMs,
          })
        },

        onInboxEnqueued: data => {
          const scopedId = scope(data.sessionID)
          activeSessionStore.touchSession(scopedId)
          // 登记进「排队中」:enqueued 只代表入队,被取走时会收到 delivered。
          messageStore.enqueueQueuedInbox(scopedId, { id: data.inboxID, text: data.text, createdAt: data.created })
          // 只有明确是立即投递的 steer 消息才在入队时写入聊天流（本端乐观占位按相同
          // id 原位替换）。排队消息只留在「排队中」条里，否则会立刻出现「聊天气泡 +
          // 排队条」两份相同内容；投递完成时再由 delivered 落成消息，或由服务端推
          // canonical 用户消息。事件没带 delivery 时按安全侧（排队）处理，避免重复。
          if (data.delivery === 'steer') {
            messageStore.upsertRemoteUserMessage(scopedId, {
              messageId: data.inboxID,
              text: data.text,
              createdAt: data.created,
            })
            scheduleScroll(scopedId)
          }
        },

        // session.next.* 事件流兜底：后端若只发 next 工具事件、不补 message.part.updated，
        // 也把悬空的 running/pending part 落定，避免永久转圈。
        onNextToolSettled: data => {
          messageStore.settleToolByCallID(scope(data.sessionID), data.callID, {
            status: data.status,
            output: data.output,
            error: data.error,
            metadata: data.metadata,
          })
        },

        /**
         * 工具执行中的进度：把 metadata 合到已有 part 上，状态保持 running。
         *
         * 只在 part 当前确实是 running/pending 时才更新 —— progress 是 ephemeral、
         * 可能与 success 乱序到达；无脑覆盖会把已完成的工具改回「运行中」。
         */
        onNextToolProgress: data => {
          messageStore.applyToolProgress(scope(data.sessionID), data.callID, data.metadata)
        },

        // ============================================
        // Session Events → childSessionStore
        // ============================================

        onSubagentExecution: data => {
          childSessionStore.applySubagentExecution(serverId, data)
        },

        onSessionCreated: session => {
          // 内部临时会话（AI 重命名等）不进入任何用户可见视图：
          // 不进列表索引、不注册子会话、不写 session meta、不弹通知。
          if (isEphemeralSession(session.id)) return
          const scopedId = scope(session.id)
          // 根会话出现会改变列表成员；子会话（parentID）频繁创建且只影响子会话列表，
          // 不做失效以免缓存被子 agent 抖动反复冲掉。
          if (!session.parentID) invalidateSessionListCache(serverId)
          // 列表索引增量：created 的会话若属于已加载的目录桶，就地插入
          sessionListIndexStore.applySessionChanged(serverId, session)
          // 注册子 session 关系
          if (session.parentID) {
            childSessionStore.registerChildSession(session, serverId)
          }

          // 处理因时序问题缓存的权限/提问请求（可能有多个）。
          // D22：不限于子会话——根会话的 permission.asked 先于 session.created 到达、
          // 当时 belongsToCurrentSession 为 false 时也会进缓存，此前只在 parentID 分支
          // 内 drain，根会话的缓存会 5s 后过期、请求不再弹出。
          if (belongsToCurrentSession(scopedId)) {
            for (const req of drainPending(pendingPermissions, scopedId)) {
              dispatchToConsumers(req.sessionID, cb => cb.onPermissionAsked?.(req))
            }
            for (const req of drainPending(pendingQuestions, scopedId)) {
              dispatchToConsumers(req.sessionID, cb => cb.onQuestionAsked?.(req))
            }
          }

          // 更新 session meta 供 active tab 使用
          activeSessionStore.setSessionMeta(scopedId, session.title, session.directory)

          // 清理过期缓存
          cleanupExpired(pendingPermissions)
          cleanupExpired(pendingQuestions)
          pruneLatePendingRequests(latePendingRequests)
        },

        onSessionIdle: data => {
          if (isEphemeralSession(data.sessionID)) return
          refreshTimelineForSession(data.sessionID)
          const scopedId = scope(data.sessionID)
          // handleSessionIdle 会把 compactionRunning 清掉,先把「转 idle 前是否在压缩」记住
          const wasCompacting = messageStore.getSessionState(scopedId)?.compactionRunning === true
          /**
           * 先记录「本地这一轮是否已完整」，再落定。
           *
           * 下面 `handleSessionIdle` 会清 isStreaming 并把末条 assistant 补上
           * `completed`——落定之后本地看起来永远「完整」，这个信息就丢了。
           * 而它正是判断是否需要跟服务端对账的唯一依据（见 pane 的 onSessionIdle）。
           */
          /**
           * mcode 的持久化消息由适配层补了 completed=timestamp，`isLastTurnComplete`
           * 无法区分「快照完整」与「另一台设备发起的轮次本端没收到」；另一端的
           * 最终回复只存在于 POST /message 流里，全局事件只有 session.finish。
           * 因此除本端本地流正在收尾的情况外，mcode 一律在 idle 时回拉一次权威快照，
           * 避免手机/桌面多端看到不同的上一轮最终回复。
           */
          const isMcode = getHarnessId(serverId) === 'mcode'
          let turnIncomplete: boolean
          let deferMcodeReconcile = false
          if (isMcode) {
            const localActive = isMcodeLocalStreamActive(serverId, data.sessionID)
            // 本地刚刚完整接收过本轮流（idle 可能晚于流终态帧到达）：不能再只凭
            // 「流已不活跃」就判成本端没跟上，否则会用滞后快照覆盖刚显示的最终回复。
            const localJustFinished = localActive || wasMcodeLocalStreamActiveRecently(serverId, data.sessionID)
            if (isMcodeTurnLocallyComplete(scopedId) && localJustFinished) {
              // 本地已经收到 finish=stop/length/error 的结论，不必再拉整份快照
              turnIncomplete = false
            } else if (!localActive) {
              // 非本端本地流（另一台设备/observer）：本地状态可能整轮都没跟上，保持始终回拉快照
              turnIncomplete = true
            } else {
              /**
               * 本地流还在收尾：不能凭「流活跃」就认定本地完整（旧逻辑正是因此
               * 跳过了丢失最终回复的回调），也不能马上回拉（会和仍在路上的
               * 最终帧打架）。延迟一小段后再核对末条是否真的收尾。
               */
              turnIncomplete = false
              deferMcodeReconcile = true
            }
          } else {
            turnIncomplete = !messageStore.isLastTurnComplete(scopedId)
          }
          dispatchToConsumers(scopedId, cb => cb.onSessionIncomplete?.(scopedId, turnIncomplete))
          const idleOutcome = (data as { outcome?: string }).outcome ?? 'succeeded'
          const finalizeIdleTurn = () => {
          messageStore.handleSessionIdle(scopedId)
          feedLiveBridge(scopedId, livePatchBridge.handleSessionIdle(scopedId, idleOutcome))
          /**
           * 压缩完成兜底:v2 的 `session.compaction.*` 事件 schema 里有,但实测
           * **不一定推**,压缩过程也可能只走 `message.part.updated`(而 latest V2
           * 的 part 字段名可能变化)。只等事件时,压缩明明完成了、前端却看不到
           * 「历史已压缩」分隔条。
           *
           * 压缩期间会话处于 running;转 idle 说明这轮执行(含压缩)已结束。
           * 此时强制重拉一次当前会话,由消息列表里的 compaction 记录决定是否展示
           * 「历史已压缩」分隔条——不乐观写入,避免没真正压缩的会话也挂上提示。
           * (失败/取消会走 failed 分支先清掉 compactionRunning,不会走到这里。)
           */
          if (wasCompacting && messageStore.getSessionState(scopedId)?.compactedAt == null) {
            // 只重拉、不乐观写 compactedAt:分隔条是否出现交给服务端返回的
            // compaction 记录判定。否则 compactionRunning 残留时会给没压缩过的
            // 会话也挂上「历史已压缩」。
            dispatchToConsumers(scopedId, cb =>
              cb.onSessionCompacted?.({
                sessionID: data.sessionID,
                status: 'completed',
                reason: 'manual',
                time: Date.now(),
              }),
            )
          }
          childSessionStore.markIdle(scopedId)
          const reason = data.interruptReason
          /**
           * 服务端原因导致的中断要给用户一个说法，但 `shutdown` 例外：
           * durable 后端会在下次启动时自动续跑该轮，这里只落定状态，不弹
           * 中断提示，也不把未完成的一轮误判成「已完成」去推送/响铃。
           * `user` / `superseded` 是用户操作或新输入接管，同样不需要提示。
           */
          settleSessionIdle(scopedId, data.sessionID, data.timestamp, {
            suppressCompletion: reason === 'shutdown',
          })
          if (reason === 'inactivity') {
            notificationStore.toast(
              'completed',
              i18n.t('chat:notification.turnInterrupted'),
              i18n.t('chat:notification.turnInterruptedInactivity'),
            )
          }
          /**
           * 首次对话的标题兜底。
           *
           * v2 的「自动命名」只在服务端跑完第一轮后触发，并且**只有一条
           * `session.renamed` 事件**能把它带到前端。这条事件是 durable 的，
           * 一旦被 seq 缺口判据丢弃（断连/背压/隧道抖动，见 checkSeqGap），
           * 就再没有任何补拉路径：侧栏永远「未命名对话」、顶栏永远「新对话」，
           * 直到整页刷新重拉全量。用户报的正是这个形态。
           *
           * 这里在会话转入 idle 时补一次**仅元数据**的重拉（不拉消息），成本
           * 相当于侧栏几十条会话里的一条 GET，且带 15s TTL + singleFlight。
           * 只在标题看起来还没生成时才发，避免每轮结束都多打一个请求。
           */
          const sessionState = messageStore.getSessionState(scopedId)
          const currentMeta = activeSessionStore.getSessionMeta(scopedId)
          if (!currentMeta?.title && !sessionState?.title) {
            invalidateSessionMetaCache(serverId, data.sessionID)
            void getSession(data.sessionID, undefined, serverId)
              .then(session => {
                if (!session?.id || !session.title) return
                sessionListIndexStore.applySessionChanged(serverId, session)
                activeSessionStore.setSessionMeta(scopedId, session.title, session.directory)
                if (messageStore.getSessionState(scopedId)) {
                  messageStore.updateSessionMetadata(scopedId, { title: session.title })
                }
              })
              .catch(() => {})
          }
          // 子 agent 运行结束：自动关闭其分屏 pane
          paneLayoutStore.closeSubtaskSession(scopedId)
          dispatchToConsumers(scopedId, cb => cb.onSessionIdle?.(scopedId))
          }
          if (deferMcodeReconcile) {
            // 本地流仍在收尾/中段 idle：整轮落定（含 busy 清理与完成通知）一并推迟，
            // 避免处理块在步骤之间闪成「已处理」；最终帧或快照到达后再落定。
            scheduleMcodeIdleReconcile(scopedId, data.sessionID, idleOutcome, finalizeIdleTurn)
          } else {
            finalizeIdleTurn()
          }
        },

        onSessionCompacted: data =>
          handleSessionCompacted(data, scope, (scopedId, invoke) => {
            dispatchToConsumers(scopedId, invoke)
          }),

        /**
         * 会话持久目标变化(`rpc.opencode.goal.changed`)。
         *
         * 目标没有 REST 端点:写走 `/goal` 命令,读走 RPC,变更由这条事件推送。
         * 写进 goalStore 后目标条无需轮询即可收敛。
         */
        onGoalChanged: ({ sessionID, goal }) => {
          if (isEphemeralSession(sessionID)) return
          goalStore.set(scope(sessionID), { goal, available: true })
        },

        /**
         * 会话任务树变化(`rpc.opencode.timeline.changed`)。
         *
         * 事件自带全量 `trees`,直接落 store 即可,不必再回读 RPC。
         */
        onTimelineChanged: ({ sessionID, trees, selected, annotations, reports }) => {
          if (isEphemeralSession(sessionID)) return
          timelineStore.set(scope(sessionID), {
            state: normalizeTimelineState({ trees, selected, annotations, reports }),
            available: true,
          })
        },

        /**
         * 后台任务的**权威**状态(v2 `experimental.job.updated`)。
         *
         * 服务端 Job registry 是唯一真相:五种 kind、结构化 time、进程重启后仍准确。
         * 此前后台任务状态全靠「工具输出文本 + synthetic XML」反推,刷新后连
         * 「是否已结束」都只能标 unknown。这里直接校正 backgroundJobStore。
         */
        onJobUpdated: info => {
          if (isEphemeralSession(info.sessionID)) return
          const scopedId = scope(info.sessionID)
          // 标题优先级:显式 title > shell 命令 > 子代理描述。此前三个展开逐层
          // 覆盖,description 存在时会把 command 挤掉。
          const jobTitle = info.title ?? info.command ?? info.description
          backgroundJobStore.applyAuthoritativeJob(scopedId, {
            id: info.id,
            status: info.status,
            at: info.time.completed ?? info.time.started,
            ...(jobTitle ? { title: jobTitle } : {}),
            // 服务端没有 exit 字段:shell 的退出码仍由 shell.exited 补
          })
        },

        /**
         * 压缩摘要流式增量(v2 `session.compaction.delta`,ephemeral)。
         *
         * 压缩要 30~60s,期间只有「正在压缩…」转圈太单薄;把摘要尾部实时显示
         * 出来,用户能确认「确实在跑」。压缩结束时随 compactionRunning 一起清空。
         */
        onSessionCompactionDelta: data => {
          if (isEphemeralSession(data.sessionID)) return
          messageStore.appendCompactionDelta(scope(data.sessionID), data.text)
        },

        onSessionUsageUpdated: data => {
          if (isEphemeralSession(data.sessionID)) return
          // 会话累计用量（tokens/cost）。压缩后旧轮次被裁掉，按可见消息汇总
          // 会变小；这份是服务端口径，直接覆盖累计值。
          messageStore.recordSessionUsage(scope(data.sessionID), data.tokens, data.cost)
        },

        /**
         * 压缩那一次请求的用量（durable）。
         *
         * 只写 `compactionUsage`（压缩后上下文快照），**不写** `usage`：
         * 后者是会话累计消耗，混入单次压缩用量会让侧栏数字重复计入。
         */
        onSessionCompactionUsage: data => {
          if (isEphemeralSession(data.sessionID)) return
          messageStore.recordCompactionResult(scope(data.sessionID), {
            tokens: data.tokens,
            cost: data.cost,
            at: data.at,
          })
        },

        /**
         * 已读水位（服务端权威，跨端）。
         *
         * 语义是 `viewed < idle` 即未读。这里把服务端水位同步到本地
         * `readWatermarkStore`（max 合并，天然收敛），从而：
         *   - A 端读了会话 → 服务端 viewed 前进 → B 端收到事件 → B 端未读点消失；
         *   - 不依赖账号登录（账号通道只是离线兜底）。
         *
         * 用 `idle` 而不是本地时间：两端比较必须同基准，服务端时间戳才是权威。
         */
        onSessionViewed: data => {
          if (isEphemeralSession(data.sessionID)) return
          if (!data.idle || data.idle <= 0) return
          const scopedId = scope(data.sessionID)
          readWatermarkStore.raise(scopedId, data.idle)
          notificationStore.markSessionNotificationsRead(scopedId, 'completed')
        },

        onSessionError: error => {
          if (isEphemeralSession(error.sessionID ?? '')) return
          const isAbort = error.name === 'MessageAbortedError' || error.name === 'AbortError'
          if (!isAbort && import.meta.env.DEV) {
            logger.warn('[GlobalEvents] Session error:', error)
          }
          if (error.sessionID == null || error.sessionID.length < 1) {
            return // Don't handle errors with no sessionID
          }
          const scopedId = scope(error.sessionID)
          /**
           * 上下文溢出：把「溢出时的实测用量」记成真实窗口的上界。
           *
           * 声明窗口可能是错的（实测有站点把所有模型统一写死 context=1000000），
           * 此时圆环分母偏大、百分比长期偏低，看着就是「圆圈不涨」。而 provider
           * 报上下文溢出是硬证据：那一刻的 prompt 一定已经超出真实窗口。记下来
           * 之后 `resolveContextWindow` 取 min(声明值, 上界)，分母立刻收敛。
           *
           * ⚠️ 只认「上下文超长」文案，不认 413 / request body too large：
           * 后者是网关 8MiB 的**体积**上限，一张大图就能触发，token 远未触顶。
           */
          const errorData = error.data as { message?: unknown } | undefined
          const errorMessage = typeof errorData?.message === 'string' ? errorData.message : undefined
          if (looksLikeContextOverflow(errorMessage)) {
            const measured = messageStore.getLatestMeasuredPrompt(scopedId)
            if (measured) {
              recordContextOverflow(
                contextWindowKey(serverId, measured.providerID, measured.modelID),
                measured.tokens,
              )
            }
          }
          messageStore.handleSessionError(scopedId)
          childSessionStore.markError(scopedId)
          // 子 agent 以错误结束时同样自动关闭其分屏 pane（主动中止除外）
          if (!isAbort) {
            paneLayoutStore.closeSubtaskSession(scopedId)
          }
          if (!isAbort) {
            // 从 Working 列表移除
            activeSessionStore.updateStatus(scopedId, { type: 'idle' })
            // 通知（跳过当前 session family；子会话不在列表，推了会变成孤儿未读点）
            if (!belongsToCurrentSession(scopedId)) {
              if (!isChildSession(scopedId)) {
                const meta = activeSessionStore.getSessionMeta(scopedId)
                const sessionLabel = meta?.title || error.sessionID.slice(0, 8)
                notificationStore.push(
                  'error',
                  sessionLabel,
                  i18n.t('chat:notification.sessionError'),
                  scopedId,
                  meta?.directory,
                )
              }
            } else if (
              // 子 agent 报错不播提示音：它是主对话内部的一步，主会话随后会自己
              // 收尾（成功或失败）并给出结论，这里单独响一声只会误报「整件事失败」。
              !isChildSession(scopedId) &&
              isSessionDirectlyOpen(scopedId) &&
              soundStore.getSnapshot().currentSessionEnabled
            ) {
              playNotificationSoundDeduped('error')
            }
          }
          dispatchToConsumers(scopedId, cb => cb.onSessionError?.(scopedId))
        },

        onSessionUpdated: session => {
          if (isEphemeralSession(session.id)) return
          const scopedId = scope(session.id)
          // 列表索引增量：含「归档迁移」——本桶与归档桶之间移动由 store 内部处理，
          // 因此不再需要整片失效缓存（原来注释说的 30s TTL 兜底已被索引取代）。
          sessionListIndexStore.applySessionChanged(serverId, session)
          // 注意：此处不对归档做缓存失效。恢复后的会话 time.archived 恒为 0，
          // 用「字段存在」判断会让每次标题更新都冲掉列表缓存（流式期间高频）。
          // 归档迁移已由上面的索引增量精确处理。
          //
          // 但归档要清通知：归档后会话不再出现在列表，通知留着会让项目行因孤儿
          // 通知一直亮未读点（本端归档入口已清，这里覆盖其他客户端归档）。
          if (session.time?.archived) {
            notificationStore.removeSessionNotifications(scopedId)
            // 归档的会话不应再出现在侧栏状态里：清掉它的活跃条目（含 pending），
            // 否则「归档前正在跑」的会话会永久留在 busy 集合，项目行一直显示运行中。
            activeSessionStore.removeSession(scopedId)
          }
          // 归档态变化（本端或其它客户端）都要让归档视图过期：
          // applySessionChanged 只往「已存在」的归档桶里写，而桶一旦加载过就会
          // 一直用旧快照（30s TTL 内甚至不重拉），归档后必须刷新页面才看得到。
          // 这里只标新鲜度失效，不清条目——重开面板仍能首帧上屏，再静默补齐。
          sessionListIndexStore.invalidateArchivedView(serverId)
          // 更新 session meta 供 active tab 使用
          activeSessionStore.setSessionMeta(scopedId, session.title, session.directory)
          const interactionMode =
            session.interactionMode ??
            (session.metadata as { mcode?: { interactionMode?: 'default' | 'plan' } } | undefined)?.mcode?.interactionMode
          if (interactionMode === 'plan' || interactionMode === 'default') {
            planModeStore.set(scopedId, interactionMode)
          }
          if (session.parentID) {
            childSessionStore.registerChildSession(session, serverId)
          }

          // 同步标题到 messageStore，让 Header 等依赖 messageStore 的组件实时更新。
          // 这是服务端推来的 session.updated（含手动重命名），同为权威标题。
          if (session.title && messageStore.getSessionState(scopedId)) {
            messageStore.updateSessionMetadata(scopedId, { title: session.title, titleAuthoritative: true })
          }
          const model = session.model as
            | { providerID?: string; id?: string; modelID?: string; variant?: string }
            | undefined
          const modelID = model?.modelID ?? model?.id
          if (model?.providerID && modelID && messageStore.getSessionState(scopedId)) {
            messageStore.updateSessionMetadata(scopedId, {
              model: {
                providerID: model.providerID,
                modelID,
                ...(model.variant ? { variant: model.variant } : {}),
              },
              ...(session.agent ? { agent: session.agent } : {}),
            })
          } else if (session.agent && messageStore.getSessionState(scopedId)) {
            messageStore.updateSessionMetadata(scopedId, { agent: session.agent })
          }
        },

        // v2：会话重命名事件只带 {sessionID, title}。按 id 打补丁更新侧栏索引、
        // activeSessionStore meta 与 messageStore 标题，避免整条替换（会因缺字段被丢弃）。
        onSessionRenamed: ({ sessionID, title }) => {
          if (isEphemeralSession(sessionID) || !title) return
          const scopedId = scope(sessionID)
          const patch: Partial<ApiSession> = { id: sessionID, title }
          const patched = sessionListIndexStore.patchAll(serverId, sessionID, patch)
          activeSessionStore.setSessionMeta(scopedId, title, undefined)
          if (messageStore.getSessionState(scopedId)) {
            /**
             * 标记为权威：此后任何 HTTP 快照（可能来自 15s TTL 缓存、或在新标题
             * 生成前就已发出）都不得再用空/旧标题覆盖它 —— 那正是「侧栏标题已经
             * 更新、顶栏还是新对话」的原因，见 messageStore.setMessages。
             */
            messageStore.updateSessionMetadata(scopedId, { title, titleAuthoritative: true })
          }
          /**
           * 新会话的时序兜底：自动标题常在会话创建后立刻到达，此时该会话可能
           * 尚未写入任何索引桶 —— `patchAll` 只 patch「已存在条目」，未命中就
           * 什么都不做。于是侧栏标题停在空/默认值，只有刷新（整桶重拉）才恢复。
           *
           * 未命中时补拉一次完整会话元数据写回索引：它带 directory 与当前标题，
           * 能按目录正确路由到桶。与 seq 缺口修复的 `flushGaps` 用同一模式，
           * 走低优先级池，不抢首屏带宽。
           */
          if (!patched) {
            enqueueLowPriority(() => {
              void getSession(sessionID, undefined, serverId)
                .then(session => {
                  if (!session?.id) return
                  sessionListIndexStore.applySessionChanged(serverId, session)
                  activeSessionStore.setSessionMeta(scopedId, session.title, session.directory)
                })
                .catch(() => {
                  // 会话可能刚被删除；拿不到就保持现状，不能影响正常标题路径
                })
            })
          }
          /**
           * 元数据缓存也要失效。
           *
           * `getSession` 有 15s 的短 TTL 缓存，而后台刚重命名完，前端常在同一
           * 窗口内再拉一次会话详情（打开会话、切 pane、补 meta）。不失效就拿到
           * 改名前的旧快照，于是标题「又变回去了」，与用户描述的「重命名后没有
           * 及时更新」完全一致。
           */
          invalidateSessionMetaCache(serverId, sessionID)
          // 服务端已经把标题落到库里，列表响应的缓存同样陈旧
          invalidateSessionListCache(serverId)
        },

        // v2 重试：后端放弃旧 assistant 消息（assistantMessageID）、用新 id 重新生成。
        // 旧消息可能已产生部分文本（限流/超时打断时），不移除会与新消息完整文本
        // 同时渲染 → 同一轮回复里句子重复。这里按 id 移除旧消息；新消息由后续
        // step.started / text.* 事件正常建立。
        //
        // 同时把「正在重试」落成 retry 状态：上游限流时实测有 24 秒完全没有任何
        // 内容事件（只有这条 + step.started），界面若不给提示，用户只会觉得
        // 「卡死了、不流式」。重试成功后的 step.started 会把状态推回 busy。
        onSessionRetryScheduled: ({ sessionID, assistantMessageID, attempt, at, error }) => {
          const scopedId = scope(sessionID)
          /**
           * ⚠️ 不能因为「该会话没加载过消息」就丢弃这个事件。
           *
           * 旧实现有一行 `if (!messageStore.getSessionState(scopedId)) return`，
           * 后果是：会话没在内存里建档时（没打开过、或刚被 evict），重试提示
           * 与 retry 状态**一个都不出现**，而界面还停在上一轮的 busy ——
           * 用户看到的就是「状态没有及时更新」。
           *
           * `removeMessage` 对不存在的会话本就是空操作（内部先判 state），
           * 因此这里无需前置守卫。
           */
          messageStore.removeMessage(scopedId, assistantMessageID)
          activeSessionStore.updateStatus(scopedId, {
            type: 'retry',
            attempt: attempt ?? 1,
            // SessionStatus.retry.message 是给人看的一句话；没有 error 时给个中性描述
            message: typeof error?.message === 'string' ? error.message : 'retrying',
            ...(at != null ? { next: at } : {}),
          } as never)
          scheduleScroll(scopedId)
        },

        /**
         * 系统合成消息：后台任务完成通知。
         *
         * 正文是 `<shell id="sh_x" state="completed" command="...">output</shell>`
         * 或 `<subagent sessionID="ses_x" state="...">`。只更新后台任务状态表，
         * **不写进消息流** —— 否则用户会在对话里看到一段 XML。
         */
        onSessionSynthetic: ({ sessionID, text, description, createdAt, metadata, eventID }) => {
          const scopedId = scope(sessionID)
          const notice = parseBackgroundNotice(text)
          if (notice) {
            backgroundJobStore.set(scopedId, {
              id: notice.id,
              status: notice.status,
              at: createdAt ?? Date.now(),
              ...(notice.output ? { output: notice.output } : {}),
              ...(notice.title || description ? { title: notice.title || description } : {}),
              // 完成通知是权威终态：可以纠正历史推导出来的「已完成」
              authoritative: true,
            })
          }
          // 触发型 synthetic（目标模式续跑 / 后台任务完成通知）：作为独立处理块边界
          // 插入消息流。opencode.timeline 等提醒返回 null，仍保持隐藏不切块。
          const source = typeof metadata?.source === 'string' ? metadata.source : undefined
          const trigger = classifyTriggerSource(source)
          if (!trigger) return
          const at = createdAt ?? Date.now()
          const msgId =
            eventID && eventID.startsWith('evt_')
              ? `msg_${eventID.slice(4)}`
              : `msg_synthetic_${sessionID}_${at}`
          const title = deriveTriggerDisplayText({ kind: trigger.kind, description, text })
          messageStore.handleMessageUpdated({
            id: msgId,
            sessionID: scopedId,
            role: 'assistant',
            time: { created: at, completed: at },
            parentID: '',
            modelID: '',
            providerID: '',
            mode: '',
            agent: '',
            path: { cwd: '', root: '' },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            ...(source ? { syntheticSource: source } : {}),
            ...(metadata ? { syntheticMeta: metadata } : {}),
            ...(description ? { syntheticDescription: description } : {}),
            triggerKind: trigger.kind,
            triggerLabel: trigger.label,
            triggerPlacement: trigger.placement,
            ...(title ? { triggerTitle: title } : {}),
          } as unknown as ApiMessage)
          messageStore.handlePartUpdated({
            id: `${msgId}-synthetic`,
            sessionID: scopedId,
            messageID: msgId,
            type: 'text',
            text,
            synthetic: true,
            time: { start: at, end: at },
          } as unknown as ApiPart & { sessionID: string; messageID: string })
          if (trigger.placement === 'user') activeSessionStore.touchSession(scopedId)
        },

        /**
         * 后台 shell 启动。
         *
         * ⚠️ 不能无条件新建条目：前台工具调用同样会产生 shell 与
         * `shell.created` 事件，那样会把正在执行的前台命令也列成后台任务
         * （实测 `sleep 12; ...` 会占满面板）。
         *
         * 但也不能只认「已登记」：后台任务可能在页面打开前就已启动，
         * 此时 store 里还没有它，只认登记就会漏掉。
         *
         * 折中：**已登记 → 刷新为运行中；未登记 → 先记下候选**，等工具 part
         * 到达（带 `background: true` 或回执）时再由主登记路径确认。
         * 候选不直接进 store，所以前台命令不会因此出现在面板上。
         */
        onShellCreated: ({ id, command, sessionID, startedAt }) => {
          const scoped = sessionID ? scope(sessionID) : ''
          if (!scoped) return
          if (backgroundJobStore.has(scoped, id)) {
            backgroundJobStore.set(scoped, {
              id,
              status: 'running',
              at: startedAt,
              ...(command ? { title: command.slice(0, 80) } : {}),
              authoritative: true,
            })
            return
          }
          // 未登记：只留一份候选，供随后的工具 part 认领
          rememberPendingShell(id, {
            sessionId: scoped,
            startedAt,
            ...(command ? { command } : {}),
          })
        },

        /** 后台 shell 退出：落成终态（超时/被杀也算） */
        onShellExited: ({ id, status, exit, endedAt }) => {
          /**
           * `shell.exited` 只带 shell id、不带 sessionID，因此按 id 反查归属会话。
           * 归属在 `shell.created` 时已登记，这里只投递给登记过它的会话。
           */
          const jobStatus =
            status === 'exited'
              ? exit != null && exit !== 0
                ? 'error'
                : 'completed'
              : status === 'timeout'
                ? 'error'
                : status === 'killed'
                  ? 'cancelled'
                  : 'completed'
          const registered = backgroundJobStore.sessionIdsFor(id)
          if (registered.length > 0) {
            for (const sessionId of registered) {
              backgroundJobStore.set(sessionId, {
                id,
                status: jobStatus,
                at: endedAt,
                ...(exit != null ? { exit } : {}),
                authoritative: true,
              })
            }
            return
          }
          /**
           * 归属尚未登记:退出可能早于「工具 part 认领候选」到达。此处**不写 store**
           * (候选未必是后台任务,前台命令不该出现在面板上),只暂存终态,供随后
           * 认领候选时直接落成终态。
           */
          if (!pendingShellCandidates.has(id)) return
          rememberPendingShellTerminal(id, {
            status: jobStatus,
            at: endedAt,
            ...(exit != null ? { exit } : {}),
          })
        },

        onSessionDeleted: sessionId => {          const scopedId = scope(sessionId)
          // 内部临时会话：不进用户列表，但需清运行时状态；若曾在事件竞态中
          // 进过索引桶，delete 事件也照常从桶中移除并记墓碑。
          if (isEphemeralSession(sessionId)) {
            clearSessionRuntimeState(scopedId)
            childSessionStore.removeSession(scopedId)
            sessionListIndexStore.applyDeleted(serverId, sessionId)
            return
          }
          // 删除改变列表成员，失效缓存避免切回时复活已删除项
          invalidateSessionListCache(serverId)
          // 列表索引增量：该服务器所有桶移除 + 记墓碑（挡住晚归的在途响应）
          sessionListIndexStore.applyDeleted(serverId, sessionId)
          const removedSessionIds = childSessionStore.getSessionAndDescendants(scopedId)
          // 清通知：会话已不在列表，通知留着会让项目行永久亮未读点
          for (const id of removedSessionIds) notificationStore.removeSessionNotifications(id)
          clearSessionRuntimeState(scopedId)
          for (const id of removedSessionIds) {
            paneLayoutStore.clearSession(id)
            // 会话没了,缓存的目标也要清,避免 goalStore 无限增长
            goalStore.clear(id)
            // 服务端时间线同样随会话删除失效；mcode 还要清理磁盘数据
            timelineStore.clear(id)
            promptSuggestionStore.clear(id)
          }
          const timelineCapability = getHarness(serverId).timeline
          if (timelineCapability?.cleanup) {
            void timelineCapability.cleanup(serverId, { sessionID: sessionId }).catch(() => {})
          }
        },

        onServerConnected: data => {
          serverStore.applyServerConnectedTimestamp(serverId, data.timestamp)
        },

        /** 插件装/卸/重载:让插件状态缓存失效,面板下次读取即是最新 */
        onPluginUpdated: () => {
          invalidatePluginStatus(undefined, serverId)
        },

        onConfigUpdated: () => {
          void loadCompactionConfig(serverId, true)
          refreshModelsDebounced(serverId)
        },

        // ============================================
        // Permission Events → callbacks (通过 ref 调用)
        // ============================================

        onPermissionAsked: request => {
          const scopedId = scope(request.sessionID)

          // Full Auto 全局模式拦截 — 所有会话的权限请求直接放行
          if (autoApproveStore.fullAutoMode === 'global') {
            const dir = activeSessionStore.getSessionMeta(scopedId)?.directory
            if (autoApproveStore.claimAutoReply(request.id)) {
              replyPermission(request.id, 'once', undefined, dir, request.sessionID, serverId)
                .then(() => {
                  if (!disposed) markPermissionReplied(scopedId, request.id)
                })
                .catch(() => {
                  autoApproveStore.releaseAutoReply(request.id)
                })
            }
            return
          }

          const meta = activeSessionStore.getSessionMeta(scopedId)
          const sessionLabel = meta?.title || request.sessionID.slice(0, 8)
          const desc = request.patterns?.length ? `${request.permission}: ${request.patterns[0]}` : request.permission

          // Active 列表：注册 pending request
          activeSessionStore.addPendingRequest(request.id, scopedId, 'permission', desc)
          if (activeFetchVersions.get(serverId) !== 0) {
            latePendingRequests.set(request.id, {
              requestId: request.id,
              sessionId: scopedId,
              type: 'permission',
              description: desc,
              scopeKey: getScopeKey(directoriesFor(serverId)),
              directory: meta?.directory,
              timestamp: Date.now(),
            })
            pruneLatePendingRequests(latePendingRequests)
          }

          // Toast 通知 — 不属于当前 session family 的才弹
          if (!belongsToCurrentSession(scopedId)) {
            notificationStore.push(
              'permission',
              i18n.t('chat:notification.permissionTitle', { session: sessionLabel }),
              desc,
              scopedId,
              meta?.directory,
            )
          } else if (
            shouldPlayPermissionSound(scopedId) &&
            isSessionDirectlyOpen(scopedId) &&
            soundStore.getSnapshot().currentSessionEnabled
          ) {
            // 当前会话：如果开启了当前会话提示音
            playNotificationSoundDeduped('permission')
          }

          if (belongsToCurrentSession(scopedId)) {
            dispatchToConsumers(scopedId, cb => cb.onPermissionAsked?.({ ...request, sessionID: scopedId }))
          } else {
            addPending(pendingPermissions, scopedId, { ...request, sessionID: scopedId })
          }
        },

        onPermissionReplied: data => {
          markPermissionReplied(scope(data.sessionID), data.requestID)
        },

        // ============================================
        // Question Events
        // ============================================

        onQuestionAsked: request => {
          const scopedId = scope(request.sessionID)
          const meta = activeSessionStore.getSessionMeta(scopedId)
          const sessionLabel = meta?.title || request.sessionID.slice(0, 8)
          const desc = request.questions?.[0]?.header || i18n.t('chat:notification.aiWaitingForInput')

          // Active 列表：注册 pending request
          activeSessionStore.addPendingRequest(request.id, scopedId, 'question', desc)
          if (activeFetchVersions.get(serverId) !== 0) {
            latePendingRequests.set(request.id, {
              requestId: request.id,
              sessionId: scopedId,
              type: 'question',
              description: desc,
              scopeKey: getScopeKey(directoriesFor(serverId)),
              directory: meta?.directory,
              timestamp: Date.now(),
            })
            pruneLatePendingRequests(latePendingRequests)
          }

          // Toast 通知
          if (!belongsToCurrentSession(scopedId)) {
            notificationStore.push(
              'question',
              i18n.t('chat:notification.questionTitle', { session: sessionLabel }),
              desc,
              scopedId,
              meta?.directory,
            )
          } else if (isSessionDirectlyOpen(scopedId) && soundStore.getSnapshot().currentSessionEnabled) {
            playNotificationSoundDeduped('question')
          }

          if (belongsToCurrentSession(scopedId)) {
            dispatchToConsumers(scopedId, cb => cb.onQuestionAsked?.({ ...request, sessionID: scopedId }))
          } else {
            addPending(pendingQuestions, scopedId, { ...request, sessionID: scopedId })
          }
        },

        onQuestionReplied: data => {
          const scopedId = scope(data.sessionID)
          removePendingByRequestId(pendingQuestions, scopedId, data.requestID)
          latePendingRequests.delete(data.requestID)
          activeSessionStore.resolvePendingRequest(data.requestID)

          if (belongsToCurrentSession(scopedId)) {
            dispatchToConsumers(scopedId, cb => cb.onQuestionReplied?.({ ...data, sessionID: scopedId }))
          }
        },

        onQuestionRejected: data => {
          const scopedId = scope(data.sessionID)
          removePendingByRequestId(pendingQuestions, scopedId, data.requestID)
          latePendingRequests.delete(data.requestID)
          activeSessionStore.resolvePendingRequest(data.requestID)

          if (belongsToCurrentSession(scopedId)) {
            dispatchToConsumers(scopedId, cb => cb.onQuestionRejected?.({ ...data, sessionID: scopedId }))
          }
        },

        // ============================================
        // Session Status → activeSessionStore
        // ============================================

        onSessionStatus: data => {
          if (isEphemeralSession(data.sessionID)) return
          const scopedId = scope(data.sessionID)

          // idle 与 session.idle 走同一落定逻辑，避免重复提示、保证数量下降
          if (data.status.type === 'idle') {
            settleSessionIdle(scopedId, data.sessionID, data.timestamp)
            childSessionStore.markIdle(scopedId)
            feedLiveBridge(scopedId, livePatchBridge.handleSessionIdle(scopedId, 'succeeded'))
            return
          }

          // D11：先让 childSessionStore 落定。若该会话是已注册子会话且被已 error
          // 的终态挡住（markRunning 返回 false），activeSessionStore 也不应置 busy，
          // 否则子代理面板显示已完成、Working 列表却显示在跑。
          if (childSessionStore.markRunning(scopedId)) {
            activeSessionStore.updateStatus(scopedId, data.status)
            /**
             * 确保该会话有 directory，否则**项目行识别不到运行状态**。
             *
             * 项目行（buildFolderStatus）靠 `entry.directory` 把 busy 会话归到
             * 某个项目；`/api/session/active` 只返回 `{type:'running'}`，不带目录，
             * 目录只能从 sessionMeta 取。而 sessionMeta 原本只在 session.created /
             * updated 时写入：
             *   - 应用启动前就在跑的会话：从来没收到过 created；
             *   - 更常见的是「先收到 busy、后收到 updated」，中间这段时间项目行
             *     不转圈，看起来像「没识别到运行状态」。
             *
             * 这里按需补一次（已有 directory 就直接返回，不发请求）。
             * 失败静默：拿不到目录只是少一个图标，不能影响状态显示。
             */
            if (!activeSessionStore.getSessionMeta(scopedId)?.directory) {
              void getSession(data.sessionID, undefined, serverId)
                .then(session => {
                  if (session?.directory) {
                    activeSessionStore.setSessionMeta(scopedId, session.title, session.directory)
                  }
                })
                .catch(() => {})
            }
          }
        },

        /**
         * 背压溢出：本地消费不过来导致整条连接被 SDK 停掉（已由传输层立即重连）。
         *
         * 这里要做的是「补齐溢出期间丢掉的事件」：溢出是跨会话的，无法定位丢了
         * 哪些，因此把该服务器的会话全部标记 stale（下次打开会重拉），并对账
         * 运行态。不给用户弹 toast —— 这不是故障，重连通常在一秒内完成，
         * 弹提示反而制造焦虑。
         */
        onBackpressure: detail => {
          logger.warn(`[GlobalEvents] backpressure overflow on ${serverId}, marking sessions stale: ${detail}`)
          messageStore.markServerSessionsStale(serverId)
          reconcileServerStatus(serverId)
          // pending 与 session meta 补充收进低优先级队列，不与当前主对话重连抢隧道
          enqueueLowPriority(() => fetchAndInitialize(serverId))
          // B1：跨会话堆叠的纠错请求走低优先级池，避免与其它服务器的恢复请求叠加
          enqueueLowPriority(() => recoverPendingInbox(serverId))
        },

        // ============================================
        // Reconnected → 通知调用方刷新数据 + 重新拉取 session status
        // ============================================

        onReconnected: reason => {
          if (import.meta.env.DEV) {
            logger.log(`[GlobalEvents] SSE reconnected (${serverId}, reason: ${reason}), notifying for data refresh`)
          }
          // 网络抖动恢复后给用户一个明确的「已重连」提示：断网期间无任何界面
          // 反馈，恢复也只能靠藏在 Footer 菜单里的状态点，用户感知不到。
          // server-switch 是用户主动切换，不需要提示。
          if (reason !== 'server-switch') {
            const serverName = serverStore.getServer(serverId)?.name || serverId
            notificationStore.toast('completed', i18n.t('common:reconnected', { serverName }), undefined)
          }
          refreshServerHealth(serverId)
          // 重连后重新拉取全量状态 + pending requests。
          // 先做一次「整台替换」对账：断连期间可能漏掉 idle/归档事件，而 merge 只增
          // 不删清不掉陈旧 busy（表现为侧栏项目行/会话行一直显示运行中）。整台替换
          // 以服务端权威状态为准，顺带清掉这些残留；随后 fetchAndInitialize 补齐
          // pending 与 session meta。
          reconcileServerStatus(serverId)
          // pending 与 session meta 补充收进低优先级队列，不与当前主对话重连抢隧道
          enqueueLowPriority(() => fetchAndInitialize(serverId))
          // 断连期间可能漏掉 `session.inbox.enqueued`（用户消息唯一的实时信号）。
          // 漏掉就意味着「另一台设备发的消息在这台设备上永远不出现」，直到那一轮
          // 跑完、消息落进 message.list 为止。用 session.inbox.list 把还没投递的
          // 入队消息补回来，比等下一轮结束要早得多。
          // B1：入队消息恢复按「已加载会话」逐个发请求，多台重连时会堆叠；
          // 走低优先级池限制并发，不挤占重连后的对账/首屏请求。
          enqueueLowPriority(() => recoverPendingInbox(serverId))
          // 只通知「关心的 session 属于该重连服务器」的消费者。
          // 重连是按 serverId 独立的：某台服务器网络抖动不应让其它服务器的
          // 会话缓存失效、被迫重拉。消费者 sessionId 是复合 key，用它反解 serverId 比对。
          for (const consumer of sessionConsumers.values()) {
            if (consumer.sessionId && sessionKeyToServerId(consumer.sessionId) !== serverId) continue
            consumer.callbacks.onReconnected?.(reason, serverId)
          }
        },
      }
    }

    const unsubscribes = activeServerIds.map(serverId =>
      subscribeToServerEvents(serverId, buildServerCallbacks(serverId)),
    )

    /**
     * seq 跳号处理（带节流与合并）。
     *
     * ⚠️ 语义已于 2026-11-11 修正：跳号**不再代表客户端漏了事件**。实测服务端
     * 会给内部不广播的事件分配 seq（典型是生成标题的 `session.usage.recorded`），
     * 于是「每轮自动命名」都会产生一次跳号。见 api/seqGap.ts 文件头的实测记录。
     *
     * 因此这里**不能**再做「缓存作废 + 强制重载」这类重动作：那会让每次自动
     * 命名都触发一遍整会话重拉。真正的丢事件（断连 / 背压）由 onReconnected 与
     * onBackpressure 各自的对账覆盖，不依赖这条路径。
     *
     * 保留的动作只有一个轻量元数据对账：一次带 TTL 缓存的 GET，把标题 / 目录
     * 这类列表元数据校正到服务端权威值。它同时兜住「确实漏了 renamed」的情况。
     *
     * 为什么需要节流：同一次重连后可能有多个会话同时报跳号。300ms 窗口足够
     * 吸收一波风暴，又不会让用户明显等待。
     */
    const pendingGaps = new Map<string, Set<string>>()
    let gapFlushTimer: ReturnType<typeof setTimeout> | null = null

    const flushGaps = () => {
      gapFlushTimer = null
      const batches = [...pendingGaps.entries()]
      pendingGaps.clear()
      for (const [serverId, aggregateIDs] of batches) {
        for (const aggregateID of aggregateIDs) {
          const scopedId = makeSessionKey(serverId, aggregateID)
          /**
           * 只做元数据对账，不标 stale、不强制重载。
           *
           * 某些真实漏事件的场景（长期断连后重连）里，pane 的消息内容由
           * onReconnected 的 force 重载负责；这里只补列表元数据，避免为侧栏里
           * 几十个会话打出请求风暴。
           *
           * ⚠️ 这里也**不能**调用 `ackSeqGap` 重置水位。旧语义下跳号不推进水位，
           * 必须靠 ack→reset 才能让后续事件重新放行；现在 `accept` 在跳号时已经
           * 推进过水位（见 api/seqGap.ts），reset 反而会把水位清空，使随后到达的
           * 重复/乱序旧事件被当成「首次见到」而**二次应用**（重复消息、重复通知）。
           */
          enqueueLowPriority(() => {
            void getSession(aggregateID, undefined, serverId)
              .then(session => {
                if (!session?.id) return
                sessionListIndexStore.applySessionChanged(serverId, session)
                activeSessionStore.setSessionMeta(scopedId, session.title, session.directory)
                // 打开着的会话同步更新消息头里的标题，无需等下一次整体重拉
                if (session.title && messageStore.getSessionState(scopedId)) {
                  messageStore.updateSessionMetadata(scopedId, { title: session.title })
                }
              })
              .catch(() => {
                // 会话可能已被删除；拿不到就保持现状，不能影响其它对账
              })
          })
        }
      }
    }

    const unsubscribeSeqGap = onSeqGap((serverId, aggregateID) => {
      let set = pendingGaps.get(serverId)
      if (!set) {
        set = new Set()
        pendingGaps.set(serverId, set)
      }
      set.add(aggregateID)
      if (gapFlushTimer !== null) return
      gapFlushTimer = setTimeout(flushGaps, SEQ_GAP_FLUSH_MS)
    })

    activeServerIds.forEach(serverId => {
      // 只有该服务器「首次连接」才用 replace：这是全量初始化，需要
      // initializePendingRequests 建立待处理请求的基线。
      //
      // 不能用「本 effect 第一次运行」当条件：effect 依赖 activeServerIds，
      // 而 collectActiveServerIds 现在无条件包含所有已配置服务器，所以任何
      // 服务器增删改名都会让 effect 整体重跑。若那时仍传 replace，会对所有
      // 已连服务器重跑 initialize/initializePendingRequests，把它们刚拉到的
      // 待处理请求清掉。因此按 serverId 记录是否已初始化过。
      const firstConnect = !initializedServersRef.current.has(serverId)
      if (firstConnect) initializedServersRef.current.add(serverId)
      fetchAndInitialize(serverId, firstConnect ? 'replace' : 'merge')
      refreshServerHealth(serverId)
    })
    approveGlobalPendingPermissions()

    // 健康轮询：SSE 长连接在进程死后可能长时间挂着（心跳超时才判死），
    // 而 health 探测是真的 HTTP 请求（5s 超时即判离线）。定期刷新 health，
    // 让主机列表的状态点及时反映真实可达性，而不是跟着 SSE 连接态停留绿色。
    const healthPollTimer = window.setInterval(() => {
      for (const serverId of activeServerIdsRef.current) {
        // silent：已有结果时不要先翻成 checking，否则状态点会周期性闪烁
        void serverStore.checkHealth(serverId, { silent: true }).catch(() => {})
      }
    }, 15000)

    // 回收长时间没有任何事件佐证的本地乐观 busy：
    // 点击发送后这一轮若根本没跑起来（请求失败、命令只改本地状态），
    // 没有服务端 status 来收尾，条目会永远留着让项目行显示「运行中」。
    const optimisticBusySweepTimer = window.setInterval(() => {
      activeSessionStore.expireStaleOptimisticEntries()
    }, 30000)

    /**
     * 周期性以服务端为准对齐运行态。
     *
     * 只在「重连」和「切回前台」对齐不够：桌面端可以整天开着、SSE 心跳也一直
     * 正常，但某个 execution.succeeded / interrupted 事件丢失（隧道抖动、
     * 服务端重启、浏览器丢事件）后，没有第二次机会把它清掉。这条 busy 会永久
     * 留着 —— 表现为折叠的项目行一直转圈，而那个会话其实早就结束了。
     *
     * 频率取 60s：/api/session/active 只返回正在跑的会话，开销很小。对账取新鲜
     * 快照（刻意不经 microCache），才能保证「不在运行」的判据权威；页面隐藏时不拉，省流量。
     */
    const activeStatusReconcileTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      for (const serverId of activeServerIdsRef.current) {
        reconcileServerStatus(serverId)
      }
      reconcileUsage()
    }, 60000)

    /**
     * 周期性对齐会话用量。
     *
     * 为什么单独需要它：`session.usage.updated` 是 ephemeral 事件，丢了就没有
     * 第二次机会；而上面的 activeStatusReconcileTimer 只对账运行态
     * （`/session/active`），完全没碰 `usage` / `contextUsage`。
     * 结果是「连接看起来活着、但事件丢了」时，token 与花费数字永久停在旧值。
     *
     * 只对账**已加载进内存**的会话（messageStore 里有 state 的），且复用
     * contextBackfill 的轻量路径（`session` 接口 504 字节），不做全量重拉。
     * 用 force 绕过去重：周期对账的目的就是纠错，被「已补过」挡掉就失去意义。
     */
    const reconcileUsage = () => {
      for (const sessionKey of messageStore.getAllSessionKeys()) {
        // 收进低优先级池:对账属辅助请求,不该与首屏/主链路抢隧道带宽
        // (池并发上限 2、idle 驱动)。轻量 totals 允许 force 穿透纠错,
        // 重磅 session.context 仍每个内存状态只拉一次(见 contextBackfill)。
        scheduleReconcileSessionUsage(sessionKey)
      }
    }

    // 回前台时重新对齐 session 状态：应用在后台被冻结期间 SSE 事件可能未被处理，
    // 而连接靠心跳仍显示存活、不会触发 onReconnected。此时主动拉一次全量状态，
    // 清掉残留的 busy 条目，让 Working 列表与实况通知数量回到真实值。
    const reconcileOnForeground = () => {
      for (const serverId of activeServerIdsRef.current) {
        reconcileServerStatus(serverId)
      }
      reconcileUsage()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      reconcileOnForeground()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    // Android 原生 onResume 通知：WebView 被暂停恢复时可能没有 visibilitychange。
    window.addEventListener('occ:native-resume', reconcileOnForeground)

    return () => {
      disposed = true
      refreshRef.current = null
      window.clearInterval(healthPollTimer)
      window.clearInterval(optimisticBusySweepTimer)
      window.clearInterval(activeStatusReconcileTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('occ:native-resume', reconcileOnForeground)
      unsubscribes.forEach(unsubscribe => unsubscribe())
      unsubscribeSeqGap()
      // 挂起的缺口批量任务必须清掉：effect 已销毁，再回调会打到已卸载的 consumer
      if (gapFlushTimer !== null) {
        clearTimeout(gapFlushTimer)
        gapFlushTimer = null
      }
      pendingGaps.clear()
      unsubscribeAutoApprove()
      unsubscribeServerChange()
    }
  }, [activeServerIds, directoriesFor])

  // 目录变化时只刷新「自己的目录集合真的变了」的服务器：把 A 的目录变化套用到
  // 所有服务器会连累其它服务器做无谓重拉（且用错的路径）。
  const lastScopeKeysRef = useRef<Map<string, string> | null>(null)
  useLayoutEffect(() => {
    directoriesByServerRef.current = directoriesByServer
    const nextKeys = new Map<string, string>()
    for (const [serverId, list] of directoriesByServer ?? []) {
      nextKeys.set(serverId, getScopeKey(list))
    }
    const prevKeys = lastScopeKeysRef.current
    lastScopeKeysRef.current = nextKeys
    if (!initializedDirectoriesRef.current) {
      initializedDirectoriesRef.current = true
      return
    }
    if (!prevKeys) {
      refreshRef.current?.('merge')
      return
    }
    // 新增/变化的服务器
    for (const [serverId, key] of nextKeys) {
      if (prevKeys.get(serverId) !== key) refreshRef.current?.('merge', serverId)
    }
    // 目录被移除的服务器：scope 回落到全局，同样需要重拉
    for (const serverId of prevKeys.keys()) {
      if (!nextKeys.has(serverId)) refreshRef.current?.('merge', serverId)
    }
  }, [directoriesByServer])
}
