import type { QuestionOption } from '../../api'

export function formatOptionForCopy(option: QuestionOption): string {
  const label = option.label.trim()
  const description = option.description?.trim()
  return description ? `${label}\n${description}` : label
}