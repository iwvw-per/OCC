// ============================================
// Message API Functions
// 基于 @opencode-ai/sdk: /session/{sessionID}/message 相关接口
// ============================================

import { buildHeaders } from './sdk'
import { logger } from '../utils/logger'
import { nativePrompt, nativeListMessages } from './v2NativeMessage'
import { adaptMessagePage, type CompactionMarker, type CompactionRow, type IdleMarker, type SessionConfigMarkers } from './v2/message'
import { adaptTurnSkeleton, isTurnSkeleton, type SkeletonTurnRecord } from './turnSkeleton'
import { buildTurnSummariesFromMessages } from './turnSummaryFromMessages'
import type { TurnOutlineEntry } from '../components/outlineIndexModel'
import { sanitizeMessageWithParts } from './sanitize'
import { resolveSessionTarget } from '../utils/sessionKey'
import { peekSessionCache } from './session'
import { directoryCacheKey } from '../utils/directoryUtils'
import { resetSingleFlight, sharedInflightRequest } from '../utils/singleFlight'
import { serverStorage } from '../utils/perServerStorage'
import { serverStore } from '../store/serverStore'
import { getHarness, getHarnessCapabilities, getHarnessId } from './harness/registry'
import { mcodeApi } from './mcodeClient'
import { TURN_FETCH_MAX_PAGES, TURN_FETCH_MESSAGE_LIMIT, FIRST_SCREEN_PAGE_LIMIT, HISTORY_PAGE_LIMIT_MAX } from '../constants/pagination'
import { estimateHistoryPageSize } from '../constants/pagination'
import type {
  ApiMessageWithParts,
  AgentPartInput,
  Attachment,
  FilePartInput,
  RevertedMessage,
  SendMessageParams,
  SendMessageResponse,
  TextPartInput,
} from './types'
import type { ApiSession } from '../types'
import type { Message, TextContent } from '../types/message'

/** 判定是否为「传输层把响应体截断」导致的解析失败：
 * 大响应在 Tauri-plugin-http 上有 340KB 级截断的抖动，会抛未闭合字符串的 JSON 解析错误。
 * 这类错误是瞬态的，重试同一请求即可恢复。 */
function isTruncatedJsonError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error)
  return msg.includes('Unterminated string in JSON') || msg.includes('Unexpected end of JSON input')
}

/**
 * 大体积响应可能被传输层截断，做有限次重试。
 * 仅对「截断型」失败生效，其它错误立即抛出。
 */
async function getWithTruncationRetry<T>(fn: () => Promise<T>, retries = 3, delay = 400): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (!isTruncatedJsonError(error)) throw error
      if (import.meta.env.DEV) logger.warn(`[Message] Truncated response, retry ${attempt + 1}/${retries}`)
      if (attempt < retries - 1) await new Promise(resolve => setTimeout(resolve, delay * (attempt + 1)))
    }
  }
  throw lastError
}

type PromptParams = {
  sessionID: string
  messageID?: string
  parts: Array<TextPartInput | FilePartInput | AgentPartInput>
  model?: { providerID: string; modelID: string }
  agent?: string
  variant?: string
  clientIntent?: string
}

// ============================================
// Message Query
// ============================================

export interface SessionMessagePage {
  /** 本页消息，按时间升序 */
  messages: ApiMessageWithParts[]
  /** 继续向前翻页的游标（服务端 X-Next-Cursor）；缺省表示没有更早的消息 */
  nextCursor?: string
  /** 本页内最近一次已完成压缩的时间戳（用于消息流末尾的压缩分隔条） */
  compactedAt?: number
  /** 压缩标记（摘要/近期消息规模）：用于推算压缩后的上下文用量 */
  compaction?: CompactionMarker
  /** all compaction rows (incl. running/failed) in this window */
  compactions?: CompactionRow[]
  /** 本页内最近一次轮次结论（`type: "idle"` 消息） */
  idle?: IdleMarker
  /** 本页内的会话配置切换记录（model-switched / agent-switched） */
  config: SessionConfigMarkers
}

/**
 * 把一页消息裁剪成「渲染足够、体积最小」的投影。
 *
 * 只裁掉消息流渲染从不读取、却最占体积的字段：
 * - `info.summary.diffs`：整轮 patch 全文，单条可达 860KB。
 *   只有「本轮变更」视图用（getLastTurnDiff），它单独以 project:false 拉取完整数据。
 * - `tool.state.attachments`：工具结果里的内联附件（多为 data:image base64），
 *   单条可达 1MB，且没有任何渲染路径读取 state.attachments。
 *
 * 消息流真正会渲染的字段（tool.state.output/error、text、reasoning、file.url 等）
 * 一律原样保留，因此裁剪后 UI 无需回源即可完整显示。
 */
function projectMessageForStream(message: ApiMessageWithParts): ApiMessageWithParts {
  return sanitizeMessageWithParts(message)
}

function projectPageMessages(messages: ApiMessageWithParts[]): ApiMessageWithParts[] {
  return messages.map(projectMessageForStream)
}

/**
 * 按游标分页获取 session 消息。
 *
 * 服务端 `limit` 语义是「最新 N 条」，不带 before 时每次只能拿到末尾一段。
 * 传 before（上一页最老一条的游标）时只返回该游标之前的 limit 条，
 * 因此上滑加载的传输量是 O(N) 而不是「limit 累加后重拉」的 O(N²)。
 *
 * `project` 默认开启，裁掉消息流不渲染的重负载字段（见 projectMessageForStream）。
 * 需要完整数据（如变更视图的 turn diff）时传 project:false。
 */
export async function getSessionMessagePage(
  sessionId: string,
  limit?: number,
  before?: string,
  directory?: string,
  serverId?: string,
  options?: { project?: boolean; signal?: AbortSignal; timeoutMs?: number },
): Promise<SessionMessagePage> {
  const target = resolveSessionTarget(sessionId, serverId)
  const project = options?.project ?? true
  // 用与传输格式无关的 canonical key 做在途合并：同一会话同一分页参数（目录
  // 正/反斜杠、pathMode 抖动）只发一次网络。响应可达 MB 级，重复一次代价很高。
  const key = `message-page:${target.serverId}:${target.sessionId}:${directoryCacheKey(directory)}:${limit ?? ''}:${before ?? ''}:${project ? 1 : 0}`
  return sharedInflightRequest(
    key,
    () =>
      getWithTruncationRetry(async () => {
        const page = await nativeListMessages(target.serverId, {
          sessionID: target.sessionId,
          limit: limit ? Math.min(limit, 200) : undefined,
          cursor: before,
          ...(options?.timeoutMs != null ? { timeoutMs: options.timeoutMs } : {}),
        })
        // nativeListMessages 已把 v2 的 desc 结果反转为时间升序。
        const messages = project ? projectPageMessages(page.messages) : page.messages
        return {
          messages,
          nextCursor: page.nextCursor,
          compactedAt: page.compactedAt,
          compaction: page.compaction,
          compactions: page.compactions,
          idle: page.idle,
          config: page.config,
        }
      }),
    options?.signal,
  )
}

/**
 * 轻量消息拉取的一次性上限。
 *
 * ⚠️ 必须是 200，不能更大：v2 服务端对 `message.list` 的 limit 做了硬校验，
 * 超过 200 直接返回 400 `InvalidRequestError: Expected a value less than or equal to 200`。
 * 此前这里写 5000，导致每一次「轻量拉取」都必然失败（400），再退回串行分页；
 * 会话越大越明显 —— 这正是首屏要等几十秒的直接原因。
 *
 * 真正的「一次拿全」由主机 Agent 侧完成（它在自己的投影实现里按 cursor 翻页取全），
 * 前端只需要把上限交给它，不必也不应该自己传一个超限值。
 */
export const ATOMIC_PROJECTION_VERSION = 2
export const LIGHTWEIGHT_MESSAGE_LIMIT = 200

/** 轻量投影响应的标记头：主机 Agent 命中投影时回填，用于判定服务端是否支持。 */
const LIGHTWEIGHT_HEADER = 'X-Lightweight'
const LIGHTWEIGHT_CAPABILITIES_HEADER = 'X-Lightweight-Capabilities'
const PROJECTION_HEADER = 'X-Projection'
const PROJECTION_VERSION_HEADER = 'X-Projection-Version'
const PROJECTION_CAPABILITIES_HEADER = 'X-Projection-Capabilities'

/**
 * 请求「轮次骨架」的档位值。
 *
 * - `skeleton`：按轮投影，每轮只返回用户提问 + 最终回复 + 过程计数；
 * - 旧值 `1`：逐条消息剥大字段（保留工具元数据壳）。
 *
 * 主机 Agent 未升级时不识别该值，会退化成普通透传（无 X-Lightweight 响应头），
 * 由 probeLightweightSupport 判负，调用方回落到分页路径。
 */
const LIGHTWEIGHT_SKELETON = 'skeleton'
const LIGHTWEIGHT_OUTLINE = 'outline'
const LIGHTWEIGHT_TURN = 'turn'

function projectionNameForLegacy(lightweight?: string): string | undefined {
  switch (lightweight) {
    case LIGHTWEIGHT_SKELETON:
      return 'summary'
    case LIGHTWEIGHT_OUTLINE:
      return 'meta'
    case LIGHTWEIGHT_TURN:
      return 'process'
    case 'raw':
      return 'raw'
    default:
      return undefined
  }
}
const TURN_SUPPORT_STORAGE_KEY = 'lightweight-turn-support'
const TURN_SUPPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const OUTLINE_SUPPORT_STORAGE_KEY = 'lightweight-outline-support'
const OUTLINE_SUPPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const TURN_FETCH_TIMEOUT_MS = 20_000
const OUTLINE_FETCH_TIMEOUT_MS = 30_000
const turnSupportCache = new Map<string, boolean>()
const turnProbeInflight = new Map<string, Promise<boolean>>()
const outlineSupportCache = new Map<string, boolean>()
const outlineProbeInflight = new Map<string, Promise<boolean>>()

