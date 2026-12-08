/**
 * 对话步骤展示分级模型与放置决策引擎。
 *
 * 将散落的展开/折叠判断收敛为正交的「类别 × 放置方式 × 展开程度」配置：
 * - 类别：thinking / tools / shell / edit / subagents / commentary
 * - 放置：separate（独立成行）/ grouped（归入上下文折叠组）/ hidden（隐藏）
 * - 展开：collapsed（默认收起）/ expanded（默认展开）
 */
import type { Content, ToolContent } from '../../types/message'
import { isRecord } from '../../utils/typeGuards'
import { isPinnedTodoContent } from './messageRenderLogic'
import { isSubagentToolName } from './subagentUtils'

export const STEP_DETAIL_CATEGORIES = [
  'thinking',
  'tools',
  'shell',
  'edit',
  'subagents',
  'commentary',
] as const

export type StepDetailCategory = (typeof STEP_DETAIL_CATEGORIES)[number]
export type StepPlacement = 'separate' | 'grouped' | 'hidden'
export type StepExpansion = 'collapsed' | 'expanded'
export type StepDetailPresetId = 'minimal' | 'compact' | 'detailed' | 'everything'

export type StepDetail = {
  thinking: { placement: StepPlacement; details: StepExpansion }
  tools: { placement: StepPlacement }
  shell: { placement: StepPlacement; details: StepExpansion }
  edit: { placement: StepPlacement; details: StepExpansion }
  subagents: { placement: StepPlacement }
  commentary: { placement: StepPlacement }
}

export const STEP_DETAIL_PRESETS: readonly { id: StepDetailPresetId; value: StepDetail }[] = [
  {
    id: 'minimal',
    value: {
      thinking: { placement: 'hidden', details: 'collapsed' },
      tools: { placement: 'hidden' },
      shell: { placement: 'hidden', details: 'collapsed' },
      edit: { placement: 'grouped', details: 'collapsed' },
      subagents: { placement: 'separate' },
      commentary: { placement: 'separate' },
    },
  },
  {
    id: 'compact',
    value: {
      thinking: { placement: 'separate', details: 'collapsed' },
      tools: { placement: 'separate' },
      shell: { placement: 'separate', details: 'collapsed' },
      edit: { placement: 'separate', details: 'collapsed' },
      subagents: { placement: 'separate' },
      commentary: { placement: 'separate' },
    },
  },
  {
    id: 'detailed',
    value: {
      thinking: { placement: 'separate', details: 'collapsed' },
      tools: { placement: 'separate' },
      shell: { placement: 'separate', details: 'expanded' },
      edit: { placement: 'separate', details: 'expanded' },
      subagents: { placement: 'separate' },
      commentary: { placement: 'separate' },
    },
  },
  {
    id: 'everything',
    value: {
      thinking: { placement: 'separate', details: 'expanded' },
      tools: { placement: 'separate' },
      shell: { placement: 'separate', details: 'expanded' },
      edit: { placement: 'separate', details: 'expanded' },
      subagents: { placement: 'separate' },
      commentary: { placement: 'separate' },
    },
  },
] as const

export function cloneStepDetail(detail: StepDetail): StepDetail {
  return {
    thinking: { ...detail.thinking },
    tools: { ...detail.tools },
    shell: { ...detail.shell },
    edit: { ...detail.edit },
    subagents: { ...detail.subagents },
    commentary: { ...detail.commentary },
  }
}

export const DEFAULT_STEP_DETAIL: StepDetail = cloneStepDetail(STEP_DETAIL_PRESETS[1].value)

export function matchStepDetailPreset(detail: StepDetail): StepDetailPresetId | null {
  const matched = STEP_DETAIL_PRESETS.find(preset =>
    STEP_DETAIL_CATEGORIES.every(category => {
      const current = detail[category]
      const expected = preset.value[category]
      if (current.placement !== expected.placement) return false
      if (current.placement === 'hidden') return true
      if (!('details' in expected) || !('details' in current)) return true
      return current.details === expected.details
    }),
  )
  return matched ? matched.id : null
}

function isStepPlacement(value: unknown): value is StepPlacement {
  return value === 'separate' || value === 'grouped' || value === 'hidden'
}

function isStepExpansion(value: unknown): value is StepExpansion {
  return value === 'collapsed' || value === 'expanded'
}

