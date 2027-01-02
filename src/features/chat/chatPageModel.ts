import type { Message, ToolPart } from '../../types/message'
import {
  isAbortedMessage,
  isBackgroundTaskNotice,
  isTurnBoundaryMessage,
  isVisibleReasoningContent,
  isVisibleTextContent,
} from '../../types/message'
import { isToolCallsFinish, messageCompletedAt } from '../../store/messagePartMerge'
import { collectChangedFiles } from '../message/parts/changedFiles'
import type { ChangedFile } from '../message/parts/changedFiles'
import type { CompactionRow } from '../../types/api/message'

/**
 * 向上加载历史后，视口应该回到哪个 scrollTop。
 *
 * 语义：**原本贴在视口顶部的内容，加载完成后仍然贴在顶部**；更早的内容
 * 出现在它上方（视口之外）。用户视觉上就是「往上翻出了更多内容」。
 *
 * @param sessionBaselineScrollTop 这一轮向上浏览**首次**触发加载时的 scrollTop
 * @param sessionStartHeight       同一时刻的内容总高度
 * @param currentHeight            当前内容总高度
 *
 * 为什么用「首次」而不是每批重置：一次快速上滑常常触发多批加载
 * （到阈值批一次，继续滑再批一次）。若每批各自以当时的 scrollTop 为基线，
 * 误差会逐批累积 —— 实测一次上滑里内容高度涨了 6557px，而视口只被补了
 * 2363px，用户就被甩到了新内容的顶部。
 *
 * 为什么用高度差而不是「距底部距离」：prepend 的过渡态容器高度会**先塌缩
 * 再回升**（实测 13181 → 5483 → 13904），过渡期距底部距离完全失真。
 * 高度差只用「起始值 → 当前值」，单调且与塌缩无关。
 */
export function computePrependRestoreScrollTop(
  sessionBaselineScrollTop: number,
  sessionStartHeight: number,
  currentHeight: number,
): number {
  const grown = currentHeight - sessionStartHeight
  // 高度还没回升（塌缩阶段）时不补偿，避免把视口往回拖
  if (grown <= 0) return sessionBaselineScrollTop
  return sessionBaselineScrollTop + grown
}

export function buildTurnDurationMap(messages: Message[], visibleMessages: Message[]): Map<string, number> {
  const map = new Map<string, number>()
  const visibleAssistantIds = new Set(
    visibleMessages.filter(message => message.info.role === 'assistant').map(message => message.info.id),
  )

  let currentUserCreated: number | null = null
  let currentVisibleAssistantId: string | null = null
  let currentLastCompleted: number | null = null

  const commitTurn = () => {
    if (currentUserCreated == null || currentVisibleAssistantId == null || currentLastCompleted == null) return
    map.set(currentVisibleAssistantId, currentLastCompleted - currentUserCreated)
  }

  let currentTurnId: string | undefined
  for (const message of messages) {
    if (isTurnBoundaryMessage(message.info)) {
      commitTurn()
      currentUserCreated = message.info.time?.created ?? null
      currentVisibleAssistantId = null
      currentLastCompleted = null
      currentTurnId = message.info.turnId
      continue
    }

    if (currentUserCreated == null || message.info.role !== 'assistant') continue
    // 后端轮次切换（如 mcode 隐藏续跑没有可见触发消息）同样切出独立回合计时
    if (message.info.turnId && currentTurnId && message.info.turnId !== currentTurnId) {
      commitTurn()
      currentUserCreated = message.info.time?.created ?? null
      currentVisibleAssistantId = null
      currentLastCompleted = null
      currentTurnId = message.info.turnId
    } else if (message.info.turnId && !currentTurnId) {
      currentTurnId = message.info.turnId
    }

    if (visibleAssistantIds.has(message.info.id)) {
      currentVisibleAssistantId = message.info.id
    }
    const completedAt = messageCompletedAt(message)
    if (completedAt != null) {
      currentLastCompleted = completedAt
    }
  }

  commitTurn()

  return map
}

/**
 * 每个用户回合里，最后一条可见 assistant 消息的 id 集合。
 * 用于「仅最新 Step」：中间 assistant 消息不显示 step 完成信息。
 */
export function buildTurnLatestAssistantIdSet(visibleMessages: Message[]): Set<string> {
  const latestIds = new Set<string>()
  let currentLatestAssistantId: string | null = null

  const commitTurn = () => {
    if (currentLatestAssistantId) latestIds.add(currentLatestAssistantId)
  }

  let currentTurnId: string | undefined
  for (const message of visibleMessages) {
    if (isTurnBoundaryMessage(message.info)) {
      commitTurn()
      currentLatestAssistantId = null
      currentTurnId = message.info.turnId
      continue
    }
    if (message.info.role === 'assistant') {
      if (message.info.turnId && currentTurnId && message.info.turnId !== currentTurnId) {
        commitTurn()
        currentLatestAssistantId = null
        currentTurnId = message.info.turnId
      } else if (message.info.turnId && !currentTurnId) {
        currentTurnId = message.info.turnId
      }
      currentLatestAssistantId = message.info.id
    }
  }

  commitTurn()
  return latestIds
}

/** 过程折叠：虚拟时间线上的一行 */
export type ProcessTimelineItem =
  | {
      kind: 'message'
      key: string
      message: Message
      /** 过程壳内消息的内容范围 */
      processContentScope?: 'process' | 'final' | 'inline'
    }
  | {
      kind: 'process-shell'
      key: string
      userMessageId: string | null
      startedAt?: number
      durationMs?: number
      isActive: boolean
      /**
       * 这一轮被中断（用户主动停止 / 服务端判定空闲中止）。
       *
       * 由轮内带 `error.name === 'MessageAbortedError'` 的 assistant 消息判定。
       * 实测两种形态都会出现（2026-11-01，笔电主机）：
       *   - 多步中断：末尾补一条**内容为空**的 assistant（`finish:'error'`）；
       *   - 单步中断：**就是那条正在跑的消息**被打上 error（它带 reasoning/text/tool，
       *     且 `finish` 为 undefined —— 服务端只发 step.failed，不发 step.ended）。
       *
       * 渲染层据此在折叠块下方写明中断 —— 否则界面上只剩一个折叠块，
       * 用户分不清「被打断了」和「本来就没有回复」。
       */
      interrupted?: boolean
      /** 壳内消息（不含壳外 final） */
      children: Array<{
        message: Message
        /**
         * 内容范围：
         * - `inline` / `process`：只渲染过程项（历史轮次的折叠视图）；
         * - `final`：只渲染正文 —— 最终回答那条消息自身也以工具调用收尾时用它，
         *   否则正文会被整个折进折叠块（实测整轮回答「消失」）；
         * - `all`：整条原样渲染 —— 最后一轮用它，服务端写什么就显示什么，
         *   不做「哪句是最终回复」的猜测。
         */
        processContentScope: 'process' | 'inline' | 'final' | 'all'
      }>
      /** 壳外最终回答（结束后才有）。多段执行时是**最后一条**结论。 */
      finalMessage?: Message
      /**
       * 壳外全部最终回答（按时间顺序）。
       *
       * 一个 user 轮可能包含多段执行：后台任务完成通知（`synthetic`）会把 agent
       * 唤醒继续跑，每段各有自己的 `finish=stop` 结论（实测见
       * `chatPageModel.multiStop.test.ts`）。只保留最后一条会让前一段的结论
       * 被折进壳里 —— 展开「已处理」时多出内容、收起后又消失。
       *
       * 缺省时调用方回退到 `finalMessage`（单段执行的常见情形）。
       */
      finalMessages?: Message[]
    }
  | {
      kind: 'turn-steps'
      key: string
      userMessageId: string | null
      assistants: Message[]
      finalMessageIds: string[]
      startedAt?: number
      durationMs?: number
      isActive: boolean
      interrupted?: boolean
    }
  | {
      /**
       * 「历史已压缩」分隔条。
       *
       * 它是压缩边界的**位置标记**,不是消息:压缩是历史事实,用户发出新消息后
       * 压缩点已不在末尾,但分隔条必须留在边界处,不能被清除。
       */
      kind: 'divider'
      key: string
    }
  | {
      /**
       * Compaction row (incl. running / failed).
       *
       * Rendered inline like opencode's GUI: running shows "compacting", completed
       * shows the "history compacted" divider, failed shows a persistent red error
       * card. Placed at the compaction's position in the flow (by time).
       */
      kind: 'compaction'
      key: string
      row: CompactionRow
      count?: number
    }

