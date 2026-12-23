/**
 * 回合级步骤分级投影。
 *
 * 将一个 user 回合内的所有 assistant 消息（含多步工具循环、后台子代理/命令唤醒后的多段执行）
 * 投影为单层可读时间线块：
 * - 消除旧版「过程壳 -> 工具组」的双层套娃；
 * - 保留过程说明（commentary）在主回复流中自然穿插；
 * - 连续纯读取、文件修改、子代理、报错步骤按语义分桶展示；
 * - 跨消息合并相邻同类分组（如连续几步只读不输出文字时合并成一个轻量摘要行）。
 */
import {
  isAbortedMessage,
  isVisibleReasoningContent,
  isVisibleTextContent,
  type AssistantMessageInfo,
  type Message,
  type ReasoningPart,
  type TextPart,
  type ToolPart,
} from '../../types/message'
import { isPinnedTodoContent } from './messageRenderLogic'
import { getEditToolFilePath, isMergeableEditTool, normalizeEditFilePath } from './parts/editToolMerging'
import { placeContentPart, type StepDetail } from './stepDetail'

export type ContextGroupItem =
  | {
      kind: 'reasoning'
      part: ReasoningPart
      messageId: string
      isStreaming: boolean
      defaultExpanded: boolean
    }
  | {
      kind: 'tool'
      part: ToolPart
      defaultExpanded?: boolean
    }
  | {
      kind: 'commentary'
      part: TextPart
      messageId: string
      isStreaming: boolean
    }

export type TurnStepBlock =
  | { kind: 'context-group'; key: string; items: ContextGroupItem[] }
  | { kind: 'read-group'; key: string; parts: ToolPart[] }
  | { kind: 'file-group'; key: string; fileKey: string; parts: ToolPart[]; defaultExpanded: boolean }
  | { kind: 'subagent'; key: string; part: ToolPart }
  | { kind: 'tool'; key: string; part: ToolPart; defaultExpanded?: boolean; elevated?: boolean }
  | {
      kind: 'reasoning'
      key: string
      part: ReasoningPart
      messageId: string
      isStreaming: boolean
      defaultExpanded: boolean
    }
  | { kind: 'commentary'; key: string; part: TextPart; messageId: string; isStreaming: boolean }
  | {
      kind: 'final-text'
      key: string
      part: TextPart
      message: Message
      isStreaming: boolean
      isLatestFinal: boolean
    }
  | {
      kind: 'error'
      key: string
      messageId: string
      error: NonNullable<AssistantMessageInfo['error']>
    }

export interface ProjectTurnStepsInput {
  assistants: Message[]
  stepDetail: StepDetail
  finalMessageIds: ReadonlySet<string>
  isTurnActive: boolean
  pendingInteractionToolIds?: ReadonlySet<string>
  /** 外层已渲染最终回答（如 ProcessShellNode），此处跳过 final-text 避免重复渲染 */
  excludeFinalText?: boolean
}

export interface ProjectTurnStepsResult {
  blocks: TurnStepBlock[]
  hasHiddenActivity: boolean
}

function getFinalVisibleTextIndices(
  message: Message,
  isFinalMsg: boolean,
  isLiveTailMsg: boolean,
): Set<number> {
  const result = new Set<number>()
  const content = message.content

  if (isFinalMsg) {
    // 与 splitProcessRenderItems 对齐：找「最后一段连续可见 text」
    let lastTextEnd = -1
    for (let i = content.length - 1; i >= 0; i--) {
      if (isVisibleTextContent(content[i])) {
        lastTextEnd = i
        break
      }
    }
    if (lastTextEnd < 0) return result
    result.add(lastTextEnd)
    for (let i = lastTextEnd - 1; i >= 0; i--) {
      const part = content[i]
      if (part.type !== 'text') break
      if (isVisibleTextContent(part)) result.add(i)
    }
    return result
  }

  if (isLiveTailMsg) {
    let lastToolIdx = -1
    for (let i = content.length - 1; i >= 0; i--) {
      if (content[i].type === 'tool') {
        lastToolIdx = i
        break
      }
    }
    for (let i = lastToolIdx + 1; i < content.length; i++) {
      if (isVisibleTextContent(content[i])) result.add(i)
    }
    return result
  }

  return result
}

function getEndedReasoningIds(message: Message, isTailMessage: boolean): Set<string> {
  const ended = new Set<string>()
  const content = message.content
  const messageLive = isTailMessage && !!message.isStreaming

  for (let i = 0; i < content.length; i++) {
    if (content[i].type !== 'reasoning') continue
    if (!messageLive) {
      ended.add(content[i].id)
      continue
    }
    for (let j = i + 1; j < content.length; j++) {
      const next = content[j]
      if (next.type === 'text' && !next.text.trim()) continue
      ended.add(content[i].id)
      break
    }
  }
  return ended
}

