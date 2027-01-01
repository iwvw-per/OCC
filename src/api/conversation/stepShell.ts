// ============================================
// 步骤壳两级展开裁剪（阶段 3 / 设计文档 §7.2）
// ============================================
// 当轮次过大（processBytes > 1MB 或 stepCount > 150）时，阶段一先只挂步骤壳：
// - reasoning 正文仅留预览 + 原始字符数
// - 工具输出正文、diff、rawDetails 不进入壳
// - 大 tool.input（write/edit 全文、execute 代码）折叠为字节/字段摘要
// - 保留状态/耗时/exitCode/childSession/files 汇总等壳所需元信息
// 阶段二点开具体工具卡时再从完整轮次缓存取回输出。

import type { AssistantStep, CanonicalPart, CanonicalToolCallPart, ProcessStats } from './canonical'

export interface StepShellOptions {
  maxReasoningChars?: number
  maxInputBytes?: number
  /** 判定启用步骤壳的阈值（默认 processBytes > 1MB 或 stepCount > 150） */
  maxProcessBytes?: number
  maxSteps?: number
}

export const DEFAULT_STEP_SHELL_OPTIONS: Required<Omit<StepShellOptions, 'maxProcessBytes' | 'maxSteps'>> = {
  maxReasoningChars: 400,
  maxInputBytes: 2_000,
}

export interface StepShellTrimStats {
  reasoningTrimmedChars: number
  outputRemovedChars: number
  diffRemovedChars: number
  inputTruncatedParts: number
  rawDetailsRemoved: number
}

export interface StepShellResult {
  step: AssistantStep
  trimmed: StepShellTrimStats
  estimatedBytesBefore: number
  estimatedBytesAfter: number
}

function jsonBytes(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return 0
  }
}

export function estimateStepBytes(step: AssistantStep): number {
  return jsonBytes(step)
}

/** 是否应对该轮启用步骤壳（阶段一）。 */
export function shouldUseStepShell(
  stats: Pick<ProcessStats, 'processBytes' | 'stepCount' | 'toolCount'> | undefined,
  options: Pick<StepShellOptions, 'maxProcessBytes' | 'maxSteps'> = {},
): boolean {
  if (!stats) return false
  const maxProcessBytes = options.maxProcessBytes ?? 1_000_000
  const maxSteps = options.maxSteps ?? 150
  if ((stats.processBytes ?? 0) > maxProcessBytes) return true
  if (stats.stepCount > maxSteps) return true
  return false
}

function trimToolPart(
  part: CanonicalToolCallPart,
  options: Required<Omit<StepShellOptions, 'maxProcessBytes' | 'maxSteps'>>,
  trimmed: StepShellTrimStats,
): CanonicalToolCallPart {
  const outputText = part.result.text ?? ''
  const diff = part.result.diff ?? ''
  if (outputText.length > 0) trimmed.outputRemovedChars += outputText.length
  if (diff.length > 0) trimmed.diffRemovedChars += diff.length
  if (part.result.rawDetails != null) trimmed.rawDetailsRemoved += 1

  let input = part.input
  const inputBytes = jsonBytes(part.input)
  if (inputBytes > options.maxInputBytes) {
    trimmed.inputTruncatedParts += 1
    input = {
      __shellTruncated: true,
      originalBytes: inputBytes,
      keys: Object.keys(part.input).slice(0, 12),
    }
  }

  const { text: _text, diff: _diff, rawDetails: _rawDetails, ...keptResult } = part.result
  const children = part.children?.map(child => trimToolPart(child, options, trimmed))
  return {
    ...part,
    input,
    result: keptResult,
    ...(children ? { children } : {}),
  }
}

function trimPart(
  part: CanonicalPart,
  options: Required<Omit<StepShellOptions, 'maxProcessBytes' | 'maxSteps'>>,
  trimmed: StepShellTrimStats,
): CanonicalPart {
  if (part.type === 'reasoning') {
    if (part.text.length > options.maxReasoningChars) {
      trimmed.reasoningTrimmedChars += part.text.length - options.maxReasoningChars
      return {
        ...part,
        text: `${part.text.slice(0, options.maxReasoningChars)}…`,
      }
    }
    return part
  }
  if (part.type === 'tool') return trimToolPart(part, options, trimmed)
  return part
}

/** 阶段一：把单步裁剪为步骤壳（保留顺序、状态、耗时与元信息，移除大正文）。 */
export function trimStepToShell(step: AssistantStep, options: StepShellOptions = {}): StepShellResult {
  const resolved = {
    maxReasoningChars: options.maxReasoningChars ?? DEFAULT_STEP_SHELL_OPTIONS.maxReasoningChars,
    maxInputBytes: options.maxInputBytes ?? DEFAULT_STEP_SHELL_OPTIONS.maxInputBytes,
  }
  const trimmed: StepShellTrimStats = {
    reasoningTrimmedChars: 0,
    outputRemovedChars: 0,
    diffRemovedChars: 0,
    inputTruncatedParts: 0,
    rawDetailsRemoved: 0,
  }
  const before = estimateStepBytes(step)
  const next: AssistantStep = {
    ...step,
    parts: step.parts.map(part => trimPart(part, resolved, trimmed)),
  }
  return {
    step: next,
    trimmed,
    estimatedBytesBefore: before,
    estimatedBytesAfter: estimateStepBytes(next),
  }
}

/** 批量裁剪整段/整轮步骤为步骤壳（保持 step 顺序）。 */
export function trimStepsToShell(steps: AssistantStep[], options: StepShellOptions = {}): {
  steps: AssistantStep[]
  trimmed: StepShellTrimStats
  estimatedBytesBefore: number
  estimatedBytesAfter: number
} {
  const total: StepShellTrimStats = {
    reasoningTrimmedChars: 0,
    outputRemovedChars: 0,
    diffRemovedChars: 0,
    inputTruncatedParts: 0,
    rawDetailsRemoved: 0,
  }
  let before = 0
  let after = 0
  const nextSteps = steps.map(step => {
    const result = trimStepToShell(step, options)
    before += result.estimatedBytesBefore
    after += result.estimatedBytesAfter
    total.reasoningTrimmedChars += result.trimmed.reasoningTrimmedChars
    total.outputRemovedChars += result.trimmed.outputRemovedChars
    total.diffRemovedChars += result.trimmed.diffRemovedChars
    total.inputTruncatedParts += result.trimmed.inputTruncatedParts
    total.rawDetailsRemoved += result.trimmed.rawDetailsRemoved
    return result.step
  })
  return { steps: nextSteps, trimmed: total, estimatedBytesBefore: before, estimatedBytesAfter: after }
}
