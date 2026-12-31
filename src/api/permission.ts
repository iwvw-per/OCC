// ============================================
// Permission & Question API Functions
// 权限：permission.* 原生接口；提问：v2 的 Form 体系
// ============================================

import { nativeListPermissions } from './v2NativeAgent'
import { getHarness } from './harness/registry'
import { resolveSessionTarget, splitSessionKey } from '../utils/sessionKey'
import { directoryCacheKey } from '../utils/directoryUtils'
import { serverStore } from '../store/serverStore'
import { microCache, invalidateMicroCache } from '../utils/microCache'
import type {
  ApiPermissionRequest,
  PermissionReply,
  ApiQuestionRequest,
  QuestionAnswer,
} from './types'
import type {
  HarnessPermissionPolicy,
  HarnessPermissionRule,
  HarnessPermissionRuleInput,
} from './harness/types'

/**
 * 待处理列表的缓存有效期。
 *
 * 取 1.5s：只吸收「同一次交互引发的重复拉取」（实测同一会话打开时 permission /
 * question 各被拉 4 次），又不至于让用户看不到刚弹出的审批 —— SSE 推送仍是
 * 实时通道，这里的缓存只影响「主动轮询式」的兜底拉取。
 */
const PENDING_TTL_MS = 1500

/**
 * 全局待处理请求的合并键。
 * 目录用与传输格式无关的目录键，避免 pathMode 切换让同一目录算出两个 key。
 */
function pendingScopeKey(kind: 'permission' | 'question', directory?: string, serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  /**
   * 权限与问题的目录语义不同,key 不能一刀切:
   *   - `permission.request.list` 是**全局**接口(`nativeListPermissions` 不接受
   *     directory,见 useGlobalEvents.ts 的 fetchActiveScopeData 注释)。key 若含
   *     directory,同一份全局结果会被不同 directory 的调用方各拉一次、各缓存一份;
   *     回复时按各自的 directory 失效还会打不中 —— 已答的授权弹窗因此复活。
   *   - `form.list` 确实按 `location.directory` 查询,必须保留 directory,
   *     否则不同目录的待答表单会互相串味。
   */
  const scope = kind === 'permission' ? '' : directoryCacheKey(directory)
  return `${kind}:${sid}:${scope}`
}

/** 回复/拒绝后让待处理列表立即失效，避免继续返回已处理的那条 */
function invalidatePending(kind: 'permission' | 'question', directory?: string, serverId?: string): void {
  invalidateMicroCache(pendingScopeKey(kind, directory, serverId))
}

// ============================================
// Permission API
// ============================================

/**
 * 获取待处理的权限请求列表
 *
 * 同一 (server, directory) 的并发调用共享一次网络请求：初始化、目录切换、
 * SSE 重连会各自触发一次全量拉取，不去重就会在同一帧发出多份相同请求。
 */
export async function getPendingPermissions(
  sessionId?: string,
  directory?: string,
  serverId?: string,
): Promise<ApiPermissionRequest[]> {
  // microCache 同时覆盖「并发」与「短时间内先后发生」两类重复：
  // 实测打开一个会话会分几批（挂载 / 目录变化 / SSE 重连）各拉一次，
  // singleFlight 只能合并同一批，跨批次仍会各走一次约 1.1s 的隧道往返。
  const permissions = await microCache(
    pendingScopeKey('permission', directory, serverId),
    async () => {
      const sid = serverId ?? serverStore.getActiveServerId()
      return nativeListPermissions(sid)
    },
    { ttlMs: PENDING_TTL_MS },
  )
  if (!sessionId) return permissions
  const target = resolveSessionTarget(sessionId, serverId)
  return permissions.filter((p: ApiPermissionRequest) => p.sessionID === target.sessionId)
}

/**
 * 回复权限请求
 */
export async function replyPermission(
  requestId: string,
  reply: PermissionReply,
  message?: string,
  directory?: string,
  sessionId?: string,
  serverId?: string,
): Promise<boolean> {
  if (!sessionId) return false
  const sid = serverId ?? serverStore.getActiveServerId()
  const target = resolveSessionTarget(sessionId, sid)
  await getHarness(sid).agent.replyPermission(sid, {
    requestId,
    reply,
    message,
    sessionID: target.sessionId,
  })
  invalidatePending('permission', directory, sid)
  return true
}

/**
 * 权限管理器（harness 级全局规则与权限模式）。
 * 规则存放在 harness 自身的数据目录（mcode 为 permission.json），因此同一 harness
 * 下已存在与后续新建的所有会话都会共享同一套权限策略。
 */
export async function getHarnessPermissionPolicy(
  serverId?: string,
  force = false,
): Promise<HarnessPermissionPolicy> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const capability = getHarness(sid).agent
  if (!capability.getPermissionPolicy) {
    throw new Error('Current harness does not support the permission manager')
  }
  return microCache(
    `permission-policy:${sid}`,
    () => capability.getPermissionPolicy!(sid),
    { ttlMs: force ? 0 : PENDING_TTL_MS },
  )
}

