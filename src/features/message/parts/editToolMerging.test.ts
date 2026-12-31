import { describe, expect, it } from 'vitest'
import type { ToolPart } from '../../../types/message'
import { getEditToolFilePath, isMergeableEditTool, normalizeEditFilePath } from './editToolMerging'

function editPart(id: string, input: Record<string, unknown>, status: ToolPart['state']['status'] = 'completed'): ToolPart {
  return {
    type: 'tool',
    id,
    callID: `call-${id}`,
    sessionID: 'ses-1',
    messageID: 'msg-1',
    tool: 'edit',
    state: status === 'completed' ? { status, input, output: 'ok' } : { status, input },
  }
}

describe('editToolMerging', () => {
  it('reads file paths from filePath or path inputs', () => {
    expect(getEditToolFilePath(editPart('a', { filePath: ' src/a.ts ' }))).toBe('src/a.ts')
    expect(getEditToolFilePath(editPart('b', { path: 'C:\\repo\\b.ts' }))).toBe('C:\\repo\\b.ts')
    expect(getEditToolFilePath(editPart('b2', { file_path: ' src/b.ts ' }))).toBe('src/b.ts')
    expect(getEditToolFilePath(editPart('c', {}))).toBe('')
  })

  it('normalizes path separators and case for grouping', () => {
    expect(normalizeEditFilePath('C:\\Repo\\App.tsx\\')).toBe('c:/repo/app.tsx')
  })

  it('only merges completed edits with a target file', () => {
    expect(isMergeableEditTool(editPart('a', { filePath: 'src/a.ts' }))).toBe(true)
    expect(isMergeableEditTool(editPart('a2', { file_path: 'src/a.ts' }))).toBe(true)
    expect(isMergeableEditTool(editPart('b', { filePath: 'src/a.ts' }, 'running'))).toBe(false)
    expect(isMergeableEditTool(editPart('c', { filePath: 'src/a.ts' }, 'error'))).toBe(false)
    expect(isMergeableEditTool(editPart('d', {}))).toBe(false)
  })
})
