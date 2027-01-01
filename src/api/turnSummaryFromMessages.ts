// ============================================
// 从规范化消息推导轮次摘要
// ============================================
//
// 首屏只需要「每轮用户提问 + 最终回复 + 过程统计」，过程正文留在服务端。
// OpenCode 由主机 Agent 直接投影；没有服务端投影的 harness（如 mcode）在
// 适配器拿到规范消息后，用这里的纯函数在客户端推导同一份摘要，再交给
// `adaptTurnSkeleton` 统一进入渲染链路。
//
// 这是分层读取的兜底层：消息本身始终是规范事实，摘要只是派生读模型。

import type { ApiMessageWithParts } from './types'
import { classifyTriggerSource, deriveTriggerDisplayText } from './conversation/trigger'

interface SkeletonTurnEntry {
  type: 'turn'
  id: string
  time: { created: number }
  user: {
    text: string
    files: Array<{ mime?: string; name?: string; source: { type: 'inline' } }>
    triggerKind?: string
    triggerLabel?: string
    triggerPlacement?: string
    triggerTitle?: string
    mcodeSource?: string
    turnId?: string
  }
  replies: Array<{ text: string; messageID?: string; ordinal: number }>
  stats: { reasoningCount: number; stepCount: number }
  durationMs?: number
  settled: boolean
  /** 该轮最后被中断（mcode aborted 等），骨架适配层据此补中断标记 */
  interrupted?: boolean
  backgroundJobs?: never[]
}

export interface BuiltTurnSummaries {
  /** 按时间升序的 turn 条目，可直接交给 adaptTurnSkeleton */
  entries: SkeletonTurnEntry[]
  /** 未定稿的最新轮（原始消息，不投影），由实时层消费 */
  tailMessages: ApiMessageWithParts[]
  tailTurnId?: string
}

function visibleText(message: ApiMessageWithParts): { text: string; ordinal: number } {
  let ordinal = 0
  let last: { text: string; ordinal: number } | null = null
  for (const part of message.parts) {
    if (part.type !== 'text') continue
    const text = typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''
    const synthetic = (part as { synthetic?: boolean }).synthetic === true
    if (!synthetic && text.trim()) last = { text, ordinal }
    ordinal += 1
  }
  return last ?? { text: '', ordinal: 0 }
}

function endsWithVisibleText(message: ApiMessageWithParts): boolean {
  for (let index = message.parts.length - 1; index >= 0; index -= 1) {
    const part = message.parts[index]
    if (!part) continue
    if (part.type === 'text') {
      const text = (part as { text?: string }).text ?? ''
      if (text.trim()) return true
      continue
    }
    if (part.type === 'reasoning') continue
    return false
  }
  return false
}

function finishOf(message: ApiMessageWithParts): string | undefined {
  const finish = (message.info as { finish?: unknown }).finish
  return typeof finish === 'string' && finish.trim() ? finish.trim() : undefined
}

function isAborted(message: ApiMessageWithParts): boolean {
  const error = (message.info as { error?: { name?: string; type?: string } }).error
  if (error?.name === 'MessageAbortedError' || error?.type === 'aborted') return true
  const finish = finishOf(message)?.toLowerCase()
  return finish === 'aborted' || finish === 'abort' || finish === 'interrupted' || finish === 'cancelled' || finish === 'canceled'
}

function isToolCallFinish(finish: string): boolean {
  const value = finish.toLowerCase()
  return value === 'tool-calls' || value === 'tooluse' || value === 'tool_calls'
}

function timeOf(message: ApiMessageWithParts): { created?: number; completed?: number } {
  const time = (message.info as { time?: { created?: number; completed?: number } }).time
  return {
    created: typeof time?.created === 'number' ? time.created : undefined,
    completed: typeof time?.completed === 'number' ? time.completed : undefined,
  }
}

