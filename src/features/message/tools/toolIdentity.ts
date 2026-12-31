/**
 * 工具语义识别。
 *
 * 不同 harness 的原始工具名不同，但 UI 需要按统一语义分类。这里用**整词**
 * 匹配而不是子串匹配：`task_output` 里的 `task` 不应被当成 `ask` 提问工具。
 */

const QUESTION_EXACT_NAMES = new Set([
  'question',
  'ask',
  'ask_user',
  'ask_user_question',
  'askuserquestion',
  'askuser',
])

/** 后台任务相关工具（mcode: task_output / task_query / task_stop）。 */
const BACKGROUND_TASK_TOOL_NAMES = new Set([
  'task_output',
  'task_query',
  'task_stop',
])

function toolNameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** 是否是向用户提问的工具（OpenCode 的 question，mcode 的 ask_user 等）。 */
export function isQuestionToolName(name: string | undefined | null): boolean {
  if (!name) return false
  const lower = name.toLowerCase()
  if (QUESTION_EXACT_NAMES.has(lower)) return true
  const tokens = toolNameTokens(lower)
  return tokens.includes('question') || tokens.includes('ask')
}

export type ToolNameLocaleKey =
  | 'toolNames.question'
  | 'toolNames.edit'
  | 'toolNames.write'
  | 'toolNames.taskOutput'
  | 'toolNames.taskStop'
  | 'toolNames.taskQuery'

/** 给前端统一汉化的工具显示名（其余工具仍走 formatToolName）。 */
export function getToolNameLocaleKey(name: string | undefined | null): ToolNameLocaleKey | undefined {
  if (!name) return undefined
  if (isQuestionToolName(name)) return 'toolNames.question'
  const lower = name.trim().toLowerCase()
  if (lower === 'edit') return 'toolNames.edit'
  if (lower === 'write') return 'toolNames.write'
  if (lower === 'task_output') return 'toolNames.taskOutput'
  if (lower === 'task_stop') return 'toolNames.taskStop'
  if (lower === 'task_query') return 'toolNames.taskQuery'
  return undefined
}

/** 是否是读取/控制后台任务的工具。 */
export function isBackgroundTaskToolName(name: string | undefined | null): boolean {
  if (!name) return false
  return BACKGROUND_TASK_TOOL_NAMES.has(name.toLowerCase())
}
