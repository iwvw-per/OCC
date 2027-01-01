// ============================================
// RowViews — RowModel 行级只读组件（阶段 2）
// ============================================
// 视图层只消费 RowModel；不读后端 metadata，不猜最终回复。
// 行粒度独立组件便于虚拟列表按行复用/重渲染隔离。

import { memo } from 'react'
import { MarkdownRenderer } from '../../../components/MarkdownRenderer'
import type { CanonicalToolCallPart } from '../../../api/conversation/canonical'
import type {
  ChangedFilesRowModel,
  CommentaryRowModel,
  ErrorRowModel,
  FileGroupRowModel,
  FinalAnswerRowModel,
  FooterRowModel,
  NoticeRowModel,
  ReadGroupRowModel,
  RowModel,
  SegmentHeaderRowModel,
  StepRowModel,
  SubagentRowModel,
  ToolRowModel,
  TriggerRowModel,
  UserRowModel,
} from './rowModel'

function formatDuration(durationMs?: number): string {
  if (durationMs == null || durationMs <= 0) return ''
  const seconds = Math.round(durationMs / 1000)
  if (seconds < 60) return `${Math.max(1, seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`
}

const OUTCOME_LABEL: Record<string, string> = {
  running: '处理中',
  succeeded: '已完成',
  interrupted: '已中断',
  failed: '失败',
  'no-final': '无最终回复',
}

const TRIGGER_LABEL: Record<string, string> = {
  goal: '目标模式',
  automation: '自动化任务',
  agent: 'Agent 代发',
  system: '系统触发',
  'background-task': '后台任务',
}

function RowShell({
  row,
  children,
  alignEnd = false,
}: {
  row: RowModel
  children: React.ReactNode
  alignEnd?: boolean
}) {
  return (
    <div
      data-testid="projected-row"
      data-row-kind={row.kind}
      data-row-key={row.key}
      className={`w-full flex ${alignEnd ? 'justify-end' : 'justify-start'}`}
    >
      {children}
    </div>
  )
}

export const UserRowView = memo(function UserRowView({ row }: { row: UserRowModel }) {
  return (
    <RowShell row={row} alignEnd>
      <div className="max-w-full rounded-2xl border border-edge-muted bg-card px-4 py-2.5 shadow-inset-raised">
        {row.text && (
          <div className="break-words whitespace-pre-wrap text-ui-base leading-relaxed text-text-100">
            {row.text}
          </div>
        )}
        {row.attachments.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1.5">
            {row.attachments.map(att => (
              <span
                key={att.id}
                className="rounded-md border border-edge-muted bg-surface px-1.5 py-0.5 text-ui-caption text-text-400"
              >
                {att.name}
              </span>
            ))}
          </div>
        )}
      </div>
    </RowShell>
  )
})

export const TriggerRowView = memo(function TriggerRowView({ row }: { row: TriggerRowModel }) {
  const trigger = row.trigger
  const label = TRIGGER_LABEL[trigger.kind] ?? '系统触发'
  const title =
    trigger.kind === 'background-task'
      ? `后台任务${trigger.taskIds.length > 0 ? ` · ${trigger.taskIds.length} 项` : ''}`
      : trigger.title || trigger.label || label
  const userSide = trigger.kind !== 'background-task' && trigger.placement !== 'notice'
  return (
    <RowShell row={row} alignEnd={userSide}>
      <div
        className={`flex max-w-full min-w-0 items-start gap-2 border px-3 py-2 text-ui-caption ${
          userSide
            ? 'flex-col items-end rounded-2xl border-dashed border-edge-muted bg-card text-text-100'
            : 'rounded-xl border-edge-muted bg-surface text-text-400'
        }`}
      >
        <span className="rounded-md border border-edge-muted bg-surface px-1.5 py-0.5 text-text-500">{label}</span>
        <span className="break-words leading-relaxed">{title}</span>
      </div>
    </RowShell>
  )
})

export const NoticeRowView = memo(function NoticeRowView({ row }: { row: NoticeRowModel }) {
  const notice = row.notice
  const text = notice.kind === 'background-task' ? notice.text : notice.text
  const label =
    notice.kind === 'background-task'
      ? '后台任务'
      : notice.kind === 'reminder'
        ? '提醒'
        : notice.kind === 'system'
          ? '系统'
          : '通知'
  return (
    <RowShell row={row}>
      <div className="flex max-w-full min-w-0 items-start gap-2 rounded-xl border border-edge-muted bg-surface px-3 py-2 text-ui-caption text-text-400">
        <span className="shrink-0 rounded-md border border-edge-muted bg-card px-1.5 py-0.5 text-text-500">{label}</span>
        <span className="break-words leading-relaxed whitespace-pre-wrap">{text || label}</span>
      </div>
    </RowShell>
  )
})