function userFiles(message: ApiMessageWithParts): SkeletonTurnEntry['user']['files'] {
  const files: SkeletonTurnEntry['user']['files'] = []
  for (const part of message.parts) {
    if (part.type !== 'file') continue
    const file = part as { filename?: string; name?: string; mime?: string }
    const name = file.filename ?? file.name
    if (!name && !file.mime) continue
    files.push({ ...(file.mime ? { mime: file.mime } : {}), ...(name ? { name } : {}), source: { type: 'inline' } })
  }
  return files
}

/**
 * 把一页或几页规范消息（按时间升序）聚合成轮次摘要。
 *
 * 最新一轮若还没有终止 finish（工具循环中 / 刚开始生成），标记为未定稿并从
 * 摘要里剔除，同时把它的原始消息作为 `tailMessages` 返回，避免把半截快照
 * 当成历史；后续 SSE delta 可以安全地落在原始消息上。
 */
function triggerFieldsOf(message: ApiMessageWithParts): {
  triggerKind?: string
  triggerLabel?: string
  triggerPlacement?: string
  triggerTitle?: string
  mcodeSource?: string
  turnId?: string
} {
  const info = message.info as Record<string, unknown>
  const strField = (key: string) => {
    const value = info[key]
    return typeof value === 'string' && value.trim() ? value : undefined
  }
  return {
    triggerKind: strField('triggerKind'),
    triggerLabel: strField('triggerLabel'),
    triggerPlacement: strField('triggerPlacement'),
    triggerTitle: strField('triggerTitle'),
    mcodeSource: strField('mcodeSource'),
    turnId: strField('turnId'),
  }
}

function makeContinuationBoundary(assistant: ApiMessageWithParts): ApiMessageWithParts {
  const learned = triggerFieldsOf(assistant)
  const meta = classifyTriggerSource(learned.mcodeSource)
  const kind = meta?.kind ?? 'system'
  const placement = meta?.placement ?? 'notice'
  const label = meta?.label ?? '续跑'
  const title =
    kind === 'goal'
      ? '目标模式续跑'
      : deriveTriggerDisplayText({ kind, text: (assistant.info as { text?: string }).text ?? '' })
  const info = assistant.info as { sessionID: string; time?: { created?: number } }
  return {
    info: {
      id: `${assistant.info.id}-continuation`,
      sessionID: info.sessionID,
      role: 'user',
      time: { created: info.time?.created ?? 0 },
      agent: '',
      model: { providerID: '', modelID: '' },
      triggerKind: kind,
      triggerLabel: label,
      triggerPlacement: placement,
      triggerTitle: title,
      ...(learned.mcodeSource ? { mcodeSource: learned.mcodeSource } : {}),
      ...(learned.turnId ? { turnId: learned.turnId } : {}),
    } as never,
    parts: [],
  }
}