/** 两行是否可共享同一对象（VirtualRow 靠 item 引用短路） */
export function sameProcessTimelineItem(a: ProcessTimelineItem, b: ProcessTimelineItem): boolean {
  if (a === b) return true
  if (a.kind !== b.kind || a.key !== b.key) return false

  // 分隔条是单例行,同 key 即等价(内容只由 i18n 决定)
  if (a.kind === 'divider' && b.kind === 'divider') return true

  if (a.kind === 'compaction' && b.kind === 'compaction') {
    if (a.count !== b.count) return false
    return (
      a.row === b.row ||
      (a.row.id === b.row.id &&
        a.row.status === b.row.status &&
        a.row.error === b.row.error &&
        a.row.summaryChars === b.row.summaryChars &&
        a.row.at === b.row.at)
    )
  }

  if (a.kind === 'message' && b.kind === 'message') {
    return a.message === b.message && a.processContentScope === b.processContentScope
  }

  if (a.kind === 'process-shell' && b.kind === 'process-shell') {
    if (
      a.userMessageId !== b.userMessageId ||
      a.startedAt !== b.startedAt ||
      a.durationMs !== b.durationMs ||
      a.isActive !== b.isActive ||
      a.finalMessage !== b.finalMessage ||
      a.interrupted !== b.interrupted ||
      a.children.length !== b.children.length
    ) {
      return false
    }
    const leftFinals = a.finalMessages ?? (a.finalMessage ? [a.finalMessage] : [])
    const rightFinals = b.finalMessages ?? (b.finalMessage ? [b.finalMessage] : [])
    if (leftFinals.length !== rightFinals.length) return false
    for (let i = 0; i < leftFinals.length; i++) {
      if (leftFinals[i] !== rightFinals[i]) return false
    }
    for (let i = 0; i < a.children.length; i++) {
      const left = a.children[i]
      const right = b.children[i]
      if (left.message !== right.message || left.processContentScope !== right.processContentScope) {
        return false
      }
    }
    return true
  }

  if (a.kind === 'turn-steps' && b.kind === 'turn-steps') {
    if (
      a.userMessageId !== b.userMessageId ||
      a.startedAt !== b.startedAt ||
      a.durationMs !== b.durationMs ||
      a.isActive !== b.isActive ||
      a.interrupted !== b.interrupted ||
      a.assistants.length !== b.assistants.length ||
      a.finalMessageIds.length !== b.finalMessageIds.length
    ) {
      return false
    }
    for (let i = 0; i < a.finalMessageIds.length; i++) {
      if (a.finalMessageIds[i] !== b.finalMessageIds[i]) return false
    }
    for (let i = 0; i < a.assistants.length; i++) {
      if (a.assistants[i] !== b.assistants[i]) return false
    }
    return true
  }

  return false
}

/**
 * 流式时只脏最后一行：按 key 复用未变 timeline item，让 VirtualRow memo 命中历史行。
 * 数组本身若完全未变则复用 previous 数组引用。
 */
export function reuseProcessTimelineItems(
  previous: ProcessTimelineItem[] | undefined,
  next: ProcessTimelineItem[],
): ProcessTimelineItem[] {
  if (!previous || previous.length === 0) return next
  if (previous === next) return previous

  const prevByKey = new Map(previous.map(item => [item.key, item]))
  let allSame = previous.length === next.length
  const result = new Array<ProcessTimelineItem>(next.length)

  for (let i = 0; i < next.length; i++) {
    const item = next[i]
    const prev = prevByKey.get(item.key)
    if (prev && sameProcessTimelineItem(prev, item)) {
      result[i] = prev
      if (previous[i] !== prev) allSame = false
    } else {
      result[i] = item
      allSame = false
    }
  }

  return allSame ? previous : result
}

function isEffectiveAssistantMessage(message: Message): boolean {
  if (message.info.role !== 'assistant') return false
  // 流式中、或有任何内容、或有错误、或骨架带有统计信息，均视为有效助手消息
  if (message.isStreaming || messageCompletedAt(message) == null) return true
  if (message.content.length > 0) return true
  if ((message.info as { error?: unknown })?.error != null) return true
  if (
    message.isCompressed &&
    message.compressedStats &&
    (message.compressedStats.stepCount > 0 || message.compressedStats.reasoningCount > 0)
  ) {
    return true
  }

  return false
}

const HOUSEKEEPING_TOOL_NAMES = new Set(['timeline_tree', 'timeline_plan', 'timeline_report', 'todowrite'])

function isTimelineWrapUpNudge(message: Message): boolean {
  if (message.info.role !== 'assistant' || message.content.length === 0) return false
  if (!message.content.every(part => part.type === 'text' && part.synthetic === true)) return false
  const text = message.content.map(part => (part.type === 'text' ? part.text : '')).join('')
  return text.startsWith('Wrap-up check: task tree "')
}

function hasSubstantiveToolWork(messages: Message[], start: number, end: number): boolean {
  for (let index = start; index < end; index++) {
    for (const part of messages[index].content) {
      if (part.type === 'tool' && !HOUSEKEEPING_TOOL_NAMES.has(part.tool)) return true
    }
  }
  return false
}

function dropWrapUpNudgeFinals(assistants: Message[], finalIndexes: number[]): number[] {
  const markers: number[] = []
  for (let index = 0; index < assistants.length; index++) {
    if (isTimelineWrapUpNudge(assistants[index])) markers.push(index)
  }
  if (markers.length === 0) return finalIndexes
  // 收尾提醒之后若已有新的最终结论，提醒之前的旧结论就是被接续取代的中间说明，
  // 只保留提醒之后的结论；提醒后的回复若没有实质工具工作（纯收尾话术），则保留
  // 提醒前真正的最终回复，避免「任务树保留」之类的话术覆盖真实答案。
  const kept: number[] = []
  for (const finalIndex of finalIndexes) {
    let marker = -1
    for (const candidate of markers) {
      if (candidate >= finalIndex) break
      marker = candidate
    }
    if (marker < 0 || !finalIndexes.some(index => index < marker)) {
      kept.push(finalIndex)
      continue
    }
    if (hasSubstantiveToolWork(assistants, marker + 1, finalIndex)) kept.push(finalIndex)
  }
  // 提醒之后若保留了有实质推进的新结论，提醒前的旧结论已被接续取代；
  // 否则提醒后的只是「任务树保留」类收尾话术，不会进入 kept，旧结论保留。
  const lastMarker = markers[markers.length - 1] ?? -1
  const hasKeptAfterMarker = kept.some(index => index > lastMarker)
  return hasKeptAfterMarker ? kept.filter(index => index > lastMarker) : kept
}

