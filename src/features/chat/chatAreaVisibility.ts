import type { Message, Content } from '../../types/message'
import {
  hasRenderableContent,
  isBackgroundTaskNotice,
  isHumanUserMessage,
  isTriggerMessage,
  isTurnBoundaryMessage,
  isVisibleReasoningContent,
  isVisibleTextContent,
} from '../../types/message'

function messageHasContent(message: Message): boolean {
  // mcode 非人类 user 消息若不携带可识别触发元数据，仍不进入对话流；
  // mcode 非人类 user 消息若不携带可识别触发元数据，仍不进入对话流；
  // 可识别触发（thread-goal/cron 等）作为独立处理块边界显示；后台任务回执
  // 只进后台任务面板，不在前台消息流里占位。
  if (message.info.role === 'user' && !isHumanUserMessage(message.info) && !isTriggerMessage(message.info)) return false
  if (isTriggerMessage(message.info)) return !isBackgroundTaskNotice(message.info)
  const hasRenderable = hasRenderableContent(message)
  /**
   * 有错误的助手消息始终可见（展示错误信息）。
   *
   * ⚠️ abort（用户主动停止）也算：服务端把「这一轮被中断」记成一条**内容为空**
   * 的 assistant 消息（`finish: 'error'`、`error.type = 'aborted'`）。旧规则
   * 「空 abort 不占信息流位置」会把它整条过滤掉，于是时间线只看到前面那些
   * `finish=tool-calls` 的过程消息 —— 无法区分「被用户打断」和「本来就没有
   * 回复的纯工具轮」，界面上两者都只剩一个折叠块，用户看不到任何中断说明。
   *
   * 现在让它进可见列表，由过程壳把「已中断」渲染在折叠块下方
   * （见 chatPageModel 的 `interrupted` 标记），不额外占一整行。
   */
  if (message.info.role === 'assistant' && 'error' in message.info && message.info.error) {
    return true
  }
  /**
   * 骨架轮：正文已被主机 Agent 剥掉，只剩「过程规模」。
   *
   * 这类轮次最常见的形态是**纯工具轮**或「说明一句后继续干活」——`content` 可能
   * 完全为空。若按普通消息的规则过滤掉，用户消息之后就是一片空白：既没有回复，
   * 也没有「已处理 N 步」的折叠块（实测 197 轮里 85 轮中招，页面上整段消失）。
   *
   * 所以只要有过程规模就让它可见，由过程壳承载 header 与展开入口。
   */
  if (message.info.role === 'assistant' && hasSkeletonProcessStats(message)) return true
  if (message.content.length === 0) {
    // 任何角色的空消息都不可见：没有内容可展示
    // content 到达后自动进入可见列表；abort 后永远不会有 content → 永远不可见
    return false
  }
  return hasRenderable
}

/** 骨架轮是否记录了过程规模（工具步数 / 思考段数） */
function hasSkeletonProcessStats(message: Message): boolean {
  const stats = message.compressedStats
  if (!stats) return false
  return stats.stepCount > 0 || stats.reasoningCount > 0
}

function isVisibleThinking(content: Content): boolean {
  return isVisibleReasoningContent(content)
}

function isVisibleText(content: Content): boolean {
  return isVisibleTextContent(content)
}

function endsWithTool(msg: Message): boolean {
  if (msg.info.role !== 'assistant' || msg.content.length === 0) return false
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const c = msg.content[i]
    // skip empty reasoning / empty text — they carry no visible content
    if (c.type === 'reasoning' && !isVisibleReasoningContent(c)) continue
    if (c.type === 'text' && !isVisibleTextContent(c)) continue
    return c.type === 'tool'
  }
  return false
}

function isToolOnlyFollowUp(msg: Message): boolean {
  if (msg.info.role !== 'assistant') return false
  let sawTool = false
  for (const c of msg.content) {
    if (isVisibleThinking(c) || isVisibleText(c)) return false
    if (c.type === 'tool') sawTool = true
  }
  return sawTool
}

function isMergeableTrailing(msg: Message): boolean {
  if (msg.info.role !== 'assistant') return false
  let sawTool = false
  let sawVisibleText = false
  for (const c of msg.content) {
    if (isVisibleThinking(c)) return false
    if (c.type === 'tool') {
      sawTool = true
      continue
    }
    if (isVisibleText(c)) {
      sawVisibleText = true
      continue
    }
  }
  return sawTool && sawVisibleText
}

export interface VisibleMessageEntry {
  message: Message
  sourceIds: string[]
}

export function getVisibleMessageForkTargetId(entry: VisibleMessageEntry): string {
  return entry.sourceIds[entry.sourceIds.length - 1] || entry.message.info.id
}

export function buildVisibleMessageEntries(messages: Message[]): VisibleMessageEntry[] {
  // 防御性去重：保证输入无重复 ID
  const seenIds = new Set<string>()
  const unique: Message[] = []
  for (const m of messages) {
    if (!seenIds.has(m.info.id)) {
      seenIds.add(m.info.id)
      unique.push(m)
    }
  }
  const filteredMessages = unique.filter(messageHasContent)
  const result: VisibleMessageEntry[] = []

  for (let i = 0; i < filteredMessages.length; i++) {
    const msg = filteredMessages[i]
    if (!endsWithTool(msg)) {
      result.push({ message: msg, sourceIds: [msg.info.id] })
      continue
    }

    const sourceIds = [msg.info.id]
    let j = i + 1

    while (j < filteredMessages.length) {
      const next = filteredMessages[j]
      // 触发消息 / 人类提问 / 不同后端轮次不得并入上一轮工具链（否则会跨处理块合并内容）
      if (
        isTurnBoundaryMessage(next.info) ||
        (msg.info.turnId && next.info.turnId && msg.info.turnId !== next.info.turnId)
      ) {
        break
      }
      if (isToolOnlyFollowUp(next)) {
        sourceIds.push(filteredMessages[j].info.id)
        j++
      } else if (isMergeableTrailing(filteredMessages[j])) {
        sourceIds.push(filteredMessages[j].info.id)
        j++
        // 如果该消息也以 tool 结尾（text 在 tool 前面，是中间说明不是结论），
        // 继续合并链；只有 text 在 tool 后面（真正收尾）才终止
        if (!endsWithTool(filteredMessages[j - 1])) break
      } else {
        break
      }
    }

    if (j === i + 1) {
      result.push({ message: msg, sourceIds })
    } else {
      const mergedMessages = filteredMessages.slice(i + 1, j)
      const tailContent = mergedMessages.flatMap(message => message.content)
      // 合并后如果任何源消息在 streaming，合并结果也应该是 streaming
      const anyStreaming = msg.isStreaming || mergedMessages.some(m => m.isStreaming)
      result.push({
        message: { ...msg, content: [...msg.content, ...tailContent], isStreaming: anyStreaming },
        sourceIds,
      })
      i = j - 1
    }
  }

  return result
}