export async function setHarnessPermissionMode(serverId: string | undefined, mode: string): Promise<void> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const capability = getHarness(sid).agent
  if (!capability.setPermissionPolicyMode) {
    throw new Error('Current harness does not support permission modes')
  }
  await capability.setPermissionPolicyMode(sid, mode)
  invalidateMicroCache(`permission-policy:${sid}`)
}

export async function addHarnessPermissionRule(
  serverId: string | undefined,
  input: HarnessPermissionRuleInput,
): Promise<void> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const capability = getHarness(sid).agent
  if (!capability.addPermissionRule) {
    throw new Error('Current harness does not support permission rules')
  }
  await capability.addPermissionRule(sid, input)
  invalidateMicroCache(`permission-policy:${sid}`)
}

export async function removeHarnessPermissionRule(
  serverId: string | undefined,
  rule: HarnessPermissionRule,
): Promise<void> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const capability = getHarness(sid).agent
  if (!capability.removePermissionRule) {
    throw new Error('Current harness does not support permission rules')
  }
  await capability.removePermissionRule(sid, rule)
  invalidateMicroCache(`permission-policy:${sid}`)
}

// ============================================
// Question API
// ============================================

/**
 * 获取待处理的问题请求列表
 *
 * 与 getPendingPermissions 同样做同 key 在途合并。
 */
export async function getPendingQuestions(
  sessionId?: string,
  directory?: string,
  serverId?: string,
): Promise<ApiQuestionRequest[]> {
  const questions = await microCache(
    pendingScopeKey('question', directory, serverId),
    async () => {
      const resolvedServer = serverId ?? serverStore.getActiveServerId()
      return getHarness(resolvedServer).question.listPending(resolvedServer, { directory, sessionID: sessionId })
    },
    { ttlMs: PENDING_TTL_MS },
  )
  if (!sessionId) return questions as ApiQuestionRequest[]
  const target = resolveSessionTarget(sessionId, serverId)
  return (questions as ApiQuestionRequest[]).filter(q => q.sessionID === target.sessionId)
}

/**
 * 回复问题请求
 *
 * v2 用 Form 体系取代 question：sessionID + fields（form 字段的 key/type，由事件层
 * 内嵌在 request.questions 上）把 answers 映射回 { fieldKey: value } 再调 form.reply。
 */
export async function replyQuestion(
  requestId: string,
  answers: QuestionAnswer[],
  directory?: string,
  serverId?: string,
  sessionID?: string,
  fields: Array<{ key: string; type: string }> = [],
): Promise<boolean> {
  const resolvedServer = serverId ?? serverStore.getActiveServerId()
  // 只有「确属表单」的请求（questions 上带 fieldKey → fields 非空）才走 form.reply。
  // 没有 fieldKey 的请求映射后 fields 为空——若仍走 form.reply 会提交一个空 answer。
  if (fields.length > 0) {
    if (!sessionID) return false
    // SSE 事件给请求的 sessionID 是复合 key（serverId::ses_x），form.reply 要原始 id
    await getHarness(resolvedServer).question.reply(resolvedServer, {
      requestId,
      sessionID: splitSessionKey(sessionID).sessionId,
      answers,
      fields,
    })
    invalidatePending('question', directory, resolvedServer)
    return true
  }
  return false
}

/** 把 InlineQuestion 的逐题 answers（string[][]）映射回 form 的 { fieldKey: value }。 */
export function answersToFormAnswer(
  answers: QuestionAnswer[],
  fields: Array<{ key: string; type: string }>,
): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {}
  fields.forEach((field, idx) => {
    const values = answers[idx] ?? []
    switch (field.type) {
      case 'boolean':
        out[field.key] = values[0] === 'true'
        break
      case 'number':
      case 'integer':
        out[field.key] = values[0] !== undefined ? Number(values[0]) : ''
        break
      default:
        out[field.key] = field.type === 'multiselect' ? values : values[0] ?? ''
    }
  })
  return out
}

/**
 * 拒绝问题请求
 */
export async function rejectQuestion(
  requestId: string,
  directory?: string,
  serverId?: string,
  sessionID?: string,
  fields: Array<{ key: string; type: string }> = [],
): Promise<boolean> {
  const resolvedServer = serverId ?? serverStore.getActiveServerId()
  // 同 replyQuestion：只有表单请求（fields 非空）才 form.cancel。
  if (fields.length > 0) {
    if (!sessionID) return false
    await getHarness(resolvedServer).question.reject(resolvedServer, {
      requestId,
      sessionID: splitSessionKey(sessionID).sessionId,
      fields,
    })
    invalidatePending('question', directory, resolvedServer)
    return true
  }
  return false
}