/**
 * 这条消息是否以**可见正文**收尾（忽略空 text / 空 reasoning / 隐藏内容）。
 *
 * 用途：中断/失败轮里判断「模型是否已经写出了实质回答」。
 *
 * 服务端的语义很稳定（实测三台主机 308 轮 / 5861 条带 finish 的消息）：
 *   - `finish=tool-calls` 的消息**一定**以 tool 收尾（0 条反例）
 *   - 以正文收尾的消息，正文就是它那一段执行的结论
 *
 * 所以「末 part 是不是可见 text」等价于「这段正文有没有被后续工具调用打断」。
 */
function endsWithVisibleText(message: Message): boolean {
  for (let i = message.content.length - 1; i >= 0; i--) {
    const part = message.content[i]
    if (part.type === 'text') {
      if (isVisibleTextContent(part)) return true
      continue
    }
    if (part.type === 'reasoning') {
      if (isVisibleReasoningContent(part)) return false
      continue
    }
    // tool / 其他 part：打断了正文
    return false
  }

  return false
}

/**
 * 这条消息**本地**是否真的带有可折叠的过程项（reasoning / tool）。
 *
 * ⚠️ 与 `messageHasProcess` 的区别很关键：后者会把**骨架轮的 lightweight 统计**
 * 也算作「有过程」（因为它要承载折叠块 header 的「N 步 / N 段思考」）。
 *
 * 但骨架轮的消息 `content` 里通常**只有正文**——过程正文被主机剥掉，展开时
 * 才回拉。这种消息不该进壳：
 *   - 进壳（`process` 作用域）后壳内没有可画的过程项，只剩空壳；
 *   - 同时它又因为「已在 children 里」而被挤出壳外 → 正文彻底消失。
 *
 * 实测（2026-11-01，ARM 主机 ses_e754c2c25ffeR6bIwbgwgBmLQ6）：一轮 2 条 stop，
 * 第二条带 lightweight → 页面只显示第一条。
 */
function hasLocalProcessParts(message: Message): boolean {
  return message.content.some(part => {
    if (part.type === 'tool') return true
    if (part.type === 'reasoning') return isVisibleReasoningContent(part)
    return false
  })
}

function assistantHasLiveWork(message: Message): boolean {
  if (message.info.role !== 'assistant') return false
  if (messageCompletedAt(message) == null || message.isStreaming) return true
  return message.content.some(p => p.type === 'tool' && (p.state.status === 'running' || p.state.status === 'pending'))
}

function resolveTurnDurationMs(
  assistants: Message[],
  userStart: number | undefined,
  turnDurationMap: Map<string, number>,
): number | undefined {
  if (userStart == null) return undefined
  for (const m of [...assistants].reverse()) {
    const mapped = turnDurationMap.get(m.info.id)
    if (mapped != null && mapped > 0) return mapped
  }
  // 轮次骨架：过程已被剥掉，消息上只剩「用户创建 → 末条助手完成」的总时长。
  // 不读它，折叠块 header 就会显示「已处理 0ms」。
  for (const m of [...assistants].reverse()) {
    const skeleton = m.compressedStats?.durationMs
    if (skeleton != null && skeleton > 0) return skeleton
  }
  let latestEnd: number | undefined
  for (const m of assistants) {
    const completed = messageCompletedAt(m)
    if (completed != null && (latestEnd == null || completed > latestEnd)) latestEnd = completed
    for (const p of m.content) {
      if (p.type !== 'tool') continue
      const toolEnd = p.state.time?.end
      if (toolEnd != null && (latestEnd == null || toolEnd > latestEnd)) latestEnd = toolEnd
    }
  }
  if (latestEnd != null && latestEnd > userStart) return latestEnd - userStart
  return undefined
}

/**
 * 过程折叠时间线：按用户消息分组。
 *
 * 异步多发：
 * - 同一时刻只一个 Working，挂在最早仍 pending 的 user 回合
 * - 更晚空回合先只显示 user
 * - 后面回合 SSE live 一到，前面一律 Worked（不必等 completed / idle）
 * - 本轮 assistant 全 completed 且无 live → 永远 Worked，不因 session busy 重开
 *   （否则发送瞬间 streaming 先到、新 user 未入列，会把已 Worked 闪回 Working）
 *
 * isUserEntryReady：空壳等用户入场生长完成后再挂。
 */
