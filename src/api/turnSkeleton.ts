// ============================================
// 轮次骨架（turn skeleton）解析与适配
//
// 历史记录拉取的最终形态：主机 Agent 按**轮**投影，每轮只返回
// 「用户提问 + 最终回复 + 过程计数」，把 reasoning / 工具调用 / 中间说明
// 全部留在服务端。默认视图本来就只有这两样东西，过程块默认折叠、一个字节
// 都不显示，因此不传它们不损失任何有效信息。
//
// 实测（182 轮 / 3474 条消息 / 44 MB 原始响应的会话）：
//   原始完整消息          44 MB（前端按 200 条/页拉 19 次）
//   剥大字段（旧投影）     6.96 MB
//   轮次骨架               0.31 MB   ← 平均 1.7 KB/轮
//
// 用户点开「已处理」块时，仍按该轮首条 user 消息 id 自造游标回拉完整 parts
// （见 useSessionManager.hydrateTurn），结构与压缩态一致，复用同一条路径。
// ============================================

import { rec, str, finiteNum as num, list } from '../utils/typeGuards'
import { normalizeTurnTiming } from '../utils/turnTiming'

/**
 * 骨架里的一轮，**已还原成 v2 原生消息形态**。
 *
 * 刻意还原成 v2 形状而不是直接产出内部 `ApiMessageWithParts`：这样
 * `adaptMessagePage` 的压缩标记、轮次结论（idle）、会话配置（model-switched）
 * 提取逻辑可以原样复用，不必为骨架写第二套解析。
 */
export interface SkeletonTurnRaw {
  /** 用户消息（v2 user 形状：`{type:'user', id, time, text, files[]}`） */
  user: Record<string, unknown>
  /**
   * 最终回复（v2 assistant 形状）。
   * 该轮没有任何正文时缺省——纯工具轮由折叠块本身表达。
   *
   * @deprecated 单段执行的旧字段。多段执行（后台任务完成通知会把 agent 唤醒
   * 继续跑）时一轮有**多个** `finish=stop` 结论，必须用 `replies`。
   * 新后端同时给出两者：`replies` 是权威数组，`reply` 仅为兼容保留
   * （等于 `replies` 的最后一条）。
   */
  reply?: Record<string, unknown>
  /**
   * 该轮**全部**最终回复（按时间顺序）。
   *
   * 实测（2026-11-01，ARM 主机 ses_e6e0b3d23ffe7YEJI1DItkyUuv）：
   *   user「继续」
   *   … 26 条 tool-calls …
   *   stop(806)  "CI 还在运行，Release 需要约 13 分钟…"
   *   idle succeeded
   *   synthetic <shell state="completed">      ← 后台任务完成通知
   *   tool-calls ×3
   *   stop(1164) "全部完成，且都已核实。v2.0.55 已发布…"
   *   idle succeeded
   * 旧后端只保留最后一条，刷新后第一段结论凭空消失（页面上的最终回答
   * 与实时视图不一致）。
   */
  replies?: Array<Record<string, unknown>>
  /** 该轮累计的过程规模 */
  reasoningCount: number
  stepCount: number
  /** 该轮改动文件（用于最终回复下的 DiffChips） */
  changedFiles?: Array<{ path: string; additions?: number; deletions?: number }>
  /** 客户端摘要已判定该轮被中断，骨架适配层据此补中止标记 */
  interrupted?: boolean
  /**
   * 该轮「已转入后台」的任务。
   *
   * 骨架把工具 part 整个剥掉（只留 stepCount），判断后台任务的依据
   * （`metadata.shellID` 与「Command moved to the background」回执）全在被剥掉的
   * 字段里。主机 Agent 因此单独带回这份最小信息，否则工作状态面板看不到后台任务。
   */
  backgroundJobs?: Array<{ id: string; kind: string; title: string; status: string; messageId?: string }>
}

/** 骨架响应 → v2 原生消息序列 + 轮次记录 */
export interface SkeletonAdaptResult {
  /** 还原后的 v2 消息（可直接喂给 adaptMessagePage） */
  raw: unknown[]
  /** 轮次 id（用户消息 id）→ 过程规模与改动文件 */
  turns: Map<string, SkeletonTurnRecord>
  /**
   * 未定稿轮次的用户消息 id。
   *
   * 这些轮次仍在生成，骨架里只有截断快照；调用方必须改用完整消息拉取，
   * 否则实时 delta 接上来会重复或错位（delta 是 ephemeral、不带 seq）。
   */
  unsettled: string[]
  /** 全部轮次的后台任务（去重后） */
  backgroundJobs: Array<{ id: string; kind: string; title: string; status: string; messageId?: string }>
}