export function buildTurnSummariesFromMessages(messages: ApiMessageWithParts[]): BuiltTurnSummaries {
  const groups: Array<{ user: ApiMessageWithParts; assistants: ApiMessageWithParts[]; turnId?: string; startIndex: number }> = []
  let current: (typeof groups)[number] | null = null
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    const role = message.info.role
    const learned = triggerFieldsOf(message)
    // 人类提问与触发型消息（目标模式续跑、自动化、后台回执）都开启新轮次。
    if (role === 'user' || learned.triggerKind) {
      current = { user: message, assistants: [], turnId: learned.turnId, startIndex: index }
      groups.push(current)
      continue
    }
    if (role !== 'assistant') continue
    if (!current) {
      // 无前置 user 的助手：合成续跑边界，避免整段历史被丢弃。
      const boundary = makeContinuationBoundary(message)
      current = { user: boundary, assistants: [message], turnId: learned.turnId, startIndex: index }
      groups.push(current)
      continue
    }
    // 后端轮次变化但中间没有可见 user 消息（mcode 隐藏续跑）：切出独立轮次。
    if (learned.turnId && current.turnId && learned.turnId !== current.turnId) {
      const boundary = makeContinuationBoundary(message)
      current = { user: boundary, assistants: [message], turnId: learned.turnId, startIndex: index }
      groups.push(current)
      continue
    }
    if (learned.turnId && !current.turnId) current.turnId = learned.turnId
    current.assistants.push(message)
  }

  const entries: SkeletonTurnEntry[] = []
  let tailMessages: ApiMessageWithParts[] = []
  let tailTurnId: string | undefined

  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]
    if (!group) continue
    const { user, assistants } = group
    const userId = user.info.id
    const created = timeOf(user).created ?? timeOf(assistants[0] ?? user).created ?? 0
    const isLastGroup = groupIndex === groups.length - 1
    const lastAssistant = assistants[assistants.length - 1]
    const lastFinish = lastAssistant ? finishOf(lastAssistant) : undefined
    const isUnsettled =
      isLastGroup &&
      (assistants.length === 0 || lastFinish === undefined || isToolCallFinish(lastFinish))

    let reasoningCount = 0
    let stepCount = 0
    let completed = 0
    for (const assistant of assistants) {
      for (const part of assistant.parts) {
        if (part.type === 'reasoning') reasoningCount += 1
        else if (part.type === 'tool') stepCount += 1
      }
      const time = timeOf(assistant)
      const end = time.completed ?? time.created ?? 0
      if (end > completed) completed = end
    }

    const interrupted = assistants.some(isAborted)
    const finishMessages = assistants.filter(message => {
      const finish = finishOf(message)
      return finish === 'stop' || finish === 'length'
    })
    let selected: ApiMessageWithParts[]
    if (finishMessages.length > 0) {
      selected = finishMessages
    } else if (interrupted) {
      // 中断轮没有正常 stop 时，取最后一条以正文收尾的消息作为已写出的回答，
      // 与 chatPageModel 的中断分支保持一致，避免部分回答被吞进过程块。
      const last = assistants.findLastIndex(message => endsWithVisibleText(message))
      selected = last >= 0 ? [assistants[last]!] : []
    } else {
      const candidates = assistants.filter(
        message => finishOf(message) === undefined && endsWithVisibleText(message),
      )
      selected = candidates.length > 0
        ? candidates
        : assistants.filter(message => {
            const finish = finishOf(message)
            if (finish !== undefined && finish !== 'stop' && finish !== 'length') return false
            return endsWithVisibleText(message)
          })
    }
    const replies = selected
      .map(message => ({ message, visible: visibleText(message) }))
      .filter(({ visible }) => visible.text.trim().length > 0)
      .map(({ message, visible }) => ({
        text: visible.text,
        messageID: message.info.id,
        ordinal: visible.ordinal,
      }))

    const userTriggerFields = triggerFieldsOf(user)
    const entry: SkeletonTurnEntry = {
      type: 'turn',
      id: userId,
      time: { created },
      user: {
        text: user.parts
          .filter(part => part.type === 'text')
          .map(part => (part as { text?: string }).text ?? '')
          .filter(text => text.trim())
          .join('\n'),
        files: userFiles(user),
        ...(userTriggerFields.triggerKind ? { triggerKind: userTriggerFields.triggerKind } : {}),
        ...(userTriggerFields.triggerLabel ? { triggerLabel: userTriggerFields.triggerLabel } : {}),
        ...(userTriggerFields.triggerPlacement ? { triggerPlacement: userTriggerFields.triggerPlacement } : {}),
        ...(userTriggerFields.triggerTitle ? { triggerTitle: userTriggerFields.triggerTitle } : {}),
        ...(userTriggerFields.mcodeSource ? { mcodeSource: userTriggerFields.mcodeSource } : {}),
        ...(userTriggerFields.turnId ? { turnId: userTriggerFields.turnId } : {}),
      },
      replies,
      stats: { reasoningCount, stepCount },
      ...(completed > created ? { durationMs: completed - created } : {}),
      settled: !isUnsettled,
      ...(interrupted ? { interrupted: true } : {}),
    }
    entries.push(entry)

    if (isUnsettled) {
      tailTurnId = userId
      const start = group.startIndex
      tailMessages =
        messages[start]?.info.id === user.info.id
          ? messages.slice(start)
          : [user, ...assistants]
    }
  }

  return { entries, tailMessages, ...(tailTurnId ? { tailTurnId } : {}) }
}
