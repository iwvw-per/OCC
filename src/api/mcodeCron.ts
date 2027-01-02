// ============================================
// mcode Cron → OCC Automations 映射
// ============================================
//
// mcode 的自动化是 v2 cron definitions（prompt + session target），
// OCC 的 Automations 页面使用 AutomationInfo。这里负责双向映射。

import { mcodeRequest, mcodeApi } from './mcodeClient'
import { splitSessionKey } from '../utils/sessionKey'
import type {
  AutomationAction,
  AutomationCreateInput,
  AutomationInfo,
  AutomationListQuery,
  AutomationTrigger,
} from '../types/domain/automation'

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

const MCODE_CRON_AGENT = 'mavis'

export function everyToCronExpression(every: string): string | null {
  const match = /^(\d+(?:\.\d+)?)\s+(seconds?|minutes?|hours?|days?)$/i.exec(every.trim())
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) return null
  const unit = match[2].toLowerCase().replace(/s$/, '')
  if (unit === 'second') return null
  if (unit === 'minute') return amount <= 59 ? `*/${amount} * * * *` : null
  if (unit === 'hour') return amount <= 23 ? `0 */${amount} * * *` : null
  if (unit === 'day') return amount <= 31 ? `0 0 */${amount} * *` : null
  return null
}

export function buildMcodeCronCreateBody(input: AutomationCreateInput): Record<string, unknown> {
  if (input.action.type !== 'prompt') {
    throw new Error('MiniMax Code automations currently support prompt actions only')
  }
  let schedule: Record<string, unknown>
  if (input.trigger.type === 'cron') {
    if (!input.trigger.cron.trim()) throw new Error('cron expression is required')
    schedule = {
      kind: 'recurring',
      expression: input.trigger.cron.trim(),
      ...(input.trigger.tz ? { timezone: input.trigger.tz } : {}),
    }
  } else if (input.trigger.type === 'at') {
    const runAtMs = new Date(input.trigger.at).getTime()
    if (!Number.isFinite(runAtMs)) throw new Error('invalid one-shot trigger time')
    schedule = { kind: 'once', run_at_ms: runAtMs }
  } else if (input.trigger.type === 'every') {
    const expression = everyToCronExpression(input.trigger.every)
    if (!expression) {
      throw new Error('MiniMax Code automations require a cron expression (intervals must be whole minutes/hours/days)')
    }
    schedule = {
      kind: 'recurring',
      expression,
      ...(input.trigger.tz ? { timezone: input.trigger.tz } : {}),
    }
  } else {
    throw new Error('event-triggered automations are not supported by MiniMax Code')
  }
  const target = input.action.to
  const rawSession = target?.session ?? input.sessionID
  const sessionId = rawSession ? splitSessionKey(rawSession).sessionId : ''
  const sessionTarget = sessionId
    ? { mode: 'sessionId', session_id: sessionId }
    : { mode: 'new' }
  return {
    name: input.name,
    agent_name: MCODE_CRON_AGENT,
    schedule,
    prompt: input.action.prompt,
    enabled: true,
    session_target: sessionTarget,
    ...(input.directory ? { project: input.directory } : {}),
  }
}

export function adaptMcodeCronDefinition(raw: unknown): AutomationInfo | null {
  const def = rec(raw)
  const id = str(def.cronId) ?? str(def.cron_id) ?? ''
  if (!id) return null
  const schedule = rec(def.schedule)
  const kind = str(schedule.kind) ?? (schedule.run_at_ms !== undefined ? 'once' : 'recurring')
  const expression = str(schedule.expression) ?? ''
  const timezone = str(schedule.timezone) ?? ''
  const runAtMs = num(schedule.runAtMs) ?? num(schedule.run_at_ms)
  const trigger: AutomationTrigger =
    kind === 'once'
      ? { type: 'at', at: new Date(runAtMs ?? 0).toISOString(), ...(timezone ? { tz: timezone } : {}) }
      : { type: 'cron', cron: expression, ...(timezone ? { tz: timezone } : {}) }
  const sessionTarget = rec(def.sessionTarget ?? def.session_target)
  const targetSessionId = str(sessionTarget.sessionId) ?? str(sessionTarget.session_id)
  const agentName = str(def.agentName) ?? str(def.agent_name) ?? MCODE_CRON_AGENT
  const action: AutomationAction = {
    type: 'prompt',
    prompt: str(def.prompt) ?? '',
    to: targetSessionId ? { session: targetSessionId } : { subagent: agentName },
  }
  const enabled = def.enabled !== false
  const createdAt = num(def.createdAtMs) ?? num(def.created_at_ms) ?? 0
  const updatedAt = num(def.updatedAtMs) ?? num(def.updated_at_ms) ?? createdAt
  const nextRunAt = num(def.nextRunAtMs) ?? num(def.next_run_at_ms)
  const project = str(def.project) ?? ''
  return {
    id,
    name: str(def.name) ?? id,
    projectID: project,
    ...(targetSessionId ? { sessionID: targetSessionId } : {}),
    directory: project,
    trigger,
    tz: timezone,
    action,
    status: enabled ? 'active' : 'paused',
    ...(nextRunAt !== undefined ? { nextDueAt: nextRunAt } : {}),
    runCount: 0,
    time: { created: createdAt, updated: updatedAt },
  }
}

function extractDefinition(raw: unknown): Record<string, unknown> {
  const root = rec(raw)
  return rec(root.definition ?? root)
}

export async function listMcodeAutomations(
  serverId: string | undefined,
  query: AutomationListQuery = {},
): Promise<AutomationInfo[]> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi('/cron/definitions?limit=100'),
  )
  const definitions = list(res.definitions ?? res.items)
  return definitions
    .map(item => adaptMcodeCronDefinition(item))
    .filter((item): item is AutomationInfo => item !== null)
    .filter(item => {
      if (query.sessionID && item.sessionID && item.sessionID !== splitSessionKey(query.sessionID).sessionId) {
        return false
      }
      if (query.directory && item.directory && item.directory !== query.directory) return false
      return true
    })
}

export async function createMcodeAutomation(
  serverId: string | undefined,
  input: AutomationCreateInput,
): Promise<AutomationInfo> {
  const body = buildMcodeCronCreateBody(input)
  const res = await mcodeRequest<Record<string, unknown>>(serverId, mcodeApi('/cron/definitions'), {
    method: 'POST',
    body,
  })
  const adapted = adaptMcodeCronDefinition(extractDefinition(res))
  if (!adapted) throw new Error('Invalid cron definition response')
  return adapted
}

export async function setMcodeAutomationEnabled(
  serverId: string | undefined,
  id: string,
  enabled: boolean,
): Promise<AutomationInfo> {
  const res = await mcodeRequest<Record<string, unknown>>(
    serverId,
    mcodeApi(`/cron/definitions/${encodeURIComponent(id)}`),
    { method: 'PATCH', body: { enabled } },
  )
  const adapted = adaptMcodeCronDefinition(extractDefinition(res))
  if (!adapted) throw new Error('Invalid cron definition response')
  return adapted
}

export async function deleteMcodeAutomation(serverId: string | undefined, id: string): Promise<void> {
  await mcodeRequest(serverId, mcodeApi(`/cron/definitions/${encodeURIComponent(id)}`), {
    method: 'DELETE',
  })
}