export function projectTurnSteps({
  assistants,
  stepDetail,
  finalMessageIds,
  isTurnActive,
  pendingInteractionToolIds,
  excludeFinalText = false,
}: ProjectTurnStepsInput): ProjectTurnStepsResult {
  const blocks: TurnStepBlock[] = []
  let hasHiddenActivity = false
  const tailMessage = assistants[assistants.length - 1]

  for (const message of assistants) {
    if (isAbortedMessage(message.info) && message.content.length === 0) continue

    const isTailMessage = message === tailMessage
    const isFinalMsg = finalMessageIds.has(message.info.id)
    const isLiveTailMsg = isTurnActive && isTailMessage
    const finalTextIndices = getFinalVisibleTextIndices(message, isFinalMsg, isLiveTailMsg)
    const endedReasoningIds = getEndedReasoningIds(message, isTailMessage)

    for (let i = 0; i < message.content.length; i++) {
      const part = message.content[i]
      if (part.type === 'text' && !isVisibleTextContent(part)) continue
      if (part.type === 'reasoning' && !isVisibleReasoningContent(part)) continue

      const isFinalIndex = part.type === 'text' && finalTextIndices.has(i)
      const decision = placeContentPart(part, stepDetail, {
        isCommentary: part.type === 'text' && !isFinalIndex,
        hasPendingInteraction: part.type === 'tool' && Boolean(pendingInteractionToolIds?.has(part.id)),
      })

      if (decision.bucket === 'hidden') {
        if (part.type !== 'tool' || !isPinnedTodoContent(part)) {
          hasHiddenActivity = true
        }
        continue
      }

      const key = `${message.info.id}:${part.id}`
      const lastBlock = blocks[blocks.length - 1]

      if (decision.bucket === 'context') {
        const item: ContextGroupItem =
          part.type === 'reasoning'
            ? {
                kind: 'reasoning',
                part,
                messageId: message.info.id,
                isStreaming: !!message.isStreaming && !endedReasoningIds.has(part.id),
                defaultExpanded: decision.defaultExpanded ?? false,
              }
            : part.type === 'tool'
              ? { kind: 'tool', part, defaultExpanded: decision.defaultExpanded }
              : {
                  kind: 'commentary',
                  part,
                  messageId: message.info.id,
                  isStreaming: !!message.isStreaming,
                }

        if (lastBlock?.kind === 'context-group') {
          lastBlock.items.push(item)
        } else {
          blocks.push({ kind: 'context-group', key, items: [item] })
        }
        continue
      }

      if (decision.bucket === 'read' && part.type === 'tool') {
        if (lastBlock?.kind === 'read-group') {
          lastBlock.parts.push(part)
        } else {
          blocks.push({ kind: 'read-group', key, parts: [part] })
        }
        continue
      }

      if (decision.bucket === 'file' && part.type === 'tool') {
        if (isMergeableEditTool(part)) {
          const defaultExpanded = decision.defaultExpanded ?? false
          const fileKey = normalizeEditFilePath(getEditToolFilePath(part))
          if (
            lastBlock?.kind === 'file-group' &&
            lastBlock.defaultExpanded === defaultExpanded &&
            lastBlock.fileKey === fileKey
          ) {
            lastBlock.parts.push(part)
          } else {
            blocks.push({ kind: 'file-group', key, fileKey, parts: [part], defaultExpanded })
          }
        } else {
          blocks.push({
            kind: 'tool',
            key,
            part,
            defaultExpanded: decision.defaultExpanded,
            elevated: decision.elevated,
          })
        }
        continue
      }

      if (decision.bucket === 'subagent' && part.type === 'tool') {
        blocks.push({ kind: 'subagent', key, part })
        continue
      }

      if (part.type === 'tool') {
        blocks.push({
          kind: 'tool',
          key,
          part,
          defaultExpanded: decision.defaultExpanded,
          elevated: decision.elevated,
        })
        continue
      }

      if (part.type === 'reasoning') {
        blocks.push({
          kind: 'reasoning',
          key,
          part,
          messageId: message.info.id,
          isStreaming: !!message.isStreaming && !endedReasoningIds.has(part.id),
          defaultExpanded: decision.defaultExpanded ?? false,
        })
        continue
      }

      if (isFinalIndex) {
        if (excludeFinalText) continue
        blocks.push({
          kind: 'final-text',
          key,
          part,
          message,
          isStreaming: !!message.isStreaming,
          isLatestFinal: false,
        })
      } else {
        blocks.push({
          kind: 'commentary',
          key,
          part,
          messageId: message.info.id,
          isStreaming: !!message.isStreaming,
        })
      }
    }

    const messageError = (message.info as AssistantMessageInfo).error
    if (messageError && !isAbortedMessage(message.info)) {
      blocks.push({
        kind: 'error',
        key: `${message.info.id}:error`,
        messageId: message.info.id,
        error: messageError,
      })
    }
  }

  if (!isTurnActive) {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const block = blocks[i]
      if (block.kind === 'final-text') {
        block.isLatestFinal = true
        break
      }
    }
  }

  return { blocks, hasHiddenActivity }
}
