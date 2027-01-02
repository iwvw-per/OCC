/**
 * ToolGroup / ContextStepGroup 共用的工具步骤摘要生成逻辑。
 */
import type { ToolPart } from '../../types/message'
import { isBackgroundSubagentRunning, isSubagentToolName } from './subagentUtils'
import { isBackgroundTaskToolName, isQuestionToolName } from './tools/toolIdentity'

type ToolSummaryCategory =
  | 'execute'
  | 'write'
  | 'edit'
  | 'read'
  | 'search'
  | 'list'
  | 'network'
  | 'task'
  | 'background'
  | 'plan'
  | 'todo'
  | 'question'
  | 'skill'
  | 'think'
  | 'other'

type ToolSummaryPhase = 'done' | 'active' | 'failed'

export interface SummarySegment {
  text: string
  type: 'normal' | 'error' | 'active'
  /** 该片段对应的工具类别；移动端据此把类别图标内联到「对应操作」文字旁 */
  category?: ToolSummaryCategory
  /** 片段内含计数时标记出来：摘要渲染会高亮数字并在变化时滚动切换 */
  count?: number
}

/**
 * 类别 → 取图标用的代表工具名（交给 `getToolIcon`）。
 * 桌面端用独立的 ToolIconStrip（按调用逐个图标）；移动端空间紧张，
 * 改为在每个操作文字旁内联一个类别图标，故需要这个映射。
 */
export const SUMMARY_CATEGORY_TOOL: Record<ToolSummaryCategory, string> = {
  execute: 'execute',
  write: 'write',
  edit: 'edit',
  read: 'read',
  search: 'grep',
  list: 'glob',
  network: 'webfetch',
  task: 'task',
  background: 'task_output',
  plan: 'timeline_tree',
  todo: 'todowrite',
  question: 'question',
  skill: 'skill',
  think: 'think',
  other: 'tool',
}

export function isToolPartActive(part: ToolPart): boolean {
  return part.state.status === 'running' || part.state.status === 'pending'
}

export function getToolSummaryCategory(toolName: string): ToolSummaryCategory {
  const lower = toolName.toLowerCase()

  if (lower.includes('timeline_')) return 'plan'
  if (lower.includes('todo')) return 'todo'
  if (isSubagentToolName(lower)) return 'task'
  if (isBackgroundTaskToolName(lower)) return 'background'
  if (isQuestionToolName(lower)) return 'question'
  if (lower.includes('skill')) return 'skill'
  if (
    lower === 'execute' ||
    lower.includes('bash') ||
    lower === 'sh' ||
    lower.includes('cmd') ||
    lower.includes('terminal') ||
    lower.includes('shell')
  ) {
    return 'execute'
  }
  if (lower.includes('write') || lower.includes('save')) {
    return 'write'
  }
  if (lower.includes('edit') || lower.includes('replace') || lower.includes('patch')) {
    return 'edit'
  }
  if (
    lower.includes('web') ||
    lower.includes('fetch') ||
    lower.includes('http') ||
    lower.includes('browse') ||
    lower.includes('network') ||
    lower.includes('exa')
  ) {
    return 'network'
  }
  if (lower.includes('read') || lower.includes('cat')) return 'read'
  if (lower.includes('grep') || lower.includes('search')) return 'search'
  if (lower.includes('glob') || lower.includes('find')) return 'list'
  if (lower.includes('think') || lower.includes('reason') || lower.includes('plan')) return 'think'
  return 'other'
}

function formatToolSummarySegment(
  category: ToolSummaryCategory,
  count: number,
  phase: ToolSummaryPhase,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  const key = `toolSteps.${category}${phase.charAt(0).toUpperCase()}${phase.slice(1)}`
  return t(key, { count })
}

