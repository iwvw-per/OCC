import type { ToolPart } from '../../../types/message'
import { isRecord } from '../../../utils/typeGuards'

export function getEditToolFilePath(part: ToolPart): string {
  const input = isRecord(part.state.input) ? part.state.input : undefined
  if (!input) return ''
  const raw =
    (typeof input.filePath === 'string' && input.filePath) ||
    (typeof input.file_path === 'string' && input.file_path) ||
    (typeof input.path === 'string' && input.path) ||
    ''
  return raw.trim()
}

export function normalizeEditFilePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function isMergeableEditTool(part: ToolPart): boolean {
  return part.state.status === 'completed' && getEditToolFilePath(part) !== ''
}
