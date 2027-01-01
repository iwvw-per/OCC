// ============================================
// 触发型消息归类（Agent / 系统代发的指令与通知）
// ============================================
//
// 目标模式续跑、自动化任务、后台任务完成回执都会在消息流里产生一条
// 「触发消息」。它不是人类输入，但会开启一个新的处理块（Turn），并且需要
// 在界面上可见：
//   - 目标 / 自动化 / Agent 代发指令：显示在用户侧（带来源徽章）；
//   - 后台任务完成回执：显示为系统通知条（非右对齐气泡）。
//
// 这里只做纯分类，不依赖具体 harness 的适配层，方便 mcode 适配器、
// OpenCode v2 适配器、客户端轮次摘要与单测共用同一套口径。

import type { MessageTriggerKind, MessageTriggerPlacement } from '../../types/message'

export interface TriggerMeta {
  kind: MessageTriggerKind
  placement: MessageTriggerPlacement
  /** 界面徽章短标签（如「目标模式」「后台任务」） */
  label: string
  /** 通知条 / 消息标题（命令、任务名或目标摘要） */
  title?: string
}

const SOURCE_META: Record<string, Omit<TriggerMeta, 'title'>> = {
  'thread-goal': { kind: 'goal', placement: 'user', label: '目标模式' },
  goal: { kind: 'goal', placement: 'user', label: '目标模式' },
  'background-task': { kind: 'background-task', placement: 'notice', label: '后台任务' },
  shell: { kind: 'background-task', placement: 'notice', label: '后台任务' },
  subagent: { kind: 'background-task', placement: 'notice', label: '子代理' },
  cron: { kind: 'automation', placement: 'user', label: '自动化任务' },
  automation: { kind: 'automation', placement: 'user', label: '自动化任务' },
  task: { kind: 'automation', placement: 'user', label: '后台任务' },
  team: { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  'team-engine': { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  questionnaire: { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  communication: { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  'turn-continuation': { kind: 'agent', placement: 'user', label: '续跑' },
  'conversation-mutation': { kind: 'agent', placement: 'user', label: 'Agent 代发' },
}

/** 该来源是否属于「触发型消息」；返回 null 表示不是。 */
export function classifyTriggerSource(source: string | undefined | null): TriggerMeta | null {
  const raw = (source ?? '').trim()
  if (!raw) return null
  const key = raw.toLowerCase()
  const direct = SOURCE_META[key]
  if (direct) return { ...direct }
  if (key.startsWith('channel:')) {
    // 渠道消息来自 IM 里的真实用户，不算系统触发（由 isHumanUserMessage 收口）
    return null
  }
  return null
}

/** 目标模式续跑文本里提取目标摘要（OpenCode 的 `<untrusted_objective>` 块）。 */
export function extractGoalObjective(text: string | undefined | null): string | undefined {
  if (!text) return undefined
  const match = text.match(/<untrusted_objective>\s*([\s\S]*?)\s*<\/untrusted_objective>/i)
  const objective = match?.[1]?.trim()
  if (!objective) return undefined
  return objective.length > 120 ? `${objective.slice(0, 120)}…` : objective
}

/** 从触发消息正文派生简短显示文本（目标续跑的长 prompt 不应整段塞进气泡）。 */
export function deriveTriggerDisplayText(input: {
  kind: MessageTriggerKind
  title?: string
  description?: string
  text?: string
}): string {
  const description = input.description?.trim()
  if (description) return description
  const title = input.title?.trim()
  if (title) return title
  if (input.kind === 'goal') {
    const objective = extractGoalObjective(input.text)
    if (objective) return `继续执行目标：${objective}`
    const firstLine = (input.text ?? '').trim().split(/\r?\n/).find(Boolean)
    if (firstLine) return firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine
    return '目标模式'
  }
  if (input.kind === 'background-task') {
    const raw = (input.text ?? '').trim()
    // OpenCode synthetic shell/subagent 通知是 XML 正文：提取可读标题而不是把 XML 当标题
    if (raw.startsWith('<shell')) {
      const command = /<shell\b[^>]*\bcommand="([^"]*)"/i.exec(raw)?.[1]?.trim()
      const state = /<shell\b[^>]*\bstate="([^"]*)"/i.exec(raw)?.[1]?.trim()
      if (command) return state ? `${command} · ${state}` : command
      if (state) return `后台任务 · ${state}`
    }
    if (raw.startsWith('<subagent')) {
      const state = /<subagent\b[^>]*\bstate="([^"]*)"/i.exec(raw)?.[1]?.trim()
      return state ? `子代理 · ${state}` : '子代理已完成'
    }
    const firstLine = raw.split(/\r?\n/).find(Boolean)
    if (firstLine) return firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine
    return '后台任务已完成'
  }
  const firstLine = (input.text ?? '').trim().split(/\r?\n/).find(Boolean)
  if (firstLine) return firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine
  return input.kind
}
