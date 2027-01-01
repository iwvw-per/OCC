// ============================================
// StepProjector — ResolvedTurn → RowModel[]（阶段 2）
// ============================================
// 只依赖 canonical 的 Part.kind / status / children；不读工具名字符串做分类。
// 支持：StepDetail 放置策略、PTC 透明穿透、相邻 read/file 合并组（key 用首 partId）、
// 每行稳定 key 以便虚拟列表行级复用。

import type { AssistantStep, CanonicalToolCallPart } from '../../../api/conversation/canonical'
import type { StepDetail } from '../../message/stepDetail'
import type {
  NoticeRowModel,
  ResolvedSegment,
  ResolvedTurn,
  RowModel,
  RowViaBadge,
  SemanticBlock,
  TriggerRowModel,
  UserRowModel,
} from './rowModel'
import { expandSemanticBlocks } from './rowModel'
import type { ConversationSnapshot } from '../../../api/conversation/canonical'
import { estimateStepBytes, shouldUseStepShell, trimStepsToShell } from '../../../api/conversation/stepShell'
import { assembleSnapshot } from './turnAssembler'

export interface ProjectRowsOptions {
  stepDetail: StepDetail
  /** 外层已渲染最终回答时跳过 final-answer 行，避免重复 */
  excludeFinalText?: boolean
  isLatestTurn?: boolean
  /** 大轮次自动启用步骤壳裁剪（默认开启；测试可显式关闭） */
  enableStepShell?: boolean
}

export interface ProjectedSegmentRows {
  segmentId: string
  rows: RowModel[]
}

export interface ToolDisplayItem {
  part: CanonicalToolCallPart
  via?: RowViaBadge
}

function isSuccessfulCodeWrapper(part: CanonicalToolCallPart): boolean {
  if (part.kind !== 'code') return false
  if (part.status !== 'completed') return false
  if (part.error) return false
  const ownText = part.result.text?.trim() ?? ''
  if (ownText.length > 0) return false
  return (part.children?.length ?? 0) > 0
}

/** PTC 透明穿透：成功且仅作代理包装的 code 父 part 扁平输出其叶子 children。 */
export function flattenToolPartsForProjection(
  parts: CanonicalToolCallPart[],
  via?: RowViaBadge,
): ToolDisplayItem[] {
  const out: ToolDisplayItem[] = []
  for (const part of parts) {
    if (isSuccessfulCodeWrapper(part)) {
      const childVia: RowViaBadge = { callId: part.callId, nameRaw: part.nameRaw }
      out.push(...flattenToolPartsForProjection(part.children ?? [], childVia))
      continue
    }
    out.push(via ? { part, via } : { part })
  }
  return out
}

function normalizeFilePath(part: CanonicalToolCallPart): string {
  const input = part.input
  const raw =
    (typeof input.filePath === 'string' && input.filePath) ||
    (typeof input.filepath === 'string' && input.filepath) ||
    (typeof input.path === 'string' && input.path) ||
    part.result.files?.[0]?.path ||
    ''
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').trim()
}

function placementKeyForTool(part: CanonicalToolCallPart): keyof StepDetail {
  switch (part.kind) {
    case 'shell':
      return 'shell'
    case 'edit':
      return 'edit'
    case 'subagent':
      return 'subagents'
    default:
      return 'tools'
  }
}

function shouldHideTool(part: CanonicalToolCallPart, detail: StepDetail): boolean {
  return detail[placementKeyForTool(part)].placement === 'hidden'
}

function toolDefaultExpanded(part: CanonicalToolCallPart, detail: StepDetail): boolean {
  const entry = detail[placementKeyForTool(part)] as { details?: 'collapsed' | 'expanded' }
  return entry.details === 'expanded'
}

/**
 * 将一组工具 part（已穿透 PTC）按顺序分桶：
 * 相邻 read → read-group；相邻同文件 edit → file-group；subagent 独立；其余独立 tool。
 */