/** 解析外部持久化或同步写入的 StepDetail；损坏或缺字段时回落默认。 */
export function normalizeStepDetail(raw: unknown): StepDetail {
  if (!isRecord(raw)) return cloneStepDetail(DEFAULT_STEP_DETAIL)

  const readPlacement = (category: StepDetailCategory): StepPlacement => {
    const entry = raw[category]
    return isRecord(entry) && isStepPlacement(entry.placement)
      ? entry.placement
      : DEFAULT_STEP_DETAIL[category].placement
  }

  const readExpansion = (category: 'thinking' | 'shell' | 'edit'): StepExpansion => {
    const entry = raw[category]
    return isRecord(entry) && isStepExpansion(entry.details)
      ? entry.details
      : DEFAULT_STEP_DETAIL[category].details
  }

  return {
    thinking: { placement: readPlacement('thinking'), details: readExpansion('thinking') },
    tools: { placement: readPlacement('tools') },
    shell: { placement: readPlacement('shell'), details: readExpansion('shell') },
    edit: { placement: readPlacement('edit'), details: readExpansion('edit') },
    subagents: { placement: readPlacement('subagents') },
    commentary: { placement: readPlacement('commentary') },
  }
}

export function serializeStepDetailKey(detail: StepDetail): string {
  return [
    `th:${detail.thinking.placement}:${detail.thinking.details}`,
    `tl:${detail.tools.placement}`,
    `sh:${detail.shell.placement}:${detail.shell.details}`,
    `ed:${detail.edit.placement}:${detail.edit.details}`,
    `sa:${detail.subagents.placement}`,
    `cm:${detail.commentary.placement}`,
  ].join('|')
}

export function classifyToolCategory(toolName: string): 'shell' | 'edit' | 'subagents' | 'tools' {
  const lower = toolName.toLowerCase()
  if (isSubagentToolName(lower)) return 'subagents'
  if (
    lower === 'execute' ||
    lower === 'sh' ||
    lower.includes('bash') ||
    lower.includes('cmd') ||
    lower.includes('terminal') ||
    lower.includes('shell')
  ) {
    return 'shell'
  }
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('patch') ||
    lower.includes('replace') ||
    lower.includes('save')
  ) {
    return 'edit'
  }
  return 'tools'
}

const IMAGE_PATH_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)(?:[?#].*)?$/i

export function isPlainReadTool(part: ToolContent): boolean {
  if (part.tool.toLowerCase() !== 'read') return false
  if (part.state.status === 'error') return false
  if (part.state.attachments?.some(a => a.mime?.startsWith('image/'))) return false
  const input = isRecord(part.state.input) ? part.state.input : undefined
  const rawPath =
    (typeof input?.filePath === 'string' && input.filePath) ||
    (typeof input?.path === 'string' && input.path) ||
    ''
  return !IMAGE_PATH_EXT_RE.test(rawPath.trim())
}

export function isToolErrorBreakout(part: ToolContent): boolean {
  return part.state.status === 'error'
}

export type PlacedBucket = 'part' | 'context' | 'read' | 'file' | 'subagent' | 'hidden'

export type PartPlacementDecision = {
  category?: StepDetailCategory
  bucket: PlacedBucket
  defaultExpanded?: boolean
  elevated?: boolean
}

export function placeContentPart(
  content: Content,
  detail: StepDetail,
  opts: { isCommentary: boolean; hasPendingInteraction?: boolean },
): PartPlacementDecision {
  if (content.type === 'text') {
    if (!opts.isCommentary) return { bucket: 'part' }
    const placement = detail.commentary.placement
    if (placement === 'hidden') return { category: 'commentary', bucket: 'hidden' }
    return { category: 'commentary', bucket: placement === 'grouped' ? 'context' : 'part' }
  }

  if (content.type === 'reasoning') {
    const { placement, details } = detail.thinking
    if (placement === 'hidden') return { category: 'thinking', bucket: 'hidden' }
    return {
      category: 'thinking',
      bucket: placement === 'grouped' ? 'context' : 'part',
      defaultExpanded: details === 'expanded',
    }
  }

  if (isPinnedTodoContent(content)) return { bucket: 'hidden' }

  const category = classifyToolCategory(content.tool)

  if (opts.hasPendingInteraction) {
    return {
      category,
      bucket: category === 'subagents' ? 'subagent' : 'part',
      defaultExpanded: true,
      elevated: true,
    }
  }

  if (isToolErrorBreakout(content)) {
    return {
      category,
      bucket: category === 'subagents' ? 'subagent' : 'part',
      defaultExpanded: detail[category].placement === 'hidden' ? true : undefined,
      elevated: true,
    }
  }

  const placement = detail[category].placement
  if (placement === 'hidden') return { category, bucket: 'hidden' }

  if (placement === 'grouped') {
    return {
      category,
      bucket: 'context',
      defaultExpanded:
        category === 'shell' || category === 'edit' ? detail[category].details === 'expanded' : false,
    }
  }

  if (category === 'subagents') return { category, bucket: 'subagent', defaultExpanded: false }
  if (isPlainReadTool(content)) return { category, bucket: 'read', defaultExpanded: false }
  if (category === 'edit') return { category, bucket: 'file', defaultExpanded: detail.edit.details === 'expanded' }
  if (category === 'shell') return { category, bucket: 'part', defaultExpanded: detail.shell.details === 'expanded' }
  return { category, bucket: 'part', defaultExpanded: false }
}