export interface SkeletonTurnRecord {
  reasoningCount: number
  stepCount: number
  /** 该轮最终回复所在的助手消息 id */
  replyMessageID?: string
  /** 轮次总耗时（ms），折叠块 header 的「已处理 N 分钟」用它 */
  durationMs?: number
  changedFiles?: Array<{ path: string; additions?: number; deletions?: number }>
}

/**
 * 判断响应是否为轮次骨架。
 *
 * 主机 Agent 未升级时会直接把请求透传给 opencode（不回 `X-Lightweight` 头），
 * 此时 `data[]` 是普通 message。骨架条目的标志是 `type: "turn"`。
 */
export function isTurnSkeleton(data: unknown[]): boolean {
  return data.some(item => str(rec(item).type) === 'turn')
}

/**
 * 骨架 → v2 原生消息序列。
 *
 * 每条 turn 还原成：
 *   - `{type:'user', id, time, text, files[]}`：正文 + 附件元信息（无 base64）；
 *   - `{type:'assistant', id, time, content:[{type:'text'}]}`：只有最终回复正文。
 *
 * 助手消息上额外带 `lightweight` 统计，`adaptMessage` 会据此把它标记为压缩态
 * （`isCompressed`），折叠块 header 因此仍显示「N 步 / N 段思考」，
 * 展开时走既有的 hydrateTurn 回拉完整过程。
 *
 * 系统标记（idle / compaction / agent-switched / ...）原样透传。
 */