/** 运行中工具类别的实时提示（「正在执行命令」「正在调用工具」等），展示在处理行头部。 */
export function buildActiveToolStepHints(
  parts: ToolPart[],
  t: (key: string, opts?: Record<string, unknown>) => string,
): string[] {
  const order: ToolSummaryCategory[] = []
  const activeMap = new Map<ToolSummaryCategory, number>()
  for (const part of parts) {
    const active = isBackgroundSubagentRunning(part) || isToolPartActive(part)
    if (!active) continue
    const cat = getToolSummaryCategory(part.tool)
    if (!activeMap.has(cat)) {
      order.push(cat)
      activeMap.set(cat, 0)
    }
    activeMap.set(cat, (activeMap.get(cat) || 0) + 1)
  }
  return order.map(cat => formatToolSummarySegment(cat, activeMap.get(cat) || 0, 'active', t))
}

export function buildDescriptiveToolStepsSummary(
  parts: ToolPart[],
  t: (key: string, opts?: Record<string, unknown>) => string,
): SummarySegment[] {
  const sep = t('toolSteps.separator')
  const segments: SummarySegment[] = []

  const categoryOrder: ToolSummaryCategory[] = []
  const doneMap = new Map<ToolSummaryCategory, number>()
  const failedMap = new Map<ToolSummaryCategory, number>()
  const activeMap = new Map<ToolSummaryCategory, number>()

  for (const part of parts) {
    const cat = getToolSummaryCategory(part.tool)
    if (!doneMap.has(cat)) {
      categoryOrder.push(cat)
      doneMap.set(cat, 0)
      failedMap.set(cat, 0)
      activeMap.set(cat, 0)
    }
    // 后台子代理：父工具已完成但子会话仍在跑，归为活跃，不计入已完成。
    if (isBackgroundSubagentRunning(part)) {
      activeMap.set(cat, (activeMap.get(cat) || 0) + 1)
      continue
    }
    if (part.state.status === 'completed' || part.state.status === 'interrupted') {
      doneMap.set(cat, (doneMap.get(cat) || 0) + 1)
    } else if (part.state.status === 'error') {
      failedMap.set(cat, (failedMap.get(cat) || 0) + 1)
    } else {
      activeMap.set(cat, (activeMap.get(cat) || 0) + 1)
    }
  }

  const finishedCategories = categoryOrder.filter(cat => (doneMap.get(cat) || 0) > 0 || (failedMap.get(cat) || 0) > 0)

  const pushFinishedSegments = (cats: ToolSummaryCategory[]) => {
    for (const cat of cats) {
      const total = (doneMap.get(cat) || 0) + (failedMap.get(cat) || 0)
      if (total <= 0) continue
      if (segments.length > 0) segments.push({ text: sep, type: 'normal' })
      // 失败数不在摘要里单独展示（不显示「N 次失败」/红色告警），只保留该类别总数；
      // 失败详情仍在展开后的工具行里可见。
      segments.push({ text: formatToolSummarySegment(cat, total, 'done', t), type: 'normal', category: cat, count: total })
    }
  }

  // 所有已完成的工具类别都按同一格式列出（类别名 + 数量），不再把超出的类别
  // 合并成含义不明的「等 N 项」（N 是剩余类别的调用总数，容易被误读成命令数）。
  pushFinishedSegments(finishedCategories)

  if (segments.length === 0) {
    // 还没有任何完成的工具步骤（工具正在执行/等待）：按活跃类别显示
    // 「正在执行命令 / 正在读取文件」等提示，而不是令人困惑的「0/N 步」。
    const activeCategories = categoryOrder.filter(cat => (activeMap.get(cat) || 0) > 0)
    if (activeCategories.length > 0) {
      for (const cat of activeCategories) {
        if (segments.length > 0) segments.push({ text: sep, type: 'normal' })
        segments.push({
          text: formatToolSummarySegment(cat, activeMap.get(cat) || 0, 'active', t),
          type: 'active',
          category: cat,
        })
      }
    } else {
      return [{ text: t('stepsCount', { done: 0, total: parts.length }), type: 'normal' }]
    }
  }

  let isFirstContent = true
  for (const seg of segments) {
    if (seg.text === sep) continue
    if (isFirstContent) {
      isFirstContent = false
      continue
    }
    seg.text = seg.text.charAt(0).toLowerCase() + seg.text.slice(1)
  }

  return segments
}