/** 每个 serverId 是否支持轻量投影的内存缓存（进程内探测一次即可） */
const lightweightSupportCache = new Map<string, boolean>()
/** mcode-bridge 是否支持服务端 summary 投影（旧 bridge 回退到客户端聚合）。 */
const mcodeBridgeSummarySupport = new Map<string, boolean>()

/** 该 harness 是否通过适配器在客户端推导轮次摘要（无需 OpenCode 轻量投影）。 */
function supportsClientTurnSummaries(serverId: string): boolean {
  return getHarnessCapabilities(serverId).turnSummaries === true
}

/** 探测请求的在途登记：同 serverId 并发探测只发一次网络 */
const lightweightProbeInflight = new Map<string, Promise<boolean>>()

/** 轻量能力探测结果的持久化 key（per-server storage，按 serverId 隔离） */
const LIGHTWEIGHT_SUPPORT_STORAGE_KEY = 'lightweight-support'
/** 持久化有效期：Agent 版本一致，可长期复用 */
const LIGHTWEIGHT_SUPPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface PersistedLightweightSupport {
  supported: true
  /**
   * 探测时确认的投影档位。
   *
   * 早先只存 `supported: true`，无法区分「支持旧档 `1`」与「支持骨架」。
   * Agent 升级后旧记录会让前端以为骨架可用，实际请求却回落到旧档 ——
   * 必须带档位才能正确失效。
   */
  projection: string
  at: number
}

/**
 * 读取持久化的「支持」结果；缺失、过期或档位不符返回 undefined。
 *
 * 只持久化正结果：负结果不落盘。原因：主机 Agent 升级后能力会从「不支持」变为
 * 「支持」，若把负结果持久化，升级后要等 TTL 过期才重探，用户会持续走旧的分页
 * 路径。正结果则稳定（同一 Agent 版本能力不变），可安全长效缓存。
 */
