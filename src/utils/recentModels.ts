const STORAGE_KEY = 'occ-recent-models'
const MAX_RECENT = 6

function readRaw(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
  } catch {
    return []
  }
}

export function getRecentModelKeys(): string[] {
  return readRaw()
}

export function rememberRecentModel(key: string): string[] {
  const next = [key, ...readRaw().filter(item => item !== key)].slice(0, MAX_RECENT)
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    return next
  }
  return next
}