export function groupProjectedToolItems(
  items: ToolDisplayItem[],
  detail: StepDetail,
  turnId: string,
  stepId: string,
): SemanticBlock[] {
  const blocks: SemanticBlock[] = []
  const visible = items.filter(item => !shouldHideTool(item.part, detail))
  let index = 0
  while (index < visible.length) {
    const item = visible[index]!
    const part = item.part

    if (part.kind === 'read') {
      const group = [item]
      while (index + group.length < visible.length) {
        const next = visible[index + group.length]!
        if (next.part.kind !== 'read') break
        group.push(next)
      }
      const first = group[0]!.part
      blocks.push({
        kind: 'read-group',
        key: `turn:${turnId}:step:${stepId}:read:${first.id}`,
        parts: group.map(entry => entry.part),
        // 仅当组内共享同一父调用（同一 run_code 穿透出来）时保留 via 徽章
        ...(group.every(entry => entry.via?.callId === group[0]!.via?.callId) && group[0]!.via
          ? { via: group[0]!.via }
          : {}),
      })
      index += group.length
      continue
    }

    if (part.kind === 'edit') {
      const fileKey = normalizeFilePath(part)
      const group = [item]
      while (index + group.length < visible.length) {
        const next = visible[index + group.length]!
        if (next.part.kind !== 'edit') break
        if (normalizeFilePath(next.part) !== fileKey) break
        group.push(next)
      }
      // 即使 fileKey 为空也按相邻 edit 归组（key 仍用首个 partId 保证稳定）
      blocks.push({
        kind: 'file-group',
        key: `turn:${turnId}:step:${stepId}:file-group:${part.id}`,
        fileKey,
        parts: group.map(entry => entry.part),
        defaultExpanded: toolDefaultExpanded(part, detail),
      })
      index += group.length
      continue
    }

    if (part.kind === 'subagent') {
      blocks.push({
        kind: 'subagent',
        key: `turn:${turnId}:step:${stepId}:subagent:${part.id}`,
        part,
      })
      index += 1
      continue
    }

    blocks.push({
      kind: 'tool',
      key: `turn:${turnId}:step:${stepId}:part:${part.id}`,
      part,
      ...(item.via ? { via: item.via } : {}),
    })
    index += 1
  }
  return blocks
}

/** 单步 → 语义块（保持 part 原始顺序，连续工具聚为一段再分桶）。 */
export function projectStepBlocks(
  step: AssistantStep,
  detail: StepDetail,
  options: { finalPartIds?: ReadonlySet<string> } = {},
): SemanticBlock[] {
  const blocks: SemanticBlock[] = []
  const finalPartIds = options.finalPartIds ?? new Set<string>()
  let toolBuffer: CanonicalToolCallPart[] = []

  const flushTools = () => {
    if (toolBuffer.length === 0) return
    const flattened = flattenToolPartsForProjection(toolBuffer)
    blocks.push(...groupProjectedToolItems(flattened, detail, step.turnId, step.id))
    toolBuffer = []
  }

  for (const part of step.parts) {
    if (part.type === 'tool') {
      toolBuffer.push(part)
      continue
    }
    flushTools()
    if (part.type === 'reasoning') {
      if (detail.thinking.placement === 'hidden') continue
      if (!part.text.trim()) continue
      blocks.push({
        kind: 'reasoning',
        key: `turn:${step.turnId}:step:${step.id}:reasoning:${part.id}`,
        partId: part.id,
        text: part.text,
        defaultExpanded: detail.thinking.details === 'expanded',
        ...(part.isStreaming ? { isStreaming: true } : {}),
      })
      continue
    }
    if (part.type === 'text') {
      if (finalPartIds.has(part.id)) continue
      if (detail.commentary.placement === 'hidden') continue
      if (!part.text.trim()) continue
      blocks.push({
        kind: 'commentary',
        key: `turn:${step.turnId}:step:${step.id}:commentary:${part.id}`,
        partId: part.id,
        text: part.text,
        ...(part.isStreaming ? { isStreaming: true } : {}),
      })
    }
  }
  flushTools()

  if (step.error) {
    blocks.push({
      kind: 'error',
      key: `turn:${step.turnId}:step:${step.id}:error`,
      error: step.error,
    })
  }
  return blocks
}

function finalPartIdsByStep(segment: ResolvedSegment): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  for (const answer of segment.finalAnswers) {
    let set = map.get(answer.stepId)
    if (!set) {
      set = new Set<string>()
      map.set(answer.stepId, set)
    }
    for (const id of answer.partIds) set.add(id)
  }
  return map
}