function responseSupportsProjection(
  headers: Headers,
  legacyTier: string,
  projectionName: string,
): boolean {
  const legacy = headers.get(LIGHTWEIGHT_HEADER) ?? ''
  const modern = headers.get(PROJECTION_HEADER) ?? ''
  const capabilities = (headers.get(PROJECTION_CAPABILITIES_HEADER) ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
  if (capabilities.includes(projectionName)) return true
  if (modern === projectionName) return true
  return legacy === legacyTier
}

function readPersistedSupport(serverId: string): boolean | undefined {
  const record = serverStorage.getJSONFor<PersistedLightweightSupport>(LIGHTWEIGHT_SUPPORT_STORAGE_KEY, serverId)
  if (!record || record.supported !== true || typeof record.at !== 'number') return undefined
  // 档位不匹配（旧版本写入的 `1` 或缺失）→ 视为未知，重新探测。
  if (record.projection !== LIGHTWEIGHT_SKELETON) return undefined
  if (Date.now() - record.at > LIGHTWEIGHT_SUPPORT_TTL_MS) return undefined
  return true
}

function writePersistedSupport(serverId: string): void {
  const record: PersistedLightweightSupport = {
    supported: true,
    projection: LIGHTWEIGHT_SKELETON,
    at: Date.now(),
  }
  serverStorage.setJSONFor(LIGHTWEIGHT_SUPPORT_STORAGE_KEY, record, serverId)
}

/**
 * 构造 v2 消息端点 URL。
 *
 * v2 的路径前缀是 `/api`（v1 无前缀），主机 Agent 的轻量投影对两者都生效：
 * Agent 会识别 `/session/{id}/message` 与 `/api/session/{id}/message`。
 */
function v2MessageUrl(serverId: string, sessionId: string, params: Record<string, string>): string {
  const base = serverStore.getServerBaseUrl(serverId).replace(/\/$/, '')
  const url = new URL(`${base}/api/session/${encodeURIComponent(sessionId)}/message`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return url.toString()
}

/**
 * 走裸 fetch 直连 v2 消息端点（v2 SDK 不透出响应头，探测/读头必须自己发）。
 *
 * ⚠️ 必须带超时：这里绕过了 trackedFetch 的 30s 超时与取消代次，裸 fetch 一旦
 * 挂起就会让首屏永久停在加载态（实测能卡到几十秒甚至不返回）。
 * 超时用 AbortController 实现，并保留调用方传入的 signal（切走会话时仍可取消）。
 *
 * 取 12s：消息响应体可能较大（200 条约 500KB），隧道下需要留足传输时间；
 * 但也不能像 30s 那样让用户盯着加载动画半分钟。
 */
const RAW_FETCH_TIMEOUT_MS = 12_000

function createTimeoutError(message: string): Error {
  const error = new Error(message)
  error.name = 'TimeoutError'
  return error
}

async function fetchV2MessageRaw(
  serverId: string,
  url: string,
  signal?: AbortSignal,
  lightweight?: string,
  timeoutMs: number = RAW_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const { getUnifiedFetch } = await import('../store/serverStore')
  const fetchImpl = await getUnifiedFetch()

  const controller = new AbortController()
  const abortFromExternal = () => controller.abort(signal?.reason)
  if (signal?.aborted) abortFromExternal()
  else signal?.addEventListener('abort', abortFromExternal, { once: true })
  const timeoutId = setTimeout(() => controller.abort(createTimeoutError('v2 message request timed out')), timeoutMs)

  try {
    const headers: Record<string, string> = {
      ...buildHeaders(serverId),
      Accept: 'application/json',
      [LIGHTWEIGHT_HEADER]: lightweight ?? '1',
    }
    const projection = projectionNameForLegacy(lightweight)
    if (projection) {
      headers[PROJECTION_HEADER] = projection
      headers[PROJECTION_VERSION_HEADER] = String(ATOMIC_PROJECTION_VERSION)
    }
    return await fetchImpl(url, {
      headers,
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timeoutId)
    signal?.removeEventListener('abort', abortFromExternal)
  }
}

/**
 * 走裸 fetch 并**在超时窗口内读完响应体**，返回响应头与解析后的 JSON。
 *
 * `fetchV2MessageRaw` 的超时只覆盖响应头：body 传输可占数秒甚至更久，
 * 一旦超过时限后响应体挂起，仅靠 fetch 返回无法中断，首屏会一直停在加载态。
 * 这里把 `res.text()` 也放进同一个 AbortController 的超时内。
 */
async function fetchV2MessageJson(
  serverId: string,
  url: string,
  lightweight: string,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; headers: Headers; body?: unknown }> {
  const { getUnifiedFetch } = await import('../store/serverStore')
  const fetchImpl = await getUnifiedFetch()

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(createTimeoutError('v2 message request timed out')), timeoutMs)

  try {
    const headers: Record<string, string> = {
      ...buildHeaders(serverId),
      Accept: 'application/json',
      [LIGHTWEIGHT_HEADER]: lightweight,
    }
    const projection = projectionNameForLegacy(lightweight)
    if (projection) {
      headers[PROJECTION_HEADER] = projection
      headers[PROJECTION_VERSION_HEADER] = String(ATOMIC_PROJECTION_VERSION)
    }
    const res = await fetchImpl(url, {
      headers,
      signal: controller.signal,
    })
    if (!res.ok) {
      void res.body?.cancel().catch(() => {})
      return { ok: false, status: res.status, headers: res.headers }
    }
    const text = await readResponseText(res, controller.signal)
    return { ok: true, status: res.status, headers: res.headers, body: JSON.parse(text) as unknown }
  } finally {
    clearTimeout(timeoutId)
  }
}

function readResponseText(res: Response, signal: AbortSignal): Promise<string> {
  const fallback = () => createTimeoutError('v2 message request timed out')
  if (signal.aborted) {
    void res.body?.cancel().catch(() => {})
    return Promise.reject(signal.reason ?? fallback())
  }
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      void res.body?.cancel().catch(() => {})
      reject(signal.reason ?? fallback())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    res.text().then(
      text => {
        signal.removeEventListener('abort', onAbort)
        resolve(text)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * v2 轻量能力探测：主机 Agent 是否对 `/api/session/{id}/message` 做投影，
 * 以及支持哪一档。
 *
 * ⚠️ 必须**直接探 skeleton**，不能探 `1`。
 *
 * 旧实现发的是 `X-Lightweight: 1`（旧档「逐条剥字段」），拿到 "1" 就认为
 * 「支持轻量」。但骨架是另一个档位：Agent 升级后仍然认识 `1`，于是探测
 * 永远停在旧档，骨架路径形同虚设 —— 实测就是这样，前端一直走 11MB 的旧投影。
 *
 * 新版 Agent 对 skeleton 请求回 `skeleton`，旧版不认识这个值会**原样透传**
 * 给 opencode（不带任何 X-Lightweight 响应头），据此判定不支持。
 */
async function probeV2LightweightSupport(serverId: string, sessionId: string): Promise<boolean> {
  const res = await fetchV2MessageRaw(
    serverId,
    v2MessageUrl(serverId, sessionId, { limit: '1' }),
    undefined,
    LIGHTWEIGHT_SKELETON,
  )
  if (!res.ok) return false
  // 只有明确回 "skeleton" 才算支持骨架。
  const supported = responseSupportsProjection(res.headers, LIGHTWEIGHT_SKELETON, 'summary')
  if (supported) {
    const legacyCapabilities = (res.headers.get(LIGHTWEIGHT_CAPABILITIES_HEADER) ?? '')
      .split(',')
      .map(item => item.trim())
    const modernCapabilities = (res.headers.get(PROJECTION_CAPABILITIES_HEADER) ?? '')
      .split(',')
      .map(item => item.trim())
    const capabilities = [...legacyCapabilities, ...modernCapabilities]
    if (capabilities.includes(LIGHTWEIGHT_OUTLINE) || capabilities.includes('meta')) {
      outlineSupportCache.set(serverId, true)
      writePersistedOutlineSupport(serverId)
    }
    if (capabilities.includes(LIGHTWEIGHT_TURN) || capabilities.includes('process')) {
      turnSupportCache.set(serverId, true)
      writePersistedTurnSupport(serverId)
    }
  }
  // ⚠️ 必须掐断响应体。
  //
  // 主机 Agent 实现轻量投影时会**忽略 limit**，任何带 X-Lightweight 的消息
  // 请求都返回**整个会话**（实测 7036 条消息 = 11MB；骨架档 400KB）。
  // 我们只要一个响应头，若把 body 读完/放着不管，等于每次探测都白下载整段。
  // cancel 掉流，传输立刻停止（HTTP/2 下服务端随即收到 RST_STREAM）。
  void res.body?.cancel().catch(() => {})
  return supported
}

/**
 * v2 一次性拉取整个会话的**轮次骨架**（单请求）。
 *
 * v2 服务端把单次 limit 钳到 200，但主机 Agent 会对 `/api/session/{id}/message`
 * 的骨架请求做投影，并在 Agent 侧自行按 cursor 翻页取全（见 aiagent 的 v2 投影），
 * 因此这里只发「一次」请求即可拿到整段对话骨架。
 *
 * 骨架形态：每轮只有「用户提问 + 最终回复 + 过程计数」，过程正文留在服务端。
 * 展开折叠块时再按轮次回拉完整 parts（hydrateTurn）。
 *
 * 若 Agent 未升级（不识别该请求）则不会回填 X-Lightweight 头，
 * probeLightweightSupport 会判定不支持，调用方不会走到这里。
 */
async function fetchV2SkeletonMessages(
  serverId: string,
  sessionId: string,
  cursor?: string,
  pages?: number,
): Promise<LightweightMessages> {
  const { ok, status, headers, body } = await fetchV2MessageJson(
    serverId,
    v2MessageUrl(serverId, sessionId, {
      limit: String(LIGHTWEIGHT_MESSAGE_LIMIT),
      ...(cursor ? { cursor } : {}),
      ...(pages != null ? { pages: String(pages) } : {}),
      ...(!cursor && pages == null ? { tail: 'raw' } : {}),
    }),
    LIGHTWEIGHT_SKELETON,
    RAW_FETCH_TIMEOUT_MS,
  )
  if (!ok) throw new Error(`v2 skeleton fetch failed: HTTP ${status}`)

  // 响应头是权威信号：新版 Agent 回 "skeleton"，旧版（只认识 "1"）会把它当成
  // 普通轻量请求、回 "1"。不能只看响应体形状 —— 旧档投影出来的消息也带
  // lightweight，与骨架混在一起难以区分。
  const projection = headers.get(LIGHTWEIGHT_HEADER) ?? ''
  const modernProjection = headers.get(PROJECTION_HEADER) ?? ''
  const root = body && typeof body === 'object' ? (body as { data?: unknown }).data : undefined
  const data = Array.isArray(root) ? root : []

  // ⚠️ 只有拿到 "skeleton"/"summary" 且确实是骨架才走骨架路径。
  //
  // **绝不能重新发一次请求退回旧路径**：那样每次加载都会多发一个整段请求，
  // 而且响应体已经被读过（Body is unusable）。这里用同一份响应体在内存里回退。
  if ((projection === LIGHTWEIGHT_SKELETON || modernProjection === 'summary') && isTurnSkeleton(data)) {
    const { raw, turns, unsettled, backgroundJobs } = adaptTurnSkeleton(data)
    const page = adaptMessagePage({ data: raw, cursor: {} })
    // 骨架档默认只翻最近几页（保首屏速度）；带回的 next 游标供客户端继续向更早翻。
    const envelopeCursor = body && typeof body === 'object' ? (body as { cursor?: { next?: unknown } }).cursor : undefined
    const nextCursor = typeof envelopeCursor?.next === 'string' ? envelopeCursor.next : undefined
    const tailRaw = body && typeof body === 'object' ? (body as { tail?: unknown }).tail : undefined
    const tailRecord = tailRaw && typeof tailRaw === 'object' ? (tailRaw as Record<string, unknown>) : undefined
    const tailMessagesRaw = Array.isArray(tailRecord?.messages) ? (tailRecord?.messages as unknown[]) : undefined
    const tailMessages = tailMessagesRaw ? adaptMessagePage({ data: tailMessagesRaw }).messages : undefined
    return {
      messages: page.messages,
      // 有游标 = 还有更早的轮次没取回来（骨架分页）。
      hasMore: nextCursor != null,
      compactedAt: page.compactedAt,
      compaction: page.compaction,
      compactions: page.compactions,
      idle: page.idle,
      config: page.config,
      turns,
      unsettledTurns: unsettled,
      backgroundJobs,
      nextCursor,
      ...(tailMessages && tailMessages.length > 0
        ? {
            tailTurnId: typeof tailRecord?.turnId === 'string' ? tailRecord.turnId : undefined,
            tailMessages,
          }
        : {}),
    }
  }

  // 旧档（逐条剥字段）：Agent 按 desc 累积返回，反转为时间升序。
  const page = adaptMessagePage(body)
  return {
    messages: [...page.messages].reverse(),
    hasMore: false,
    compactedAt: page.compactedAt,
    compaction: page.compaction,
    compactions: page.compactions,
    idle: page.idle,
    config: page.config,
  }
}

/**
 * 只读取已知的轻量投影支持结果，**绝不发请求**。
 *
 * 给延迟敏感路径用（首屏加载）：未知时调用方应立刻走分页路径，而不是等一次探测
 * 往返；同时可在后台调用 probeLightweightSupport 预热缓存。
 */
export function peekLightweightSupport(serverId?: string): boolean | undefined {
  const cacheKey = serverId ?? serverStore.getActiveServerId()
  if (supportsClientTurnSummaries(cacheKey)) return true
  if (!getHarnessCapabilities(cacheKey).lightweightProjection) return false
  const cached = lightweightSupportCache.get(cacheKey)
  if (cached !== undefined) return cached
  const persisted = readPersistedSupport(cacheKey)
  if (persisted !== undefined) lightweightSupportCache.set(cacheKey, persisted)
  return persisted
}

/**
 * 探测某服务器的主机 Agent 是否支持轻量投影。
 *
 * 用 limit=1 + X-Lightweight 头发一个极小请求：新版 Agent 会回填 X-Lightweight
 * 响应头，旧版 Agent 直接透传（不带该头）。据此判定，避免对旧版 Agent 发出
 * 大 limit 请求导致下载整段全量数据。
 *
 * 结果两级缓存：进程内内存 + 按 serverId 持久化（应用重启后首个会话也免探测）。
 * 负结果 TTL 更短，Agent 升级后能较快重新探测。
 */
export async function probeLightweightSupport(
  sessionId: string,
  _directory?: string,
  serverId?: string,
): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  const cacheKey = target.serverId
  if (supportsClientTurnSummaries(cacheKey)) return true
  if (!getHarnessCapabilities(cacheKey).lightweightProjection) return false
  const cached = lightweightSupportCache.get(cacheKey)
  if (cached !== undefined) return cached

  const persisted = readPersistedSupport(cacheKey)
  if (persisted !== undefined) {
    lightweightSupportCache.set(cacheKey, persisted)
    return persisted
  }

  // 在途合并：StrictMode 双调用 / 多个组件同时探测时只发一次请求。
  // 探测本身约 1.1s（经隧道），重复一次就是白白多等一个往返。
  const inflight = lightweightProbeInflight.get(cacheKey)
  if (inflight) return inflight

  // ⚠️ 必须在**同步阶段**就把 promise 登记进 inflight，不能等 async 函数体开始执行。
  // 否则同一 tick 内的两个调用都会走到上面那行、都看不到 inflight，各发一次请求 ——
  // 实测首屏会因此多发一个 limit=1 探测（白白多一个往返）。
  const request = probeV2LightweightSupport(target.serverId, target.sessionId)
    .then(supported => {
      lightweightSupportCache.set(cacheKey, supported)
      if (supported) writePersistedSupport(cacheKey)
      return supported
    })
    .catch(() => {
      // 探测失败按不支持处理，走既有分页路径，不阻断加载；不写入任何缓存，下次重试。
      return false
    })
    .finally(() => {
      if (lightweightProbeInflight.get(cacheKey) === request) lightweightProbeInflight.delete(cacheKey)
    })

  lightweightProbeInflight.set(cacheKey, request)
  return request
}

/** 测试用：清空轻量能力探测的内存缓存与持久化 */
export function resetLightweightSupportCache(): void {
  lightweightSupportCache.clear()
  mcodeBridgeSummarySupport.clear()
  lightweightProbeInflight.clear()
  turnSupportCache.clear()
  turnProbeInflight.clear()
  outlineSupportCache.clear()
  outlineProbeInflight.clear()
}

function readPersistedOutlineSupport(serverId: string): boolean | undefined {
  const record = serverStorage.getJSONFor<{ supported: true; at: number }>(OUTLINE_SUPPORT_STORAGE_KEY, serverId)
  if (!record || record.supported !== true || typeof record.at !== 'number') return undefined
  if (Date.now() - record.at > OUTLINE_SUPPORT_TTL_MS) return undefined
  return true
}

function writePersistedOutlineSupport(serverId: string): void {
  serverStorage.setJSONFor(OUTLINE_SUPPORT_STORAGE_KEY, { supported: true, at: Date.now() }, serverId)
}

export function peekOutlineSupport(serverId?: string): boolean | undefined {
  const cacheKey = serverId ?? serverStore.getActiveServerId()
  if (supportsClientTurnSummaries(cacheKey)) return true
  if (!getHarnessCapabilities(cacheKey).lightweightProjection) return false
  const cached = outlineSupportCache.get(cacheKey)
  if (cached !== undefined) return cached
  const persisted = readPersistedOutlineSupport(cacheKey)
  if (persisted !== undefined) outlineSupportCache.set(cacheKey, persisted)
  return persisted
}

export async function probeOutlineSupport(sessionId: string, serverId?: string): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  const cacheKey = target.serverId
  if (supportsClientTurnSummaries(cacheKey)) return true
  if (!getHarnessCapabilities(cacheKey).lightweightProjection) return false
  const cached = outlineSupportCache.get(cacheKey)
  if (cached !== undefined) return cached
  const persisted = readPersistedOutlineSupport(cacheKey)
  if (persisted !== undefined) {
    outlineSupportCache.set(cacheKey, persisted)
    return persisted
  }
  const inflight = outlineProbeInflight.get(cacheKey)
  if (inflight) return inflight
  const request = (async () => {
    let supported = false
    try {
      const res = await fetchV2MessageRaw(
        cacheKey,
        v2MessageUrl(cacheKey, target.sessionId, { limit: '1' }),
        undefined,
        LIGHTWEIGHT_OUTLINE,
      )
      supported = res.ok && responseSupportsProjection(res.headers, LIGHTWEIGHT_OUTLINE, 'meta')
      void res.body?.cancel().catch(() => {})
    } catch {
      supported = false
    }
    outlineSupportCache.set(cacheKey, supported)
    if (supported) writePersistedOutlineSupport(cacheKey)
    return supported
  })()
  outlineProbeInflight.set(cacheKey, request)
  try {
    return await request
  } finally {
    if (outlineProbeInflight.get(cacheKey) === request) outlineProbeInflight.delete(cacheKey)
  }
}

function readPersistedTurnSupport(serverId: string): boolean | undefined {
  const record = serverStorage.getJSONFor<{ supported: true; at: number }>(TURN_SUPPORT_STORAGE_KEY, serverId)
  if (!record || record.supported !== true || typeof record.at !== 'number') return undefined
  if (Date.now() - record.at > TURN_SUPPORT_TTL_MS) return undefined
  return true
}

function writePersistedTurnSupport(serverId: string): void {
  serverStorage.setJSONFor(TURN_SUPPORT_STORAGE_KEY, { supported: true, at: Date.now() }, serverId)
}

export function peekTurnSupport(serverId?: string): boolean | undefined {
  const cacheKey = serverId ?? serverStore.getActiveServerId()
  if (supportsClientTurnSummaries(cacheKey)) return true
  if (!getHarnessCapabilities(cacheKey).lightweightProjection) return false
  const cached = turnSupportCache.get(cacheKey)
  if (cached !== undefined) return cached
  const persisted = readPersistedTurnSupport(cacheKey)
  if (persisted !== undefined) turnSupportCache.set(cacheKey, persisted)
  return persisted
}

/** 记录一次按轮请求的探测结果：成功即写持久化正结果，失败只记内存负结果。 */
export function rememberTurnSupport(serverId: string | undefined, supported: boolean): void {
  const cacheKey = serverId ?? serverStore.getActiveServerId()
  turnSupportCache.set(cacheKey, supported)
  if (supported) writePersistedTurnSupport(cacheKey)
}

export async function probeTurnSupport(sessionId: string, serverId?: string): Promise<boolean> {
  const target = resolveSessionTarget(sessionId, serverId)
  const cacheKey = target.serverId
  if (supportsClientTurnSummaries(cacheKey)) return true
  if (!getHarnessCapabilities(cacheKey).lightweightProjection) return false
  const cached = turnSupportCache.get(cacheKey)
  if (cached !== undefined) return cached
  const persisted = readPersistedTurnSupport(cacheKey)
  if (persisted !== undefined) {
    turnSupportCache.set(cacheKey, persisted)
    return persisted
  }
  const inflight = turnProbeInflight.get(cacheKey)
  if (inflight) return inflight
  const request = (async () => {
    let supported = false
    try {
      const res = await fetchV2MessageRaw(
        cacheKey,
        v2MessageUrl(cacheKey, target.sessionId, { limit: '1' }),
        undefined,
        LIGHTWEIGHT_TURN,
      )
      supported = res.ok && responseSupportsProjection(res.headers, LIGHTWEIGHT_TURN, 'process')
      void res.body?.cancel().catch(() => {})
    } catch {
      supported = false
    }
    turnSupportCache.set(cacheKey, supported)
    if (supported) writePersistedTurnSupport(cacheKey)
    return supported
  })()
  turnProbeInflight.set(cacheKey, request)
  try {
    return await request
  } finally {
    if (turnProbeInflight.get(cacheKey) === request) turnProbeInflight.delete(cacheKey)
  }
}

export interface LightweightMessages {
  messages: ApiMessageWithParts[]
  /** 是否还有更早的消息（返回条数达到 limit 时保守视为还有） */
  hasMore: boolean
  /** 最近一次已完成压缩的时间戳（用于消息流末尾的压缩分隔条） */
  compactedAt?: number
  /** 压缩标记（摘要/近期消息规模）：用于推算压缩后的上下文用量 */
  compaction?: CompactionMarker
  /** all compaction rows (incl. running/failed) in this window */
  compactions?: CompactionRow[]
  /** 最近一次轮次结论（骨架路径会带回，供「这轮成功/失败」判定） */
  idle?: IdleMarker
  /** 会话配置切换记录（骨架路径会带回，供模型/agent 还原） */
  config?: SessionConfigMarkers
  /**
   * 轮次骨架统计：轮次 id → 过程规模 / 改动文件。
   *
   * 只在骨架路径存在。过程计数已随消息的 `lightweight` 一起下发（折叠块 header
   * 用），这里额外提供改动文件清单，供最终回复下方的 DiffChips 渲染。
   */
  turns?: Map<string, SkeletonTurnRecord>
  /**
   * 未定稿轮次的用户消息 id（仍在生成）。
   *
   * 这些轮次被**排除在骨架之外**，调用方必须用完整消息拉取补齐 —— 骨架只有
   * 截断快照，而实时 delta 是 ephemeral（不重放、不带 seq），拼接会重复或错位。
   */
  unsettledTurns?: string[]
  /**
   * 继续向更早翻页的游标（骨架档增量加载用）。
   *
   * 骨架默认只取最近几页以保首屏速度；带此游标再请求一次可拿到更早一段。
   */
  nextCursor?: string
  /**
   * 后台任务（骨架档带回）。
   *
   * 骨架剥掉了工具 part，前端无法自己从消息推导，因此由主机 Agent 单独带回。
   */
  backgroundJobs?: Array<{ id: string; kind: string; title: string; status: string; messageId?: string }>
  /** 首屏 summary 响应内联返回的未定稿尾轮过程投影。 */
  tailTurnId?: string
  tailMessages?: ApiMessageWithParts[]
}

/**
 * 轻量拉取的「在途合一」登记。
 *
 * React StrictMode 在开发环境会把 effect 执行两次（mount → 卸载 → 再 mount），
 * 于是同一会话的轻量请求会被并发发出两次 —— 单次响应可达 MB 级，白白翻倍。
 * 这里按会话维度合并同 key 在途请求，只发一次网络。
 *
 * 实现委托给 utils/singleFlight 的 sharedInflightRequest：底层共享请求不接收
 * 任何调用方的 signal，单个调用方 abort 只影响自己，其余在途调用方仍能拿到数据。
 */
const lightweightInflight = new Map<string, Promise<LightweightMessages>>()

/** 测试用：清空轻量请求的在途登记 */
export function resetLightweightInflight(): void {
  lightweightInflight.clear()
  resetSingleFlight()
}

/** 首屏无游标时一次拉满（bridge 单页上限 100 轮），并循环翻到游标耗尽。 */
const BRIDGE_SUMMARY_PAGE_LIMIT = 100
/** 首屏最多翻页数（新 bridge 一次拿全，旧 bridge 每页 20 轮仍可覆盖 160 轮）。 */
const BRIDGE_SUMMARY_MAX_PAGES = 8

/** mcode-bridge 服务端 summary 投影：只返回轮次摘要，过程正文不传给浏览器。 */
async function fetchBridgeSkeletonMessages(
  serverId: string,
  sessionId: string,
  cursor?: string,
  pages?: number,
): Promise<LightweightMessages | null> {
  if (mcodeBridgeSummarySupport.get(serverId) === false) return null
  const base = serverStore.getServerBaseUrl(serverId).replace(/\/$/, '')
  const { getUnifiedFetch } = await import('../store/serverStore')
  const fetchImpl = await getUnifiedFetch()

  const fetchPage = async (
    beforeCursor: string | undefined,
    limit: number,
  ): Promise<{ data: unknown[]; nextCursor?: string } | null> => {
    const query = new URLSearchParams({ occ_summary: '1', limit: String(limit) })
    if (beforeCursor) query.set('before', beforeCursor)
    const url = `${base}${mcodeApi(`/session/${encodeURIComponent(sessionId)}/message`)}?${query.toString()}`
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(createTimeoutError('mcode summary request timed out')), RAW_FETCH_TIMEOUT_MS)
    try {
      const res = await fetchImpl(url, {
        headers: { ...buildHeaders(serverId), Accept: 'application/json' },
        signal: controller.signal,
      })
      if (!res.ok) {
        void res.body?.cancel().catch(() => {})
        // 只有明确的「端点/参数不支持」才钉死能力；5xx/401/429 等可恢复错误下次仍可重试。
        if (res.status === 400 || res.status === 404 || res.status === 501) {
          mcodeBridgeSummarySupport.set(serverId, false)
        }
        return null
      }
      const text = await readResponseText(res, controller.signal)
      const body: unknown = JSON.parse(text)
      const root = body && typeof body === 'object' ? (body as { data?: unknown; cursor?: { next?: unknown }; messages?: unknown }) : undefined
      // 旧 bridge 不识别 occ_summary，会把原始消息透传回来；据此标记不支持并回退。
      if (!root || !Array.isArray(root.data) || 'messages' in (root as object)) {
        mcodeBridgeSummarySupport.set(serverId, false)
        return null
      }
      mcodeBridgeSummarySupport.set(serverId, true)
      return {
        data: root.data,
        nextCursor: typeof root.cursor?.next === 'string' ? root.cursor.next : undefined,
      }
    } catch {
      // 网络/超时失败不钉死能力，下次仍可重试
      return null
    } finally {
      clearTimeout(timeoutId)
    }
  }

  const buildResult = (data: unknown[], nextCursor: string | undefined): LightweightMessages => {
    const adapted = adaptTurnSkeleton(data)
    const page = adaptMessagePage({ data: adapted.raw, cursor: {} })
    return {
      messages: page.messages,
      hasMore: nextCursor != null,
      nextCursor,
      ...(page.compactedAt != null ? { compactedAt: page.compactedAt } : {}),
      ...(page.compaction ? { compaction: page.compaction } : {}),
      compactions: page.compactions,
      ...(page.idle ? { idle: page.idle } : {}),
      config: page.config,
      turns: adapted.turns,
      unsettledTurns: adapted.unsettled,
      backgroundJobs: adapted.backgroundJobs,
    }
  }

  // 带游标（loadMoreHistory / prefetch）或显式 pages：保持单页语义不变。
  if (cursor || pages != null) {
    const page = await fetchPage(cursor, Math.max(1, Math.min(pages ?? 3, BRIDGE_SUMMARY_PAGE_LIMIT)))
    if (!page) return null
    return buildResult(page.data, page.nextCursor)
  }

  // 首屏：反复取更早的摘要页，直到游标耗尽或达到页数上限，旧页拼在前面。
  let merged: unknown[] = []
  let nextCursor: string | undefined
  let previousCursor = ''
  for (let pageIndex = 0; pageIndex < BRIDGE_SUMMARY_MAX_PAGES; pageIndex += 1) {
    const page = await fetchPage(nextCursor, BRIDGE_SUMMARY_PAGE_LIMIT)
    if (!page) {
      if (pageIndex === 0) return null
      break
    }
    merged = [...page.data, ...merged]
    nextCursor = page.nextCursor
    if (!nextCursor || nextCursor === previousCursor || page.data.length === 0) break
    previousCursor = nextCursor
  }
  return buildResult(merged, nextCursor)
}

/**
 * 无服务端投影的 harness（当前为 mcode）：按页拉取规范消息并推导轮次摘要。
 *
 * 首屏只取最近若干轮（约 3 轮）的用户提问 + 最终回复 + 过程统计；过程正文
 * 留在服务端。最新未定稿轮不进入摘要，原始消息直接作为 `tailMessages` 返回，
 * 交给实时层消费，避免半截快照与 SSE delta 重叠。
 */
async function fetchClientSkeletonMessages(
  serverId: string,
  sessionId: string,
  cursor?: string,
  pages?: number,
): Promise<LightweightMessages> {
  const TARGET_TURNS = 3
  const PAGE_SIZE = 50
  const maxPages = Math.max(1, Math.min(pages ?? 6, 12))
  let nextCursor = cursor
  let collected: ApiMessageWithParts[] = []
  let compactedAt: number | undefined
  let compaction: CompactionMarker | undefined
  let compactions: CompactionRow[] = []
  let idle: IdleMarker | undefined
  const config: SessionConfigMarkers = {}
  let fetched = 0
  let serverNextCursor: string | undefined = cursor
  while (fetched < maxPages) {
    const page = await nativeListMessages(serverId, {
      sessionID: sessionId,
      limit: PAGE_SIZE,
      cursor: serverNextCursor,
    })
    fetched += 1
    collected = [...page.messages, ...collected]
    serverNextCursor = page.nextCursor
    if (page.compactedAt != null && (compactedAt == null || page.compactedAt > compactedAt)) {
      compactedAt = page.compactedAt
    }
    if (page.compaction && (!compaction || page.compaction.at >= compaction.at)) compaction = page.compaction
    if (page.compactions?.length) {
      const byId = new Map(compactions.map(row => [row.id, row]))
      for (const row of page.compactions) byId.set(row.id, row)
      compactions = [...byId.values()].sort((a, b) => a.at - b.at)
    }
    if (page.idle && (!idle || page.idle.at >= idle.at)) idle = page.idle
    const m = page.config?.model
    if (m && (!config.model || m.at >= config.model.at)) config.model = { ...m }
    const a = page.config?.agent
    if (a && (!config.agent || a.at >= config.agent.at)) config.agent = { ...a }
    const userCount = collected.reduce((count, message) => count + (message.info.role === 'user' ? 1 : 0), 0)
    if (userCount >= TARGET_TURNS || !serverNextCursor || page.messages.length === 0) break
  }
  // 页边界可能切在某一轮中间：从最近 N 个 user 边界裁齐，丢掉页首不属于
  // 完整轮次的零散 assistant，避免把半截轮次算进摘要。
  const userIndexes: number[] = []
  for (let index = 0; index < collected.length; index += 1) {
    if (collected[index]?.info.role === 'user') userIndexes.push(index)
  }
  const keepFromTurnIndex = Math.max(0, userIndexes.length - TARGET_TURNS)
  const trimStart = userIndexes[keepFromTurnIndex]
  let trimmed = false
  if (trimStart != null && trimStart > 0) {
    collected = collected.slice(trimStart)
    trimmed = true
  }
  const oldestKept = collected[0]
  const hasOlder = trimmed || serverNextCursor != null
  nextCursor = hasOlder && oldestKept ? oldestKept.info.id : undefined
  const built = buildTurnSummariesFromMessages(collected)
  const adapted = adaptTurnSkeleton(built.entries as unknown[])
  const page = adaptMessagePage({ data: adapted.raw, cursor: {} })
  return {
    messages: page.messages,
    hasMore: nextCursor != null,
    nextCursor: nextCursor ?? undefined,
    compactedAt,
    ...(compaction ? { compaction } : {}),
    compactions,
    ...(idle ? { idle } : {}),
    config,
    turns: adapted.turns,
    unsettledTurns: adapted.unsettled,
    backgroundJobs: adapted.backgroundJobs,
    ...(built.tailMessages.length > 0
      ? {
          ...(built.tailTurnId ? { tailTurnId: built.tailTurnId } : {}),
          tailMessages: built.tailMessages.map(sanitizeMessageWithParts),
        }
      : {}),
  }
}

/** 客户端按轮切片（mcode 等无服务端按轮接口的 harness）。 */
async function fetchClientTurnMessages(
  serverId: string,
  sessionId: string,
  turnUserMessageId: string,
  beforeCursor?: string,
): Promise<TurnMessagesPage | null> {
  const MAX_PAGES = 12
  let cursor = beforeCursor
  let collected: ApiMessageWithParts[] = []
  let found = false
  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex += 1) {
    const page = await nativeListMessages(serverId, {
      sessionID: sessionId,
      limit: 200,
      cursor,
    })
    collected = [...page.messages, ...collected]
    if (page.messages.some(message => message.info.id === turnUserMessageId)) {
      found = true
      break
    }
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  if (!found) return null
  const start = collected.findIndex(message => message.info.id === turnUserMessageId)
  if (start < 0) return null
  const rest = collected.slice(start)
  const nextUser = rest.findIndex((message, index) => index > 0 && message.info.role === 'user')
  const turn = nextUser > 0 ? rest.slice(0, nextUser) : rest
  return {
    messages: turn.map(message => sanitizeMessageWithParts(message)),
    nextCursor: undefined,
  }
}

/** 客户端轮次大纲（mcode 原生 input-summaries）。 */
async function fetchClientOutlineEntries(
  serverId: string,
  sessionId: string,
  cursor?: string,
  pages?: number,
): Promise<OutlineEntriesPage | null> {
  const adapter = getHarness(serverId)
  if (!adapter.session.inputSummaries) return null
  const res = await adapter.session.inputSummaries(serverId, {
    sessionID: sessionId,
    limit: Math.max(1, Math.min(pages ?? 20, 100)),
    ...(cursor ? { before: cursor } : {}),
  })
  const summaries = Array.isArray(res.summaries) ? (res.summaries as Array<Record<string, unknown>>) : []
  const entries: TurnOutlineEntry[] = []
  for (const raw of summaries) {
    const user = raw && typeof raw === 'object' ? (raw.user_input as Record<string, unknown> | undefined) : undefined
    if (!user) continue
    const messageId = typeof user.msg_id === 'string' ? user.msg_id : ''
    const title = typeof user.content_head === 'string' ? user.content_head.trim() : ''
    const createdAt = typeof user.timestamp === 'number' ? user.timestamp : 0
    if (!messageId || !title) continue
    entries.push({ messageId, title, createdAt })
  }
  const nextCursor = typeof res.next_cursor === 'string' ? res.next_cursor : undefined
  return { entries, nextCursor }
}

/**
 * 拉取会话的**轮次骨架**。
 *
 * 需先经 probeLightweightSupport 确认服务端支持；主机 Agent 会按轮投影成
 * 「用户提问 + 最终回复 + 过程计数」，reasoning 与工具过程留在服务端。
 * 展开折叠块时再按轮次回拉完整 parts。
 *
 * 分页语义由主机 Agent 决定（`pages` 参数）：
 * - 不传 `pages`：只取最近 3 页，首屏最快（约 0.7s）；
 * - 传 `pages=60`：一次翻到最早，用于后台补全全部轮次；
 * - 带 `cursor`：从该游标继续向更早翻，返回新的 `nextCursor`。
 *
 * 同会话同参数的并发调用（如 StrictMode 双调用）合并在途请求，只发一次网络。
 */
export async function getSessionLightweightMessages(
  sessionId: string,
  directory?: string,
  serverId?: string,
  options?: { signal?: AbortSignal; cursor?: string; pages?: number },
): Promise<LightweightMessages> {
  const target = resolveSessionTarget(sessionId, serverId)
  // 带 cursor / pages 的请求语义不同，不能与首屏请求合并。
  const key = `lightweight:${target.serverId}:${target.sessionId}:${directoryCacheKey(directory)}:${options?.cursor ?? ''}:${options?.pages ?? ''}`
  return sharedInflightRequest(
    key,
    async () => {
      if (supportsClientTurnSummaries(target.serverId)) {
        if (getHarnessId(target.serverId) === 'mcode') {
          const bridge = await fetchBridgeSkeletonMessages(
            target.serverId,
            target.sessionId,
            options?.cursor,
            options?.pages,
          )
          if (bridge) return bridge
        }
        return fetchClientSkeletonMessages(
          target.serverId,
          target.sessionId,
          options?.cursor,
          options?.pages,
        )
      }
      // 走原生的 /api/session/{id}/message + X-Lightweight: skeleton，由主机 Agent
      // 在主机侧翻页并投影成骨架；v2 SDK 不便于读响应头，这里用裸 fetch。
      return fetchV2SkeletonMessages(target.serverId, target.sessionId, options?.cursor, options?.pages)
    },
    options?.signal,
  )
}

export interface TurnMessagesPage {
  messages: ApiMessageWithParts[]
  nextCursor?: string
  compactedAt?: number
  compaction?: CompactionMarker
  compactions?: CompactionRow[]
  idle?: IdleMarker
  config?: SessionConfigMarkers
}

async function fetchV2TurnMessages(
  serverId: string,
  sessionId: string,
  turnUserMessageId: string,
  beforeCursor?: string,
): Promise<TurnMessagesPage | null> {
  const { ok, headers, body } = await fetchV2MessageJson(
    serverId,
    v2MessageUrl(serverId, sessionId, {
      limit: String(LIGHTWEIGHT_MESSAGE_LIMIT),
      turn: turnUserMessageId,
      ...(beforeCursor ? { cursor: beforeCursor } : {}),
    }),
    LIGHTWEIGHT_TURN,
    TURN_FETCH_TIMEOUT_MS,
  )
  if (!ok) return null
  const projection = headers.get(LIGHTWEIGHT_HEADER) ?? ''
  const modern = headers.get(PROJECTION_HEADER) ?? ''
  if (projection !== LIGHTWEIGHT_TURN && modern !== 'process') return null
  const page = adaptMessagePage(body)
  return {
    messages: page.messages,
    nextCursor: page.nextCursor,
    compactedAt: page.compactedAt,
    compaction: page.compaction,
    compactions: page.compactions,
    idle: page.idle,
    config: page.config,
  }
}

export interface OutlineEntriesPage {
  entries: TurnOutlineEntry[]
  nextCursor?: string
}

async function fetchV2OutlineEntries(
  serverId: string,
  sessionId: string,
  cursor?: string,
  pages?: number,
): Promise<OutlineEntriesPage | null> {
  if (supportsClientTurnSummaries(serverId)) {
    return fetchClientOutlineEntries(serverId, sessionId, cursor, pages)
  }
  const { ok, headers, body } = await fetchV2MessageJson(
    serverId,
    v2MessageUrl(serverId, sessionId, {
      limit: String(LIGHTWEIGHT_MESSAGE_LIMIT),
      ...(cursor ? { cursor } : {}),
      ...(pages != null ? { pages: String(pages) } : {}),
    }),
    LIGHTWEIGHT_OUTLINE,
    OUTLINE_FETCH_TIMEOUT_MS,
  )
  if (!ok) return null
  const projection = headers.get(LIGHTWEIGHT_HEADER) ?? ''
  const modern = headers.get(PROJECTION_HEADER) ?? ''
  if (projection !== LIGHTWEIGHT_OUTLINE && modern !== 'meta') return null
  const root = body && typeof body === 'object' ? (body as { data?: unknown; cursor?: { next?: unknown } }) : undefined
  const data = Array.isArray(root?.data) ? root.data : []
  const entries: TurnOutlineEntry[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    if (entry.type !== 'turn-outline') continue
    const messageId = typeof entry.id === 'string' ? entry.id : ''
    const title = typeof entry.title === 'string' ? entry.title : ''
    if (!messageId || !title) continue
    entries.push({
      messageId,
      title,
      createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
    })
  }
  const nextCursor = typeof root?.cursor?.next === 'string' ? root.cursor.next : undefined
  return { entries, nextCursor }
}

export async function getSessionOutlineEntries(
  sessionId: string,
  directory?: string,
  serverId?: string,
  options?: { signal?: AbortSignal; cursor?: string; pages?: number },
): Promise<OutlineEntriesPage | null> {
  const target = resolveSessionTarget(sessionId, serverId)
  const key = `outline:${target.serverId}:${target.sessionId}:${directoryCacheKey(directory)}:${options?.cursor ?? ''}:${options?.pages ?? ''}`
  return sharedInflightRequest(
    key,
    () => fetchV2OutlineEntries(target.serverId, target.sessionId, options?.cursor, options?.pages),
    options?.signal,
  )
}

export async function getSessionTurnMessages(
  sessionId: string,
  turnUserMessageId: string,
  beforeCursor?: string,
  directory?: string,
  serverId?: string,
  options?: { signal?: AbortSignal },
): Promise<TurnMessagesPage | null> {
  const target = resolveSessionTarget(sessionId, serverId)
  const key = `turn:${target.serverId}:${target.sessionId}:${directoryCacheKey(directory)}:${turnUserMessageId}:${beforeCursor ?? ''}`
  const page = await sharedInflightRequest(
    key,
    async () => {
      const result = supportsClientTurnSummaries(target.serverId)
        ? await fetchClientTurnMessages(
            target.serverId,
            target.sessionId,
            turnUserMessageId,
            beforeCursor,
          )
        : await fetchV2TurnMessages(
            target.serverId,
            target.sessionId,
            turnUserMessageId,
            beforeCursor,
          )
      // 按轮请求本身就是能力判定：主机 Agent 认出 turn 档时会回 `X-Lightweight: turn`
      // 与数据；只在拿到数据时记正结果。失败/超时不能写成「不支持」，否则本次会话
      // 后续所有展开都会跳过按轮投影、退回更慢的分页路径。
      if (result != null) rememberTurnSupport(target.serverId, true)
      return result
    },
    options?.signal,
  )
  return page
}

/**
 * 获取 session 的消息列表（只取一页，忽略游标）
 */
export async function getSessionMessages(
  sessionId: string,
  limit?: number,
  directory?: string,
  serverId?: string,
  options?: { project?: boolean; timeoutMs?: number },
): Promise<ApiMessageWithParts[]> {
  const page = await getSessionMessagePage(sessionId, limit, undefined, directory, serverId, options)
  return page.messages
}

export interface SessionTurnPage {
  /** 本批消息，按时间升序，起始端对齐到至少 targetTurnCount 个完整轮次 */
  messages: ApiMessageWithParts[]
  /** 继续向前翻页的游标；缺省表示没有更早的消息 */
  nextCursor?: string
  /** 是否还有更早的历史（服务端给了游标即视为还有） */
  hasMore: boolean
  /** 本批内最近一次已完成压缩的时间戳 */
  compactedAt?: number
  /** 压缩标记（摘要/近期消息规模）：用于推算压缩后的上下文用量 */
  compaction?: CompactionMarker
  /** all compaction rows (incl. running/failed) in this window */
  compactions?: CompactionRow[]
  /** 本批内最近一次轮次结论（`type: "idle"` 消息） */
  idle?: IdleMarker
  /** 本批内的会话配置切换记录（model-switched / agent-switched） */
  config: SessionConfigMarkers
}

/** 一条消息是否为用户消息（轮次分隔点） */
function isUserApiMessage(message: ApiMessageWithParts): boolean {
  return message.info.role === 'user'
}

/**
 * 用消息的 {id, time} 构造服务端可识别的分页游标。
 *
 * ⚠️ 跨版本隐式契约（upstream opencode / 主机 Agent）
 * ---------------------------------------------------------------
 * 服务端游标是**不透明**的 base64url 编码，但本函数必须知道其内部结构才能
 * 在客户端本地构造。当前约定的载荷为：
 *
 *     base64url(JSON.stringify({ id: string, time: number }))
 *
 * 语义：
 * - `time` 取 `created` 时，游标指向该消息**更早**一侧（不含自身）；
 * - `time` 取 `created + 1` 时，游标把该消息**本身**包含进来（inclusive）。
 *
 * 风险：上游若更改游标编码（换字段名、换序列化方式、加签名/加密），这里会
 * 静默构造出服务端无法解析的游标 —— 表现为分页错位或拉到重复内容，而不是
 * 报错。因此**升级上游 serve / 主机 Agent 时必须回归**以下用例：
 * `encodeMessageCursor` 产出的游标应能被服务端接受，且往返（服务端返回的
/** base64url 编码（无填充），游标载荷统一走这里，保证与各端期待一致。 */
function encodeBase64Url(payload: string): string {
  const bytes = new TextEncoder().encode(payload)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * 构造 v2 服务端可识别的分页游标。
 *
 * ⚠️ v2 `message.list` 的游标与 v1 **不同**（不能复用 encodeMessageCursor）：
 *
 *     base64url(JSON.stringify({ id: string, order: 'asc'|'desc', direction: 'next'|'previous' }))
 *
 * 语义（实测）：
 * - `direction: 'next'` 返回该消息**更早**一侧（不含自身）；
 * - `direction: 'previous'` 返回该消息**更新**一侧（不含自身）；
 * - `order` 决定返回后的排序，服务端不强制须与首页一致。
 *
 * v1 游标（{id,time}）传给 v2 会被拒（InvalidCursorError），因此 hydrateTurn
 * 展开压缩轮次时必须按 apiVersion 选对游标编码，见 encodeBeforeCursor。
 */
export function encodeV2MessageCursor(
  message: ApiMessageWithParts,
  direction: 'next' | 'previous' = 'next',
): string {
  return encodeBase64Url(JSON.stringify({ id: message.info.id, order: 'desc', direction }))
}

/**
 * 按 v2 协议编码「取该消息更早一侧」的游标（{id,order,direction:next}）。
 * 供 hydrateTurn（展开被压缩轮次）等需要本地自造游标的场景调用。
 */
export function encodeBeforeCursor(message: ApiMessageWithParts, serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  // mcode 的 before 游标就是消息 id（服务端 next_cursor 也是裸 id），
  // 传入 OpenCode 的 base64 游标会被拒绝或拉到错误区间。
  if (getHarnessId(sid) === 'mcode') return message.info.id
  return encodeV2MessageCursor(message, 'next')
}

/**
 * 按「对话轮次」分页获取消息。
 *
 * 服务端只有「最新 limit 条 + before 游标」，没有轮次概念；一个轮次常被拆成多条
 * assistant 消息（每步思考 / 每次工具调用各一条），所以固定条数的首屏往往只覆盖
 * 两三轮。这里以 pageLimit 条为一页向前拉，累计到至少 targetTurnCount 个 user
 * 边界后返回，保证调用方拿到的是完整轮次而非半截。
 *
 * 返回的 messages 不做裁剪：分页是连续的（游标指向本页最老一条之前），任何半截
 * 轮次只会出现在「当前已加载区间的最顶端」，上滑继续加载时自然补齐，不会产生缺口。
 *
 * 对「单轮几千条」这类病态会话设了 TURN_FETCH_MAX_PAGES 上限，超长轮次不会
 * 无限拉取，剩余内容由用户上滑按需加载。
 *
 * pageLimit 由调用方决定：首屏用**小页**先出内容（见 getSessionFirstScreen），
 * 只有需要一次补齐更多轮次时才用大页。小页的意义在于响应体大小 —— 实测同一个
 * 会话，200 条响应 536KB、35 条只有 86KB，而首屏通常只需要 3 轮。
 */
export async function getSessionTurnPage(
  sessionId: string,
  targetTurnCount: number,
  before?: string,
  directory?: string,
  serverId?: string,
  options?: {
    project?: boolean
    signal?: AbortSignal
    timeoutMs?: number
    pageLimit?: number
    maxPages?: number
  },
): Promise<SessionTurnPage> {
  const pageLimit = options?.pageLimit ?? TURN_FETCH_MESSAGE_LIMIT
  const maxPages = options?.maxPages ?? TURN_FETCH_MAX_PAGES
  const collected: ApiMessageWithParts[] = []
  let cursor = before
  let pagesFetched = 0
  let reachedEnd = false
  let compactedAt: number | undefined
  let compaction: CompactionMarker | undefined
  let compactions: CompactionRow[] = []
  let idle: IdleMarker | undefined
  const config: SessionConfigMarkers = { model: undefined, agent: undefined }

  /** 合并一页里带来的 markers（取「时间更晚」的那个） */
  const mergeMarkers = (page: {
    idle?: IdleMarker
    config?: SessionConfigMarkers
  }) => {
    if (page.idle && (!idle || page.idle.at >= idle.at)) idle = page.idle
    const m = page.config?.model
    if (m && (!config.model || m.at >= config.model.at)) {
      config.model = { providerID: m.providerID, modelID: m.modelID, at: m.at }
    }
    const a = page.config?.agent
    if (a && (!config.agent || a.at >= config.agent.at)) {
      config.agent = { agent: a.agent, at: a.at }
    }
  }

  while (true) {
    const page = await getSessionMessagePage(sessionId, pageLimit, cursor, directory, serverId, options)
    collected.unshift(...page.messages)
    pagesFetched += 1
    cursor = page.nextCursor
    if (page.compactedAt != null && (compactedAt == null || page.compactedAt > compactedAt)) {
      compactedAt = page.compactedAt
    }
    if (page.compaction && (!compaction || page.compaction.at >= compaction.at)) {
      compaction = page.compaction
    }
    if (page.compactions?.length) {
      const byId = new Map(compactions.map(r => [r.id, r]))
      for (const r of page.compactions) byId.set(r.id, r)
      compactions = [...byId.values()].sort((a, b) => a.at - b.at)
    }
    mergeMarkers(page)

    // 无游标或空页（残留游标）都算到最早。
    if (!cursor || page.messages.length === 0) {
      reachedEnd = true
      break
    }

    const turnCount = collected.reduce((count, message) => count + (isUserApiMessage(message) ? 1 : 0), 0)
    if (turnCount >= targetTurnCount) break
    if (pagesFetched >= maxPages) break
  }

  // cursor 权威——已到最早（无游标 / 空页）即没有更早，不再被「末页恰好满 30 条」
  // 误判成还有历史（否则点开别端已建的会话，拉完仍会无限自动上滑加载更多）。
  const hasMore = !reachedEnd && cursor != null

  // 已到最早时清掉游标，避免 loadMoreHistory 因残留游标继续触发空拉。
  return {
    messages: collected,
    nextCursor: reachedEnd ? undefined : cursor,
    hasMore,
    compactedAt,
    compaction,
    compactions,
    ...(idle ? { idle } : {}),
    config,
  }
}

/**
 * 首屏「先出内容、再补齐」的两段式加载。
 *
 * 背景（实测，本机 4288 条消息的会话）：
 *   - 取 200 条 = 536KB；取 35 条（最近 3 轮）= 86KB。
 *   - 经隧道单次往返约 1s，大响应还要额外传输与解析时间。
 * 而首屏真正需要的只是「最近几轮能看见」，用户不必等整段历史。
 *
 * 因此拆成两段：
 *   1. `first`：小页（默认 40 条）一次往返，通常已覆盖 2–3 轮，**立刻**可以渲染；
 *   2. `rest`：若首段不足目标轮数，继续向前补足（同一游标链，不会重复也不会缺口）。
 *
 * 调用方拿到 first 就先上屏，rest 到达后原地替换（不闪 loading、不跳滚动位置）。
 */
export interface FirstScreenPage extends SessionTurnPage {
  /** 首段是否已满足目标轮数；false 时调用方应等待 rest */
  complete: boolean
  /** 继续补足剩余轮次（complete=true 时为 undefined） */
  rest?: () => Promise<SessionTurnPage>
}

export async function getSessionFirstScreen(
  sessionId: string,
  targetTurnCount: number,
  directory?: string,
  serverId?: string,
  options?: { project?: boolean; signal?: AbortSignal; timeoutMs?: number },
): Promise<FirstScreenPage> {
  // 第一段：极小页。只要「能立刻看到最近内容」，不强求凑满轮数。
  const first = await getSessionTurnPage(sessionId, targetTurnCount, undefined, directory, serverId, {
    ...options,
    pageLimit: FIRST_SCREEN_PAGE_LIMIT,
    maxPages: 1,
  })

  const firstTurnCount = first.messages.reduce((count, m) => count + (isUserApiMessage(m) ? 1 : 0), 0)
  if (firstTurnCount >= targetTurnCount || !first.nextCursor) {
    return { ...first, complete: true }
  }

  return {
    ...first,
    complete: false,
    rest: async () => {
      // 补齐是**后台行为**：逐小块向前补，凑满目标轮数即停。
      //
      // 除了不占满连接，更重要的是：大附件（实测有 1.3MB 的 inline 图片）只在
      // 真正翻到它所在的那一块时才付出代价。分块后即使某块很慢，用户也已经
      // 看到首段内容，其余块不受影响。
      //
      // 上限 RES5T_MAX_PAGES 防止「单轮几千条」时无限补：那种情况下多发几块
      // 也凑不满一轮，只会持续占用带宽，剩余内容应由用户上滑按需加载。
      const collected: ApiMessageWithParts[] = [...first.messages]
      let cursor = first.nextCursor
      let turns = first.messages.reduce((count, m) => count + (isUserApiMessage(m) ? 1 : 0), 0)
      let compactedAt = first.compactedAt
      let compaction = first.compaction
      let compactions = first.compactions ? [...first.compactions] : []
      let idle = first.idle
      const config: SessionConfigMarkers = { ...(first.config ?? {}) }
      let pages = 0

      /**
       * 补齐页的大小按密度自适应，并受**总条数预算**约束。
       *
       * 首屏那 12 条能看出「这个会话一轮有多少条消息」：普通聊天 2~4 条，
       * 工具密集的 30+ 条。
       *
       * 但有一种情况密度**根本测不出来**：首屏那 12 条全是助手消息/工具调用，
       * 一条用户消息都没有 —— 说明当前正处在一个超长轮次里。此时与其用默认
       * 密度一次取 22 条、连翻 4 页（4 次串行往返），不如按上限一次多取，
       * 把「补齐 3 轮」一次做完。
       *
       * 预算是总条数（不是页数）：不管密度怎么估，补齐最多再拉这么多条，
       * 避免在病态会话里持续占带宽。
       */
      const REST_BUDGET_MESSAGES = 240
      let restBudget = REST_BUDGET_MESSAGES

      const pickRestPageLimit = (): number => {
        const collectedUserCount = collected.reduce((count, m) => count + (isUserApiMessage(m) ? 1 : 0), 0)
        if (collectedUserCount < 2) {
          // 还看不到用户轮次 → 大概率在超长轮次里，按上限取
          return Math.min(HISTORY_PAGE_LIMIT_MAX, restBudget)
        }
        const density = collected.length / collectedUserCount
        return Math.min(estimateHistoryPageSize(density, Math.max(1, targetTurnCount - turns)), restBudget)
      }

      let restPageLimit = pickRestPageLimit()

      while (turns < targetTurnCount && cursor && pages < 4 && restBudget > 0) {
        const more = await getSessionTurnPage(sessionId, targetTurnCount - turns, cursor, directory, serverId, {
          ...options,
          pageLimit: restPageLimit,
          maxPages: 1,
        })
        pages += 1
        collected.unshift(...more.messages)
        turns += more.messages.reduce((count, m) => count + (isUserApiMessage(m) ? 1 : 0), 0)
        cursor = more.nextCursor
        restBudget -= more.messages.length
        // 样本变多了，重新估一次密度与页大小。
        restPageLimit = pickRestPageLimit()
        if (more.compactedAt != null && (compactedAt == null || more.compactedAt > compactedAt)) {
          compactedAt = more.compactedAt
        }
        if (more.compaction && (!compaction || more.compaction.at >= compaction.at)) {
          compaction = more.compaction
        }
        if (more.compactions?.length) {
          const byId = new Map(compactions.map(r => [r.id, r]))
          for (const r of more.compactions) byId.set(r.id, r)
          compactions = [...byId.values()].sort((a, b) => a.at - b.at)
        }
        if (more.idle && (!idle || more.idle.at >= idle.at)) idle = more.idle
        const mModel = more.config?.model
        if (mModel && (!config.model || mModel.at >= config.model.at)) {
          config.model = { providerID: mModel.providerID, modelID: mModel.modelID, at: mModel.at }
        }
        const mAgent = more.config?.agent
        if (mAgent && (!config.agent || mAgent.at >= config.agent.at)) {
          config.agent = { agent: mAgent.agent, at: mAgent.at }
        }
        if (more.messages.length === 0) break
      }

      return {
        messages: collected,
        nextCursor: cursor,
        hasMore: cursor != null,
        compactedAt,
        compaction,
        compactions,
        ...(idle ? { idle } : {}),
        config,
      }
    },
  }
}

// ============================================
// Message Content Extraction
// ============================================

/**
 * 从消息中提取用户消息内容（文本+附件）。
 * 前端领域模型为 v2 content[]：文本在 content[]，附件在 info.attachments。
 */
export function extractUserMessageContent(message: Pick<Message, 'info' | 'content'>): RevertedMessage {
  const text = message.content
    .filter((c): c is TextContent => c.type === 'text' && !c.synthetic)
    .map(c => c.text)
    .join('\n')

  const attachments: Attachment[] =
    message.info.role === 'user' ? (message.info.attachments ?? []) : []

  return { text, attachments }
}

// ============================================
// Send Message
// ============================================

/**
 * 构建 file:// URL
 */
function toFileUrl(path: string): string {
  if (!path) return ''

  if (path.startsWith('file://')) {
    return path
  }

  if (path.startsWith('data:')) {
    return path
  }

  const normalized = path.replace(/\\/g, '/')
  if (/^[a-zA-Z]:/.test(normalized)) {
    return `file:///${normalized}`
  }
  if (normalized.startsWith('/')) {
    return `file://${normalized}`
  }
  return `file:///${normalized}`
}

/**
 * 构建发送消息所需的参数
 */
/** 把输入框文本+附件转换为 v2 prompt parts（发送与原生编辑共用）。 */
export function buildPromptParts(text: string, attachments: Attachment[]): NonNullable<PromptParams['parts']> {
  const parts: NonNullable<PromptParams['parts']> = []

  // 文本 part
  const textPart: TextPartInput = {
    type: 'text',
    text,
  }
  parts.push(textPart)

  // 附件 parts
  for (const attachment of attachments) {
    if (attachment.type === 'agent') {
      const agentPart: AgentPartInput = {
        type: 'agent',
        name: attachment.agentName || attachment.displayName,
        source: attachment.textRange
          ? {
              value: attachment.textRange.value,
              start: attachment.textRange.start,
              end: attachment.textRange.end,
            }
          : undefined,
      }
      parts.push(agentPart)
    } else {
      const fileUrl = toFileUrl(attachment.url || '')
      if (!fileUrl) {
        logger.warn('Skipping attachment with empty URL:', attachment)
        continue
      }

      const filePart: FilePartInput = {
        type: 'file',
        mime: attachment.mime || (attachment.type === 'folder' ? 'application/x-directory' : 'text/plain'),
        url: fileUrl,
        filename: attachment.displayName,
        source: attachment.textRange
          ? {
              text: {
                value: attachment.textRange.value,
                start: attachment.textRange.start,
                end: attachment.textRange.end,
              },
              type: 'file',
              path: attachment.relativePath || attachment.displayName,
            }
          : undefined,
      }
      parts.push(filePart)
    }
  }
  return parts
}

function buildPromptParams(params: SendMessageParams, _serverId?: string): PromptParams {
  const { sessionId, text, attachments, model, agent, variant, messageID, clientIntent } = params
  const parts = buildPromptParts(text, attachments)

  return {
    sessionID: sessionId,
    messageID,
    parts,
    model,
    agent,
    variant,
    ...(clientIntent ? { clientIntent } : {}),
  }
}

/**
 * 判断这次发送是否真的需要 switchAgent / switchModel（同步、绝不发请求）。
 *
 * v2 的 agent 与 model 是会话级状态，只要上次发送已经设过、且期间没有别处改动，
 * 就不必每轮都重新 switch。省掉这两次往返对本地几乎无感，但经隧道连远程主机时
 * 每次约 1.1s —— 这是「点发送后要停两三秒才出字」的主要来源之一。
 *
 * 关键：这里**只能读缓存，不能 await 拉取**。发送路径上多一次串行往返，就等于
 * 把延迟又加回去；宁可缓存未命中时照常 switch（多一次并行请求），也不阻塞。
 */
function resolveSwitchSkips(
  serverId: string,
  sessionId: string,
  directory: string | undefined,
  agent: string | undefined,
  model: { providerID: string; modelID: string } | undefined,
  variant: string | undefined,
): { skipAgentSwitch: boolean; skipModelSwitch: boolean } {
  const cached = peekSessionCache(sessionId, directory, serverId)
  if (!cached) {
    // 未命中：保守地照常切换，正确性优先
    return { skipAgentSwitch: false, skipModelSwitch: false }
  }
  const currentModel = cached.model as
    | { providerID?: string; id?: string; modelID?: string; variant?: string }
    | undefined
  const sameAgent = !agent || !cached.agent || cached.agent === agent
  const sameModel =
    !model ||
    !currentModel?.providerID ||
    (currentModel.providerID === model.providerID &&
      (currentModel.id ?? currentModel.modelID) === model.modelID &&
      (variant ?? '') === (currentModel.variant ?? ''))
  return { skipAgentSwitch: sameAgent, skipModelSwitch: sameModel }
}

/**
 * 发送成功后回填「这轮用的 agent/model」到会话元数据缓存。
 *
 * 只是缓存写，不发请求；缓存里没有该会话时跳过（不凭空造一条假元数据）。
 */
function rememberSessionAgentModel(
  serverId: string,
  sessionId: string,
  directory: string | undefined,
  agent: string | undefined,
  model: { providerID: string; modelID: string } | undefined,
  variant: string | undefined,
): void {
  const cached = peekSessionCache(sessionId, directory, serverId)
  if (!cached) return
  // ttlCacheGet 返回的是缓存里的同一对象引用；直接改它等价于原地更新缓存。
  // 这里只动 agent/model 两个字段，其它字段（title/directory/time）保持原样。
  cached.agent = agent ?? cached.agent
  if (model) {
    cached.model = { providerID: model.providerID, id: model.modelID, variant } as ApiSession['model']
  }
}

/**
 * 同步发送消息（等待完成）
 */
export async function sendMessage(params: SendMessageParams, serverId?: string): Promise<SendMessageResponse> {
  const target = resolveSessionTarget(params.sessionId, serverId)
  const built = buildPromptParams({ ...params, sessionId: target.sessionId }, target.serverId)
  const skips = resolveSwitchSkips(
    target.serverId,
    target.sessionId,
    params.directory,
    built.agent,
    built.model,
    built.variant,
  )
  await nativePrompt(target.serverId, {
    sessionID: target.sessionId,
    parts: built.parts as never,
    model: built.model ? { ...built.model, variant: built.variant } : undefined,
    variant: built.variant,
    agent: built.agent,
    messageID: built.messageID,
    delivery: params.delivery,
    ...(built.clientIntent ? { clientIntent: built.clientIntent } : {}),
    ...skips,
  })
  return { info: {} as SendMessageResponse['info'], parts: [] }
}

/**
 * 异步发送消息 — 立即返回，AI 响应通过 SSE 推送
 */
export async function sendMessageAsync(params: SendMessageParams, serverId?: string): Promise<void> {
  const target = resolveSessionTarget(params.sessionId, serverId)
  const built = buildPromptParams({ ...params, sessionId: target.sessionId }, target.serverId)
  const skips = resolveSwitchSkips(
    target.serverId,
    target.sessionId,
    params.directory,
    built.agent,
    built.model,
    built.variant,
  )
  await nativePrompt(target.serverId, {
    sessionID: target.sessionId,
    parts: built.parts as never,
    model: built.model ? { ...built.model, variant: built.variant } : undefined,
    variant: built.variant,
    agent: built.agent,
    messageID: built.messageID,
    delivery: params.delivery,
    ...(built.clientIntent ? { clientIntent: built.clientIntent } : {}),
    ...skips,
  })
  // 发送成功后把「这轮用的 agent/model」写回元数据缓存。
  //
  // 这样下一轮发送能直接命中缓存、跳过 switch（省 1–2 次往返）；否则缓存过期后
  // 每轮都要重新 switch，远程主机下每次白付一个往返。
  rememberSessionAgentModel(
    target.serverId,
    target.sessionId,
    params.directory,
    built.agent,
    built.model,
    built.variant,
  )
}
