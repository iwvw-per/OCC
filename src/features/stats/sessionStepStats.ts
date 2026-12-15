// ============================================
// sessionStepStats — 单会话逐轮 / 逐步骤统计折叠
// ============================================
//
// 参考 deepseek-harness 的 client-ui-stats：
// 把当前会话的 Message[] 折叠为 Turn → Step → ToolCall 三层统计，
// 展示上下文占用变化、缓存命中率、模型耗时 vs 工具耗时、TTFT、输出速度与费用。

import type { AssistantMessageInfo, Content, Message, ToolContent } from '../../types/message'
import { getMessageText } from '../../types/message'
import { messageCompletedAt } from '../../store/messagePartMerge'
import { isSyntheticAssistantMessage, mergeIntervalMs, stepGenerationWindow } from '../../hooks/stepThroughput'
import { MAX_TOOL_DURATION_MS, toolTimeWindow } from '../../utils/toolTiming'

export interface StepToolStat {
  readonly id: string
  readonly tool: string
  readonly durationMs: number | null
  readonly status: 'pending' | 'running' | 'completed' | 'error' | 'interrupted'
}

export interface StepStatRow {
  readonly stepIndex: number
  readonly messageId: string
  readonly modelID: string | null
  readonly agent: string | null
  readonly didSummary: string
  readonly contextTokens: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly cacheHitPercent: number | null
  readonly modelMs: number
  readonly toolMs: number
  readonly totalMs: number
  readonly ttftMs: number | null
  readonly tokensPerSec: number | null
  readonly cost: number
  readonly isRunning: boolean
  readonly toolCalls: readonly StepToolStat[]
}

export interface TurnStatRow {
  readonly turnIndex: number
  readonly userMessageId: string
  readonly promptExcerpt: string
  readonly didSummary: string
  readonly steps: readonly StepStatRow[]
  /** 本轮最后一步的上下文占用（input + cacheRead + cacheWrite） */
  readonly latestContextTokens: number
  /** 本轮所有步的累计输入（含缓存读写） */
  readonly cumulativeInputTokens: number
  /** 相比上一轮 latestContextTokens 的增量（首轮或无上下文时为 null） */
  readonly contextDelta: number | null
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheHitPercent: number | null
  readonly modelMs: number
  readonly toolMs: number
  readonly totalMs: number
  readonly cost: number
  readonly toolCount: number
  readonly isRunning: boolean
}

export interface SessionStepTotals {
  readonly turns: number
  readonly steps: number
  readonly latestContextTokens: number
  readonly cumulativeInputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheHitPercent: number | null
  readonly modelMs: number
  readonly toolMs: number
  readonly totalMs: number
  readonly cost: number
  readonly toolCount: number
}

export interface SessionStepStatsSnapshot {
  readonly turns: readonly TurnStatRow[]
  readonly totals: SessionStepTotals
}

function firstLineExcerpt(text: string, maxChars = 72): string {
  const line = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l.length > 0)
  if (!line) return ''
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line
}

function summarizeToolCalls(toolCalls: readonly StepToolStat[]): string {
  if (toolCalls.length === 0) return ''
  const counts = new Map<string, number>()
  for (const call of toolCalls) {
    counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => (count > 1 ? `${name}×${count}` : name))
    .join(', ')
}

function computeCacheHitPercent(inputTotal: number, cacheRead: number): number | null {
  if (inputTotal <= 0) return null
  return Math.round((cacheRead / inputTotal) * 1000) / 10
}

function validPartStart(part: Content): number | null {
  if (part.type !== 'text' && part.type !== 'reasoning') return null
  const start = part.time?.start
  if (typeof start !== 'number' || !Number.isFinite(start) || start <= 0) return null
  return start
}

function computeStepStat(msg: Message, stepIndex: number): StepStatRow {
  const info = msg.info as AssistantMessageInfo
  const tokens = info.tokens
  const rawInput = tokens?.input ?? 0
  const cacheRead = tokens?.cache?.read ?? 0
  const cacheWrite = tokens?.cache?.write ?? 0
  const output = tokens?.output ?? 0
  const reasoning = tokens?.reasoning ?? 0
  const contextTokens = rawInput + cacheRead + cacheWrite

  const toolCalls: StepToolStat[] = []
  const toolIntervals: { start: number; end: number }[] = []
  let earliestPartStart: number | null = null

  for (const part of msg.content) {
    const start = validPartStart(part)
    if (start !== null && (earliestPartStart === null || start < earliestPartStart)) {
      earliestPartStart = start
    }
    if (part.type === 'tool') {
      const tp = part as ToolContent
      const rawTime = 'time' in tp.state ? tp.state.time : undefined
      const win = toolTimeWindow(rawTime)
      if (win) toolIntervals.push(win)
      toolCalls.push({
        id: tp.id,
        tool: tp.tool,
        durationMs: win ? win.end - win.start : null,
        status: tp.state.status,
      })
    }
  }

  const created = info.time?.created ?? 0
  const completed = messageCompletedAt(msg)
  const isRunning = completed === undefined || completed <= created
  const totalMs = !isRunning && completed !== undefined ? Math.max(0, completed - created) : 0
  const toolMs = mergeIntervalMs(toolIntervals)
  const modelMs = !isRunning ? Math.max(0, totalMs - toolMs) : 0

  let ttftMs: number | null = null
  if (created > 0 && earliestPartStart !== null) {
    const delta = earliestPartStart - created
    if (delta >= 0 && delta <= MAX_TOOL_DURATION_MS) {
      ttftMs = delta
    }
  }

  let tokensPerSec: number | null = null
  const totalOut = output + reasoning
  if (!isRunning && totalOut > 0) {
    const genWindow = stepGenerationWindow(msg)
    if (genWindow !== null && genWindow.durationMs > 0) {
      tokensPerSec = Math.round((totalOut / (genWindow.durationMs / 1000)) * 10) / 10
    }
  }

  const toolSummary = summarizeToolCalls(toolCalls)
  const textExcerpt = firstLineExcerpt(getMessageText(msg), 56)
  const didSummary = toolSummary || textExcerpt

  return {
    stepIndex,
    messageId: info.id,
    modelID: info.modelID ?? null,
    agent: info.agent ?? null,
    didSummary,
    contextTokens,
    inputTokens: contextTokens,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    cacheHitPercent: computeCacheHitPercent(contextTokens, cacheRead),
    modelMs,
    toolMs,
    totalMs,
    ttftMs,
    tokensPerSec,
    cost: typeof info.cost === 'number' && Number.isFinite(info.cost) ? info.cost : 0,
    isRunning,
    toolCalls,
  }
}

