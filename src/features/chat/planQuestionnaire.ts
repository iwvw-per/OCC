// mcode Plan 问卷（plan-entry / plan-review）元数据提取与回答构造

export interface McodePlanQuestionnaireMeta {
  kind: 'entry' | 'review'
  stepIndex: number
  prompt: string
  title: string
  optionIds: string[]
  markdown?: string
  path?: string
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function extractMcodePlanQuestionnaire(request: unknown): McodePlanQuestionnaireMeta | null {
  if (!request || typeof request !== 'object') return null
  const root = rec(request)
  const mcode = rec(root.mcode)
  const modePayload = rec(mcode.modePayload ?? mcode.mode_payload)
  const reviewRaw =
    rec(root.mcodePlanReview) && Object.keys(rec(root.mcodePlanReview)).length > 0
      ? rec(root.mcodePlanReview)
      : rec(modePayload.planReview ?? modePayload.plan_review)
  const markdown = str(reviewRaw.markdown) ?? ''
  const planPath = str(reviewRaw.path) ?? ''
  const questions = list(root.questions).map(rec)
  const rawSteps = list(mcode.steps).map(rec)
  const findStepIndex = (ids: string[]) =>
    questions.findIndex(q => ids.includes(str(q.fieldKey) ?? ''))
  const reviewIndex = findStepIndex(['plan-review'])
  const entryIndex = findStepIndex(['plan-enter'])
  const mode = str(root.mcodeMode) ?? str(mcode.mode)

  const kind: 'entry' | 'review' | null =
    markdown || planPath || reviewIndex >= 0
      ? 'review'
      : entryIndex >= 0 || root.mcodePlanEntry === true || mode === 'plan'
        ? 'entry'
        : null
  if (!kind) return null

  const stepIndex = kind === 'review' ? (reviewIndex >= 0 ? reviewIndex : 0) : entryIndex >= 0 ? entryIndex : 0
  const step = questions[stepIndex] ?? {}
  const rawStep = rawSteps[stepIndex] ?? {}
  const optionIds = list(rawStep.options)
    .map(rec)
    .map(opt => str(opt.id) ?? '')
    .filter(Boolean)
  return {
    kind,
    stepIndex,
    prompt: str(step.question) ?? str(step.header) ?? str(root.title) ?? '',
    title: str(root.title) ?? (kind === 'review' ? 'Plan Review' : 'Plan Mode'),
    optionIds,
    ...(kind === 'review' ? { markdown, path: planPath } : {}),
  }
}

export function buildPlanQuestionnaireAnswers(
  questionCount: number,
  stepIndex: number,
  values: string[],
): string[][] {
  const answers = Array.from({ length: Math.max(0, questionCount) }, () => [] as string[])
  if (stepIndex >= 0 && stepIndex < answers.length) answers[stepIndex] = values
  return answers
}