export function buildProcessTimeline(
  visibleMessages: Message[],
  options: {
    turnDurationMap: Map<string, number>
    sessionIsStreaming: boolean
    /**
     * 服务端权威运行状态（`session.active`）。
     *
     * 与 `sessionIsStreaming` 互补：后者看本地消息是否在增长，刷新后的瞬间
     * 为 false（全是快照完成态）；这个值来自服务端，能立刻说明会话还在跑。
     * 缺省 false（历史存档、测试）。
     */
    serverRunning?: boolean
    messageHasProcess: (message: Message) => boolean
    messageHasFinal: (message: Message) => boolean
    /** 用户消息入场生长是否完成；缺省视为已完成（历史消息 / 测试） */
    isUserEntryReady?: (userMessageId: string) => boolean
    /** shell = 旧过程壳；layered = 按步骤分级单层展示（默认 shell，保证既有调用与测试语义不变） */
    mode?: 'shell' | 'layered'
  },
): ProcessTimelineItem[] {
  const {
    turnDurationMap,
    sessionIsStreaming,
    serverRunning = false,
    messageHasProcess,
    messageHasFinal,
    isUserEntryReady = () => true,
    mode = 'shell',
  } = options
  const items: ProcessTimelineItem[] = []

  type TurnBag = {
    user: Message | null
    assistants: Message[]
    /** 后端轮次标识（mcode turn_id）：续跑轮切换时用于切出独立处理块 */
    turnId?: string
  }

  const turns: TurnBag[] = []
  let current: TurnBag | null = null

  for (const message of visibleMessages) {
    // 人类提问与触发型消息（目标模式续跑 / 自动化 / 后台任务回执）都是新处理块边界。
    // 触发消息本身作为 turn.user 输出，后面的助手回复挂在它自己的折叠块里，
    // 不会再并进上一轮最终回答后面。
    if (isTurnBoundaryMessage(message.info)) {
      if (current) turns.push(current)
      current = { user: message, assistants: [], turnId: message.info.turnId }
      continue
    }
    // 后台任务回执不显示在前台、也不切分当前处理过程。
    if (isBackgroundTaskNotice(message.info)) continue
    if (message.info.role !== 'assistant') continue
    // 过滤完全没有任何有效内容/统计/错误的非流式空 assistant 消息，
    // 防止网络中转导致的幽灵空消息污染时间线并被装入过程壳
    if (!isEffectiveAssistantMessage(message)) continue
    const turnId = message.info.turnId
    if (!current) {
      // 无前置 user 的助手消息（例如新对话直接运行 /goal 或命令触发，以及页首历史续段）：
      // 归入无 user 回合，照常进入过程壳 / 分层步骤判定，避免丢失「处理中」与折叠块。
      current = { user: null, assistants: [message], turnId }
      continue
    }
    // 后端轮次发生变化但没有可见触发消息（mcode 隐藏续跑）：切出独立处理块，
    // 而不是把续跑回复附加在上一轮最终回答后面。后台任务唤醒的续跑属于同一
    // 处理过程，不另开折叠块。
    const isBackgroundContinuation =
      (message.info as { mcodeSource?: string }).mcodeSource === 'background-task' ||
      isBackgroundTaskNotice(message.info)
    if (turnId && current.turnId && turnId !== current.turnId && !isBackgroundContinuation) {
      turns.push(current)
      current = { user: null, assistants: [message], turnId }
      continue
    }
    if (isBackgroundContinuation && turnId && current.turnId && turnId !== current.turnId) {
      current.turnId = turnId
    }
    if (turnId && !current.turnId) current.turnId = turnId
    current.assistants.push(message)
  }
  if (current) turns.push(current)

  /**
   * 同轮里「骨架快照」与「完整消息」并存时的清理。
   *
   * 运行中的轮次可能先被骨架投影当成已定稿（步骤间隙的竞态窗口 / 状态查询滞后），
   * 骨架因此自带一份压缩快照（user + 合成回复 / `<uid>-reply`）；随后的尾轮补拉
   * 或实时流又送来同一轮的完整消息。两份并存会让：
   *   - header 的步数/思考数变成「快照 stats + 完整消息 parts」的双倍值；
   *   - 折叠块因快照的 `isCompressed` 判成 needsHydrate，展开时再回拉一次完整内容，
   *     回拉期间占位骨架条覆盖掉已经到手的实时内容（用户看到的一直「加载中」）。
   * 快照只是过期副本：同轮一旦有非快照的助手消息，就丢掉快照。
   */
  for (const turn of turns) {
    if (!turn.assistants.some(m => m.skeletonSnapshot)) continue
    if (!turn.assistants.some(m => !m.skeletonSnapshot)) continue
    turn.assistants = turn.assistants.filter(m => !m.skeletonSnapshot)
  }

  const turnKeyOf = (turn: TurnBag): string => turn.user?.info.id ?? turn.assistants[0]?.info.id ?? ''

  // 后缀预计算：laterHasAssistant / laterHasLive 原本每个回合都向后扫一遍，
  // 最坏 O(turns²)。这里从右往左一次扫出「该下标之后是否存在」的布尔后缀数组，
  // 查询降为 O(1)，整体回到 O(turns)。
  const suffixHasAssistant = new Array<boolean>(turns.length + 1)
  const suffixHasLive = new Array<boolean>(turns.length + 1)
  suffixHasAssistant[turns.length] = false
  suffixHasLive[turns.length] = false
  for (let i = turns.length - 1; i >= 0; i--) {
    const assistants = turns[i].assistants
    suffixHasAssistant[i] = suffixHasAssistant[i + 1] || assistants.length > 0
    suffixHasLive[i] = suffixHasLive[i + 1] || assistants.some(assistantHasLiveWork)
  }

  const laterHasAssistant = (fromIndex: number) => suffixHasAssistant[fromIndex + 1] === true

  /** 更晚回合是否已有 live 助手——SSE 挂 Working 的绝对条件 */
  const laterHasLive = (fromIndex: number) => suffixHasLive[fromIndex + 1] === true

  const isTurnSettled = (turn: TurnBag, index: number): boolean => {
    const assistants = turn.assistants
    // 后面 SSE live → 前面 Worked（须最先判断；前轮 completed 常晚到）
    if (laterHasLive(index)) return true
    if (assistants.some(assistantHasLiveWork)) return false
    /**
     * 末尾轮次以「要调工具」收尾 → 整轮还没结束。
     *
     * 工具循环里必然有空档：上一条助手消息已 completed（`finish` 是
     * `tool-calls`），下一步还没开始。此时 `assistantHasLiveWork` 全为 false。
     *
     * 判定结果现在只影响**状态标记**（最后一轮已经不再折叠，见下方
     * `isLastTurn` 分支），但仍要准 —— 否则换步间隙会把「Working」闪成
     * 「Worked」再闪回来。
     *
     * 必须叠 `sessionIsStreaming`：被中断/出错而停在 tool-calls 的历史轮次同样
     * 是这个 finish 值，那种轮次确实已经结束了。
     */
    if (sessionIsStreaming && index === turns.length - 1 && assistants.length > 0) {
      const last = assistants[assistants.length - 1]
      if (last.info.role === 'assistant' && isToolCallsFinish(last.info.finish)) return false
    }
    if (assistants.length === 0) {
      // 空回合：idle 结束；或后面已有 assistant（被跳过）
      return !sessionIsStreaming || laterHasAssistant(index)
    }
    /**
     * 末尾轮次 + 会话仍在运行 → 整轮还没结束。
     *
     * ⚠️ 为什么这一条必须**先于**下面的「全 completed 即锁定」判断：
     * 重新进入会话时，首屏消息来自历史快照（骨架或分页），它们全是 completed；
     * 而 agent 其实还在跑，实时 delta 还没到。此时若只看消息状态，这一轮会被
     * 判成「已结束」→ `turnIsActive` 为 false → 折叠块按「历史轮次」处理并
     * 收起，用户一进来就看不到正在生成的内容（实测反馈）。
     *
     * 三层判据，从严到宽：
     *   1. 该轮有 live 工作（`assistantHasLiveWork`）→ 已在上面返回 false
     *   2. `serverRunning`（服务端 `session.active` 权威）→ 一定还在跑
     *   3. 本地 `sessionIsStreaming` + 末条不是 `finish: 'stop'` → 大概率还在跑
     *
     * 第 2 条是权威来源：它由 SSE 的 session 状态与回前台的主动对齐提供，
     * 不依赖消息快照的新鲜度，能消除「快照到手、增量未到」的盲区。
     * 第 3 条是兜底：服务端状态可能因订阅缺失而拿不到（如子会话）。
     */
    if (index === turns.length - 1) {
      if (serverRunning) return false
      if (sessionIsStreaming) {
        const lastAssistant = assistants[assistants.length - 1]
        const lastFinish = (lastAssistant?.info as { finish?: string } | undefined)?.finish?.trim().toLowerCase() ?? ''
        const terminalFinish =
          lastFinish === 'stop' ||
          lastFinish === 'length' ||
          lastFinish === 'end_turn' ||
          lastFinish === 'endturn' ||
          lastFinish === 'completed' ||
          lastFinish === 'complete' ||
          lastFinish === 'stop_sequence' ||
          lastFinish === 'eos' ||
          lastFinish === 'error'
        // stop / length / error / aborted 表示模型已正常或明确终止，这一轮确实结束了
        if (!terminalFinish && !isAbortedMessage(lastAssistant.info)) return false
      }
    }
    // 全 completed 且无 live → 锁定 Worked。
    // 不要再用 sessionIsStreaming 重开：发送时 busy 常早于新 user 入列，会闪一下。
    // 工具循环间隙若下一助手还没到，会短暂 Worked；下一助手 live 后自然回到 Working。
    return assistants.every(m => messageCompletedAt(m) != null && !m.isStreaming)
  }

  const isTurnPending = (turn: TurnBag, index: number): boolean => {
    if (isTurnSettled(turn, index)) return false
    if (turn.assistants.length > 0) return true
    return turn.user != null && sessionIsStreaming && isUserEntryReady(turn.user.info.id)
  }

  // 唯一 Working：最早 pending 的回合
  let activeTurnKey: string | null = null
  for (let i = 0; i < turns.length; i++) {
    if (isTurnPending(turns[i], i)) {
      activeTurnKey = turnKeyOf(turns[i])
      break
    }
  }

  for (let turnIndex = 0; turnIndex < turns.length; turnIndex++) {
    const turn = turns[turnIndex]
    if (turn.user) {
      items.push({ kind: 'message', key: turn.user.info.id, message: turn.user })
    }

    const assistants = turn.assistants
    if (!turn.user && assistants.length === 0) continue

    const userId = turn.user?.info.id ?? null
    const turnKey = turnKeyOf(turn)

    /**
     * 最后一轮：**流式进行中**时原样输出，不做内容拆分。
     *
     * 这一轮的内容是「服务端此刻正在写的东西」，顺序与内容都是权威的。任何
     * 折叠/拆分的尝试都要靠猜「哪一段才是最终回复」，而猜错的代价很难看：
     *   - 把中间说明当最终回复 → 过程内容泄露到折叠块外（实测一轮 10 分 25 秒
     *     只露出「18 个测试全部通过。现在构建并部署 agent。」）；
     *   - 把真正的回复当过程吞掉 → 回复凭空消失。
     *
     * ⚠️ 但**轮次结束后**必须回到与历史轮次相同的拆分规则：用户要的是
     * 「提问 + 回复」，过程收进折叠块。若结束后仍把全部内容塞进壳里，
     * 收起折叠块时**整轮的回复会一起消失**，只剩一行「Worked for 34s」
     * ——实测「查看 @cloudflare/kumo@2.15.0 更新内容」那个会话就是这样：
     * 收起后 2.5KB 的回复内容全部不见。
     *
     * 两者的边界是「这一轮是否还在生成」：生成中不拆（避免猜错），
     * 生成结束就按最终回复拆分。
     */
    const isLastTurn = turnIndex === turns.length - 1

    /**
     * 最终回复 = 轮内 `finish === 'stop'` 的那条 assistant 的正文。
     *
     * ⚠️ 不能按「最后一条带 text 的消息」猜。
     *
     * 服务端在 `session.step.ended` 里给出 `finish`（`FinishReason`）：
     *   - `stop`        模型正常收尾 → 这条正文就是回答
     *   - `tool-calls`  还要继续调工具 → 这条正文只是过程说明
     *   - `length`      被输出长度截断 → 仍是回答，只是不完整（兜底用）
     *
     * 实测（2026-11-01，笔电主机 ses_e6cc8b786ffepHbTstQ3zvDJ7f）：用户在工作中
     * 点停止，那一轮最后一条是 `finish=tool-calls` 且带 41 字过程说明。旧判据
     * 只看「有没有 text」，于是把过程说明当最终回复挂到折叠块**外面** ——
     * 正是「打断后过程内容泄漏」的形态；刷新（走投影，服务端该轮没有回复）后
     * 那句话又消失，前后不一致。
     *
     * 判据分两层，缺一不可：
     *
     *   1. 轮内**有** `finish` → 只信 `finish`（`stop` → `length`）。
     *      `tool-calls` 一律是过程，即使带正文也不露到壳外。这条挡住的是
     *      「打断/中断后过程说明泄漏」：实测该轮最后一条是 `finish=tool-calls`
     *      且带 41 字过程说明，服务端最终形状里这一轮**没有回复**。
     *
     *   2. 轮内**完全没有** `finish` → 按位置兜底（最后一条带正文的）。
     *
     * 第 2 条是必需的，不是兼容性妥协：**轮次骨架**（历史快照主路径）合成的
     * 回复消息不带 `finish` —— 实测骨架响应里 `reply` 只有 `{text, messageID,
     * ordinal}`，没有 finish 字段（见 `api/turnSkeleton.ts` 的 raw.push）。
     * 若只认 `finish === 'stop'`，刷新后**所有历史轮次的回答都会消失**，
     * 只剩一行「已处理 N 步」。
     *
     * 两层用「轮内是否出现过 finish」来分，而不是逐条兜底：逐条兜底会让
     * 中断轮里那条 `tool-calls` 的过程说明被重新选中（实测复现）。
     */
    const finishOf = (message: Message) => (message.info as { finish?: string }).finish
    const normalizedFinishOf = (message: Message): string => {
      const raw = finishOf(message)
      return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    }
    /**
     * 服务端/适配层的「结论」finish。除标准 stop/length 外，兼容 mcode 等
     * 适配层可能透传的等价取值（completed / end_turn / stop_sequence / eos）。
     * 不做这一步时，只要末条回答的 finish 恰好是未归一化的等价取值，就会被
     * 当成过程说明收进折叠块 —— 表现为「已处理轮次回复消失」。
     */
    const isFinalFinish = (finish: string): boolean =>
      finish === 'stop' ||
      finish === 'length' ||
      finish === 'end_turn' ||
      finish === 'endturn' ||
      finish === 'completed' ||
      finish === 'complete' ||
      finish === 'stop_sequence' ||
      finish === 'stopsequence' ||
      finish === 'eos'
    const hasFinalText = (message: Message) => messageHasFinal(message)
    const turnHasFinish = assistants.some(m => normalizedFinishOf(m) !== '')
    /**
     * 这一轮是否被中断。
     *
     * 服务端在中断轮补一条带 `error.type = 'aborted'` 的 assistant（实测见
     * `chatPageModel.interruptView.test.ts` 与 `true-abort` 现场：中断时服务端
     * 发 `session.step.failed{error:{type:'aborted'}}`，刷新后的消息形状是
     * `finish:'error', error:'aborted'`）。
     *
     * 它是唯一能把「被用户打断」和「本来就没有回复的纯工具轮」区分开的信号：
     * 两者在内容上完全一样（都是若干 tool-calls + 没有 stop）。
     */
    const interrupted = assistants.some(m => isAbortedMessage(m.info))
    /**
     * 这一轮里**所有**「结论消息」的下标。
     *
     * ⚠️ 不能只取最后一个。后台任务完成通知（`synthetic`）会把一次「轮次」拆成
     * 两段执行，两段各有自己的结论：
     *
     * 服务端实测（2026-11-01，ARM 主机 ses_e6e0b3d23ffe7YEJI1DItkyUuv，下标 154~186）：
     *   154  user      继续
     *   …    26 条 finish=tool-calls（各带一句过程说明）
     *   179  assistant finish=stop  text(806)   "CI 还在运行，Release 需要约 13 分钟…"
     *   180  idle      succeeded                 ← 第一段结束
     *   181  synthetic <shell id="sh_19397e3f..." state="completed">  ← 后台任务完成通知
     *   182-184 assistant finish=tool-calls
     *   185  assistant finish=stop  text(1164)  "全部完成，且都已核实。v2.0.55 已发布…"
     *   186  idle      succeeded                 ← 第二段结束
     *
     * 前端只在遇到下一条 user 时切轮（下面的 TurnBag 累积），所以 182~185 被并进
     * 154 那一轮 —— 整轮出现**两个** `stop`。只取最后一个的后果：806 那句结论被
     * 当成过程项塞进折叠块，于是「展开已处理」时多出 806 字、「收起」后又只剩
     * 1164 字，页面上最终回答的内容随折叠状态变化（用户实测反馈）。
     *
     * 正确语义：**每个 stop 都是它那一段执行的结论**，都要露在折叠块外。
     */
    const finalIndexes: number[] = []
    if (interrupted) {
      /**
       * 中断/失败轮：判据要**叠加**，不能二选一。
       *
       * 一个轮次可能「先正常结束若干段，最后才被打断」——实测 ARM 主机
       * ses_e754c2c25ffeR6bIwbgwgBmLQ6（user msg_18ab3d621001NF…）：
       *
       *   [47] finish=stop  text(90)   "`npm run audit:fast` 已在后台运行…"
       *   [58] finish=stop  text(101)  "`gh run watch` 已在后台监听…"
       *   …   finish=tool-calls …
       *   [84] finish=error(aborted)   content 只有 reasoning（没有正文）
       *   IDLE interrupted
       *
       * 整轮有 2 个成功结论，最后才被打断。若中断轮只用「最后一条以正文收尾的
       * 消息」覆盖，就会把 [47] 丢掉（实际只显示 1 条）。
       *
       * 正确做法：先按正常规则收所有 stop/length，再补上「以正文收尾但还没被
       * 收进来」的那条（打断前已经写完、服务端没来得及给 stop 的回答）。
       */
      for (let i = 0; i < assistants.length; i++) {
        if (isFinalFinish(normalizedFinishOf(assistants[i])) && hasFinalText(assistants[i])) {
          finalIndexes.push(i)
        }
      }
      if (finalIndexes.length === 0) {
        // 整轮没有正常结论：补「以正文收尾」的那条（打断前已写出的回答）
        const last = assistants.findLastIndex(m => endsWithVisibleText(m))
        if (last >= 0) finalIndexes.push(last)
      }
    } else if (turnHasFinish) {
      for (let i = 0; i < assistants.length; i++) {
        if (isFinalFinish(normalizedFinishOf(assistants[i])) && hasFinalText(assistants[i])) finalIndexes.push(i)
      }
      /**
       * 混合 finish 的兜底：前面的步骤已有 finish=tool-calls，但最后那条回答在
       * 本地收尾时仍缺少 finish（例如移动端/弱网漏掉末帧，用户随后发送新消息时
       * 本地 handleSessionIdle 先把它定稿）。此时若只认 stop/length，整轮会归入
       * 过程块，收起后上一条最终回复直接消失。
       *
       * 只回退到「无 finish 且以可见正文收尾」的最后一条消息；带 tool-calls /
       * error 的过程说明仍严格折叠，不改变既有中断轮语义。
       */
      if (finalIndexes.length === 0) {
        for (let i = assistants.length - 1; i >= 0; i--) {
          const message = assistants[i]
          const finish = normalizedFinishOf(message)
          // 只排除明确表示「还要继续 / 失败」的过程步骤；无 finish 或未知
          // finish（适配层漏映射/新增取值）只要以可见正文收尾，就视为回答。
          if (isToolCallsFinish(finish) || finish === 'error' || isAbortedMessage(message.info)) continue
          if ((message.info as { error?: unknown }).error != null) continue
          if (endsWithVisibleText(message) && hasFinalText(message)) {
            finalIndexes.push(i)
            break
          }
        }
      }
    } else {
      /**
       * 轮内完全没有 `finish`。有两种来源，可靠性不同：
       *
       * 1. **骨架轮**（历史快照主路径，带 `isCompressed`）：后端合成的消息
       *    content 末尾一定是回复正文（`replies` 每条各合成一条）。用它自己的
       *    判据（最后一条带正文的消息），不能被「末 part 必须是 text」误伤。
       *
       * 2. **无 finish 的实时消息 / 老数据**：全量实测 5868 条 assistant 里只有
       *    8 条（0.14%），且全部 `completed: null`（仍在流式）。这种数据没有
       *    服务端结论可依，按「以正文收尾」优先；一条都没有时才退回「带正文」，
       *    保留旧行为兜底（否则老会话的回复会整轮消失）。
       */
      const skeletonLike = assistants.some(m => m.isCompressed && m.compressedStats)
      let last = skeletonLike
        ? assistants.findLastIndex(hasFinalText)
        : assistants.findLastIndex(m => endsWithVisibleText(m))
      // 兜底：没有任何「以正文收尾」的消息时，退回「带正文」（兼容老数据）
      if (last < 0 && !skeletonLike) last = assistants.findLastIndex(hasFinalText)
      if (last >= 0) finalIndexes.push(last)
    }
    const filteredFinals = dropWrapUpNudgeFinals(assistants, finalIndexes)
    if (filteredFinals !== finalIndexes) {
      finalIndexes.length = 0
      finalIndexes.push(...filteredFinals)
    }
    const finalIndexSet = new Set(finalIndexes)
    /** 最后一个结论消息：改动文件汇总、耗时页脚、操作按钮挂在它上面 */
    const finalAssistant = finalIndexes.length > 0 ? assistants[finalIndexes[finalIndexes.length - 1]] : null
    const finalId = finalAssistant?.info.id ?? null
    // 缺 time（v2 轻量投影）时保持 undefined：回落成 0 会让「进行中」
    // 计时器从 1970 年起算，界面显示成 Working for 56y…
    const startedAt = turn.user?.info.time?.created ?? assistants[0]?.info.time?.created

    /**
     * 骨架轮次使用 Agent 给出的总时长，**不按 active 丢弃**。
     *
     * 骨架的每条助手消息都是「该轮最终回复」，没有真实的流式状态：若按 active
     * 处理，折叠块会用 `now - startedAt` 现算，而 startedAt 是用户消息的创建时间
     * （可能是几十小时前），算出来就是「Worked for 0ms」或一个荒唐的巨大值。
     * 骨架给出的 durationMs 是「首条 user → 末条 assistant 完成」的真实总耗时。
     *
     * 例外：**正在流式的那一轮**没有 durationMs（末条还没完成），此时仍走
     * 实时计时，保持「Working for 3s」逐秒跳动的观感。
     */
    const skeletonDuration = assistants.reduce<number | undefined>((found, m) => {
      if (found != null) return found
      const value = m.compressedStats?.durationMs
      return value != null && value > 0 ? value : undefined
    }, undefined)
    /**
     * 这一轮是否仍在生成。
     *
     * ⚠️ `skeletonDuration` **不能**参与这里的判定。
     *
     * 它原本的用意是「骨架轮已有确定时长 → 一定已结束，别再按 active 现算
     * 计时（会算出荒唐的巨大值）」。但那只是**计时来源**的选择，不是
     * 「是否结束」的证据 —— 实测骨架对**未定稿轮次**同样带 `durationMs`：
     *
     *   {"id":"msg_9558a...","durationMs":104110,"settled":false,
     *    "stats":{"stepCount":12},"reply":null}
     *
     * 这一轮 `reply` 为 null、步骤还在 10→13 增长（agent 正在跑），却因为
     * durationMs 非空把 `turnIsActive` 判成 false，于是：
     *   - header 从「Working for 2m 4s」变成「Worked for 1m 33s」；
     *   - 折叠块按历史轮次处理并**收起**，正在生成的过程内容被藏起来；
     *   - 硬刷新后尤其明显（实测用户截图就是这个形态）。
     *
     * 正确判据只有「有没有活跃工作」：`activeUserId` 由 `isTurnSettled`
     * 三层判据算出（live 工作 / serverRunning 权威 / 本地 streaming 兜底），
     * 已经把「服务端还在跑」的情况包含进去了。
     */
    const turnIsActive = activeTurnKey != null && turnKey === activeTurnKey
    /**
     * 计时来源。
     *
     * 进行中一律走实时计时（`undefined` → header 用 now - startedAt 现算），
     * 这样「Working for 3s」会逐秒跳动；已结束才用确定时长。
     *
     * 骨架 durationMs 只用于**已结束**的轮次 —— 也正因如此上面不能拿它
     * 反推「已结束」，否则就循环论证了。
     */
    const durationMs = turnIsActive
      ? undefined
      : (skeletonDuration ?? resolveTurnDurationMs(assistants, startedAt, turnDurationMap))

    if (mode === 'layered') {
      const skeletonOnlyTurn = assistants.some(m => m.isCompressed && m.compressedStats) && !assistants.some(hasLocalProcessParts)
      if (assistants.length === 0) {
        if (turnIsActive && userId && isUserEntryReady(userId)) {
          items.push({
            kind: 'process-shell',
            key: `process-shell:${turnKey}`,
            userMessageId: userId,
            startedAt,
            durationMs,
            isActive: true,
            children: [],
            ...(interrupted ? { interrupted: true } : {}),
          })
        }
        continue
      }

      if (!skeletonOnlyTurn) {
        const hasAnyProcess = assistants.some(m => messageHasProcess(m))
        const finalIdSet = new Set(finalIndexes)
        const finalMsgs = !turnIsActive
          ? finalIndexes.map(i => assistants[i]).filter((m): m is Message => m != null)
          : []
        if (!turnIsActive && !interrupted && !hasAnyProcess && finalMsgs.length > 0 && finalIdSet.size === assistants.length) {
          for (const m of finalMsgs) {
            items.push({ kind: 'message', key: m.info.id, message: m })
          }
          continue
        }

        items.push({
          kind: 'turn-steps',
          key: `turn-steps:${turnKey}`,
          userMessageId: userId,
          assistants,
          finalMessageIds: finalIndexes.map(i => assistants[i].info.id),
          startedAt,
          durationMs,
          isActive: turnIsActive,
          ...(interrupted ? { interrupted: true } : {}),
        })
        continue
      }
    }

    /**
     * 最后一轮**且仍在生成** → 原样输出，不拆过程/最终。
     *
     * 结束后（`turnIsActive === false`）走下面与历史轮次相同的拆分规则，
     * 否则收起折叠块会把整轮回复一起藏起来。
     */
    const lastTurnStillStreaming = isLastTurn && turnIsActive

    // 最后一轮且仍在生成：内容原样输出（不拆过程/最终），壳照常承载状态与开合。
    // 纯文本轮不挂壳：只有一条回复、没有任何过程可折叠，套个壳纯属多一层边框。
    if (lastTurnStillStreaming) {
      /** 空回合 + 会话仍在跑 → 需要空壳承载 Working（与历史设计一致） */
      const needsEmptyWorkingShell = assistants.length === 0 && turnIsActive
      const needsShell =
        needsEmptyWorkingShell || assistants.length > 1 || turnIsActive || assistants.some(m => messageHasProcess(m))
      if (needsShell) {
        const rawChildren = assistants.map(m => ({ message: m, processContentScope: 'all' as const }))
        items.push({
          kind: 'process-shell',
          key: `process-shell:${turnKey}`,
          userMessageId: userId,
          startedAt,
          durationMs,
          isActive: turnIsActive,
          children: rawChildren,
          ...(interrupted ? { interrupted: true } : {}),
        })
        continue
      }
      for (const m of assistants) {
        items.push({ kind: 'message', key: m.info.id, message: m })
      }
      continue
    }

    // 进行中：全部进壳；结束：中间全进 + 末尾仅 process
    /**
     * 壳内子消息的作用域。
     *
     * `process`/`inline`：只渲染过程项；`final`：只渲染正文（最终回答那条既有
     * 正文又有过程时用，见下方说明）。
     */
    const children: Array<{ message: Message; processContentScope: 'process' | 'inline' | 'final' }> = []
    if (turnIsActive) {
      for (const m of assistants) {
        children.push({
          message: m,
          processContentScope: m.info.id === finalId ? 'process' : 'inline',
        })
      }
    } else {
      /**
       * ⚠️ 最终回答那条消息**不能整个塞进过程块**。
       *
       * 工具密集型回合里，真正带回答的那条 assistant 常常是
       * `[reasoning, text(回答), tool]` —— 它以工具调用收尾，但正文就是回答。
       * 2026-10-31 实测（arm 主机 ses_e6dcd22dbffe67R75bZIbrBWHI）：六条
       * assistant 全部 finish=tool-calls，末条只有工具，回答在倒数第一条里。
       *
       * 旧写法在「最终回答消息本身也有过程内容」时把**整条**以
       * `process` 作用域挂进壳内：MarkdownRenderer 对 `process` 作用域只渲染
       * 过程项（`split.processItems`），而正文属于 finalItems → 答案不渲染；
       * 折叠块收起后页面上只剩一句过程说明，用户以为回复被吞了，只能刷新。
       *
       * 正确做法：把它拆成两半 —— 过程部分进壳，正文（finalItems）放壳外。
       * 同一轮里**其他**消息即使带正文也只算中间说明（`inline`），
       * 避免把每条说明都摊到壳外。
       */
      for (let index = 0; index < assistants.length; index++) {
        const m = assistants[index]
        /**
         * 内容为空的中断标记消息**不进壳**。
         *
         * 多步中断时服务端会补一条空 assistant 只带 `error.type = 'aborted'`。
         * 它唯一的用途是把「这一轮被中断」告诉时间线（见上面的 `interrupted`）。
         * 放进壳里的话，MessageRenderer 会把它的错误视图画在折叠区内部 ——
         * 收起时看不见，展开时又和壳下方的中断提示重复。
         *
         * 单步中断时那条消息**本身有内容**（reasoning/text/tool），走下面的
         * 正常分支进壳即可：它的正文属于过程，`interrupted` 已保证不会被当成回答。
         *
         * ⚠️ 骨架轮例外：中断且无最终回复的轮次，主机骨架返回 `reply: null`，
         * `adaptTurnSkeleton` 会合成一条空 content 的占位消息并挂上 lightweight
         * 统计（`skeletonSnapshot` + `compressedStats`）。它是这轮唯一的助手消息，
         * 也是 `needsHydrate` / header 步数的唯一来源。过滤掉它会让过程壳变成
         * 空壳（`children: []`、`needsHydrate: false`），展开时永远不触发
         * `hydrateTurn`，界面显示「这一轮没有可展开的过程内容」。因此仅对
         * **非骨架快照**的空中断占位跳过。
         */
        if (isAbortedMessage(m.info) && m.content.length === 0 && !m.skeletonSnapshot) continue
        if (finalIndexSet.has(index)) {
          /**
           * 结论消息：过程部分进壳（`process`），正文由壳外的 `finalMessages` 渲染。
           *
           * 两个 scope 是**互补**的，不重复：
           *   - `process` → `split.processItems`（除最后一段 text 外的全部）
           *   - `final`   → `split.finalItems`（就是最后那段 text）
           *
           * ⚠️ 不用 `final` 作用域进壳：那会渲染 `finalItems`（正文），
           * 而壳外也渲染同一份 → 同一段回答出现两次（展开时多出、收起后消失）。
           *
           * ⚠️ 也要避免把「本地没有过程项」的消息塞进壳：骨架轮带 `lightweight`
           * 统计但 content 只有正文，进壳会得到一个空壳（壳内无可画内容）。
           * 这类消息**纯正文**，直接由壳外渲染即可。
           */
          if (hasLocalProcessParts(m)) children.push({ message: m, processContentScope: 'process' })
        } else {
          children.push({ message: m, processContentScope: 'inline' })
        }
      }
    }

    /**
     * 折叠块外的最终回答（可能有多条）。
     *
     * 一个 user 轮可能包含**多段执行**（后台任务完成通知会把 agent 唤醒继续跑），
     * 每段都有自己的 `finish=stop` 结论。全部都要露在壳外，否则「展开/收起」
     * 会让页面上最终回答的内容变化（用户实测反馈）。
     *
     * `finalMessages` 的每一条都以 `processContentScope: 'final'` 渲染 ——
     * 只画正文（`split.finalItems`），不会把过程内容再画一遍。
     * 最后一条同时承担改动文件汇总（turnFiles）、耗时页脚与操作按钮。
     */
    const finalMessages = !turnIsActive
      ? finalIndexes.map(i => assistants[i]).filter((m): m is Message => m != null)
      : []
    const finalOutside = finalMessages.length > 0 ? finalMessages[finalMessages.length - 1] : undefined
    /** 向后兼容：既有调用点读 `finalMessage` 的地方都指最后一条结论 */
    const primaryFinal = finalOutside
    /**
     * 这一轮是否**有过程可展示**（用于决定要不要挂折叠块）。
     *
     * 用 `messageHasProcess` 而不是 `hasLocalProcessParts`：**骨架轮**的过程
     * 正文在服务端（content 里只有正文，统计在 `lightweight`），但它仍然必须
     * 挂壳 —— 那是用户「展开已处理、回拉完整过程」的唯一入口。不挂壳等于把
     * 回拉能力藏掉（实测 197 轮里 85 轮会因此整段消失）。
     *
     * 空壳问题由 children 那个分支解决：本地没有过程项的消息不进 children
     * （避免壳内一片空白），壳外正文照常渲染。
     */
    const hasCollapsibleProcess = assistants.some(m => messageHasProcess(m))
    /**
     * 骨架轮：过程正文在服务端，必须保留折叠块作为回拉入口。
     *
     * 骨架合成的结论消息带 `finish: 'stop'`（语义正确：它确实是服务端结论），
     * 但那样会被判成「纯正文轮 → 不挂壳」，用户就失去了「展开已处理」的入口。
     * 这里显式要求：只要这一轮是骨架数据（带 `lightweight` 统计），就挂壳。
     */
    const skeletonTurn = assistants.some(m => m.isCompressed && m.compressedStats)
    const onlyAssistantIsNonFinal = assistants.length === 1 && !finalIndexSet.has(0)

    // 进行中或有过程内容 → 挂壳
    // 更晚的空 pending 回合：turnIsActive=false 且无 children → 不挂壳（只显示 user）
    // 纯 final 正文、无过程 → 直接平铺
    /**
     * ⚠️ 中断轮即使 `children` 为空也要挂壳。
     *
     * 中断标记消息本身不进壳（它没有内容，只承载「被中断」这个事实），
     * 所以「只有一条中断消息」的轮次（例如刚发出去就被停止、还没产生任何
     * 过程）算出来 `children.length === 0`。此时若不挂壳，就会落到下面的
     * `else` 分支把那条空消息平铺出去 —— 渲染成一个独立的「Message Aborted」
     * 错误卡片（实测刷新后就是这样），而不是折叠块下方的一行说明。
     */
    if (
      children.length > 0 ||
      turnIsActive ||
      interrupted ||
      skeletonTurn ||
      (onlyAssistantIsNonFinal && hasCollapsibleProcess)
    ) {
      items.push({
        kind: 'process-shell',
        key: `process-shell:${turnKey}`,
        userMessageId: userId,
        startedAt,
        durationMs,
        isActive: turnIsActive,
        children,
        finalMessage: primaryFinal,
        ...(finalMessages.length > 0 ? { finalMessages } : {}),
        ...(interrupted ? { interrupted: true } : {}),
      })
    } else if (finalMessages.length > 0) {
      /**
       * 纯正文轮（没有任何过程可折叠）：不挂壳，**逐条平铺所有结论**。
       *
       * ⚠️ 旧写法只推 `finalOutside`（最后一条），于是「一轮有多条正文结论、
       * 中间没有工具调用」时前面的结论整条消失。实测（2026-11-01，
       * ARM 主机 ses_e754c2c25ffeR6bIwbgwgBmLQ6）骨架路径：该轮 2 条 stop
       * （90 字 + 101 字）、无工具调用 → 页面只显示 101 字。
       */
      for (const m of finalMessages) {
        items.push({ kind: 'message', key: m.info.id, message: m })
      }
    } else {
      for (const m of assistants) {
        items.push({ kind: 'message', key: m.info.id, message: m })
      }
    }
  }

  return items
}

