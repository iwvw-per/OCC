// ============================================
// 自动化任务(Automations)领域类型
// ============================================
//
// 对齐 OpenCode v2.4.x 的服务端契约:
//   /api/experimental/automation
// 时间字段(expires / nextDueAt / lastRunAt / time.*)在线上是 epoch 毫秒。

export type AutomationID = string

export type AutomationStatus = 'active' | 'paused' | 'done'

export type AutomationOutcome = 'fired' | 'late' | 'skipped' | 'disabled' | 'failed' | 'expired'

/** 触发方式:一次性 / 固定间隔 / cron / MCP 推送事件 */
export type AutomationTrigger =
  | { type: 'at'; at: string; tz?: string }
  | { type: 'every'; every: string; tz?: string }
  | { type: 'cron'; cron: string; tz?: string }
  | { type: 'event'; server: string; event: string; args?: Record<string, unknown> }

/** prompt 动作的投递目标:既有会话,或每次运行新建的子代理会话 */
export type AutomationTarget =
  | { session: string; subagent?: never }
  | { subagent: string; session?: never }

/** 服务端返回的动作(目标已解析) */
export type AutomationAction =
  | { type: 'prompt'; prompt: string; to: AutomationTarget }
  | { type: 'code'; code: string; args?: unknown }
  | { type: 'shell'; command: string }

/** 创建时提交的动作(目标可省略,缺省回到创建会话) */
export type AutomationActionInput =
  | { type: 'prompt'; prompt: string; to?: AutomationTarget }
  | { type: 'code'; code: string; args?: unknown }
  | { type: 'shell'; command: string }

export interface AutomationInfo {
  id: AutomationID
  name: string
  projectID: string
  sessionID?: string
  directory: string
  trigger: AutomationTrigger
  tz: string
  action: AutomationAction
  /** epoch 毫秒 */
  expires?: number
  status: AutomationStatus
  /** epoch 毫秒 */
  nextDueAt?: number
  runCount: number
  /** epoch 毫秒 */
  lastRunAt?: number
  lastOutcome?: AutomationOutcome
  lastOutput?: string
  state?: unknown
  time: { created: number; updated: number }
}

export interface AutomationCreateInput {
  /** 创建会话。shell / code 动作必需;prompt 缺省投递到该会话 */
  sessionID?: string
  /** 没有会话时用于确定运行目录 */
  directory?: string
  name: string
  trigger: AutomationTrigger
  action: AutomationActionInput
  /** 绝对时间、带 tz 的墙钟时间,或 "in 8 hours" */
  expires?: string
}

export interface AutomationListQuery {
  sessionID?: string
  directory?: string
}