export const SegmentHeaderRowView = memo(function SegmentHeaderRowView({ row }: { row: SegmentHeaderRowModel }) {
  const label = OUTCOME_LABEL[row.outcome] ?? row.outcome
  return (
    <RowShell row={row}>
      <div className="flex items-center gap-2 text-ui-caption text-text-400">
        <span className="rounded-md border border-edge-muted bg-surface px-1.5 py-0.5">
          {TRIGGER_LABEL[row.trigger.kind] ?? row.trigger.kind}
        </span>
        <span>{label}</span>
        <span className="tabular-nums">
          {row.stats.stepCount} 步 · {row.stats.toolCount} 工具
        </span>
        {row.durationMs != null && <span className="tabular-nums">{formatDuration(row.durationMs)}</span>}
      </div>
    </RowShell>
  )
})

export const CommentaryRowView = memo(function CommentaryRowView({ row }: { row: CommentaryRowModel }) {
  return (
    <RowShell row={row}>
      <div
        className={`max-w-full break-words text-ui-base leading-relaxed whitespace-pre-wrap ${
          row.isReasoning ? 'border-l-2 border-edge-muted pl-2 text-text-400' : 'text-text-200'
        }`}
        data-reasoning={row.isReasoning ? 'true' : undefined}
      >
        {row.text}
      </div>
    </RowShell>
  )
})

export const FinalAnswerRowView = memo(function FinalAnswerRowView({ row }: { row: FinalAnswerRowModel }) {
  return (
    <RowShell row={row}>
      <div className="w-full min-w-0">
        <div className="break-words text-ui-base leading-relaxed text-text-100">
          <MarkdownRenderer content={row.text} />
        </div>
        {row.truncated && (
          <div className="mt-1 text-ui-caption text-text-400" data-truncated="true">
            回复因输出长度限制被截断
          </div>
        )}
      </div>
    </RowShell>
  )
})

function ToolSummary({ part }: { part: CanonicalToolCallPart }) {
  const status = part.status
  return (
    <div className="flex min-w-0 items-center gap-2 text-ui-caption text-text-400">
      <span className="shrink-0 rounded-md border border-edge-muted bg-surface px-1.5 py-0.5 font-mono text-text-300">
        {part.nameRaw || part.kind}
      </span>
      <span className="shrink-0">{status}</span>
      {part.error && <span className="truncate text-danger-600">{part.error}</span>}
    </div>
  )
}

export const ToolRowView = memo(function ToolRowView({ row }: { row: ToolRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex max-w-full min-w-0 flex-col gap-1 rounded-xl border border-edge-muted bg-surface px-3 py-2">
        <ToolSummary part={row.part} />
        {row.via && (
          <span className="text-ui-caption text-text-500" data-via={row.via.callId}>
            经由 {row.via.nameRaw}
          </span>
        )}
        {row.part.result.text && (
          <div className="max-h-32 overflow-auto break-words whitespace-pre-wrap font-mono text-ui-caption text-text-400">
            {row.part.result.text}
          </div>
        )}
      </div>
    </RowShell>
  )
})

export const ReadGroupRowView = memo(function ReadGroupRowView({ row }: { row: ReadGroupRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex min-w-0 items-center gap-2 rounded-xl border border-edge-muted bg-surface px-3 py-1.5 text-ui-caption text-text-400">
        <span>读取 {row.parts.length} 项</span>
        <span className="truncate font-mono text-text-500">
          {row.parts
            .map(part => {
              const input = part.input
              return (
                (typeof input.filePath === 'string' && input.filePath) ||
                (typeof input.filepath === 'string' && input.filepath) ||
                (typeof input.path === 'string' && input.path) ||
                part.nameRaw
              )
            })
            .join(', ')}
        </span>
        {row.via && (
          <span className="shrink-0 text-text-500" data-via={row.via.callId}>
            via {row.via.nameRaw}
          </span>
        )}
      </div>
    </RowShell>
  )
})

export const FileGroupRowView = memo(function FileGroupRowView({ row }: { row: FileGroupRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex min-w-0 items-center gap-2 rounded-xl border border-edge-muted bg-surface px-3 py-1.5 text-ui-caption text-text-400">
        <span>编辑 {row.parts.length} 次</span>
        <span className="truncate font-mono text-text-500">{row.fileKey || row.parts[0]?.nameRaw}</span>
      </div>
    </RowShell>
  )
})

export const SubagentRowView = memo(function SubagentRowView({ row }: { row: SubagentRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex min-w-0 items-center gap-2 rounded-xl border border-edge-muted bg-surface px-3 py-1.5 text-ui-caption text-text-400">
        <span>子代理</span>
        <span className="truncate font-mono text-text-500">
          {row.part.result.childSession?.id ?? row.part.callId}
        </span>
        <span>{row.part.status}</span>
      </div>
    </RowShell>
  )
})

export const ChangedFilesRowView = memo(function ChangedFilesRowView({ row }: { row: ChangedFilesRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex flex-wrap gap-1.5">
        {row.files.map(file => (
          <span
            key={file.path}
            className="inline-flex items-center gap-1 rounded-md border border-edge-muted bg-surface px-1.5 py-0.5 text-ui-caption text-text-400"
          >
            <span className="max-w-56 truncate font-mono">{file.path}</span>
            <span className="tabular-nums text-text-500">
              +{file.additions ?? 0} -{file.deletions ?? 0}
            </span>
          </span>
        ))}
      </div>
    </RowShell>
  )
})

