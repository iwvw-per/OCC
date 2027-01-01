// ============================================
// RowModel — 行级可虚拟化投影模型（阶段 2）
// ============================================
// TurnAssembler 产出 ResolvedTurn，StepProjector 产出本文件的 RowModel[]。
// 视图层只消费 RowModel，不再读后端 metadata / 猜最终回复。

import type {
  AttachmentRef,
  CanonicalError,
  CanonicalNotice,
  CanonicalOutcome,
  CanonicalToolCallPart,
  CanonicalTurn,
  FileChange,
  NoFinalReason,
  ProcessStats,
  SegmentRange,
  SegmentTrigger,
  TimelineAnchor,
} from '../../../api/conversation/canonical'

export interface RowViaBadge {
  callId: string
  nameRaw: string
}

export interface RowBase {
  key: string
  turnId: string
  stepId?: string
}

export interface StepRowModel extends RowBase {
  kind: 'step'
  stepId: string
  ordinal: number
  outcome: string
  isStreaming?: boolean
  blocks: SemanticBlock[]
}

export interface CommentaryRowModel extends RowBase {
  kind: 'commentary'
  partId: string
  text: string
  /** 该行来自 reasoning 思考块（视图层据此使用思考样式） */
  isReasoning?: boolean
  isStreaming?: boolean
}

export interface FinalAnswerRowModel extends RowBase {
  kind: 'final-answer'
  partIds: string[]
  text: string
  truncated?: boolean
  isLatestFinal: boolean
  isStreaming?: boolean
}

export interface ToolRowModel extends RowBase {
  kind: 'tool'
  part: CanonicalToolCallPart
  defaultExpanded?: boolean
  via?: RowViaBadge
}

export interface ReadGroupRowModel extends RowBase {
  kind: 'read-group'
  parts: CanonicalToolCallPart[]
  via?: RowViaBadge
}

export interface FileGroupRowModel extends RowBase {
  kind: 'file-group'
  fileKey: string
  parts: CanonicalToolCallPart[]
  defaultExpanded?: boolean
}

export interface SubagentRowModel extends RowBase {
  kind: 'subagent'
  part: CanonicalToolCallPart
}

export interface ChangedFilesRowModel extends RowBase {
  kind: 'changed-files'
  files: FileChange[]
}

export interface ErrorRowModel extends RowBase {
  kind: 'error'
  error: CanonicalError
}

export interface FooterRowModel extends RowBase {
  kind: 'footer'
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  stats: ProcessStats
  durationMs?: number
  interrupted?: boolean
}

export interface UserRowModel extends RowBase {
  kind: 'user'
  messageId: string
  text: string
  createdAt: number
  attachments: AttachmentRef[]
}

export interface TriggerRowModel extends RowBase {
  kind: 'trigger'
  messageId: string
  trigger: Exclude<SegmentTrigger, { kind: 'user' }>
  createdAt?: number
}

export interface NoticeRowModel extends RowBase {
  kind: 'notice'
  notice: CanonicalNotice
}

export interface SegmentHeaderRowModel extends RowBase {
  kind: 'segment'
  segmentId: string
  trigger: SegmentTrigger
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  stats: ProcessStats
  durationMs?: number
  anchor?: TimelineAnchor
}

export type SemanticBlock =
  | { kind: 'reasoning'; key: string; partId: string; text: string; defaultExpanded: boolean; isStreaming?: boolean }
  | { kind: 'commentary'; key: string; partId: string; text: string; isStreaming?: boolean }
  | { kind: 'tool'; key: string; part: CanonicalToolCallPart; via?: RowViaBadge }
  | { kind: 'read-group'; key: string; parts: CanonicalToolCallPart[]; via?: RowViaBadge }
  | { kind: 'file-group'; key: string; fileKey: string; parts: CanonicalToolCallPart[]; defaultExpanded?: boolean }
  | { kind: 'subagent'; key: string; part: CanonicalToolCallPart }
  | { kind: 'final'; key: string; partIds: string[]; text: string; truncated?: boolean }
  | { kind: 'error'; key: string; error: CanonicalError }

export type RowModel =
  | StepRowModel
  | CommentaryRowModel
  | FinalAnswerRowModel
  | ToolRowModel
  | ReadGroupRowModel
  | FileGroupRowModel
  | SubagentRowModel
  | ChangedFilesRowModel
  | ErrorRowModel
  | FooterRowModel
  | UserRowModel
  | TriggerRowModel
  | NoticeRowModel
  | SegmentHeaderRowModel

/** 语义块 → 行级 RowModel（一行一个可虚拟化项）。 */
export function expandSemanticBlocks(
  turnId: string,
  stepId: string,
  blocks: SemanticBlock[],
  options: { truncated?: boolean; isLatestFinal?: boolean } = {},
): RowModel[] {
  const rows: RowModel[] = []
  for (const block of blocks) {
    switch (block.kind) {
      case 'reasoning':
        rows.push({
          key: block.key,
          kind: 'commentary',
          turnId,
          stepId,
          partId: block.partId,
          text: block.text,
          isReasoning: true,
          isStreaming: block.isStreaming,
        })
        break
      case 'commentary':
        rows.push({
          key: block.key,
          kind: 'commentary',
          turnId,
          stepId,
          partId: block.partId,
          text: block.text,
          isStreaming: block.isStreaming,
        })
        break
      case 'final':
        rows.push({
          key: block.key,
          kind: 'final-answer',
          turnId,
          stepId,
          partIds: block.partIds,
          text: block.text,
          truncated: block.truncated,
          isLatestFinal: options.isLatestFinal ?? false,
        })
        break
      case 'tool':
        rows.push({ key: block.key, kind: 'tool', turnId, stepId, part: block.part, via: block.via })
        break
      case 'read-group':
        rows.push({ key: block.key, kind: 'read-group', turnId, stepId, parts: block.parts, via: block.via })
        break
      case 'file-group':
        rows.push({
          key: block.key,
          kind: 'file-group',
          turnId,
          stepId,
          fileKey: block.fileKey,
          parts: block.parts,
          defaultExpanded: block.defaultExpanded,
        })
        break
      case 'subagent':
        rows.push({ key: block.key, kind: 'subagent', turnId, stepId, part: block.part })
        break
      case 'error':
        rows.push({ key: block.key, kind: 'error', turnId, stepId, error: block.error })
        break
    }
  }
  return rows
}

export interface ResolvedSegment {
  segmentId: string
  turnId: string
  ordinal: number
  trigger: SegmentTrigger
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  steps: import('../../../api/conversation/canonical').AssistantStep[]
  finalAnswers: import('../../../api/conversation/canonical').FinalAnswer[]
  partialText?: string
  processStats: ProcessStats
  time: { startedAt?: number; finishedAt?: number; durationMs?: number }
  changedFiles: FileChange[]
  anchor?: TimelineAnchor
  range: SegmentRange
}

export interface ResolvedTurn {
  turnId: string
  ordinal: number
  user?: CanonicalTurn['user']
  outcome: CanonicalOutcome
  noFinalReason?: NoFinalReason
  segments: ResolvedSegment[]
  steps: import('../../../api/conversation/canonical').AssistantStep[]
  finalAnswers: import('../../../api/conversation/canonical').FinalAnswer[]
  processStats: ProcessStats
  time: { startedAt?: number; finishedAt?: number; durationMs?: number }
  changedFiles: FileChange[]
  linkedTurnId?: string
  anchor?: TimelineAnchor
}