// ============================================
// RowModel 行对象复用（阶段 2）
// ============================================
// 流式/快照重建时，未变化的行复用旧 RowModel 对象，避免 VirtualRow/ProjectedRowView
// 整表重渲染；按 key 对齐，结构等价即可复用。历史纯文本/统计行可跨快照重建复用。

import type { RowModel, SemanticBlock } from './rowModel'
import type { CanonicalToolCallPart } from '../../../api/conversation/canonical'

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameStats(a: RowModel extends never ? never : { stepCount: number; reasoningCount: number; toolCount: number; messageCount: number; subagentCount?: number }, b: typeof a): boolean {
  return (
    a.stepCount === b.stepCount &&
    a.reasoningCount === b.reasoningCount &&
    a.toolCount === b.toolCount &&
    a.messageCount === b.messageCount &&
    (a.subagentCount ?? 0) === (b.subagentCount ?? 0)
  )
}

function sameAttachments(
  a: Array<{ id: string; name: string; mime: string }>,
  b: Array<{ id: string; name: string; mime: string }>,
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].name !== b[i].name || a[i].mime !== b[i].mime) return false
  }
  return true
}

function sameFiles(
  a: Array<{ path: string; additions?: number; deletions?: number }>,
  b: Array<{ path: string; additions?: number; deletions?: number }>,
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].path !== b[i].path || a[i].additions !== b[i].additions || a[i].deletions !== b[i].deletions) return false
  }
  return true
}

function sameTrigger(a: RowModel & { kind: 'trigger' }, b: RowModel & { kind: 'trigger' }): boolean {
  const ta = a.trigger
  const tb = b.trigger
  if (ta === tb) return true
  if (ta.kind !== tb.kind) return false
  if (ta.kind === 'background-task' && tb.kind === 'background-task') {
    return ta.noticeId === tb.noticeId && sameStringArray(ta.taskIds, tb.taskIds)
  }
  if (ta.kind !== 'background-task' && tb.kind !== 'background-task') {
    return (
      ta.messageId === tb.messageId &&
      ta.label === tb.label &&
      ta.title === tb.title &&
      ta.placement === tb.placement
    )
  }
  return false
}


function sameFilesLoose(
  a: Array<{ path: string; additions?: number; deletions?: number }> | undefined,
  b: Array<{ path: string; additions?: number; deletions?: number }> | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return sameFiles(a, b)
}

function sameToolResult(a: CanonicalToolCallPart['result'], b: CanonicalToolCallPart['result']): boolean {
  if (a === b) return true
  return (
    a.text === b.text &&
    a.exitCode === b.exitCode &&
    a.diff === b.diff &&
    a.background === b.background &&
    a.rawDetails === b.rawDetails &&
    sameFilesLoose(a.files, b.files) &&
    a.childSession?.id === b.childSession?.id &&
    a.childSession?.background === b.childSession?.background &&
    a.childSession?.taskId === b.childSession?.taskId &&
    a.timing?.startedAt === b.timing?.startedAt &&
    a.timing?.endedAt === b.timing?.endedAt &&
    a.timing?.durationMs === b.timing?.durationMs
  )
}

/** 工具 part 结构等价：历史步骤保持引用复用，仅当前流式步骤会产生新行对象。 */
export function sameCanonicalToolPart(a: CanonicalToolCallPart, b: CanonicalToolCallPart): boolean {
  if (a === b) return true
  if (
    a.id !== b.id ||
    a.callId !== b.callId ||
    a.parentId !== b.parentId ||
    a.nameRaw !== b.nameRaw ||
    a.kind !== b.kind ||
    a.status !== b.status ||
    a.error !== b.error
  ) {
    return false
  }
  if (a.input !== b.input) {
    // 输入对象若重新构造，比较键值与引用（通常历史 part 复用同一个 input 对象）
    const aKeys = Object.keys(a.input)
    const bKeys = Object.keys(b.input)
    if (aKeys.length !== bKeys.length) return false
    for (const key of aKeys) {
      if (a.input[key] !== b.input[key]) return false
    }
  }
  if (!sameToolResult(a.result, b.result)) return false
  if (a.time?.created !== b.time?.created || a.time?.completed !== b.time?.completed || a.time?.ran !== b.time?.ran) {
    return false
  }
  const ac = a.children ?? []
  const bc = b.children ?? []
  if (ac.length !== bc.length) return false
  for (let i = 0; i < ac.length; i += 1) {
    if (!sameCanonicalToolPart(ac[i]!, bc[i]!)) return false
  }
  return true
}

