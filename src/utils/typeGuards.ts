/** Narrow unknown value to a plain non-array record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Narrow unknown value to a non-array record, returning `{}` otherwise. */
export function rec(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

/** Narrow unknown value to `string`, returning `undefined` otherwise. */
export function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Narrow unknown value to an array, returning `[]` otherwise. */
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** Narrow unknown value to a finite number, returning `undefined` otherwise. */
export function finiteNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Narrow unknown value to a finite number, defaulting to `0`. */
export function finiteNumOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
