// ============================================
// timelineFormat — 时间线面板共用的格式化函数
// ============================================
//
// 抽成独立模块而不是留在组件文件里:组件文件同时导出函数会破坏
// Fast Refresh,且这些格式在面板、详情页、讨论区都要用。

const MINUTE_MS = 60_000

/** 把毫秒格式化为 `12m` / `1h 20m` 这类紧凑时长。 */
export function formatMinutes(total: number): string {
  const minutes = Math.max(0, Math.floor(total))
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`
}

/** 毫秒直接格式化,省掉调用方再除一次。 */
export function formatDuration(ms: number): string {
  return formatMinutes(ms / MINUTE_MS)
}

/** `HH:MM` 时钟,用于讨论与更改记录的时间戳。 */
export function formatClock(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** `HH:MM:SS`,更精确的时刻。 */
export function formatClockSeconds(at: number): string {
  const date = new Date(at)
  return `${formatClock(at)}:${String(date.getSeconds()).padStart(2, '0')}`
}