function sameToolParts(a: CanonicalToolCallPart[], b: CanonicalToolCallPart[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (!sameCanonicalToolPart(a[i]!, b[i]!)) return false
  return true
}

function sameBlocks(_a: SemanticBlock[], _b: SemanticBlock[]): boolean {
  return false
}

export function sameRowModel(a: RowModel, b: RowModel): boolean {
  if (a === b) return true
  if (a.kind !== b.kind || a.key !== b.key || a.turnId !== b.turnId) return false
  switch (a.kind) {
    case 'user': {
      if (b.kind !== 'user') return false
      return (
        a.messageId === b.messageId &&
        a.text === b.text &&
        a.createdAt === b.createdAt &&
        sameAttachments(a.attachments, b.attachments)
      )
    }
    case 'trigger': {
      if (b.kind !== 'trigger') return false
      return a.messageId === b.messageId && sameTrigger(a, b)
    }
    case 'notice': {
      if (b.kind !== 'notice') return false
      const na = a.notice
      const nb = b.notice
      if (na.id !== nb.id || na.kind !== nb.kind || na.anchor.orderKey !== nb.anchor.orderKey) return false
      if (na.kind === 'background-task' && nb.kind === 'background-task') {
        return na.text === nb.text && sameStringArray(na.taskIds, nb.taskIds)
      }
      if (na.kind !== 'background-task' && nb.kind !== 'background-task') {
        return na.text === nb.text
      }
      return false
    }
    case 'segment': {
      if (b.kind !== 'segment') return false
      return (
        a.segmentId === b.segmentId &&
        a.outcome === b.outcome &&
        a.noFinalReason === b.noFinalReason &&
        a.durationMs === b.durationMs &&
        sameStats(a.stats, b.stats) &&
        sameTrigger({ ...a, kind: 'trigger', trigger: a.trigger } as never, { ...b, kind: 'trigger', trigger: b.trigger } as never)
      )
    }
    case 'commentary': {
      if (b.kind !== 'commentary') return false
      return (
        a.partId === b.partId &&
        a.text === b.text &&
        a.isReasoning === b.isReasoning &&
        a.isStreaming === b.isStreaming
      )
    }
    case 'final-answer': {
      if (b.kind !== 'final-answer') return false
      return (
        a.text === b.text &&
        a.truncated === b.truncated &&
        a.isLatestFinal === b.isLatestFinal &&
        a.isStreaming === b.isStreaming &&
        sameStringArray(a.partIds, b.partIds)
      )
    }
    case 'tool':
      return b.kind === 'tool' && sameCanonicalToolPart(a.part, b.part) && a.via?.callId === b.via?.callId
    case 'read-group':
      return b.kind === 'read-group' && sameToolParts(a.parts, b.parts) && a.via?.callId === b.via?.callId
    case 'file-group':
      return b.kind === 'file-group' && sameToolParts(a.parts, b.parts) && a.fileKey === b.fileKey
    case 'subagent':
      return b.kind === 'subagent' && sameCanonicalToolPart(a.part, b.part)
    case 'changed-files':
      return b.kind === 'changed-files' && sameFiles(a.files, b.files)
    case 'error':
      return (
        b.kind === 'error' &&
        a.error.name === b.error.name &&
        a.error.message === b.error.message &&
        a.error.type === b.error.type
      )
    case 'footer':
      return (
        b.kind === 'footer' &&
        a.outcome === b.outcome &&
        a.noFinalReason === b.noFinalReason &&
        a.durationMs === b.durationMs &&
        a.interrupted === b.interrupted &&
        sameStats(a.stats, b.stats)
      )
    case 'step':
      return (
        b.kind === 'step' &&
        a.stepId === b.stepId &&
        a.ordinal === b.ordinal &&
        a.outcome === b.outcome &&
        a.isStreaming === b.isStreaming &&
        sameBlocks(a.blocks, b.blocks)
      )
  }
}

/** 按 key 复用未变行；数组本身若完全未变则复用 previous 引用。 */
export function reuseRowModels(previous: RowModel[] | undefined, next: RowModel[]): RowModel[] {
  if (!previous || previous.length === 0) return next
  const prevByKey = new Map(previous.map(row => [row.key, row]))
  let allSame = previous.length === next.length
  const result = new Array<RowModel>(next.length)
  for (let i = 0; i < next.length; i++) {
    const row = next[i]!
    const prev = prevByKey.get(row.key)
    if (prev && sameRowModel(prev, row)) {
      result[i] = prev
      if (previous[i] !== prev) allSame = false
    } else {
      result[i] = row
      allSame = false
    }
  }
  return allSame ? previous : result
}
