// ============================================
// 右侧定位条条目构建（阶段 2 / 设计文档 §6.4）
// ============================================
// 条目来自 TurnSummary 的全部「人类用户轮次」；触发型轮次/后台回执不进入大纲。
// 近期轮次 1:1 展示，早期轮次按固定窗口聚合（默认约 10 轮一组）。

import type { CanonicalOutcome, TurnSummary } from '../../../api/conversation/canonical'

export interface OutlineSummaryEntry {
  key: string
  kind: 'turn' | 'group'
  turnIds: string[]
  /** 完整用户提问标题（已截断） */
  title: string
  /** 展示标签（如「第 3 轮」「第 1–10 轮（10 轮）」） */
  label: string
  createdAt: number
  outcome?: CanonicalOutcome
  /** 分组聚合时包含的轮次数 */
  count?: number
  /** 传入 loadedTurnIds 时标记是否已加载正文 */
  loaded?: boolean
  /** 所属原始轮次序号（从 1 开始） */
  ordinal: number
  endOrdinal?: number
}

export interface BuildOutlineEntriesOptions {
  /** 最近多少轮保持 1:1（默认 12） */
  recentIndividual?: number
  /** 早期轮次每组合并轮数（默认 10） */
  earlyGroupSize?: number
  /** 已加载正文的 turnId 集合（用于未加载轮次显示刻度） */
  loadedTurnIds?: ReadonlySet<string>
  /** 标题最大长度（默认 80） */
  maxTitleLength?: number
}

const DEFAULT_RECENT = 12
const DEFAULT_GROUP_SIZE = 10
const DEFAULT_TITLE_MAX = 80

export function summarizeOutlineTitle(text: string | undefined, maxLength = DEFAULT_TITLE_MAX): string {
  const normalized = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!normalized) return '（无文字消息）'
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}…` : normalized
}

function humanTurnSummaries(summaries: TurnSummary[]): TurnSummary[] {
  return summaries.filter(summary => summary.user != null)
}

export function buildOutlineEntriesFromSummaries(
  summaries: TurnSummary[],
  options: BuildOutlineEntriesOptions = {},
): OutlineSummaryEntry[] {
  const recentIndividual = options.recentIndividual ?? DEFAULT_RECENT
  const earlyGroupSize = Math.max(1, options.earlyGroupSize ?? DEFAULT_GROUP_SIZE)
  const maxTitle = options.maxTitleLength ?? DEFAULT_TITLE_MAX
  const loaded = options.loadedTurnIds
  const humanTurns = humanTurnSummaries(summaries)
  const total = humanTurns.length
  const recentStart = Math.max(0, total - recentIndividual)
  const entries: OutlineSummaryEntry[] = []

  const early = humanTurns.slice(0, recentStart)
  for (let start = 0; start < early.length; start += earlyGroupSize) {
    const group = early.slice(start, start + earlyGroupSize)
    const startOrdinal = start + 1
    const endOrdinal = start + group.length
    const turnIds = group.map(summary => summary.turnId)
    const first = group[0]!
    const entry: OutlineSummaryEntry = {
      key: `group:${startOrdinal}-${endOrdinal}`,
      kind: 'group',
      turnIds,
      title: summarizeOutlineTitle(first.user?.text, maxTitle),
      label: `第 ${startOrdinal}–${endOrdinal} 轮（${group.length} 轮）`,
      createdAt: first.user?.time ?? 0,
      count: group.length,
      ordinal: startOrdinal,
      endOrdinal,
    }
    if (loaded) entry.loaded = turnIds.every(id => loaded.has(id))
    entries.push(entry)
  }

  humanTurns.slice(recentStart).forEach((summary, offset) => {
    const ordinal = recentStart + offset + 1
    const entry: OutlineSummaryEntry = {
      key: `turn:${summary.turnId}`,
      kind: 'turn',
      turnIds: [summary.turnId],
      title: summarizeOutlineTitle(summary.user?.text, maxTitle),
      label: `第 ${ordinal} 轮`,
      createdAt: summary.user?.time ?? 0,
      outcome: summary.outcome,
      ordinal,
    }
    if (loaded) entry.loaded = loaded.has(summary.turnId)
    entries.push(entry)
  })

  return entries
}


/** 转成现有 OutlineIndex 消费的 sourceEntries 形状（分组点击跳首轮）。 */
export function toOutlineSourceEntries(entries: OutlineSummaryEntry[]): Array<{
  messageId: string
  title: string
  role?: 'user' | 'assistant'
  loaded?: boolean
}> {
  const result: Array<{ messageId: string; title: string; role?: 'user' | 'assistant'; loaded?: boolean }> = []
  for (const entry of entries) {
    const messageId = entry.turnIds[0]
    if (!messageId) continue
    result.push({
      messageId,
      title: entry.kind === 'group' ? `${entry.label} · ${entry.title}` : entry.title,
      role: 'user',
      ...(entry.loaded != null ? { loaded: entry.loaded } : {}),
    })
  }
  return result
}