/** 是否发生过压缩(存在压缩标记时才需要绘制分隔条)。 */
export function shouldShowCompactionDivider(messages: Message[], compactedAt: number | undefined): boolean {
  return compactedAt != null && messages.length > 0
}

const COMPACTION_DIVIDER_KEY = 'compaction-divider'

function timelineItemMessages(item: ProcessTimelineItem): Message[] {
  if (item.kind === 'divider' || item.kind === 'compaction') return []
  if (item.kind === 'message') return [item.message]
  if (item.kind === 'turn-steps') return item.assistants.slice()
  const messages = item.children.map(child => child.message)
  if (item.finalMessage) messages.push(item.finalMessage)
  if (item.finalMessages) messages.push(...item.finalMessages)
  return messages
}

/**
 * 分隔条插入下标。
 *
 * 压缩是**最后发生的动作**:压缩那一刻已经存在的消息都在上方,压缩之后新产生的
 * 消息都在下方。所以按**时间**定位 —— 插在「第一条 `time.created` 晚于压缩时间」
 * 的消息之前;若没有任何消息晚于压缩时间,返回 `items.length`(落在末尾,所有消息
 * 都在上方)。最后一条消息可能距压缩很久,也不影响。
 *
 * 不用 id 大小比较:用户消息的 id 可能是旧 32 位 hex/UUID,与压缩记录的新格式 id
 * 字典序不可比。
 */