export const ErrorRowView = memo(function ErrorRowView({ row }: { row: ErrorRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex max-w-full min-w-0 items-start gap-2 rounded-xl border border-danger-500/40 bg-danger-500/5 px-3 py-2 text-ui-caption text-danger-600">
        <span className="shrink-0">{row.error.name ?? 'Error'}</span>
        <span className="break-words">{row.error.message ?? ''}</span>
      </div>
    </RowShell>
  )
})

export const FooterRowView = memo(function FooterRowView({ row }: { row: FooterRowModel }) {
  const label = OUTCOME_LABEL[row.outcome] ?? row.outcome
  const stats = row.stats
  return (
    <RowShell row={row}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-caption text-text-400" data-outcome={row.outcome}>
        <span>{label}</span>
        <span className="tabular-nums">
          {stats.stepCount} 步
          {stats.reasoningCount > 0 ? ` · 思考 ${stats.reasoningCount} 轮` : ''}
          {` · 工具 ${stats.toolCount} 次`}
          {stats.subagentCount ? ` · 子代理 ${stats.subagentCount}` : ''}
        </span>
        {row.durationMs != null && <span className="tabular-nums">{formatDuration(row.durationMs)}</span>}
        {row.interrupted && <span className="text-text-500">本轮已被中断</span>}
        {row.noFinalReason && !row.interrupted && <span className="text-text-500">{row.noFinalReason}</span>}
      </div>
    </RowShell>
  )
})

/** step 容器行（旧投影 fallback / 需要整步折叠时使用）：直接展开其语义块。 */
export const StepRowView = memo(function StepRowView({ row }: { row: StepRowModel }) {
  return (
    <RowShell row={row}>
      <div className="flex w-full min-w-0 flex-col gap-1" data-step-id={row.stepId}>
        {row.blocks.length === 0 ? (
          <div className="text-ui-caption text-text-500">{row.outcome}</div>
        ) : (
          row.blocks.map(block => {
            if (block.kind === 'reasoning') {
              return (
                <div key={block.key} className="border-l-2 border-edge-muted pl-2 text-ui-caption text-text-400">
                  {block.text}
                </div>
              )
            }
            if (block.kind === 'commentary') {
              return (
                <div key={block.key} className="text-ui-base text-text-200">
                  {block.text}
                </div>
              )
            }
            if (block.kind === 'tool') {
              return (
                <div key={block.key} className="rounded-xl border border-edge-muted bg-surface px-3 py-2">
                  <ToolSummary part={block.part} />
                </div>
              )
            }
            if (block.kind === 'final') {
              return (
                <div key={block.key} className="text-ui-base text-text-100">
                  {block.text}
                </div>
              )
            }
            if (block.kind === 'error') {
              return (
                <div key={block.key} className="text-ui-caption text-danger-600">
                  {block.error.name ?? 'Error'} {block.error.message ?? ''}
                </div>
              )
            }
            if (block.kind === 'read-group') {
              return (
                <div key={block.key} className="text-ui-caption text-text-400">
                  读取 {block.parts.length} 项
                </div>
              )
            }
            if (block.kind === 'file-group') {
              return (
                <div key={block.key} className="text-ui-caption text-text-400">
                  编辑 {block.fileKey || block.parts.length}
                </div>
              )
            }
            if (block.kind === 'subagent') {
              return (
                <div key={block.key} className="text-ui-caption text-text-400">
                  子代理 {block.part.callId}
                </div>
              )
            }
            return null
          })
        )}
      </div>
    </RowShell>
  )
})

export const ProjectedRowView = memo(function ProjectedRowView({ row }: { row: RowModel }) {
  switch (row.kind) {
    case 'user':
      return <UserRowView row={row} />
    case 'trigger':
      return <TriggerRowView row={row} />
    case 'notice':
      return <NoticeRowView row={row} />
    case 'segment':
      return <SegmentHeaderRowView row={row} />
    case 'step':
      return <StepRowView row={row} />
    case 'commentary':
      return <CommentaryRowView row={row} />
    case 'final-answer':
      return <FinalAnswerRowView row={row} />
    case 'tool':
      return <ToolRowView row={row} />
    case 'read-group':
      return <ReadGroupRowView row={row} />
    case 'file-group':
      return <FileGroupRowView row={row} />
    case 'subagent':
      return <SubagentRowView row={row} />
    case 'changed-files':
      return <ChangedFilesRowView row={row} />
    case 'error':
      return <ErrorRowView row={row} />
    case 'footer':
      return <FooterRowView row={row} />
  }
})

export const ProjectedRowsView = memo(function ProjectedRowsView({ rows }: { rows: RowModel[] }) {
  return (
    <div className="flex flex-col gap-2" data-testid="projected-rows">
      {rows.map(row => (
        <ProjectedRowView key={row.key} row={row} />
      ))}
    </div>
  )
})