function pushTriggerRow(
  rows: RowModel[],
  turnId: string,
  segment: ResolvedSegment,
): void {
  const trigger = segment.trigger
  if (trigger.kind === 'user' || trigger.kind === 'background-task') return
  const messageId = trigger.messageId
  rows.push({
    key: `turn:${turnId}:segment:${segment.segmentId}:trigger:${messageId}`,
    kind: 'trigger',
    turnId,
    messageId,
    trigger,
  } satisfies TriggerRowModel)
}

/**
 * 跨 step 合并相邻同类分组：key 保留组内首个 partId（流式新增时不重置展开态），
 * 仅当两行之间没有其他行（说明/工具/最终回复）时合并。
 */
export function mergeAdjacentGroupRows(rows: RowModel[]): RowModel[] {
  const out: RowModel[] = []
  for (const row of rows) {
    const last = out[out.length - 1]
    if (row.kind === 'read-group' && last?.kind === 'read-group') {
      const sameVia = last.via?.callId === row.via?.callId
      out[out.length - 1] = {
        ...last,
        parts: [...last.parts, ...row.parts],
        ...(sameVia && last.via ? { via: last.via } : { via: undefined }),
      }
      continue
    }
    if (
      row.kind === 'file-group' &&
      last?.kind === 'file-group' &&
      last.fileKey === row.fileKey
    ) {
      out[out.length - 1] = {
        ...last,
        parts: [...last.parts, ...row.parts],
      }
      continue
    }
    out.push(row)
  }
  return out
}

/** ResolvedTurn → RowModel[]（含用户行、触发行、步骤行、最终回复、改动文件、footer）。 */
export function projectTurnRows(resolved: ResolvedTurn, options: ProjectRowsOptions): RowModel[] {
  const rows: RowModel[] = []
  if (resolved.user) {
    rows.push({
      key: `turn:${resolved.turnId}:user`,
      kind: 'user',
      turnId: resolved.turnId,
      messageId: resolved.user.id,
      text: resolved.user.text,
      createdAt: resolved.user.time.created,
      attachments: resolved.user.attachments,
    } satisfies UserRowModel)
  }
  const multiSegment = resolved.segments.length > 1
  const lastSegmentIndex = resolved.segments.length - 1
  const lastAnswerKey =
    resolved.finalAnswers.length > 0
      ? `${resolved.finalAnswers[resolved.finalAnswers.length - 1]!.stepId}:${resolved.finalAnswers[resolved.finalAnswers.length - 1]!.partIds[0] ?? ''}`
      : null

  for (let segmentIndex = 0; segmentIndex < resolved.segments.length; segmentIndex += 1) {
    const segment = resolved.segments[segmentIndex]!
    const segmentRows: RowModel[] = []
    pushTriggerRow(segmentRows, resolved.turnId, segment)
    if (multiSegment) {
      segmentRows.push({
        key: `turn:${resolved.turnId}:segment:${segment.segmentId}`,
        kind: 'segment',
        turnId: resolved.turnId,
        segmentId: segment.segmentId,
        trigger: segment.trigger,
        outcome: segment.outcome,
        ...(segment.noFinalReason ? { noFinalReason: segment.noFinalReason } : {}),
        stats: segment.processStats,
        ...(segment.time.durationMs != null ? { durationMs: segment.time.durationMs } : {}),
        ...(segment.anchor ? { anchor: segment.anchor } : {}),
      })
    }

    const finalPartIds = finalPartIdsByStep(segment)
    // 大轮次（processBytes>1MB / stepCount>150 或单步原始体量超阈值）先裁剪为步骤壳：
    // 不把海量工具输出/diff/大 input 挂进 DOM；阶段二点开工具卡时再从完整轮次缓存取。
    const hugeStep = segment.steps.some(step => estimateStepBytes(step) > 1_000_000)
    const renderSteps =
      options.enableStepShell !== false && (shouldUseStepShell(resolved.processStats) || hugeStep)
        ? trimStepsToShell(segment.steps).steps
        : segment.steps
    for (const step of renderSteps) {
      const blocks = projectStepBlocks(step, options.stepDetail, {
        finalPartIds: finalPartIds.get(step.id),
      })
      segmentRows.push(...expandSemanticBlocks(resolved.turnId, step.id, blocks))
    }

    if (!options.excludeFinalText) {
      segment.finalAnswers.forEach((answer, answerIndex) => {
        const answerKey = `${answer.stepId}:${answer.partIds[0] ?? ''}`
        segmentRows.push({
          key: `turn:${resolved.turnId}:step:${answer.stepId}:final:${answer.partIds[0] ?? answerIndex}`,
          kind: 'final-answer',
          turnId: resolved.turnId,
          stepId: answer.stepId,
          partIds: answer.partIds,
          text: answer.text,
          ...(answer.truncated ? { truncated: true } : {}),
          isLatestFinal:
            (options.isLatestTurn ?? false) &&
            segmentIndex === lastSegmentIndex &&
            lastAnswerKey === answerKey,
        })
      })
    }
    rows.push(...mergeAdjacentGroupRows(segmentRows))
  }

  if (resolved.changedFiles.length > 0) {
    rows.push({
      key: `turn:${resolved.turnId}:changed-files`,
      kind: 'changed-files',
      turnId: resolved.turnId,
      files: resolved.changedFiles,
    })
  }

  rows.push({
    key: `turn:${resolved.turnId}:footer`,
    kind: 'footer',
    turnId: resolved.turnId,
    outcome: resolved.outcome,
    ...(resolved.noFinalReason ? { noFinalReason: resolved.noFinalReason } : {}),
    stats: resolved.processStats,
    ...(resolved.time.durationMs != null ? { durationMs: resolved.time.durationMs } : {}),
    ...(resolved.outcome === 'interrupted' ? { interrupted: true } : {}),
  })
  return rows
}