function findCompactionSplitIndex(items: ProcessTimelineItem[], compactedAt: number | undefined): number {
  if (compactedAt == null) return -1
  for (let i = 0; i < items.length; i++) {
    if (timelineItemMessages(items[i]).some(m => (m.info.time?.created ?? 0) > compactedAt)) return i
  }
  // 没有比压缩更晚的消息:压缩是最后发生的动作 → 落在末尾。
  return items.length
}

/**
 * 把「历史已压缩」分隔条插到压缩发生的位置(按时间)。
 *
 * 压缩前已有的消息在上方,压缩后新产生的消息在下方,分隔条不会跑到末尾去。
 * 没有压缩过的会话不出现;`compactedAt` 为空(压缩尚未完成)时不插入。
 */
export function insertCompactionDivider(
  items: ProcessTimelineItem[],
  compactedAt: number | undefined,
): ProcessTimelineItem[] {
  if (items.length === 0) return items
  if (compactedAt == null) return items
  const splitIndex = findCompactionSplitIndex(items, compactedAt)
  if (splitIndex < 0) return items
  const next = items.slice()
  next.splice(splitIndex, 0, { kind: 'divider', key: COMPACTION_DIVIDER_KEY })
  return next
}

/**
 * Insert every compaction record as its own timeline row at the compaction's
 * position (by time), like opencode's GUI which keeps a compaction message in
 * the flow. Running / failed rows are rendered with their own status.
 */
