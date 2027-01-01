// Canonical 投影 feature flag（默认关闭，保留旧路径回滚）
const FLAG_KEY = 'occ:canonical-projection'

/** 纯解析 feature flag 值（便于单测）。 */
export function parseCanonicalProjectionFlag(raw: string | null | undefined): boolean {
  if (raw == null) return false
  const value = raw.trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'on'
}

export function isCanonicalProjectionEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    return parseCanonicalProjectionFlag(localStorage.getItem(FLAG_KEY))
  } catch {
    return false
  }
}

export function setCanonicalProjectionEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (enabled) localStorage.setItem(FLAG_KEY, '1')
    else localStorage.removeItem(FLAG_KEY)
  } catch {
    /* ignore storage failures */
  }
}