export function adaptTurnSkeleton(data: unknown[]): SkeletonAdaptResult {
  const raw: unknown[] = []
  const turns = new Map<string, SkeletonTurnRecord>()
  /** 未定稿轮次的用户消息 id（调用方据此改用完整消息拉取） */
  const unsettled: string[] = []
  /** 全部轮次的后台任务（按 id 去重） */
  const backgroundJobs = new Map<
    string,
    { id: string; kind: string; title: string; status: string; messageId?: string }
  >()

  /**
   * 每一轮之后的那条 `idle` 的 outcome。
   *
   * 骨架里「这一轮怎么结束的」只体现在轮次**之后**的 idle 标记上（实测：
   * `{type:'idle', outcome:'interrupted'}`）。中断轮本身长这样：
   *
   *   { type: 'turn', id: msg_x, reply: null, stats: {stepCount: 1}, durationMs: 8199 }
   *   { type: 'idle', outcome: 'interrupted' }
   *
   * 也就是**回复为空**、也没有任何 `error` 字段 —— 前端无从区分「被用户打断」
   * 和「本来就没有回复的纯工具轮」，刷新后中断提示直接消失（实测对比：
   * 实时视图有「本轮已被中断」，刷新后没有）。
   *
   * 这里先把「轮次下标 → 其后第一个 idle 的 outcome」算出来，供下面还原
   * 服务端真实形状（assistant + finish:'error' + error:{type:'aborted'}）。
   */
  const outcomeAfterTurn = new Map<number, string>()
  for (let i = 0; i < data.length; i++) {
    if (str(rec(data[i]).type) !== 'turn') continue
    for (let j = i + 1; j < data.length; j++) {
      const next = rec(data[j])
      const nextType = str(next.type)
      if (nextType === 'turn') break
      if (nextType === 'idle') {
        const outcome = str(next.outcome)
        if (outcome) outcomeAfterTurn.set(i, outcome)
        break
      }
    }
  }

  for (const [index, entry] of data.entries()) {
    const item = rec(entry)
    const type = str(item.type)

    if (type !== 'turn') {
      // 系统标记：原样交给 adaptMessagePage 提取。
      raw.push(item)
      continue
    }

    /**
     * 未定稿的轮次（仍在生成）**正文不进骨架**。
     *
     * 骨架给的是「此刻的截断快照」，而后续 `session.text.delta` 是 ephemeral
     * （不重放、不带 seq），前端无法判断新 delta 与快照是否重叠 —— 直接拼会
     * 重复或错位。因此正文交给调用方用完整消息拉取（方案 A）。
     *
     * ⚠️ 但它的**后台任务必须收下**：正在跑的后台任务几乎都挂在未定稿轮次上，
     * 丢掉它等于把「运行中」的唯一线索扔掉 —— 面板随后只能看到一堆历史任务，
     * 用户看到的就是「后台任务始终是已结束」。
     */
    if (item.settled === false) {
      const turnId = str(item.id) ?? `skeleton-turn-${index}`
      unsettled.push(turnId)
      for (const entry of list(item.backgroundJobs)) {
        const job = rec(entry)
        const jobId = str(job.id)
        if (!jobId) continue
        const rawStatus = str(job.status)
        backgroundJobs.set(jobId, {
          id: jobId,
          kind: str(job.kind) ?? 'shell',
          title: str(job.title) ?? jobId,
          /**
           * 未定稿轮次 = 这一轮还在生成，它的后台任务几乎必然仍在跑。
           * Agent 报 unknown 时按 running 处理：随后 `shell.list` 校正会把它
           * 修正成真实状态（跑完就变已完成），但先按 running 才不会被误显示
           * 成「已结束」——那正是用户报的问题。
           */
          status: rawStatus && rawStatus !== 'unknown' ? rawStatus : 'running',
          messageId: turnId,
        })
      }
      continue
    }

    const user = rec(item.user)
    const stats = rec(item.stats)
    const createdAt = num(rec(item.time).created) ?? 0
    const userId = str(item.id) ?? `skeleton-turn-${index}`
    const reasoningCount = num(stats.reasoningCount) ?? 0
    const stepCount = num(stats.stepCount) ?? 0
    // 每轮 timing 聚合：骨架剥掉了中间步，模型用时 / TTFT / TPS 只能靠它还原。
    const timing = normalizeTurnTiming(stats.timing)

    // 后台任务：骨架单独带回（工具 part 已被剥掉，前端无法自己推导）
    for (const entry of list(item.backgroundJobs)) {
      const job = rec(entry)
      const jobId = str(job.id)
      if (!jobId) continue
      backgroundJobs.set(jobId, {
        id: jobId,
        kind: str(job.kind) ?? 'shell',
        title: str(job.title) ?? jobId,
        status: str(job.status) ?? 'unknown',
        // 归属轮次：面板点条目要能跳回对话。骨架里任务只挂轮次上，
        // 没有具体消息 id，用轮次 id（= 用户消息 id）作为跳转锚点。
        messageId: userId,
      })
    }

    // 用户消息：正文 + 附件元信息（骨架不含 base64 正文）
    const files = list(user.files).map(file => {
      const f = rec(file)
      return {
        mime: str(f.mime) ?? 'application/octet-stream',
        name: str(f.name) ?? str(f.filename),
        // 正文已由主机 Agent 剥掉；这里显式置空，避免适配层把 undefined
        // 当成「有 data」而拼出 `data:mime;base64,undefined`。
        data: '',
        source: { type: 'inline' },
        sizeBytes: num(f.sizeBytes),
      }
    })
    raw.push({
      type: 'user',
      id: userId,
      time: { created: createdAt },
      text: str(user.text) ?? '',
      ...(files.length > 0 ? { files } : {}),
      ...(str(user.triggerKind) ? { triggerKind: str(user.triggerKind) } : {}),
      ...(str(user.triggerLabel) ? { triggerLabel: str(user.triggerLabel) } : {}),
      ...(str(user.triggerPlacement) ? { triggerPlacement: str(user.triggerPlacement) } : {}),
      ...(str(user.triggerTitle) ? { triggerTitle: str(user.triggerTitle) } : {}),
      ...(str(user.mcodeSource) ? { mcodeSource: str(user.mcodeSource) } : {}),
      ...(str(user.turnId) ? { turnId: str(user.turnId) } : {}),
    })

    // 最终回复（可能有多条：多段执行，见 SkeletonTurnRaw.replies 的说明）
    const replyList = list(item.replies).length > 0 ? list(item.replies) : item.reply != null ? [item.reply] : []
    const replies = replyList.map(entry => rec(entry)).filter(r => (str(r.text) ?? '').trim().length > 0)
    const hasProcess = reasoningCount > 0 || stepCount > 0
    const durationMs = num(item.durationMs)
    const changedFiles = list(item.changedFiles)
      .map(entry => {
        const file = rec(entry)
        const path = str(file.path)
        if (!path) return null
        return {
          path,
          ...(num(file.additions) != null ? { additions: num(file.additions) } : {}),
          ...(num(file.deletions) != null ? { deletions: num(file.deletions) } : {}),
        }
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry != null)

    if (replies.length > 0 || hasProcess || changedFiles.length > 0) {
      /**
       * ⚠️ 这条合成消息的 `created` **不能**直接用轮次起点（`item.time.created`）。
       *
       * 轮次起点是**用户消息**的时间；而这条合成消息代表的是「该轮最后一条
       * assistant」。两者混进同一个消息数组、按 `created` 排序后，回复会被排到
       * 本轮所有过程消息**之前**。
       *
       * 后果（2026-10-31 实测，笔电主机 ses_e6da629a0ffeWtRJFlpikPE9df）：
       * 中途打开会话 → 投影落地 → 后续过程消息按真实时间追加在后面 →
       * 渲染层按「最后一条带正文的消息」挑最终回答时，选中过程里的最后一句
       * 说明，真正的回答被折进默认收起的过程块 —— 页面只剩一行过程文字，
       * Ctrl+R 刷新（重新投影、顺序又对）才正常。
       *
       * 现场对比：
       *   store:  user → reply(created=user.created) → 过程1 → 过程2 …
       *   server: user → 过程1 → 过程2 → … → reply(created=最后一条的时间)
       *
       * 所以这里用「轮次起点 + 轮次总耗时」近似回复发生的时刻（骨架只给了总时长，
       * 没有逐条时间戳）。缺 durationMs 时退化为轮次起点 —— 至少不早于该轮任何
       * 消息，排序上仍稳定在过程消息之后（同值时按数组插入顺序）。
       *
       * 多条回复时按序号递增（+i），保证它们的相对顺序稳定，且都排在过程消息之后。
       */
      const replyCreatedBase = createdAt + (durationMs ?? 0)
      /**
       * 中断轮：还原成服务端的真实形状。
       *
       * 实测（2026-11-01，笔电主机 ses_e6c99dcdeffeMcaqrZebeKHF1R，真中断）：
       *   assistant { finish: 'error', error: { type: 'aborted' }, content: [...] }
       *   idle      { outcome: 'interrupted' }
       *
       * 骨架把这轮压成了 `reply: null`，但**它后面的 idle 带着 outcome**。
       * 不还原这个错误，刷新后中断提示就消失了（实时视图有、刷新后没有，
       * 实测已复现）。`finish: 'error'` 同时保证 `chatPageModel` 不会把这轮
       * 的过程说明当成最终回答露到折叠块外。
       */
      const turnInterrupted = item.interrupted === true || outcomeAfterTurn.get(index) === 'interrupted'
      const lightweightPayload =
        hasProcess || changedFiles.length > 0
          ? {
              lightweight: {
                reasoningCount,
                stepCount,
                // 改动文件清单：骨架里没有 tool part，DiffChips 只能靠这份数据。
                ...(changedFiles.length > 0 ? { changedFiles } : {}),
                // 轮次总耗时：骨架里没有逐条工具时间戳，无法反推，
                // 由 Agent 直接给出「首条 user 创建 → 末条 assistant 完成」。
                ...(durationMs != null ? { durationMs } : {}),
                // 每轮 timing 聚合：只在有过程规模（工具步 / 思考段）时才有意义 ——
                // 纯文本轮没有中间步丢失，也不会被标成 compressed。
                ...(timing ? { timing } : {}),
              },
            }
          : {}

      if (replies.length === 0) {
        // 纯过程轮（没有正文）：合成一条只带过程统计的消息，供折叠块承载 header
        raw.push({
          type: 'assistant',
          id: `${userId}-reply`,
          time: { created: replyCreatedBase, completed: replyCreatedBase },
          content: [],
          ...(turnInterrupted ? { finish: 'error', error: { type: 'aborted', message: 'Step interrupted' } } : {}),
          ...lightweightPayload,
        })
      } else {
        /**
         * 每条回复各自一条合成消息。
         *
         * 多段执行时一轮有多个 `finish=stop` 结论（实测见
         * `chatPageModel.multiStop.test.ts`）。只合成一条会把前几段结论丢掉，
         * 刷新后页面上就少了内容 —— 与实时视图不一致。
         *
         * 过程统计（lightweight）只挂在**最后一条**上：折叠块 header 的
         * 「N 步 / N 段思考」按轮统计，挂多次会让计数翻倍。
         */
        replies.forEach((reply, replyIdx) => {
          const replyText = str(reply.text) ?? ''
          const replyMessageId = str(reply.messageID) ?? `${userId}-reply-${replyIdx}`
          /**
           * text 序号。
           *
           * 前端 partID 规则是 `${messageID}-text-${ordinal}`（见 adaptMessage），
           * 实时 `session.text.delta` 也用同一规则定位 part。骨架必须带回真实序号，
           * 否则「该轮最后一个 text 不是第 0 段」时 delta 会拼到错误位置。
           */
          const replyOrdinal = num(reply.ordinal) ?? 0
          /**
           * content 里 text 的序号必须与真实消息对齐。
           *
           * `adaptMessage` 按 content 数组顺序给 text 编号（0、1、2…），而实时 delta
           * 用 `${messageID}-text-${ordinal}` 定位。若骨架的最终回复真实 ordinal 是 1，
           * 就必须先放一个占位 text 把序号顶到 1，否则 delta 会追加到第 0 段上。
           *
           * 占位段是空字符串 —— `isVisibleTextContent` 会把它过滤掉，不影响渲染。
           */
          const content: Array<Record<string, unknown>> = []
          for (let i = 0; i < replyOrdinal; i += 1) content.push({ type: 'text', text: '' })
          content.push({ type: 'text', text: replyText })

          const isLastReply = replyIdx === replies.length - 1
          const replyCreated = replyCreatedBase + replyIdx
          const replyUsage = rec((reply as { usage?: unknown }).usage)
          const replyTokens = rec(replyUsage.tokens)
          const replyCache = rec(replyTokens.cache)
          const replyTime = rec(replyUsage.time)
          const hasReplyTime = num(replyTime.created) != null || num(replyTime.completed) != null
          const hasReplyTokens = num(replyTokens.input) != null || num(replyTokens.output) != null

          raw.push({
            type: 'assistant',
            id: replyMessageId,
            time: hasReplyTime
              ? {
                  created: num(replyTime.created) ?? replyCreated,
                  ...(num(replyTime.firstToken) != null ? { firstToken: num(replyTime.firstToken) } : {}),
                  ...(num(replyTime.streamed) != null ? { streamed: num(replyTime.streamed) } : {}),
                  completed: num(replyTime.completed) ?? replyCreated,
                }
              : { created: replyCreated, completed: replyCreated },
            ...(hasReplyTokens
              ? {
                  tokens: {
                    input: num(replyTokens.input) ?? 0,
                    output: num(replyTokens.output) ?? 0,
                    reasoning: num(replyTokens.reasoning) ?? 0,
                    cache: {
                      read: num(replyCache.read) ?? 0,
                      write: num(replyCache.write) ?? 0,
                    },
                  },
                  cost: num(replyUsage.cost) ?? 0,
                }
              : {}),
            content,
            /**
             * ⚠️ 骨架的回复消息**必须带 `finish: 'stop'`**。
             *
             * 骨架里的 `replies` 就是服务端筛出来的 `finish=stop` 结论（后端
             * `absorb_assistant` 只把「以正文收尾」的消息收进 replies）。若合成的
             * 消息不带 finish，前端会以为「这一轮没有服务端结论」，只能按位置兜底
             * ——**多条 replies 时只会显示最后一条**，前面的结论凭空消失。
             *
             * 实测（2026-11-01，ARM 主机 ses_e754c2c25ffeR6bIwbgwgBmLQ6）：
             * 该轮有 2 个 stop（90 字 + 101 字）+ 末尾 aborted。骨架正确返回
             * `replies: [90, 101]`，但合成消息没带 finish → 页面只显示 101 字。
             *
             * 关于中断：`replies` 里的每一条都是**已经正常收尾的结论**，
             * 一律 `finish: 'stop'`。轮次末尾那次中断由**另一条**空消息承载
             * （见上面 `replies.length === 0` 之外的分支 / chatPageModel 的
             * `interrupted` 标记）。如果把最后一条 reply 改成 error，前端会
             * 认为它不是结论 → 那条回答被折进壳里（实测只显示 1 条）。
             */
            finish: 'stop',
            ...(isLastReply ? lightweightPayload : {}),
          })
        })
        /**
         * 有结论、但这一轮最后被打断 → 追加一条**空的中断标记消息**。
         *
         * 前端靠「轮内存在 `error.type = aborted` 的 assistant」判定 `interrupted`
         * （在折叠块下方显示「本轮已被中断」）。若只在纯过程轮里放这个标记，
         * 「先成功若干段、最后被打断」的轮次就没有中断提示了。
         *
         * 它内容为空，`chatPageModel` 不会把它放进壳内（见
         * `isAbortedMessage(m.info) && m.content.length === 0` 分支），
         * 也不会被当成结论（没有正文）。
         */
        if (turnInterrupted) {
          raw.push({
            type: 'assistant',
            id: `${userId}-interrupted`,
            time: { created: replyCreatedBase + replies.length, completed: replyCreatedBase + replies.length },
            content: [],
            finish: 'error',
            error: { type: 'aborted', message: 'Step interrupted' },
          })
        }
      }
    }

    const record: SkeletonTurnRecord = { reasoningCount, stepCount }
    const lastReply = replies[replies.length - 1]
    if (lastReply && str(lastReply.messageID)) record.replyMessageID = str(lastReply.messageID)
    if (changedFiles.length > 0) record.changedFiles = changedFiles
    if (durationMs != null) record.durationMs = durationMs
    turns.set(userId, record)
  }

  return { raw, turns, unsettled, backgroundJobs: [...backgroundJobs.values()] }
}