function collapseAdjacentCompletedCompactions(items: ProcessTimelineItem[]): ProcessTimelineItem[] {
  const next: ProcessTimelineItem[] = []
  for (const item of items) {
    const prev = next[next.length - 1]
    if (
      item.kind === 'compaction' &&
      item.row.status === 'completed' &&
      prev?.kind === 'compaction' &&
      prev.row.status === 'completed'
    ) {
      next[next.length - 1] = {
        ...prev,
        count: (prev.count ?? 1) + (item.count ?? 1),
      }
      continue
    }
    next.push(item)
  }
  return next
}

export function insertCompactionRows(
  items: ProcessTimelineItem[],
  rows: CompactionRow[] | undefined,
): ProcessTimelineItem[] {
  if (!rows || rows.length === 0) return items
  const next = items.slice()
  for (const row of rows) {
    const idx = findCompactionSplitIndex(next, row.at)
    const at = idx < 0 ? next.length : idx
    next.splice(at, 0, { kind: 'compaction', key: `compaction:${row.id}`, row })
  }
  return collapseAdjacentCompletedCompactions(next)
}

/** 一个回合里所有助手消息的改动文件（按消息 id 去重后聚合） */
export function collectTurnChangedFiles(messages: Message[]): ChangedFile[] {
  const byId = new Map<string, Message>()
  for (const m of messages) {
    if (m && m.info.role === 'assistant') byId.set(m.info.id, m)
  }
  const toolParts: ToolPart[] = []
  for (const m of byId.values()) {
    for (const part of m.content) {
      if (part.type === 'tool') toolParts.push(part)
    }
  }
  return collectChangedFiles(toolParts)
}
