// ============================================
// Tool Adapter：工具名 / 状态 / 结果字段归一
// ============================================
// 设计文档 §5.1 规则 3：投影层不得再用 toolName.includes(...) 判定分类；
// 分类由本适配器按 nameRaw + input 统一产出。

import type { CanonicalToolResult, FileChange, ToolCallKind, ToolCallStatus } from './canonical'
import type { ToolContent } from '../../types/message'
import { rec, str, num, list } from '../v2/adapt'

const SHELL_NAMES = new Set(['bash', 'shell', 'exec', 'terminal', 'cmd', 'powershell'])
const READ_NAMES = new Set(['read', 'read_file', 'view', 'cat'])
const EDIT_NAMES = new Set(['edit', 'write', 'patch', 'apply_patch', 'multiedit', 'str_replace'])
const SEARCH_NAMES = new Set(['grep', 'glob', 'search', 'find', 'ls', 'list', 'web_search', 'websearch'])
const SUBAGENT_NAMES = new Set(['task', 'subagent', 'agent', 'delegate'])
const CODE_NAMES = new Set(['run_code', 'execute'])

export function classifyToolKind(nameRaw: string, input?: Record<string, unknown>): ToolCallKind {
  const name = nameRaw.trim().toLowerCase()
  if (name.startsWith('mcp__') || name.startsWith('mcp.')) return 'mcp'
  if (CODE_NAMES.has(name)) return 'code'
  if (SUBAGENT_NAMES.has(name)) return 'subagent'
  if (SHELL_NAMES.has(name)) return 'shell'
  if (EDIT_NAMES.has(name)) return 'edit'
  if (READ_NAMES.has(name)) return 'read'
  if (SEARCH_NAMES.has(name)) return 'search'
  // 兜底：按输入特征归类
  if (input) {
    if (typeof input.command === 'string' || typeof input.cmd === 'string') return 'shell'
    if (typeof input.filePath === 'string' || typeof input.filepath === 'string' || typeof input.path === 'string') {
      if ('content' in input || 'newString' in input || 'oldString' in input || 'patch' in input) return 'edit'
      return 'read'
    }
    if (typeof input.pattern === 'string' || typeof input.query === 'string') return 'search'
  }
  return 'other'
}

export function mapToolStatus(status: unknown, error?: unknown): ToolCallStatus {
  const raw = typeof status === 'string' ? status.toLowerCase() : ''
  if (raw === 'pending') return 'pending'
  if (raw === 'running') return 'running'
  if (raw === 'error' || error != null) return 'error'
  if (raw === 'canceled' || raw === 'cancelled' || raw === 'aborted') return 'canceled'
  if (raw === 'completed' || raw === 'success' || raw === 'done') return 'completed'
  return 'pending'
}

function normalizeFiles(metadata: Record<string, unknown>): FileChange[] | undefined {
  const files: FileChange[] = []
  for (const entry of list(metadata.files ?? metadata.changedFiles)) {
    const f = rec(entry)
    const path = str(f.path) ?? str(f.filepath) ?? str(f.filePath)
    if (!path) continue
    files.push({
      path,
      ...(num(f.additions) != null ? { additions: num(f.additions) } : {}),
      ...(num(f.deletions) != null ? { deletions: num(f.deletions) } : {}),
    })
  }
  const filepath = str(metadata.filepath) ?? str(metadata.filePath) ?? str(metadata.path)
  if (files.length === 0 && filepath) files.push({ path: filepath })
  return files.length > 0 ? files : undefined
}

/** 从 ToolContent 的 state 抽取统一结果字段。 */
export function adaptToolResult(tool: ToolContent): CanonicalToolResult {
  const state = tool.state as unknown as {
    status?: string
    input?: unknown
    output?: unknown
    error?: unknown
    metadata?: unknown
    time?: { start?: number; end?: number }
  }
  const metadata = rec(state.metadata)
  const rawOutput = state.output
  const text =
    typeof rawOutput === 'string'
      ? rawOutput
      : rawOutput != null && typeof rawOutput === 'object' && !Array.isArray(rawOutput)
        ? JSON.stringify(rawOutput)
        : undefined
  const timingMeta = rec(metadata.timing)
  const execution = rec(metadata.execution)
  const startedAt =
    num(timingMeta.commandTimerStartedAt) ??
    num(timingMeta.start) ??
    num(timingMeta.startedAt) ??
    num(state.time?.start)
  const endedAt = num(timingMeta.completedAt) ?? num(timingMeta.end) ?? num(state.time?.end)
  const durationMs =
    startedAt != null && endedAt != null && endedAt >= startedAt
      ? endedAt - startedAt
      : num(timingMeta.durationMs) ?? num(metadata.durationMs)
  const exitCode = num(metadata.exit) ?? num(execution.exitCode) ?? num(execution.exit_code)
  const diff = str(metadata.diff) ?? str(metadata.patch)
  const childSessionId =
    str(metadata.sessionId) ?? str(metadata.childSessionID) ?? str(metadata.subSessionId) ?? str(metadata.sub_session_id)
  const taskId = str(metadata.taskId) ?? str(metadata.task_id)
  const background = metadata.background === true || taskId != null
  const files = normalizeFiles(metadata)
  const childSession = childSessionId
    ? { id: childSessionId, background, ...(taskId ? { taskId } : {}) }
    : undefined

  return {
    ...(text ? { text } : {}),
    ...(exitCode != null ? { exitCode } : {}),
    ...(diff ? { diff } : {}),
    ...(files ? { files } : {}),
    ...(childSession ? { childSession } : {}),
    ...(background ? { background: true } : {}),
    ...(startedAt != null || endedAt != null || durationMs != null
      ? {
          timing: {
            ...(startedAt != null ? { startedAt } : {}),
            ...(endedAt != null ? { endedAt } : {}),
            ...(durationMs != null ? { durationMs } : {}),
          },
        }
      : {}),
  }
}

export function adaptToolInput(tool: ToolContent): Record<string, unknown> {
  const state = tool.state as unknown as { input?: unknown }
  return rec(state.input)
}
