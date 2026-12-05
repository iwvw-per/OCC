// ============================================
// automationDraft — 自动化任务的「草稿 ↔ 服务端任务」转换
// ============================================
//
// 从承载页里抽出的纯逻辑,便于单测。服务端没有「更新」接口,编辑一条任务
// 只能是「按草稿新建一条 + 删除旧的」,因此草稿必须能完整还原触发方式与动作。

import type { AutomationActionInput, AutomationInfo, AutomationTrigger } from '../../types/domain/automation'

export type TriggerType = 'at' | 'every' | 'cron'
export type ActionType = 'prompt' | 'shell' | 'code'
export type EveryUnit = 'seconds' | 'minutes' | 'hours' | 'days'

export interface AutomationDraft {
  name: string
  triggerType: TriggerType
  /** datetime-local 的值 */
  at: string
  everyAmount: string
  everyUnit: EveryUnit
  cron: string
  actionType: ActionType
  prompt: string
  command: string
  code: string
  /** 非空表示在编辑既有任务(服务端无原地更新,保存=新建后删除旧任务) */
  editId: string | null
}

export const UNIT_MS: Record<EveryUnit, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
}

/** 服务端约束:prompt/shell 最短 1 分钟,code 最短 15 秒。 */
export const MIN_INTERVAL_MS = { prompt: 60_000, shell: 60_000, code: 15_000 } as const

export function emptyDraft(): AutomationDraft {
  return {
    name: '',
    triggerType: 'every',
    at: '',
    everyAmount: '1',
    everyUnit: 'hours',
    cron: '0 9 * * 1-5',
    actionType: 'prompt',
    prompt: '',
    command: '',
    code: '',
    editId: null,
  }
}

/** ISO/时间字符串 → datetime-local 需要的本地时间 `YYYY-MM-DDTHH:mm` */
export function toDatetimeLocal(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const EVERY_RE = /^(\d+(?:\.\d+)?)\s+(seconds?|minutes?|hours?|days?)$/i

const EVERY_UNIT_BY_SINGULAR: Record<string, EveryUnit> = {
  second: 'seconds',
  minute: 'minutes',
  hour: 'hours',
  day: 'days',
}

/** 解析服务端保存的间隔字符串(如 "90 seconds"、"1 hours") */
export function parseEvery(value: string): { amount: string; unit: EveryUnit } | null {
  const match = EVERY_RE.exec(value.trim())
  if (!match) return null
  const singular = match[2].toLowerCase().replace(/s$/, '')
  const unit = EVERY_UNIT_BY_SINGULAR[singular]
  if (!unit) return null
  return { amount: match[1], unit }
}

/**
 * 把服务端任务还原成编辑草稿。
 *
 * 返回 null 表示这条任务无法在页面里安全地重建:
 *   - event 触发只能由本地会话里的自动化工具创建/授权,HTTP 建不了;
 *   - prompt 指向 subagent 的,编辑器没有对应的目标选择器,重建会改语义。
 */
export function draftFromInfo(item: AutomationInfo): AutomationDraft | null {
  const trigger = item.trigger
  if (trigger.type === 'event') return null
  if (item.action.type === 'prompt' && item.action.to.subagent) return null

  const draft = emptyDraft()
  draft.editId = item.id
  draft.name = item.name

  if (trigger.type === 'at') {
    draft.triggerType = 'at'
    draft.at = toDatetimeLocal(trigger.at)
  } else if (trigger.type === 'every') {
    const parsed = parseEvery(trigger.every)
    if (!parsed) return null
    draft.triggerType = 'every'
    draft.everyAmount = parsed.amount
    draft.everyUnit = parsed.unit
  } else {
    draft.triggerType = 'cron'
    draft.cron = trigger.cron
  }

  const action = item.action
  draft.actionType = action.type
  if (action.type === 'prompt') draft.prompt = action.prompt
  else if (action.type === 'shell') draft.command = action.command
  else draft.code = action.code

  return draft
}

/** 这条任务在页面里可编辑(见 draftFromInfo 的排除项)。 */
export function canEdit(item: AutomationInfo): boolean {
  return draftFromInfo(item) !== null
}

/** 编辑时应预选的目标会话(prompt 的投递目标 → 任务创建会话)。 */
export function targetSessionOf(item: AutomationInfo): string | null {
  if (item.action.type === 'prompt' && item.action.to.session) return item.action.to.session
  return item.sessionID ?? null
}

export function buildTrigger(draft: AutomationDraft): AutomationTrigger {
  if (draft.triggerType === 'at') {
    return { type: 'at', at: new Date(draft.at).toISOString() }
  }
  if (draft.triggerType === 'every') {
    return { type: 'every', every: `${draft.everyAmount.trim()} ${draft.everyUnit}` }
  }
  return { type: 'cron', cron: draft.cron.trim() }
}

export function buildAction(draft: AutomationDraft): AutomationActionInput | null {
  if (draft.actionType === 'prompt') {
    const prompt = draft.prompt.trim()
    return prompt ? { type: 'prompt', prompt } : null
  }
  if (draft.actionType === 'shell') {
    const command = draft.command.trim()
    return command ? { type: 'shell', command } : null
  }
  const code = draft.code.trim()
  return code ? { type: 'code', code } : null
}

export function validateDraft(draft: AutomationDraft, sessionId: string): string | null {
  if (!draft.name.trim()) return '请填写名称'
  if (!buildAction(draft)) return '请填写动作内容'
  if (!sessionId) return '请选择目标会话:自动化需要会话作为创建者与投递目标'

  if (draft.triggerType === 'at') {
    const at = new Date(draft.at).getTime()
    if (!Number.isFinite(at)) return '请选择执行时间'
    if (at <= Date.now()) return '执行时间必须在未来'
  }
  if (draft.triggerType === 'every') {
    const amount = Number(draft.everyAmount)
    if (!Number.isFinite(amount) || amount <= 0) return '间隔必须是正数'
    const ms = amount * UNIT_MS[draft.everyUnit]
    const min = MIN_INTERVAL_MS[draft.actionType]
    if (ms < min) return `间隔太短:${draft.actionType === 'code' ? '至少 15 秒' : '至少 1 分钟'}`
  }
  if (draft.triggerType === 'cron' && !draft.cron.trim()) return '请填写 cron 表达式'
  return null
}