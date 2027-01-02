// mcode 运行时配置表单的纯转换逻辑（便于单测）

export function parseSubagentLimitInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^\d+$/.test(trimmed)) throw new Error('subagentLimitInvalid')
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('subagentLimitInvalid')
  return value
}

export function parseCompactionTriggerInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.endsWith('%')) {
    const percent = Number(trimmed.slice(0, -1).trim())
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      throw new Error('compactionTriggerInvalid')
    }
    return Math.round((percent / 100) * 10000) / 10000
  }
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0) throw new Error('compactionTriggerInvalid')
  if (value <= 1) return value
  if (!Number.isSafeInteger(value)) throw new Error('compactionTriggerInvalid')
  return value
}

export function formatCompactionTriggerInput(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
  if (value <= 1) {
    const percent = Math.round(value * 10000) / 100
    return `${percent}%`
  }
  return String(value)
}