export interface ProjectSnapshotOptions extends ProjectRowsOptions {
  notices?: boolean
}

/**
 * 整会话 RowModel：按锚点 orderKey 归并 turn rows / notices / compactions。
 * 投影层用 orderKey 排序，禁止依赖墙钟时间。
 */
export function projectSnapshotRows(
  snapshot: ConversationSnapshot,
  options: ProjectRowsOptions,
): RowModel[] {
  const turns = assembleSnapshot(snapshot)
  interface OrderedChunk {
    orderKey: number
    seq: number
    rows: RowModel[]
  }
  const chunks: OrderedChunk[] = []
  let seq = 0
  const lastTurnIndex = turns.length - 1
  turns.forEach((turn, index) => {
    chunks.push({
      orderKey: turn.anchor?.orderKey ?? index * 1_000_000,
      seq: seq++,
      rows: projectTurnRows(turn, { ...options, isLatestTurn: options.isLatestTurn ?? index === lastTurnIndex }),
    })
  })

  for (const notice of snapshot.notices) {
    // 后台任务回执不在前台消息流显示，只在后台任务面板/工作状态中呈现。
    if (notice.kind === 'background-task') continue
    const turnId = `notice:${notice.id}`
    const row: NoticeRowModel = {
      key: `notice:${notice.kind}:${notice.id}`,
      kind: 'notice',
      turnId,
      notice,
    }
    chunks.push({ orderKey: notice.anchor.orderKey, seq: seq++, rows: [row] })
  }

  chunks.sort((a, b) => (a.orderKey === b.orderKey ? a.seq - b.seq : a.orderKey - b.orderKey))
  return chunks.flatMap(chunk => chunk.rows)
}

/** 段级 RowModel（展开单个 ExecutionSegment 时使用）。 */
export function projectSegmentRows(resolved: ResolvedTurn, segment: ResolvedSegment, options: ProjectRowsOptions): ProjectedSegmentRows {
  const single: ResolvedTurn = {
    ...resolved,
    segments: [segment],
    steps: segment.steps,
    finalAnswers: segment.finalAnswers,
    processStats: segment.processStats,
    time: segment.time,
    changedFiles: segment.changedFiles,
  }
  const rows = projectTurnRows(single, options).filter(row => row.kind !== 'user')
  return { segmentId: segment.segmentId, rows }
}
