import type { RowModel } from './rowModel'

function estimateLines(text: string): number {
  return Math.max(1, Math.ceil(text.length / 40))
}

/** 纯估算行高（虚拟化先用估算、挂载后 measureElement 校正）。 */
export function estimateRowSize(row: RowModel): number {
  switch (row.kind) {
    case 'user':
      return 64
    case 'trigger':
    case 'notice':
      return 52
    case 'segment':
    case 'footer':
      return 32
    case 'commentary':
      return Math.min(2000, Math.max(32, estimateLines(row.text) * 24 + 16))
    case 'final-answer':
      return Math.min(4000, Math.max(48, estimateLines(row.text) * 26 + 40))
    case 'tool':
    case 'read-group':
    case 'file-group':
    case 'subagent':
      return 56
    case 'changed-files':
      return Math.max(40, 32 + Math.ceil(row.files.length / 3) * 24)
    case 'error':
      return 56
    case 'step':
      return Math.max(48, 48 + row.blocks.length * 40)
  }
}
