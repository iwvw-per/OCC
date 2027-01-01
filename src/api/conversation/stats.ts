// ============================================
// Canonical 统计口径（唯一实现）
// ============================================
// 设计文档 §5.2：折叠条与展开后统计必须来自同一函数。
// toolCount 采用 PTC 合并口径：code 工具（run_code/execute）有成功子调用时
// 只统计 children 叶子，失败或无子调用时按 1 次计。

import type {
  AssistantStep,
  CanonicalToolCallPart,
  ProcessStats,
  ToolCallKind,
} from './canonical'

export interface ToolCountResult {
  toolCount: number
  breakdown: Record<string, number>
  subagentCount: number
}

function addBreakdown(bucket: Record<string, number>, kind: ToolCallKind, count: number): void {
  if (count <= 0) return
  bucket[kind] = (bucket[kind] ?? 0) + count
}

function hasSuccessfulChild(part: CanonicalToolCallPart): boolean {
  const children = part.children ?? []
  if (children.length === 0) return false
  return children.some(child => {
    if (child.status === 'completed') return true
    return hasSuccessfulChild(child)
  })
}

function countToolParts(parts: CanonicalToolCallPart[], bucket: Record<string, number>): { total: number; subagents: number } {
  let total = 0
  let subagents = 0
  for (const part of parts) {
    const children = part.children ?? []
    if (part.kind === 'code' && hasSuccessfulChild(part)) {
      const nested = countToolParts(children, bucket)
      total += nested.total
      subagents += nested.subagents
      continue
    }
    if (children.length > 0 && part.kind !== 'code') {
      // 非 code 但带子调用：自身算 1，再加 children
      const nested = countToolParts(children, bucket)
      addBreakdown(bucket, part.kind, 1)
      total += 1 + nested.total
      subagents += nested.subagents + (part.kind === 'subagent' ? 1 : 0)
      continue
    }
    // code 无成功子调用（失败 / 纯计算 / 0 子调用）按 1 次计
    addBreakdown(bucket, part.kind, 1)
    total += 1
    if (part.kind === 'subagent') subagents += 1
  }
  return { total, subagents }
}

/** 统计一组工具调用（含 PTC 递归）。 */
export function countToolCalls(parts: CanonicalToolCallPart[]): ToolCountResult {
  const breakdown: Record<string, number> = {}
  const { total, subagents } = countToolParts(parts, breakdown)
  return { toolCount: total, breakdown, subagentCount: subagents }
}

/** 从段内全部步骤计算统计（stepCount/reasoningCount/toolCount/...）。 */
export function computeProcessStats(
  steps: AssistantStep[],
  messageCount: number,
  processBytes?: number,
): ProcessStats {
  let reasoningCount = 0
  const toolParts: CanonicalToolCallPart[] = []
  for (const step of steps) {
    if (step.parts.some(part => part.type === 'reasoning' && part.text.trim().length > 0)) {
      reasoningCount += 1
    }
    for (const part of step.parts) {
      if (part.type === 'tool') toolParts.push(part)
    }
  }
  const { toolCount, breakdown, subagentCount } = countToolCalls(toolParts)
  return {
    stepCount: steps.length,
    reasoningCount,
    toolCount,
    ...(subagentCount > 0 ? { subagentCount } : {}),
    ...(Object.keys(breakdown).length > 0 ? { toolBreakdown: breakdown } : {}),
    messageCount,
    ...(processBytes != null ? { processBytes } : {}),
  }
}

/** 轮级 stats = 各段求和（messageCount 同样求和）。 */
export function sumProcessStats(list: ProcessStats[]): ProcessStats {
  const breakdown: Record<string, number> = {}
  let stepCount = 0
  let reasoningCount = 0
  let toolCount = 0
  let subagentCount = 0
  let messageCount = 0
  let processBytes = 0
  let hasBytes = false
  for (const stats of list) {
    stepCount += stats.stepCount
    reasoningCount += stats.reasoningCount
    toolCount += stats.toolCount
    subagentCount += stats.subagentCount ?? 0
    messageCount += stats.messageCount
    if (stats.processBytes != null) {
      processBytes += stats.processBytes
      hasBytes = true
    }
    for (const [kind, count] of Object.entries(stats.toolBreakdown ?? {})) {
      breakdown[kind] = (breakdown[kind] ?? 0) + count
    }
  }
  return {
    stepCount,
    reasoningCount,
    toolCount,
    ...(subagentCount > 0 ? { subagentCount } : {}),
    ...(Object.keys(breakdown).length > 0 ? { toolBreakdown: breakdown } : {}),
    messageCount,
    ...(hasBytes ? { processBytes } : {}),
  }
}