export function computeSessionStepStats(messages: readonly Message[]): SessionStepStatsSnapshot {
  const rawTurns: Array<{
    userMessageId: string
    promptExcerpt: string
    assistants: Message[]
  }> = []

  for (const msg of messages) {
    if (msg.info.role === 'user') {
      rawTurns.push({
        userMessageId: msg.info.id,
        promptExcerpt: firstLineExcerpt(getMessageText(msg)),
        assistants: [],
      })
    } else if (msg.info.role === 'assistant') {
      if (isSyntheticAssistantMessage(msg)) continue
      if (rawTurns.length === 0) {
        rawTurns.push({
          userMessageId: msg.info.parentID ?? msg.info.id,
          promptExcerpt: '',
          assistants: [msg],
        })
      } else {
        rawTurns[rawTurns.length - 1].assistants.push(msg)
      }
    }
  }

  const turns: TurnStatRow[] = []
  let prevLatestContext: number | null = null

  let totalSteps = 0
  let totalCumulativeInput = 0
  let totalOutput = 0
  let totalReasoning = 0
  let totalCacheRead = 0
  let totalModelMs = 0
  let totalToolMs = 0
  let totalDurationMs = 0
  let totalCost = 0
  let totalToolCount = 0
  let sessionLatestContext = 0

  for (let i = 0; i < rawTurns.length; i++) {
    const raw = rawTurns[i]
    const steps = raw.assistants.map((assistantMsg, idx) => computeStepStat(assistantMsg, idx + 1))

    let latestContextTokens = 0
    let cumulativeInputTokens = 0
    let outputTokens = 0
    let reasoningTokens = 0
    let cacheReadTokens = 0
    let modelMs = 0
    let toolMs = 0
    let totalMs = 0
    let cost = 0
    let isRunning = false
    const allTools: StepToolStat[] = []

    for (const step of steps) {
      if (step.contextTokens > 0) latestContextTokens = step.contextTokens
      cumulativeInputTokens += step.inputTokens
      outputTokens += step.outputTokens
      reasoningTokens += step.reasoningTokens
      cacheReadTokens += step.cacheReadTokens
      modelMs += step.modelMs
      toolMs += step.toolMs
      totalMs += step.totalMs
      cost += step.cost
      if (step.isRunning) isRunning = true
      allTools.push(...step.toolCalls)
    }

    const contextDelta =
      prevLatestContext !== null && latestContextTokens > 0 ? latestContextTokens - prevLatestContext : null
    if (latestContextTokens > 0) {
      prevLatestContext = latestContextTokens
      sessionLatestContext = latestContextTokens
    }

    const lastTextStep = [...steps].reverse().find(s => s.didSummary)
    const didSummary = summarizeToolCalls(allTools) || lastTextStep?.didSummary || ''

    turns.push({
      turnIndex: i + 1,
      userMessageId: raw.userMessageId,
      promptExcerpt: raw.promptExcerpt,
      didSummary,
      steps,
      latestContextTokens,
      cumulativeInputTokens,
      contextDelta,
      outputTokens,
      reasoningTokens,
      cacheReadTokens,
      cacheHitPercent: computeCacheHitPercent(cumulativeInputTokens, cacheReadTokens),
      modelMs,
      toolMs,
      totalMs,
      cost,
      toolCount: allTools.length,
      isRunning,
    })

    totalSteps += steps.length
    totalCumulativeInput += cumulativeInputTokens
    totalOutput += outputTokens
    totalReasoning += reasoningTokens
    totalCacheRead += cacheReadTokens
    totalModelMs += modelMs
    totalToolMs += toolMs
    totalDurationMs += totalMs
    totalCost += cost
    totalToolCount += allTools.length
  }

  return {
    turns,
    totals: {
      turns: turns.length,
      steps: totalSteps,
      latestContextTokens: sessionLatestContext,
      cumulativeInputTokens: totalCumulativeInput,
      outputTokens: totalOutput,
      reasoningTokens: totalReasoning,
      cacheReadTokens: totalCacheRead,
      cacheHitPercent: computeCacheHitPercent(totalCumulativeInput, totalCacheRead),
      modelMs: totalModelMs,
      toolMs: totalToolMs,
      totalMs: totalDurationMs,
      cost: totalCost,
      toolCount: totalToolCount,
    },
  }
}
